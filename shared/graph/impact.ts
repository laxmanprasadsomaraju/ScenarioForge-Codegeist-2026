import type { DataOrigin } from '../domain/types';
import type {
  GraphEdge,
  GraphEdgeKind,
  GraphNode,
  GraphNodeKind,
  GraphSource,
  GraphCore,
  ReadinessGraph,
  SourceStatus,
  UnassessedLink,
} from './types';

/**
 * Impact analysis over the M4 readiness graph (Agent 2, Teamwork Graph lane).
 *
 * Pure, deterministic and bounded. It reads a graph that `buildGraphFromAnalysis`
 * already built and validated, and answers one question: "if this node
 * changes, which recovery paths are affected, and why?". It never adds a
 * node, an edge, a finding, a score or a verdict; it only walks what the
 * sources and the deterministic engine already put on the graph.
 *
 * Provenance classes (per edge, see `edgeProvenance`):
 *
 * - `observed`: a source states the relation directly as structured data
 *   (the numbered list on a Confluence page, the JSM Affected services field,
 *   a Teamwork Graph relationship row).
 * - `inferred`: the deterministic engine derived it by a rule from text
 *   (subject extraction from the change, term match or cross-reference to a
 *   runbook step). A suspected finding stays suspected inside an inferred edge.
 * - `not-assessed`: a link the graph lists in `unassessed` because a source
 *   was not connected, not permitted or failed. Never treated as healthy and
 *   never as "no impact".
 */

export type ProvenanceClass = 'observed' | 'inferred' | 'not-assessed';

export interface EdgeProvenance {
  source: GraphSource | 'm3-analysis';
  /** Ids of the evidence references on the edge, in edge order. */
  evidenceIds: string[];
  confidence: Exclude<ProvenanceClass, 'not-assessed'>;
  /** `demo` when any evidence is synthetic; shown as synthetic, never as observed live. */
  origin: DataOrigin;
  /** For `inferred` edges: the fixed rule that derived the edge. */
  rule?: string;
}

/** Edge kinds a source states directly. Everything else comes from an engine rule. */
const OBSERVED_KINDS: ReadonlySet<GraphEdgeKind> = new Set<GraphEdgeKind>([
  'step-in-page',
  'page-has-contributor',
  'page-has-owner',
  'page-links-page',
  'page-has-creator',
  'change-links-pull-request',
  'change-links-deployment',
  'change-links-design',
  'person-in-team',
  'person-assigned-work',
  'change-impacts-service',
  'team-owns-service',
  'page-recovers-service',
]);

const RULES: Partial<Record<GraphEdgeKind, string>> = {
  'change-names-subject': 'M3 subject extraction from the change text.',
  'subject-replaced-by': 'M3 replacement named in the change text.',
  'step-depends-on-subject': 'M3 change-to-recovery finding (term match or cross-reference).',
  'finding-reaches-page': 'ScenarioForge finding: this runbook depends on what the change touches.',
};

/**
 * Provenance of one edge. An edge from the M3 engine is always `inferred`,
 * even when the finding is confirmed: confirmation is the finding's own
 * confidence (kept on the edge), not a source statement.
 */
export function edgeProvenance(edge: GraphEdge): EdgeProvenance {
  const observed = edge.source !== 'm3-analysis' && OBSERVED_KINDS.has(edge.kind);
  const origin: DataOrigin = edge.evidence.some((e) => e.origin === 'demo') ? 'demo' : 'live';
  return {
    source: edge.source,
    evidenceIds: edge.evidence.map((e) => e.id),
    confidence: observed ? 'observed' : 'inferred',
    origin,
    ...(observed ? {} : { rule: RULES[edge.kind] ?? 'Derived by a deterministic rule.' }),
  };
}

/** Same graph with `provenance` set on every edge. Does not mutate its input. */
export function withProvenance(graph: ReadinessGraph): ReadinessGraph {
  return {
    ...graph,
    edges: graph.edges.map((edge) => ({ ...edge, provenance: edgeProvenance(edge) })),
  };
}

/**
 * Direction in which a change propagates along each edge kind:
 * `forward` = from → to, `reverse` = to → from, `both`.
 *
 * - change → subject it names; subject → its replacement.
 * - subject → step that depends on it (edge is step → subject).
 * - step → its page; page ↔ the service it recovers. A page start does not
 *   fan out to its own steps: only steps reached via a dependency are affected.
 * - change → service it impacts; service → its owning team (edge is team → service).
 */
