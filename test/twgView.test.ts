import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { TwgCall, TwgEnrichment, TwgRow } from '../shared/graph/twg';

type ReadEnrichment = Extract<TwgEnrichment, { kind: 'read' }>;
type Owners = ReadEnrichment['owners'];
import { compassPath, teamworkGraphView, TWG_VIEW_TEXT } from '../shared/graph/twgView';
import { computeImpact } from '../shared/graph/impact';
import { changeNodeId } from '../shared/graph/build';
import { getTeamworkGraph } from '../src/graph/getTeamworkGraph';
import type { JiraIssueGateway } from '../src/jira/client';
import type { TeamworkGraphGateway, TwgConfig, TwgResponse } from '../src/twg/gateway';
import { customQueryText, runPersistedQuery, safeName, safeUrl } from '../src/twg/gateway';

/**
 * Teamwork Graph view: status mapping, no invented relationships, source
 * attribution, and the on-demand resolver. Automated tests with fake
 * gateways only; nothing here is a live Teamwork Graph read.
 */
const AT = '2026-11-17T12:00:00.000Z';
const COMP_A = 'ari:cloud:compass:cloud-1:component/x/a';
const COMP_B = 'ari:cloud:compass:cloud-1:component/x/b';
const TEAM = 'ari:cloud:identity::team/team-1';
const base = { retrievedAt: AT, origin: 'live' as const };
const ok = (query: string, input: string, rows: TwgRow[]): TwgCall => ({
  ...base,
  status: 'ok',
  query,
  input,
  truncated: false,
  rows,
});
const read = (impacts: TwgCall, owners: Owners = []): ReadEnrichment => ({
  kind: 'read',
  issueKey: 'MC-62',
  issueAri: 'ari:cloud:jira:cloud-1:issue/10062',
  impacts,
  owners,
});

describe('teamworkGraphView: one of five statuses', () => {
  it('not connected (flag off or keys missing)', () => {
    const v = teamworkGraphView('MC-62', {
      kind: 'not-connected',
      detail: 'Teamwork Graph is not connected yet.',
    });
    expect(v.status).toBe('not-connected');
    expect(v.graph).toBeNull();
  });

  it('temporarily unavailable when the work item could not be resolved', () => {
    expect(teamworkGraphView('MC-62', { kind: 'error', detail: 'x' }).status).toBe('unavailable');
  });

  it('permission required when the impacts query is not permitted', () => {
    const v = teamworkGraphView(
      'MC-62',
      read({
        ...base,
        status: 'not-permitted',
        query: 'scenarioforge_changeImpacts',
        reason: 'HTTP 403',
      }),
    );
    expect(v.status).toBe('permission-required');
    expect(v.graph).toBeNull();
  });

  it('temporarily unavailable on an error, timeout or rate limit', () => {
    const v = teamworkGraphView(
      'MC-62',
      read({ ...base, status: 'error', query: 'q', reason: 'HTTP 429', cause: 'rate-limited' }),
    );
    expect(v.status).toBe('unavailable');
    expect(v.detail).toContain('HTTP 429');
  });

  it('connected but empty, saying an empty answer is not proof of absence', () => {
    const v = teamworkGraphView('MC-62', read({ ...base, status: 'empty', query: 'q' }));
    expect(v.status).toBe('connected-empty');
    expect(v.detail).toMatch(/not evidence that none exists/);
    expect(v.graph).toBeNull();
  });

  it('connected with real rows', () => {
    const v = teamworkGraphView(
      'MC-62',
      read(
        ok('scenarioforge_changeImpacts', 'issue', [{ ari: COMP_A, name: 'Customer sign-in' }]),
        [
          {
            serviceAri: COMP_A,
            call: ok('scenarioforge_componentOwners', COMP_A, [
              { ari: TEAM, name: 'Identity Platform' },
            ]),
          },
        ],
      ),
    );
    expect(v.status).toBe('connected');
    expect(v.components).toBe(1);
    expect(v.teams).toBe(1);
    expect(v.detail).toBe(TWG_VIEW_TEXT.connected);
  });
});

