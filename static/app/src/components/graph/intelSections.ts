import type { IntelFinding, IntelSection } from '@shared/graph/twgIntel';
import type { GraphCore, GraphEdgeKind, GraphNodeKind, UnassessedLink } from '@shared/graph/types';

/**
 * Section filters for the Teamwork Graph view. Pure and deterministic: a
 * filtered graph is always a subset of the input (never a new node or edge).
 * The change and the runbook pages stay in every section so each view keeps
 * its anchor.
 */

export type IntelFilter = 'all' | IntelSection;

export const SECTIONS: readonly IntelSection[] = ['documentation', 'engineering', 'people'];

const CORE_KINDS: ReadonlySet<GraphNodeKind> = new Set(['change', 'runbook-page']);

const NODE_SECTION: Partial<Record<GraphNodeKind, IntelSection>> = {
  document: 'documentation',
  'pull-request': 'engineering',
  deployment: 'engineering',
  design: 'engineering',
  service: 'engineering',
  person: 'people',
  team: 'people',
  'work-item': 'people',
};

const EDGE_SECTION: Partial<Record<GraphEdgeKind, IntelSection>> = {
  'page-links-page': 'documentation',
  'change-links-pull-request': 'engineering',
  'change-links-deployment': 'engineering',
  'change-links-design': 'engineering',
  'change-impacts-service': 'engineering',
  'page-has-contributor': 'people',
  'page-has-owner': 'people',
  'page-has-creator': 'people',
  'person-in-team': 'people',
  'person-assigned-work': 'people',
  'team-owns-service': 'people',
};

/** The bridge from the change to its runbook pages is kept in every section. */
const BRIDGE: GraphEdgeKind = 'finding-reaches-page';

const GAP_SECTION: Record<UnassessedLink['expected'], IntelSection> = {
  'linked-page': 'documentation',
  service: 'engineering',
  team: 'people',
  contributor: 'people',
  owner: 'people',
  creator: 'people',
  'work-item': 'people',
  'pull-request': 'engineering',
  deployment: 'engineering',
  design: 'engineering',
};

export function sectionOfNode(kind: GraphNodeKind): IntelSection | undefined {
  return NODE_SECTION[kind];
}

/** Nodes per section (the change and runbook pages are not counted). */
export function sectionCounts(graph: GraphCore): Record<IntelSection, number> {
  const counts: Record<IntelSection, number> = { documentation: 0, engineering: 0, people: 0 };
  for (const n of graph.nodes) {
    const s = NODE_SECTION[n.kind];
    if (s) counts[s] += 1;
  }
  return counts;
}

export function filterGraph(graph: GraphCore, section: IntelFilter): GraphCore {
  if (section === 'all') return graph;
  const present = new Set(graph.nodes.map((n) => n.id));
  const edges = graph.edges.filter(
    (e) =>
      (e.kind === BRIDGE || EDGE_SECTION[e.kind] === section) &&
      present.has(e.from) &&
      present.has(e.to),
  );
  const keep = new Set<string>();
  for (const n of graph.nodes) {
    if (CORE_KINDS.has(n.kind) || NODE_SECTION[n.kind] === section) keep.add(n.id);
  }
  // An endpoint of a kept edge stays (e.g. the component a team owns).
  for (const e of edges) {
    keep.add(e.from);
    keep.add(e.to);
  }
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => keep.has(n.id)),
    edges,
    unassessed: graph.unassessed.filter(
      (u) => keep.has(u.from) && GAP_SECTION[u.expected] === section,
    ),
  };
}

/** Findings are optional on the view; read them defensively. */
function isFinding(x: unknown): x is IntelFinding {
  if (!x || typeof x !== 'object') return false;
  const f = x as Record<string, unknown>;
  return (
    typeof f.kind === 'string' &&
    typeof f.text === 'string' &&
    typeof f.observed === 'boolean' &&
    Array.isArray(f.basedOn) &&
    f.basedOn.length > 0 &&
    f.basedOn.every((b) => typeof b === 'string')
  );
}

export function findingsOf(view: unknown): IntelFinding[] {
  const raw = (view as { findings?: unknown } | null)?.findings;
  return Array.isArray(raw) ? raw.filter(isFinding) : [];
}
