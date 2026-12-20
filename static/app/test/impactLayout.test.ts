import { describe, expect, it } from 'vitest';
import { changeNodeId } from '@shared/graph/build';
import { computeImpact, type GetChangeImpactResponse } from '@shared/graph/impact';
import type { ReadinessGraph } from '@shared/graph/types';
import {
  labelLines,
  layoutImpact,
  neighbour,
  NODE_HEIGHT,
  NODE_WIDTH,
  type ImpactLayout,
} from '../src/components/graph/impactLayout';
import { loneChangeGraph, mc62Graph } from './fixtures/impactGraph';

const impactOf = (graph: ReadinessGraph, maxDepth?: number): GetChangeImpactResponse => {
  const r = computeImpact(graph, changeNodeId(graph.changeKey), maxDepth ? { maxDepth } : {});
  if (r.status !== 'ok') throw new Error(r.detail);
  return r;
};
const layoutOf = (graph: ReadinessGraph, maxDepth?: number) =>
  layoutImpact(graph, impactOf(graph, maxDepth));
const node = (l: ImpactLayout, id: string) => l.nodes.find((n) => n.id === id)!;

describe('layoutImpact: what is drawn', () => {
  it('draws the change and every affected node once, nothing else from the sources', () => {
    const graph = mc62Graph();
    const l = layoutOf(graph);
    const real = l.nodes.filter((n) => n.kind !== 'not-assessed').map((n) => n.id);
    const impact = impactOf(graph);
    expect(real.sort()).toEqual(['change:MC-62', ...impact.affected.map((a) => a.nodeId)].sort());
    expect(new Set(real).size).toBe(real.length);
    // Every drawn node exists on the source graph: nothing invented.
    for (const id of real) expect(graph.nodes.some((n) => n.id === id)).toBe(true);
  });

  it('draws one edge per reached node, the hop that reached it (a tree, so a cycle is drawn once)', () => {
    const l = layoutOf(mc62Graph());
    const realEdges = l.edges.filter((e) => e.provenance !== 'not-assessed');
    const reached = l.nodes.filter((n) => n.depth > 0 && n.kind !== 'not-assessed');
    expect(realEdges).toHaveLength(reached.length);
    expect(new Set(realEdges.map((e) => e.to)).size).toBe(realEdges.length);
    // page ↔ service is walked both ways by the engine; it still appears once.
    expect(realEdges.filter((e) => e.id === 'e5')).toHaveLength(1);
  });

  it('keeps provenance: M3 hops are Inferred, source-stated hops are Observed', () => {
    const l = layoutOf(mc62Graph());
    const by = (id: string) => l.edges.find((e) => e.id === id)!;
    expect(by('e1').provenance).toBe('inferred');
    expect(by('e3').provenance).toBe('inferred');
    expect(by('e4').provenance).toBe('observed');
    expect(by('e5').provenance).toBe('observed');
    expect(by('e3').evidence.map((e) => e.id)).toEqual(['ev-step']);
  });

  it('draws unchecked links as Not assessed placeholders, never as source nodes', () => {
    const l = layoutOf(mc62Graph());
    const ghost = l.nodes.find((n) => n.kind === 'not-assessed')!;
    expect(ghost.label).toBe('Owning team');
    expect(ghost.parentId).toBe('service:signin');
    expect(ghost.depth).toBe(node(l, 'service:signin').depth + 1);
    expect(ghost.unknown?.reason).toBe('No team source is connected yet.');
    expect(l.edges.find((e) => e.to === ghost.id)?.provenance).toBe('not-assessed');
  });

  it('colours risk separately from provenance: a confirmed path is at risk, a suspected one is possible', () => {
    const confirmed = layoutOf(mc62Graph());
    expect(node(confirmed, 'step:98305:3').risk).toBe('at-risk');
    expect(node(confirmed, 'change:MC-62').risk).toBe('source');
    expect(node(confirmed, 'subject:legacyauth').risk).toBe('dependency');
    const suspected = layoutOf(mc62Graph({ suspected: true }));
    expect(node(suspected, 'step:98305:3').risk).toBe('possible');
    expect(suspected.edges.find((e) => e.id === 'e3')?.suspected).toBe(true);
    // Provenance of that hop is unchanged by the suspicion.
    expect(suspected.edges.find((e) => e.id === 'e3')?.provenance).toBe('inferred');
  });

  it('marks synthetic data as demo on nodes and edges', () => {
    const l = layoutOf(mc62Graph({ demo: true }));
    expect(l.nodes.filter((n) => n.kind !== 'not-assessed').every((n) => n.origin === 'demo')).toBe(
      true,
    );
    expect(l.edges.filter((e) => e.hop).every((e) => e.origin === 'demo')).toBe(true);
  });

  it('respects the walk bound: a shallower walk draws fewer columns', () => {
    const full = layoutOf(mc62Graph());
    const short = layoutOf(mc62Graph(), 1);
    expect(short.columns.length).toBeLessThan(full.columns.length);
  });

  it('draws only the change when nothing is reached', () => {
    const l = layoutOf(loneChangeGraph());
    expect(l.nodes.map((n) => n.id)).toEqual(['change:MC-62']);
    expect(l.edges).toEqual([]);
  });
});