const PROPAGATION: Record<GraphEdgeKind, 'forward' | 'reverse' | 'both'> = {
  'change-names-subject': 'forward',
  'subject-replaced-by': 'forward',
  'step-depends-on-subject': 'reverse',
  'step-in-page': 'forward',
  'page-recovers-service': 'both',
  'change-impacts-service': 'forward',
  'team-owns-service': 'reverse',
  'finding-reaches-page': 'forward',
  'page-has-contributor': 'forward',
  'page-has-owner': 'forward',
  'page-links-page': 'forward',
  'page-has-creator': 'forward',
  'change-links-pull-request': 'forward',
  'change-links-deployment': 'forward',
  'change-links-design': 'forward',
  'person-in-team': 'forward',
  'person-assigned-work': 'forward',
};

export const MAX_IMPACT_DEPTH = 8;
export const MAX_IMPACT_NODES = 200;

/** Node kinds an impact query may start from. */
export const IMPACT_START_KINDS: readonly GraphNodeKind[] = [
  'change',
  'subject',
  'runbook-page',
  'runbook-step',
  'service',
];

export interface ImpactHop {
  edgeId: string;
  kind: GraphEdgeKind;
  /** Hop direction as walked: the node impact came from and went to. */
  from: string;
  to: string;
  basis: string;
  /** M3 / source confidence of the edge, unchanged. */
  edgeConfidence: GraphEdge['confidence'];
  provenance: EdgeProvenance;
}

export interface ImpactedNode {
  nodeId: string;
  kind: GraphNodeKind;
  label: string;
  depth: number;
  /** Explanation chain from the start node to this node; every hop cites evidence. */
  chain: ImpactHop[];
  /** `observed` only when every hop is observed. */
  confidence: Exclude<ProvenanceClass, 'not-assessed'>;
  /** True when any hop rests on a suspected finding. */
  suspected: boolean;
  origin: DataOrigin;
}

/** A recovery path: an affected runbook step or page, with its chain. */
export interface RecoveryPathImpact {
  stepId: string | null;
  pageId: string;
  chain: ImpactHop[];
  /** `start`: the changed node is this page itself (no hop, no evidence claim). */
  confidence: Exclude<ProvenanceClass, 'not-assessed'> | 'start';
  suspected: boolean;
  /** `demo` when any hop (or the start page) is synthetic. */
  origin: DataOrigin;
}

export interface ImpactUnknown extends UnassessedLink {
  confidence: 'not-assessed';
}

export type ImpactResult =
  | { status: 'unknown-node'; startId: string; detail: string }
  | {
      status: 'ok';
      changeKey: string;
      builtAt: string;
      startId: string;
      startKind: GraphNodeKind;
      affected: ImpactedNode[];
      recoveryPaths: RecoveryPathImpact[];
      /** Unassessed links on the start node or any affected node. */
      notAssessed: ImpactUnknown[];
      sources: SourceStatus[];
      /** True when a depth or node bound stopped the walk; the list may be incomplete. */
      truncated: boolean;
      bounds: { maxDepth: number; maxNodes: number };
    };

/* Resolver contract: `getChangeImpact` (src/graph/getChangeImpact.ts). */

export interface GetChangeImpactRequest {
  issueKey: string;
  /** Node to start from; defaults to the change itself. */
  nodeId?: string;
  maxDepth?: number;
}

export type GetChangeImpactResponse = Extract<ImpactResult, { status: 'ok' }>;

export interface ImpactOptions {
  maxDepth?: number;
  maxNodes?: number;
}

function clampBound(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(1, Math.min(fallback, Math.floor(value)));
}

function chainSummary(chain: ImpactHop[]) {
  return {
    confidence: chain.every((h) => h.provenance.confidence === 'observed')
      ? ('observed' as const)
      : ('inferred' as const),
    suspected: chain.some((h) => h.edgeConfidence === 'suspected'),
    origin: chain.some((h) => h.provenance.origin === 'demo')
      ? ('demo' as const)
      : ('live' as const),
  };
}

/**
 * Affected recovery paths for a change to `startId`.
 *
 * Breadth-first over the propagation rules above, in graph edge order, so the
 * chain to each node is the shortest one and ties break the same way every
 * time. Each node is visited once (cycle safe). The walk stops at `maxDepth`
 * hops or `maxNodes` affected nodes and then says `truncated`.
 */
