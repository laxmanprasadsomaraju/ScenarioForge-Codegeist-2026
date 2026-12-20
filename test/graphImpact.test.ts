import { describe, expect, it, vi } from 'vitest';
import { analyzeChange } from '../shared/analysis';
import {
  MAX_IMPACT_DEPTH,
  buildGraphFromAnalysis,
  computeImpact,
  edgeProvenance,
  jsmGraphExtras,
  validateGraph,
  withProvenance,
} from '../shared/graph';
import type { GraphEdge, GraphExtras, ReadinessGraph } from '../shared/graph';
import type { TwgEnrichment } from '../shared/graph/twg';
import { mergeGraphExtras, twgGraphExtras } from '../shared/graph/twg';
import { parseGetChangeImpactRequest } from '../src/graph/getChangeImpact';
import { resolveTwgEnrichment } from '../src/twg/gateway';
import { CASES, RB_AUTH, RB_AUTH_LINKED, RB_DB } from './fixtures/analysis/cases';

/** All inputs are the SYNTHETIC labelled fixtures in test/fixtures/analysis. */
const AT = '2026-11-10T12:00:00.000Z';
const caseA = CASES.find((c) => c.id === 'live-issue-a')!;
const caseB = CASES.find((c) => c.id === 'live-issue-a-page-mentions-key')!;

function suspectedGraph(extras: GraphExtras = {}): ReadinessGraph {
  return buildGraphFromAnalysis(analyzeChange(caseA.change, [RB_AUTH, RB_DB], AT), AT, extras);
}

const COMPONENT = 'ari:cloud:compass:00000000-0000-0000-0000-000000000000:component/demo/auth';
const TEAM = 'ari:cloud:identity::team/demo-team';

function twgFixture(issueKey: string): TwgEnrichment {
  const call = (query: string, input: string, ari: string) => ({
    status: 'ok' as const,
    query,
    input,
    origin: 'demo' as const,
    retrievedAt: AT,
    rows: [{ ari }],
    truncated: false,
  });
  return {
    kind: 'read',
    origin: 'demo',
    issueKey,
    issueAri: 'ari:cloud:jira:demo:issue/1',
    impacts: call('impacts', 'ari:cloud:jira:demo:issue/1', COMPONENT),
    owners: [{ serviceAri: COMPONENT, call: call('owners', COMPONENT, TEAM) }],
  };
}

describe('edgeProvenance', () => {
  it('classifies M3 edges as inferred with a rule, and source edges as observed', () => {
    const graph = suspectedGraph();
    const byKind = Object.fromEntries(graph.edges.map((e) => [e.kind, edgeProvenance(e)]));
    expect(byKind['change-names-subject']).toMatchObject({
      confidence: 'inferred',
      source: 'm3-analysis',
    });
    expect(byKind['step-depends-on-subject']!.rule).toContain('M3');
    expect(byKind['step-in-page']).toMatchObject({ confidence: 'observed', source: 'confluence' });
    expect(byKind['step-in-page']!.rule).toBeUndefined();
    for (const edge of graph.edges) {
      expect(edgeProvenance(edge).evidenceIds).toEqual(edge.evidence.map((e) => e.id));
      expect(edgeProvenance(edge).evidenceIds.length).toBeGreaterThan(0);
    }
  });

  it('keeps a confirmed finding inferred (confirmation is not a source statement)', () => {
    const graph = buildGraphFromAnalysis(analyzeChange(caseB.change, caseB.runbooks, AT), AT);
    const depends = graph.edges.find((e) => e.kind === 'step-depends-on-subject')!;
    expect(depends.confidence).toBe('confirmed');
    expect(edgeProvenance(depends).confidence).toBe('inferred');
  });

  it('marks synthetic evidence as demo origin', () => {
    // Builder origin `demo` (preview / fixture builds) flows to every evidence item.
    const graph = suspectedGraph({ origin: 'demo' });
    expect(graph.edges.every((e) => edgeProvenance(e).origin === 'demo')).toBe(true);
  });

  it('withProvenance adds the field without mutating or invalidating the graph', () => {
    const graph = suspectedGraph();
    const before = JSON.stringify(graph);
    const annotated = withProvenance(graph);
    expect(JSON.stringify(graph)).toBe(before);
    expect(annotated.edges.every((e) => e.provenance !== undefined)).toBe(true);
    expect(validateGraph(annotated)).toEqual([]);
  });
});

