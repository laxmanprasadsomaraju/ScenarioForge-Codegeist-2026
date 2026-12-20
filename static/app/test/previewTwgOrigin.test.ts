import { describe, expect, it } from 'vitest';
import type { ReadinessGraph } from '@shared/graph/types';
import { previewCall } from '../src/dev/previewFixtures';

/**
 * The dev preview invents a service and an owning team "from Teamwork Graph".
 * That is a fixture: it must be labelled synthetic (origin `demo`), never
 * `live`, on the nodes and on the evidence of the edges that reach them.
 */
describe('dev preview Teamwork Graph sample', () => {
  it('labels its Teamwork Graph nodes and evidence as synthetic', async () => {
    const result = await previewCall('getReadinessGraph', 'fixtures', { issueKey: 'PREVIEW-14' });
    expect(result.ok).toBe(true);
    const graph = (result as { ok: true; data: ReadinessGraph }).data;
    const nodes = graph.nodes.filter((n) => n.source === 'teamwork-graph');
    expect(nodes.length).toBeGreaterThan(0);
    for (const n of nodes) expect(n.origin, n.id).toBe('demo');
    const edges = graph.edges.filter((e) => e.source === 'teamwork-graph');
    expect(edges.length).toBeGreaterThan(0);
    for (const e of edges) for (const ev of e.evidence) expect(ev.origin, e.id).toBe('demo');
  });
});