describe('teamworkGraphView: only returned relationships', () => {
  const v = teamworkGraphView(
    'MC-62',
    read(
      ok('scenarioforge_changeImpacts', 'issue', [
        {
          ari: COMP_A,
          name: 'Customer sign-in',
          url: 'https://example.atlassian.net/compass/component/a',
        },
        { ari: COMP_B },
      ]),
      [
        {
          serviceAri: COMP_A,
          call: ok('scenarioforge_componentOwners', COMP_A, [
            { ari: TEAM, name: 'Identity Platform' },
          ]),
        },
        {
          serviceAri: COMP_B,
          call: { ...base, status: 'empty', query: 'scenarioforge_componentOwners', input: COMP_B },
        },
      ],
    ),
  );
  const g = v.graph!;

  it('has the change plus exactly the returned components and teams', () => {
    expect(g.nodes.map((n) => n.kind).sort()).toEqual(['change', 'service', 'service', 'team']);
    expect(
      g.nodes.filter((n) => n.kind !== 'change').every((n) => n.source === 'teamwork-graph'),
    ).toBe(true);
  });

  it('every edge cites the Teamwork Graph query that returned it', () => {
    for (const e of g.edges) {
      expect(e.source).toBe('teamwork-graph');
      expect(e.evidence).toHaveLength(1);
      expect(e.evidence[0]!.kind).toBe('teamwork-graph');
      expect(e.evidence[0]!.title).toMatch(/^Teamwork Graph scenarioforge_/);
      expect(e.evidence[0]!.retrievedAt).toBe(AT);
    }
  });

  it('a component whose owner was not returned gets a Not assessed link, never an invented owner', () => {
    const b = g.nodes.find((n) => n.id.endsWith(COMP_B))!;
    expect(g.edges.some((e) => e.to === b.id && e.kind === 'team-owns-service')).toBe(false);
    const gap = g.unassessed.find((u) => u.from === b.id)!;
    expect(gap.expected).toBe('team');
    expect(gap.reason).toMatch(/not evidence that none exists/);
  });

  it('uses returned names, and a neutral label (never a guess) when no name came back', () => {
    expect(g.nodes.find((n) => n.id.endsWith(COMP_A))!.label).toBe('Customer sign-in');
    expect(g.nodes.find((n) => n.id.endsWith(COMP_B))!.label).toBe('Compass component b');
  });

  it('keeps only same-site Compass links', () => {
    expect(g.nodes.find((n) => n.id.endsWith(COMP_A))!.path).toBe('/compass/component/a');
    expect(compassPath('https://teams.example.org/people/team/1')).toBeUndefined();
    expect(compassPath('http://example.atlassian.net/compass/x')).toBeUndefined();
    expect(compassPath('https://evil.example/compass/x')).toBeUndefined();
    expect(compassPath('https://example.atlassian.net/wiki/x')).toBeUndefined();
  });

  it('is observed provenance throughout and walks change → component → team', () => {
    const r = computeImpact(g, changeNodeId('MC-62'));
    if (r.status !== 'ok') throw new Error('walk failed');
    expect(r.affected.map((a) => a.kind).sort()).toEqual(['service', 'service', 'team']);
    expect(r.affected.every((a) => a.confidence === 'observed')).toBe(true);
  });

  it('carries a fixture origin through, so a preview is never live', () => {
    const demo = teamworkGraphView('MC-62', {
      ...read(ok('scenarioforge_changeImpacts', 'issue', [{ ari: COMP_A }])),
      origin: 'demo',
    });
    expect(demo.origin).toBe('demo');
    expect(demo.graph!.nodes.every((n) => n.origin === 'demo')).toBe(true);
  });

  it('says when the read was cut short', () => {
    const cut = teamworkGraphView(
      'MC-62',
      read({
        ...(ok('scenarioforge_changeImpacts', 'issue', [{ ari: COMP_A }]) as Extract<
          TwgCall,
          { status: 'ok' }
        >),
        truncated: true,
      }),
    );
    expect(cut.detail).toMatch(/may be missing/);
  });
});

describe('display fields from Teamwork Graph', () => {
  it('asks for the documented fields only', () => {
    const q = customQueryText('scenarioforge_changeImpacts');
    expect(q).toContain('... on CompassComponent { name url }');
    expect(q).toContain('... on AtlassianTeam { displayName profileUrl }');
  });

  it('sanitises names and URLs', () => {
    expect(safeName('  Customer\n\tsign-in\u0000 ')).toBe('Customer sign-in');
    expect(safeName('x'.repeat(300))!.length).toBe(120);
    expect(safeName(42)).toBeUndefined();
    expect(safeUrl('https://example.atlassian.net/compass/a')).toBe(
      'https://example.atlassian.net/compass/a',
    );
    expect(safeUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeUrl('https://user:pw@site.atlassian.net/')).toBeUndefined();
  });

  it('a row keeps its name and url, and a row without them is still a row', async () => {
    const body = {
      data: {
        customQuery: {
          edges: [
            {
              node: {
                columns: [
                  {
                    key: 'component',
                    value: {
                      id: COMP_A,
                      data: {
                        name: 'Customer sign-in',
                        url: 'https://example.atlassian.net/compass/component/a',
                      },
                    },
                  },
                ],
              },
            },
            { node: { columns: [{ key: 'component', value: { id: COMP_B } }] } },
          ],
          pageInfo: { hasNextPage: false },
        },
      },
    };
    const gw: TeamworkGraphGateway = {
      request: async () => ({ ok: true, status: 200, json: async () => body }),
    };
    const call = await runPersistedQuery(
      gw,
      'scenarioforge_changeImpacts',
      'k',
      'component',
      'id',
      () => new Date(AT),
    );
    expect(call.status === 'ok' && call.rows).toEqual([
      {
        ari: COMP_A,
        name: 'Customer sign-in',
        url: 'https://example.atlassian.net/compass/component/a',
      },
      { ari: COMP_B },
    ]);
  });
});