describe('computeImpact', () => {
  it('from the change: reaches the dependent step and page with an evidence chain', () => {
    const graph = suspectedGraph();
    const result = computeImpact(graph, 'change:DEMO-101');
    if (result.status !== 'ok') throw new Error(result.detail);
    expect(result.affected.map((n) => n.nodeId)).toEqual([
      'subject:legacyauth',
      'subject:nimbusid',
      'step:98305:3',
      'page:98305',
    ]);
    expect(result.recoveryPaths).toHaveLength(1);
    const [path] = result.recoveryPaths;
    expect(path).toMatchObject({
      stepId: 'step:98305:3',
      pageId: 'page:98305',
      confidence: 'inferred',
      suspected: true,
      origin: 'demo',
    });
    expect(path!.chain.map((h) => h.kind)).toEqual([
      'change-names-subject',
      'step-depends-on-subject',
    ]);
    expect(path!.chain.every((h) => h.provenance.evidenceIds.length > 0)).toBe(true);
    // RB-DB-02 does not depend on LegacyAuth and is not affected.
    expect(result.affected.some((n) => n.nodeId === 'page:98306')).toBe(false);
  });

  it('does not change findings, edges or the analysis', () => {
    const graph = suspectedGraph();
    const before = JSON.stringify(graph);
    computeImpact(graph, 'change:DEMO-101');
    expect(JSON.stringify(graph)).toBe(before);
  });

  it('is deterministic', () => {
    const graph = suspectedGraph();
    expect(computeImpact(graph, 'change:DEMO-101')).toEqual(
      computeImpact(graph, 'change:DEMO-101'),
    );
  });

  it('from a dependency (subject) reaches the runbook step', () => {
    const result = computeImpact(suspectedGraph(), 'subject:legacyauth');
    expect(result.status === 'ok' && result.recoveryPaths.map((p) => p.stepId)).toEqual([
      'step:98305:3',
    ]);
  });

  it('from a runbook step and a page', () => {
    const graph = suspectedGraph();
    const fromStep = computeImpact(graph, 'step:98305:3');
    expect(fromStep.status === 'ok' && fromStep.recoveryPaths).toEqual([
      expect.objectContaining({ stepId: 'step:98305:3', pageId: 'page:98305' }),
    ]);
    const fromPage = computeImpact(graph, 'page:98305');
    expect(fromPage.status === 'ok' && fromPage.recoveryPaths).toEqual([
      expect.objectContaining({
        stepId: null,
        pageId: 'page:98305',
        chain: [],
        confidence: 'start',
      }),
    ]);
  });

  it('lists not-assessed links (TWG and JSM not connected) on reached nodes', () => {
    const result = computeImpact(suspectedGraph(), 'change:DEMO-101');
    if (result.status !== 'ok') throw new Error();
    expect(result.notAssessed.length).toBeGreaterThan(0);
    expect(result.notAssessed.every((u) => u.confidence === 'not-assessed')).toBe(true);
    expect(result.notAssessed.map((u) => [u.from, u.source])).toContainEqual([
      'page:98305',
      'teamwork-graph',
    ]);
    expect(result.sources.find((s) => s.source === 'teamwork-graph')?.status).toBe('not-queried');
    expect(result.affected.some((n) => n.kind === 'service' || n.kind === 'team')).toBe(false);
  });

  it('with a synthetic TWG fixture: service observed, owning team reached, labelled demo', () => {
    const analysis = analyzeChange(caseA.change, [RB_AUTH], AT);
    const extras = mergeGraphExtras(
      jsmGraphExtras(analysis, { kind: 'no-field' }),
      twgGraphExtras(analysis, twgFixture('DEMO-101')),
    );
    const graph = buildGraphFromAnalysis(analysis, AT, extras);
    expect(validateGraph(graph)).toEqual([]);
    const result = computeImpact(graph, 'change:DEMO-101');
    if (result.status !== 'ok') throw new Error();
    const service = result.affected.find((n) => n.kind === 'service')!;
    expect(service).toMatchObject({ confidence: 'observed', origin: 'demo', depth: 1 });
    const team = result.affected.find((n) => n.kind === 'team')!;
    expect(team.chain.map((h) => h.kind)).toEqual(['change-impacts-service', 'team-owns-service']);
    expect(team.chain.every((h) => h.provenance.source === 'teamwork-graph')).toBe(true);
    // From the service, the owning team (recovery responsibility) is affected.
    const fromService = computeImpact(graph, `service:${COMPONENT}`);
    expect(fromService.status === 'ok' && fromService.affected.map((n) => n.kind)).toEqual([
      'team',
    ]);
  });

  it('is cycle safe and visits each node once', () => {
    const graph = suspectedGraph();
    const base = graph.edges[0]!;
    const loop: GraphEdge = {
      ...base,
      id: 'edge:test-loop',
      kind: 'subject-replaced-by',
      from: 'subject:legacyauth',
      to: 'subject:legacyauth',
    };
    const back: GraphEdge = {
      ...base,
      id: 'edge:test-back',
      kind: 'subject-replaced-by',
      from: 'subject:nimbusid',
      to: 'subject:legacyauth',
    };
    const cyclic = { ...graph, edges: [...graph.edges, loop, back] };
    const result = computeImpact(cyclic, 'change:DEMO-101');
    if (result.status !== 'ok') throw new Error();
    const ids = result.affected.map((n) => n.nodeId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).not.toContain('change:DEMO-101');
  });

  it('respects depth and node bounds and reports truncation', () => {
    const graph = suspectedGraph();
    const shallow = computeImpact(graph, 'change:DEMO-101', { maxDepth: 1 });
    if (shallow.status !== 'ok') throw new Error();
    expect(shallow.affected.every((n) => n.depth <= 1)).toBe(true);
    expect(shallow.truncated).toBe(true);
    const few = computeImpact(graph, 'change:DEMO-101', { maxNodes: 1 });
    expect(few.status === 'ok' && few.affected.length).toBe(1);
    const clamped = computeImpact(graph, 'change:DEMO-101', { maxDepth: 999 });
    expect(clamped.status === 'ok' && clamped.bounds.maxDepth).toBe(MAX_IMPACT_DEPTH);
    const full = computeImpact(graph, 'change:DEMO-101');
    expect(full.status === 'ok' && full.truncated).toBe(false);
  });

  it('handles missing sources: no findings means no recovery path, never a healthy claim', () => {
    const analysis = analyzeChange(caseA.change, [RB_DB], AT);
    const graph = buildGraphFromAnalysis(analysis, AT);
    const result = computeImpact(graph, 'change:DEMO-101');
    if (result.status !== 'ok') throw new Error();
    expect(result.recoveryPaths).toEqual([]);
    expect(result.sources.map((s) => s.source)).toContain('teamwork-graph');
  });

  it('rejects unknown nodes and team start nodes', () => {
    const graph = suspectedGraph();
    expect(computeImpact(graph, 'change:NOPE-1').status).toBe('unknown-node');
    const analysis = analyzeChange(caseA.change, [RB_AUTH_LINKED], AT);
    const twgGraph = buildGraphFromAnalysis(
      analysis,
      AT,
      twgGraphExtras(analysis, twgFixture('DEMO-101')),
    );
    expect(computeImpact(twgGraph, `team:${TEAM}`).status).toBe('unknown-node');
  });
});

