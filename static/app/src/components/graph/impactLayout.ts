import type { DataOrigin, EvidenceReference } from '@shared/domain/types';
import type {
  GetChangeImpactResponse,
  ImpactHop,
  ImpactUnknown,
  ProvenanceClass,
} from '@shared/graph/impact';
import type { GraphCore, GraphNodeKind } from '@shared/graph/types';

/**
 * Layout for the visual Impact Graph. Pure and deterministic: the same graph
 * and impact give the same picture every time.
 *
 * It draws only what `computeImpact` returned: the start node, every affected
 * node, and the hop that reached it (the shortest chain, so the drawing is a
 * tree and each node appears once, which also makes cycles impossible to draw
 * twice). Links the graph could not check are drawn as dashed "Not assessed"
 * placeholders hanging off the node they belong to; they are never a node the
 * sources returned. Nothing is added: no service, owner or relation that the
 * graph does not hold.
 *
 * Columns are hop depth (0 = the change). Within a column, nodes keep their
 * parent's order (so tree edges never cross), then the engine's own order.
 */

export const NODE_WIDTH = 188;
export const NODE_HEIGHT = 60;
export const COLUMN_GAP = 104;
export const ROW_GAP = 18;
const PAD = 24;

/** What the node means for recovery; independent of provenance. */
export type NodeRisk = 'source' | 'dependency' | 'at-risk' | 'possible' | 'context';

export interface LayoutNode {
  id: string;
  kind: GraphNodeKind | 'not-assessed';
  label: string;
  depth: number;
  x: number;
  y: number;
  risk: NodeRisk;
  origin: DataOrigin;
  /** Which source put the node on the graph (attribution in the details panel). */
  source?: string;
  /** Site-relative link from the graph, when the source has one. */
  path?: string;
  /** Present on a placeholder: what could not be checked and why. */
  unknown?: ImpactUnknown;
  parentId: string | null;
}

export interface LayoutEdge {
  id: string;
  from: string;
  to: string;
  provenance: ProvenanceClass;
  origin: DataOrigin;
  suspected: boolean;
  /** The hop as the engine walked it; absent for a not-assessed placeholder. */
  hop?: ImpactHop;
  evidence: EvidenceReference[];
}

export interface ImpactLayout {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  width: number;
  height: number;
  /** Columns, left to right, each a list of node ids top to bottom (keyboard navigation). */
  columns: string[][];
}

const UNKNOWN_LABEL: Record<ImpactUnknown['expected'], string> = {
  service: 'Service',
  team: 'Owning team',
  contributor: 'Contributors',
  owner: 'Page owners',
  'linked-page': 'Linked pages',
  creator: 'Page creator',
  'pull-request': 'Pull requests',
  deployment: 'Deployments',
  design: 'Designs',
  'work-item': 'Assigned work',
};

const RECOVERY_KINDS: ReadonlySet<string> = new Set(['runbook-step', 'runbook-page', 'service']);

function riskOf(kind: LayoutNode['kind'], depth: number, suspected: boolean): NodeRisk {
  if (depth === 0) return 'source';
  if (kind === 'subject') return 'dependency';
  if (RECOVERY_KINDS.has(kind)) return suspected ? 'possible' : 'at-risk';
  return 'context';
}

export interface LayoutOptions {
  /**
   * `false` for a view that makes no recovery-risk claim (Teamwork Graph):
   * every node but the change is plain context.
   */
  risk?: boolean;
}

