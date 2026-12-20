import { describe, expect, it, vi } from 'vitest';
import type { JiraIssueGateway } from '../src/jira/client';
import { resolveEngineering } from '../src/twg/engineering';
import type { TeamworkGraphGateway, TwgResponse } from '../src/twg/gateway';
import type { IntelSectionResult } from '../shared/graph/twgIntel';
import { ENGINEERING_SPECS } from '../shared/graph/twgEngineering';
import {
  composeIntelView,
  evidenceDetail,
  intelFilterCounts,
  provenanceOf,
} from '../shared/graph/twgIntelView';
import { teamworkGraphPagesView } from '../shared/graph/twgView';

/**
 * Fully connected MC-62: realistic GraphQL bodies for the catalogue's
 * `jiraWorkItemLinkedExternal*` fragments flow through to nodes, edges,
 * filter counts and evidence details (query, input node, time, Observed, url).
 */
const AT = '2026-11-18T10:00:00.000Z';
const CLOUD = 'site-123';
const PR = 'ari:cloud:jira:site-123:pull-request/activation/abc/repo/41';
const DEP = 'ari:cloud:jira:site-123:deployment/activation/abc/pipe/7';
const DESIGN = 'ari:cloud:jira:site-123:design/activation/abc/fig/9';

const res = (body: unknown): TwgResponse => ({ ok: true, status: 200, json: async () => body });
const conn = (field: string, nodes: unknown[]) =>
  res({
    data: {
      [field]: {
        edges: nodes.map((node) => ({ node })),
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    },
  });
const BODIES: Record<string, unknown[]> = {
  jiraWorkItemLinkedExternalPullRequests: [
    {
      __typename: 'ExternalPullRequest',
      id: PR,
      displayName: 'PR 41',
      title: 'Rotate auth token',
      url: 'https://example.test/pr/41',
    },
  ],
  jiraWorkItemLinkedExternalDeployments: [
    {
      __typename: 'ExternalDeployment',
      id: DEP,
      displayName: 'auth-service #7',
      url: 'https://example.test/deploy/7',
    },
  ],
  jiraWorkItemLinkedExternalDesigns: [
    {
      __typename: 'ExternalDesign',
      id: DESIGN,
      displayName: 'Sign-in error states',
      url: 'https://example.test/d/9',
    },
  ],
};
const jira = {
  getIssue: vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: '10062' }) })),
  getRemoteLinks: vi.fn(),
} as unknown as JiraIssueGateway;
const gateway = (origin: 'live' | 'demo', bodies = BODIES): TeamworkGraphGateway => ({
  origin,
  request: vi.fn(async (_q: string, _v: Record<string, unknown>, op: string) => {
    const field = op.replace('scenarioforge_', '');
    return conn(field, bodies[field] ?? []);
  }),
});

async function engineering(origin: 'live' | 'demo', bodies = BODIES) {
  const r = await resolveEngineering(
    { twg: gateway(origin, bodies), jira, now: () => new Date(AT) },
    { flag: 'enabled', cloudId: CLOUD },
    'MC-62',
  );
  if (!('section' in r)) throw new Error('expected a section');
  return r as IntelSectionResult;
}

const PAGE = 'ari:cloud:confluence:c1:page/98305';
const base = (origin: 'live' | 'demo') =>
  teamworkGraphPagesView('MC-62', {
    kind: 'read',
    origin,
    pages: [
      {
        pageId: '98305',
        pageAri: PAGE,
        calls: {
          confluencePageContributors: {
            status: 'empty',
            query: 'confluencePageContributors',
            retrievedAt: AT,
            input: PAGE,
          },
          confluencePageOwners: {
            status: 'empty',
            query: 'confluencePageOwners',
            retrievedAt: AT,
            input: PAGE,
          },
          confluencePageLinkedConfluencePages: {
            status: 'ok',
            query: 'confluencePageLinkedConfluencePages',
            retrievedAt: AT,
            input: PAGE,
            truncated: false,
            rows: [
              { ari: 'ari:cloud:confluence:c1:page/98400', name: 'Auth token rotation guide' },
            ],
          },
        },
      },
    ],
  });

describe('Teamwork Graph engineering, fully connected MC-62', () => {
  it('selects only catalogue fields (no state/environment fields)', () => {
    const fragments = ENGINEERING_SPECS.map((s) => s.fragment).join(' ');
    expect(fragments).not.toMatch(/environment|state|status|author/i);
  });

  it('PR, deployment and design rows become Observed nodes and edges with evidence', async () => {
    const eng = await engineering('live');
    const view = composeIntelView(base('live'), [eng], []);
    const g = view.graph!;
    const labels = Object.fromEntries(
      g.nodes.filter((n) => n.source === 'teamwork-graph').map((n) => [n.kind, n.label]),
    );
    expect(labels).toMatchObject({
      'pull-request': 'PR 41',
      deployment: 'auth-service #7',
      design: 'Sign-in error states',
    });
    expect(g.nodes.find((n) => n.kind === 'document')?.label).toBe('Auth token rotation guide');
    const prEdge = g.edges.find((e) => e.kind === 'change-links-pull-request')!;
    expect(provenanceOf(prEdge)).toBe('observed');
    expect(evidenceDetail(prEdge, g)).toEqual({
      query: 'jiraWorkItemLinkedExternalPullRequests',
      inputLabel: 'MC-62',
      retrievedAt: AT,
      provenance: 'observed',
      synthetic: false,
      url: 'https://example.test/pr/41',
    });
    const depEdge = g.edges.find((e) => e.kind === 'change-links-deployment')!;
    expect(evidenceDetail(depEdge, g).url).toBe('https://example.test/deploy/7');
    expect(intelFilterCounts(g).engineering).toBe(3);
    expect(intelFilterCounts(g).documentation).toBe(1);
    expect(view.sectionStates.engineering.state).toBe('results');
  });

  it('demo-origin rows are marked synthetic', async () => {
    const eng = await engineering('demo');
    const g = composeIntelView(base('demo'), [eng], []).graph!;
    const e = g.edges.find((x) => x.kind === 'change-links-design')!;
    expect(g.nodes.find((n) => n.kind === 'design')!.origin).toBe('demo');
    expect(evidenceDetail(e, g).synthetic).toBe(true);
  });

  it('empty answers are no-results, not not-assessed and not a claim of absence', async () => {
    const eng = await engineering('live', {});
    const view = composeIntelView(base('live'), [eng], []);
    expect(view.sectionStates.engineering.state).toBe('no-results');
    expect(view.graph!.nodes.some((n) => n.kind === 'pull-request')).toBe(false);
    expect(view.graph!.unassessed.some((u) => u.expected === 'pull-request')).toBe(false);
  });
});