describe('layoutImpact: unknowns always drawn', () => {
  it('a Not assessed link on the change itself hangs off the change', () => {
    const g = mc62Graph();
    const graph = {
      ...g,
      unassessed: [
        {
          from: 'change:MC-62',
          expected: 'service' as const,
          source: 'jsm' as const,
          reason: 'JSM not connected.',
        },
      ],
    };
    const l = layoutOf(graph);
    const ghost = l.nodes.find((n) => n.kind === 'not-assessed')!;
    expect(ghost.parentId).toBe('change:MC-62');
    expect(ghost.depth).toBe(1);
  });

  it('a placeholder takes its parent origin, so demo unknowns are labelled synthetic', () => {
    const l = layoutOf(mc62Graph({ demo: true }));
    const ghost = l.nodes.find((n) => n.kind === 'not-assessed')!;
    expect(ghost.origin).toBe('demo');
    expect(l.edges.find((e) => e.to === ghost.id)!.origin).toBe('demo');
  });

  it('draws as many placeholders as the impact lists unknowns (drawing and text agree)', () => {
    const graph = mc62Graph();
    const impact = impactOf(graph);
    const l = layoutImpact(graph, impact);
    expect(l.nodes.filter((n) => n.kind === 'not-assessed')).toHaveLength(
      impact.notAssessed.length,
    );
  });

  it('an unknown whose node is not drawn still appears, attached to the change', () => {
    const graph = mc62Graph();
    const impact = impactOf(graph);
    const orphan = {
      ...impact,
      notAssessed: [{ ...impact.notAssessed[0]!, from: 'service:gone' }],
    };
    const l = layoutImpact(graph, orphan);
    const ghost = l.nodes.find((n) => n.kind === 'not-assessed')!;
    expect(ghost.parentId).toBe('change:MC-62');
  });
});

describe('layoutImpact: geometry', () => {
  it('is deterministic', () => {
    expect(layoutOf(mc62Graph())).toEqual(layoutOf(mc62Graph()));
  });

  it('puts each node in the column of its hop depth, left to right', () => {
    const l = layoutOf(mc62Graph());
    for (const n of l.nodes) expect(l.columns[n.depth]).toContain(n.id);
    for (const e of l.edges) expect(node(l, e.to).x).toBeGreaterThan(node(l, e.from).x);
  });

  it('never overlaps two nodes and keeps them inside the drawing', () => {
    const l = layoutOf(mc62Graph());
    for (const a of l.nodes) {
      expect(a.x).toBeGreaterThanOrEqual(0);
      expect(a.y).toBeGreaterThanOrEqual(0);
      expect(a.x + NODE_WIDTH).toBeLessThanOrEqual(l.width);
      expect(a.y + NODE_HEIGHT).toBeLessThanOrEqual(l.height);
      for (const b of l.nodes) {
        if (a === b) continue;
        const apart =
          a.x + NODE_WIDTH <= b.x ||
          b.x + NODE_WIDTH <= a.x ||
          a.y + NODE_HEIGHT <= b.y ||
          b.y + NODE_HEIGHT <= a.y;
        expect(apart).toBe(true);
      }
    }
  });

  it('keeps siblings in parent order so tree edges do not cross', () => {
    const l = layoutOf(mc62Graph());
    for (const column of l.columns) {
      const parents = column.map((id) => node(l, id).parentId);
      const parentRows = parents.map((p) => (p ? node(l, p).y : 0));
      expect([...parentRows].sort((a, b) => a - b)).toEqual(parentRows);
    }
  });
});

describe('keyboard navigation', () => {
  const l = layoutOf(mc62Graph());
  it('Left goes to the parent, Right to the first child', () => {
    expect(neighbour(l, 'subject:legacyauth', 'ArrowLeft')).toBe('change:MC-62');
    expect(neighbour(l, 'change:MC-62', 'ArrowRight')).toBe('subject:legacyauth');
    expect(neighbour(l, 'change:MC-62', 'ArrowLeft')).toBe('change:MC-62');
  });
  it('Up and Down stay in the column and stop at its ends', () => {
    const column = l.columns.find((c) => c.length > 1)!;
    expect(neighbour(l, column[0]!, 'ArrowDown')).toBe(column[1]);
    expect(neighbour(l, column[1]!, 'ArrowUp')).toBe(column[0]);
    expect(neighbour(l, column[0]!, 'ArrowUp')).toBe(column[0]);
  });
  it('an unknown id stays put', () => {
    expect(neighbour(l, 'nope', 'ArrowRight')).toBe('nope');
  });
});

describe('labelLines', () => {
  it('keeps short labels on one line', () => {
    expect(labelLines('LegacyAuth')).toEqual(['LegacyAuth']);
  });
  it('wraps to two lines and ends a long second line with an ellipsis', () => {
    const [a, b] = labelLines(
      'Step 3: run authctl failover --target legacyauth and then wait a long time',
    );
    expect(a.length).toBeLessThanOrEqual(24);
    expect(b!.length).toBeLessThanOrEqual(24);
    expect(b!.endsWith('…')).toBe(true);
  });
  it('cuts one very long word', () => {
    const [a, b] = labelLines('x'.repeat(60));
    expect(a.length).toBe(24);
    expect(b).toBeUndefined();
  });
});