export function layoutImpact(
  graph: GraphCore,
  impact: GetChangeImpactResponse,
  options: LayoutOptions = {},
): ImpactLayout {
  const withRisk = options.risk !== false;
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const edgeById = new Map(graph.edges.map((e) => [e.id, e]));
  const start = byId.get(impact.startId);

  type Draft = Omit<LayoutNode, 'x' | 'y'>;
  const drafts: Draft[] = [];
  const edges: LayoutEdge[] = [];
  if (start) {
    drafts.push({
      id: start.id,
      kind: start.kind,
      label: start.label,
      depth: 0,
      risk: 'source',
      origin: start.origin,
      source: start.source,
      ...(start.path ? { path: start.path } : {}),
      parentId: null,
    });
  }
  for (const node of impact.affected) {
    const source = byId.get(node.nodeId);
    const hop = node.chain[node.chain.length - 1];
    if (!source || !hop) continue;
    drafts.push({
      id: node.nodeId,
      kind: node.kind,
      label: node.label,
      depth: node.depth,
      risk: withRisk ? riskOf(node.kind, node.depth, node.suspected) : 'context',
      origin: node.origin,
      source: source.source,
      ...(source.path ? { path: source.path } : {}),
      parentId: hop.from,
    });
    edges.push({
      id: hop.edgeId,
      from: hop.from,
      to: hop.to,
      provenance: hop.provenance.confidence,
      origin: hop.provenance.origin,
      suspected: hop.edgeConfidence === 'suspected',
      hop,
      evidence: edgeById.get(hop.edgeId)?.evidence ?? [],
    });
  }
  const drawn = new Map(drafts.map((d) => [d.id, d]));
  const startDraft = drafts[0];
  impact.notAssessed.forEach((unknown, i) => {
    // A link whose node is not drawn hangs off the change, so the drawing and
    // the text list always show the same unknowns.
    const parent = drawn.get(unknown.from) ?? startDraft;
    if (!parent) return;
    const parentDepth = parent.depth;
    const id = `not-assessed:${i}:${unknown.from}:${unknown.expected}`;
    drafts.push({
      id,
      kind: 'not-assessed',
      label: UNKNOWN_LABEL[unknown.expected],
      depth: parentDepth + 1,
      risk: 'context',
      origin: parent.origin,
      unknown,
      parentId: parent.id,
    });
    edges.push({
      id: `${id}:edge`,
      from: parent.id,
      to: id,
      provenance: 'not-assessed',
      origin: parent.origin,
      suspected: false,
      evidence: [],
    });
  });

  // Columns by depth; within a column keep the parent's row order, then engine order.
  const maxDepth = drafts.reduce((m, d) => Math.max(m, d.depth), 0);
  const columns: string[][] = [];
  const rowOf = new Map<string, number>();
  for (let depth = 0; depth <= maxDepth; depth += 1) {
    const inColumn = drafts
      .map((d, order) => ({ d, order }))
      .filter(({ d }) => d.depth === depth)
      .sort(
        (a, b) =>
          (rowOf.get(a.d.parentId ?? '') ?? 0) - (rowOf.get(b.d.parentId ?? '') ?? 0) ||
          a.order - b.order,
      );
    inColumn.forEach(({ d }, row) => rowOf.set(d.id, row));
    columns.push(inColumn.map(({ d }) => d.id));
  }
  const tallest = columns.reduce((m, c) => Math.max(m, c.length), 1);
  const columnHeight = (n: number) => n * NODE_HEIGHT + Math.max(0, n - 1) * ROW_GAP;
  const height = PAD * 2 + columnHeight(tallest);
  const nodes: LayoutNode[] = drafts.map((d) => {
    const column = columns[d.depth]!;
    const row = rowOf.get(d.id) ?? 0;
    // Each column is centred vertically, so short columns sit beside the middle of tall ones.
    const top = PAD + (columnHeight(tallest) - columnHeight(column.length)) / 2;
    return {
      ...d,
      x: PAD + d.depth * (NODE_WIDTH + COLUMN_GAP),
      y: top + row * (NODE_HEIGHT + ROW_GAP),
    };
  });
  const width = PAD * 2 + (maxDepth + 1) * NODE_WIDTH + maxDepth * COLUMN_GAP;
  return { nodes, edges, width, height, columns };
}

/** Next node for an arrow key: Left = parent, Right = first child, Up/Down = same column. */
export function neighbour(
  layout: ImpactLayout,
  id: string,
  key: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown',
): string {
  const node = layout.nodes.find((n) => n.id === id);
  if (!node) return id;
  if (key === 'ArrowLeft') return node.parentId ?? id;
  if (key === 'ArrowRight') {
    const children = layout.columns[node.depth + 1]?.filter(
      (c) => layout.nodes.find((n) => n.id === c)?.parentId === id,
    );
    return children?.[0] ?? id;
  }
  const column = layout.columns[node.depth] ?? [];
  const i = column.indexOf(id);
  const j = key === 'ArrowUp' ? i - 1 : i + 1;
  return column[j] ?? id;
}

/** Two short lines for a node label; the full label is in the title and the details panel. */
export function labelLines(label: string, perLine = 24): [string, string?] {
  const words = label.split(/\s+/).filter(Boolean);
  let first = '';
  let i = 0;
  for (; i < words.length; i += 1) {
    const next = first ? `${first} ${words[i]}` : words[i]!;
    if (next.length > perLine) break;
    first = next;
  }
  if (!first) {
    // One very long word: hard cut.
    first = label.slice(0, perLine - 1) + '…';
    return [first];
  }
  const rest = words.slice(i).join(' ');
  if (!rest) return [first];
  return [first, rest.length > perLine ? `${rest.slice(0, perLine - 1)}…` : rest];
}