export function computeImpact(
  graph: GraphCore,
  startId: string,
  options: ImpactOptions = {},
): ImpactResult {
  const byId = new Map<string, GraphNode>(graph.nodes.map((n) => [n.id, n]));
  const start = byId.get(startId);
  if (!start) {
    return { status: 'unknown-node', startId, detail: 'The node is not on this readiness graph.' };
  }
  if (!IMPACT_START_KINDS.includes(start.kind)) {
    return {
      status: 'unknown-node',
      startId,
      detail: `Impact queries start from a change, dependency, runbook or service, not a ${start.kind}.`,
    };
  }
  const maxDepth = clampBound(options.maxDepth, MAX_IMPACT_DEPTH);
  const maxNodes = clampBound(options.maxNodes, MAX_IMPACT_NODES);

  const outgoing = new Map<string, Array<{ edge: GraphEdge; to: string }>>();
  const push = (from: string, edge: GraphEdge, to: string) => {
    const list = outgoing.get(from) ?? [];
    list.push({ edge, to });
    outgoing.set(from, list);
  };
  for (const edge of graph.edges) {
    const dir = PROPAGATION[edge.kind];
    if (dir === 'forward' || dir === 'both') push(edge.from, edge, edge.to);
    if (dir === 'reverse' || dir === 'both') push(edge.to, edge, edge.from);
  }

  const chains = new Map<string, ImpactHop[]>([[startId, []]]);
  const affected: ImpactedNode[] = [];
  let frontier = [startId];
  let truncated = false;
  for (let depth = 1; frontier.length > 0; depth += 1) {
    const next: string[] = [];
    for (const nodeId of frontier) {
      for (const { edge, to } of outgoing.get(nodeId) ?? []) {
        if (chains.has(to)) continue;
        const target = byId.get(to);
        if (!target) continue;
        if (depth > maxDepth || affected.length >= maxNodes) {
          truncated = true;
          continue;
        }
        const chain: ImpactHop[] = [
          ...chains.get(nodeId)!,
          {
            edgeId: edge.id,
            kind: edge.kind,
            from: nodeId,
            to,
            basis: edge.basis,
            edgeConfidence: edge.confidence,
            provenance: edgeProvenance(edge),
          },
        ];
        chains.set(to, chain);
        affected.push({
          nodeId: to,
          kind: target.kind,
          label: target.label,
          depth,
          chain,
          ...chainSummary(chain),
        });
        next.push(to);
      }
    }
    frontier = next;
  }

  const recoveryPaths: RecoveryPathImpact[] = [];
  const pagesWithStep = new Set<string>();
  const pageOf = (stepId: string) =>
    graph.edges.find((e) => e.kind === 'step-in-page' && e.from === stepId)?.to;
  for (const node of affected) {
    if (node.kind !== 'runbook-step') continue;
    const pageId = pageOf(node.nodeId);
    if (!pageId) continue;
    pagesWithStep.add(pageId);
    recoveryPaths.push({ stepId: node.nodeId, pageId, chain: node.chain, ...pick(node) });
  }
  const startIsStep = start.kind === 'runbook-step';
  for (const node of affected) {
    if (node.kind !== 'runbook-page' || pagesWithStep.has(node.nodeId)) continue;
    if (startIsStep && pageOf(startId) === node.nodeId) {
      recoveryPaths.push({
        stepId: startId,
        pageId: node.nodeId,
        chain: node.chain,
        ...pick(node),
      });
      continue;
    }
    recoveryPaths.push({ stepId: null, pageId: node.nodeId, chain: node.chain, ...pick(node) });
  }

  if (start.kind === 'runbook-page' && !pagesWithStep.has(startId)) {
    recoveryPaths.unshift({
      stepId: null,
      pageId: startId,
      chain: [],
      confidence: 'start',
      suspected: false,
      origin: start.origin,
    });
  }

  const reached = new Set([startId, ...affected.map((n) => n.nodeId)]);
  const notAssessed: ImpactUnknown[] = graph.unassessed
    .filter((u) => reached.has(u.from))
    .map((u) => ({ ...u, confidence: 'not-assessed' as const }));

  return {
    status: 'ok',
    changeKey: graph.changeKey,
    builtAt: graph.builtAt,
    startId,
    startKind: start.kind,
    affected,
    recoveryPaths,
    notAssessed,
    sources: graph.sources.map((s) => ({ ...s })),
    truncated,
    bounds: { maxDepth, maxNodes },
  };
}

function pick(node: ImpactedNode) {
  return { confidence: node.confidence, suspected: node.suspected, origin: node.origin };
}