describe('TWG flag off', () => {
  it('stays not-connected, makes no call, and the impact query shows Not connected', async () => {
    const request = vi.fn();
    const enrichment = await resolveTwgEnrichment(
      { twg: { request }, jira: { get: vi.fn() } as never },
      { flag: undefined, impactsKey: undefined, ownersKey: undefined, cloudId: undefined },
      'DEMO-101',
    );
    expect(request).not.toHaveBeenCalled();
    const analysis = analyzeChange(caseA.change, [RB_AUTH], AT);
    const graph = buildGraphFromAnalysis(analysis, AT, twgGraphExtras(analysis, enrichment));
    const result = computeImpact(graph, 'change:DEMO-101');
    if (result.status !== 'ok') throw new Error();
    expect(result.sources.find((s) => s.source === 'teamwork-graph')).toMatchObject({
      status: 'not-connected',
    });
    expect(
      result.affected.some((n) => n.chain.some((h) => h.provenance.source === 'teamwork-graph')),
    ).toBe(false);
  });
});

describe('parseGetChangeImpactRequest', () => {
  it('accepts an issue key with optional node id and depth', () => {
    expect(parseGetChangeImpactRequest({ issueKey: 'MC-62' })).toEqual({
      ok: true,
      value: { issueKey: 'MC-62' },
    });
    expect(
      parseGetChangeImpactRequest({ issueKey: 'MC-62', nodeId: 'page:98305', maxDepth: 3 }),
    ).toEqual({ ok: true, value: { issueKey: 'MC-62', nodeId: 'page:98305', maxDepth: 3 } });
  });

  it('rejects bad node ids and depths', () => {
    expect(parseGetChangeImpactRequest({ issueKey: 'MC-62', nodeId: 'team:x' }).ok).toBe(false);
    expect(parseGetChangeImpactRequest({ issueKey: 'MC-62', nodeId: 'page:a b' }).ok).toBe(false);
    expect(parseGetChangeImpactRequest({ issueKey: 'MC-62', maxDepth: 0 }).ok).toBe(false);
    expect(parseGetChangeImpactRequest({ issueKey: 'MC-62', maxDepth: 9 }).ok).toBe(false);
    expect(parseGetChangeImpactRequest({ issueKey: 'bad' }).ok).toBe(false);
  });
});