describe('getTeamworkGraph resolver', () => {
  const jira = {
    getIssue: vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: '10062' }) })),
  } as unknown as JiraIssueGateway;
  const off: TwgConfig = {
    flag: undefined,
    impactsKey: undefined,
    ownersKey: undefined,
    cloudId: 'cloud-1',
  };

  it('rejects a malformed issue key without any call', async () => {
    const request = vi.fn();
    const r = await getTeamworkGraph({ twg: { request }, jira }, off, { issueKey: 'not a key' });
    expect(r.ok).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it('flag off: Not connected, and neither Teamwork Graph nor Jira is called', async () => {
    const request = vi.fn();
    const getIssue = vi.fn();
    const r = await getTeamworkGraph(
      { twg: { request }, jira: { getIssue } as unknown as JiraIssueGateway },
      off,
      { issueKey: 'MC-62' },
    );
    expect(r.ok && r.data.status).toBe('not-connected');
    expect(request).not.toHaveBeenCalled();
    expect(getIssue).not.toHaveBeenCalled();
  });

  it('flag on: a 403 from Teamwork Graph is Permission required', async () => {
    const on: TwgConfig = {
      flag: 'enabled',
      impactsKey: '11111111-1111-1111-1111-111111111111',
      ownersKey: '22222222-2222-2222-2222-222222222222',
      cloudId: 'cloud-1',
    };
    const twg: TeamworkGraphGateway = {
      request: async (): Promise<TwgResponse> => ({
        ok: false,
        status: 403,
        json: async () => ({}),
      }),
    };
    const r = await getTeamworkGraph({ twg, jira }, on, { issueKey: 'MC-62' });
    expect(r.ok && r.data.status).toBe('permission-required');
  });
});

describe('wiring in src/index.ts', () => {
  const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  it('Recovery Impact (readiness graph and impact) never gets a Teamwork Graph gateway', () => {
    const deps = source.slice(
      source.indexOf('const readinessDeps'),
      source.indexOf('});', source.indexOf('const readinessDeps')),
    );
    expect(deps).not.toMatch(/twg/i);
  });
  it('the Teamwork Graph view has its own guarded resolver, reading as the user', () => {
    expect(source).toMatch(/resolver\.define\('getTeamworkGraph',[\s\S]*?guarded\(/);
    expect(source).toContain('api.asUser().requestTeamworkGraph');
  });
});

describe('review fixes', () => {
  it('retries once with ids only when the schema rejects the display fields', async () => {
    const texts: string[] = [];
    const gw: TeamworkGraphGateway = {
      request: async (q) => {
        texts.push(q);
        if (q.includes('displayName')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              errors: [
                {
                  message: "Cannot query field 'data' on type 'CypherQueryResultNode'",
                  extensions: { code: 'GRAPHQL_VALIDATION_FAILED' },
                },
              ],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              customQuery: {
                edges: [{ node: { columns: [{ key: 'component', value: { id: COMP_A } }] } }],
                pageInfo: { hasNextPage: false },
              },
            },
          }),
        };
      },
    };
    const call = await runPersistedQuery(
      gw,
      'scenarioforge_changeImpacts',
      'k',
      'component',
      'id',
      () => new Date(AT),
    );
    expect(call.status).toBe('ok');
    expect(call.status === 'ok' && call.rows).toEqual([{ ari: COMP_A }]);
    expect(texts).toHaveLength(2);
    expect(texts[1]).not.toContain('displayName');
  });

  it('a schema rejection of the ids-only query too is an error, never success', async () => {
    const gw: TeamworkGraphGateway = {
      request: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          errors: [
            { message: 'Validation error', extensions: { code: 'GRAPHQL_VALIDATION_FAILED' } },
          ],
        }),
      }),
    };
    const call = await runPersistedQuery(
      gw,
      'scenarioforge_changeImpacts',
      'k',
      'component',
      'id',
      () => new Date(AT),
    );
    expect(call.status).toBe('error');
  });

  it('a cut-short owners read marks the view incomplete', () => {
    const v = teamworkGraphView(
      'MC-62',
      read(ok('scenarioforge_changeImpacts', 'issue', [{ ari: COMP_A }]), [
        {
          serviceAri: COMP_A,
          call: {
            ...(ok('scenarioforge_componentOwners', COMP_A, [{ ari: TEAM }]) as Extract<
              TwgCall,
              { status: 'ok' }
            >),
            truncated: true,
          },
        },
      ]),
    );
    expect(v.detail).toMatch(/may be missing/);
  });

  it('a fixture not-connected or error view keeps its demo origin', () => {
    expect(
      teamworkGraphView('MC-62', { kind: 'not-connected', detail: 'x', origin: 'demo' }).origin,
    ).toBe('demo');
    expect(teamworkGraphView('MC-62', { kind: 'error', detail: 'x', origin: 'demo' }).origin).toBe(
      'demo',
    );
  });
});
