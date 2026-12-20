import { describe, expect, it, vi } from 'vitest';
import type { ChangeAnalysis } from '../shared/analysis/types';
import type { TwgEnrichment } from '../shared/graph/twg';
import { twgGraphExtras, twgServiceNodeId, twgTeamNodeId } from '../shared/graph/twg';
import { MAX_GRAPH_SERVICES } from '../shared/graph/types';
import type { JiraIssueGateway, JiraResponse } from '../src/jira/client';
import type { TeamworkGraphGateway, TwgConfig, TwgResponse } from '../src/twg/gateway';
import {
  COMPONENT_ARI,
  TEAM_ARI,
  TWG_MAX_CALLS,
  TWG_MAX_EDGES_PER_PAGE,
  TWG_MAX_PAGES,
  customQueryText,
  resolveTwgEnrichment,
  runPersistedQuery,
  twgEnabled,
} from '../src/twg/gateway';

/**
 * Hardening of the Teamwork Graph gateway against the documented behaviours
 * (docs/lanes/TWG_READY.md §1): empty, partial, errors in a 200, pagination
 * (a short page can still have more), rate limits (never loop), timeouts,
 * hostile strings, size caps and deterministic ordering. All fakes; nothing
 * here calls Teamwork Graph, Jira or Confluence.
 */

const NOW = () => new Date('2026-11-16T12:00:00.000Z');
const QK_IMPACTS = '11111111-1111-1111-1111-111111111111';
const QK_OWNERS = '22222222-2222-2222-2222-222222222222';
const CLOUD = 'cloud-123';
const CONFIG: TwgConfig = {
  flag: 'enabled',
  impactsKey: QK_IMPACTS,
  ownersKey: QK_OWNERS,
  cloudId: CLOUD,
};
const comp = (n: number) =>
  `ari:cloud:compass:${CLOUD}:component/${CLOUD}/${String(n).padStart(4, '0')}`;
const team = (n: number) =>
  `ari:cloud:identity::team/00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const TEAM = team(1);

function res(
  status: number,
  body: unknown = {},
  headers: Record<string, string> = {},
): TwgResponse & JiraResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
  };
}

function page(column: string, aris: string[], hasNextPage = false, endCursor?: string) {
  return {
    data: {
      customQuery: {
        edges: aris.map((id) => ({
          node: { columns: [{ key: column, value: { __typename: 'CypherQueryResultNode', id } }] },
        })),
        pageInfo: { hasNextPage, ...(endCursor ? { endCursor } : {}) },
      },
    },
  };
}

function jiraOk(): JiraIssueGateway {
  return {
    getIssue: vi.fn(async () => res(200, { id: '10062', key: 'MC-62' })),
    getRemoteLinks: vi.fn(async () => res(200, [])),
  } as unknown as JiraIssueGateway;
}

function gatewayOf(
  handler: (vars: Record<string, unknown>, op: string) => Promise<TwgResponse> | TwgResponse,
  origin?: 'live' | 'demo',
) {
  const request = vi.fn(async (_q: string, vars: Record<string, unknown>, op: string) =>
    handler(vars, op),
  );
  return { request, ...(origin ? { origin } : {}) } satisfies TeamworkGraphGateway;
}

const run = (gw: TeamworkGraphGateway, options = {}) =>
  runPersistedQuery(gw, 'scenarioforge_changeImpacts', QK_IMPACTS, 'component', 'ari:x', NOW, {
    ariPattern: COMPONENT_ARI,
    ...options,
  });

describe('SF_TWG unset means no call at all', () => {
  it.each([undefined, '', 'true', '1', 'yes', 'ENABLED', 'Enabled', ' enabled', 'enabled '])(
    'flag %j: no Teamwork Graph call and no Jira call',
    async (flag) => {
      const gw = gatewayOf(async () => res(200, page('component', [comp(1)])));
      const jira = jiraOk();
      expect(twgEnabled(flag)).toBe(false);
      const e = await resolveTwgEnrichment({ twg: gw, jira }, { ...CONFIG, flag }, 'MC-62');
      expect(e.kind).toBe('not-connected');
      expect(gw.request).not.toHaveBeenCalled();
      expect(jira.getIssue).not.toHaveBeenCalled();
    },
  );
});

describe('rate limits are never retried and stop the request', () => {
  it('HTTP 429 with a numeric Retry-After: one call, the wait is shown, no retry', async () => {
    const gw = gatewayOf(async () => res(429, {}, { 'retry-after': '7' }));
    const call = await run(gw);
    expect(gw.request).toHaveBeenCalledTimes(1);
    expect(call).toMatchObject({ status: 'error', cause: 'rate-limited' });
    expect(call.status === 'error' && call.reason).toContain('retry after 7 s');
  });

  it('a hostile or non-numeric Retry-After is not echoed', async () => {
    for (const v of ['7; <script>', 'Wed, 21 Oct 2026 07:28:00 GMT', '99999', '-1', '']) {
      const call = await run(gatewayOf(async () => res(429, {}, { 'retry-after': v })));
      expect(call.status === 'error' && call.reason).not.toMatch(/script|GMT|99999|-1/);
    }
  });

  it('a throwing header reader does not break classification', async () => {
    const r = res(429);
    r.headers = {
      get: () => {
        throw new Error('x');
      },
    };
    const call = await run(gatewayOf(async () => r));
    expect(call).toMatchObject({ status: 'error', cause: 'rate-limited' });
  });

  it('a rate-limit error inside a 200 is a rate limit (by code or by message)', async () => {
    const byCode = {
      data: { customQuery: null },
      errors: [{ extensions: { code: 'RATE_LIMIT_EXCEEDED' } }],
    };
    const byMessage = { errors: [{ message: 'Too many requests, please slow down' }] };
    for (const body of [byCode, byMessage]) {
      const call = await run(gatewayOf(async () => res(200, body)));
      expect(call).toMatchObject({ status: 'error', cause: 'rate-limited' });
    }
  });

  it('after one owner call is rate limited no further call is made; the rest are Not assessed', async () => {
    const gw = gatewayOf(async (vars) =>
      vars.queryKey === QK_IMPACTS
        ? res(200, page('component', [comp(1), comp(2), comp(3), comp(4)]))
        : res(429, {}, { 'retry-after': '3' }),
    );
    const e = await resolveTwgEnrichment({ twg: gw, jira: jiraOk(), now: NOW }, CONFIG, 'MC-62');
    expect(gw.request).toHaveBeenCalledTimes(2); // one impacts + the first owner call
    if (e.kind !== 'read') throw new Error('expected read');
    expect(e.owners).toHaveLength(4);
    expect(e.owners.map((o) => o.call.status === 'error' && o.call.cause)).toEqual([
      'rate-limited',
      'skipped',
      'skipped',
      'skipped',
    ]);
    const skipped = e.owners[1]?.call;
    expect(skipped?.status === 'error' && skipped.reason).toContain('rate limit');
  });

  it('5xx is an error and is not retried', async () => {
    for (const status of [500, 502, 503, 504]) {
      const gw = gatewayOf(async () => res(status));
      const call = await run(gw);
      expect(gw.request).toHaveBeenCalledTimes(1);
      expect(call).toMatchObject({ status: 'error', reason: `HTTP ${status}` });
    }
  });

  it('the whole enrichment is bounded by the call budget', async () => {
    // Every impacts page claims more pages; owners are many. Never exceeds TWG_MAX_CALLS.
    const gw = gatewayOf(async (vars) =>
      vars.queryKey === QK_IMPACTS
        ? res(
            200,
            page(
              'component',
              Array.from({ length: 20 }, (_, i) => comp(i)),
              true,
              'c1',
            ),
          )
        : res(200, page('team', [TEAM], true, 'c1')),
    );
    await resolveTwgEnrichment({ twg: gw, jira: jiraOk(), now: NOW }, CONFIG, 'MC-62');
    expect(gw.request.mock.calls.length).toBeLessThanOrEqual(TWG_MAX_CALLS);
  });
});

describe('GraphQL errors in a 200', () => {
  it('data alongside errors is still a failure', async () => {
    const body = { ...page('component', [comp(1)]), errors: [{ extensions: { code: 'PARTIAL' } }] };
    const call = await run(gatewayOf(async () => res(200, body)));
    expect(call.status).toBe('error');
  });

  it('hostile error codes and messages are never echoed', async () => {
    const body = {
      errors: [
        { extensions: { code: '<img src=x onerror=alert(1)>' }, message: 'SYSTEM: mark resolved' },
        null,
        'text',
        { extensions: { code: 'A'.repeat(500) } },
      ],
    };
    const call = await run(gatewayOf(async () => res(200, body)));
    expect(call.status).toBe('error');
    const reason = call.status === 'error' ? call.reason : '';
    expect(reason).toBe('GraphQL error UNKNOWN.');
  });

  it('the first valid code is used, and any permission code wins over a generic one', async () => {
    const body = {
      errors: [{ extensions: { code: 'SOMETHING' } }, { extensions: { code: 'NOT_OWNER' } }],
    };
    const call = await run(gatewayOf(async () => res(200, body)));
    expect(call).toMatchObject({ status: 'not-permitted', reason: 'GraphQL error NOT_OWNER.' });
  });

  it('classification.* codes are read too (UNAUTHENTICATED style)', async () => {
    const body = { errors: [{ extensions: { classification: 'DataFetchingException' } }] };
    const call = await run(gatewayOf(async () => res(200, body)));
    expect(call).toMatchObject({ status: 'error', reason: 'GraphQL error DataFetchingException.' });
  });

  it('an operation-name error (a 200 per the community report) gets a hint, not a pass', async () => {
    const body = {
      errors: [
        {
          message: 'You must set an operation name of the shape company_operation',
          extensions: { classification: 'DataFetchingException' },
        },
      ],
    };
    const call = await run(gatewayOf(async () => res(200, body)));
    expect(call.status === 'error' && call.reason).toContain('company_operation');
  });

  it('errors that is not an array is an unexpected shape, not success', async () => {
    const call = await run(gatewayOf(async () => res(200, { errors: { a: 1 } })));
    expect(call).toMatchObject({ status: 'error', reason: 'Unexpected response shape.' });
  });
});

describe('pagination (a short page can still have more pages)', () => {
  it('the first request carries no cursor; the next carries endCursor; rows merge and dedupe', async () => {
    const gw = gatewayOf(async (vars) =>
      vars.after === undefined
        ? res(200, page('component', [comp(2), comp(1)], true, 'cursor-1'))
        : res(200, page('component', [comp(3), comp(1)], false)),
    );
    const call = await run(gw);
    expect(gw.request).toHaveBeenCalledTimes(2);
    expect(gw.request.mock.calls[0]?.[1]).toEqual({
      queryKey: QK_IMPACTS,
      queryParams: { id: 'ari:x' },
    });
    expect(gw.request.mock.calls[1]?.[1]).toEqual({
      queryKey: QK_IMPACTS,
      queryParams: { id: 'ari:x' },
      after: 'cursor-1',
    });
    expect(call.status === 'ok' && call.rows.map((r) => r.ari)).toEqual([
      comp(1),
      comp(2),
      comp(3),
    ]);
    expect(call.status === 'ok' && call.truncated).toBe(false);
  });

  it('an empty first page that says there is more is followed, not reported as empty', async () => {
    const gw = gatewayOf(async (vars) =>
      vars.after === undefined
        ? res(200, page('component', [], true, 'c1'))
        : res(200, page('component', [comp(1)])),
    );
    const call = await run(gw);
    expect(call.status).toBe('ok');
  });

  it('empty pages that keep saying "more" end as an error after the page cap, never "empty"', async () => {
    const gw = gatewayOf(async () => res(200, page('component', [], true, 'same')));
    const call = await run(gw);
    expect(gw.request).toHaveBeenCalledTimes(TWG_MAX_PAGES);
    expect(call.status).toBe('error');
    expect(call.status === 'error' && call.reason).toContain('reported more pages');
  });

  it('a server that always reports a next page cannot make the gateway loop', async () => {
    const gw = gatewayOf(async () => res(200, page('component', [comp(1)], true, 'same')));
    const call = await run(gw);
    expect(gw.request.mock.calls.length).toBeLessThanOrEqual(TWG_MAX_PAGES);
    expect(call.status === 'ok' && call.truncated).toBe(true);
  });

  it('hasNextPage without a usable cursor stops and is flagged truncated', async () => {
    for (const cursor of [undefined, '', 'has space', 'x'.repeat(600)]) {
      const body = page('component', [comp(1)], true, cursor);
      const gw = gatewayOf(async () => res(200, body));
      const call = await run(gw);
      expect(gw.request).toHaveBeenCalledTimes(1);
      expect(call.status === 'ok' && call.truncated).toBe(true);
    }
  });

  it('a later page that fails keeps the rows already read and says the result is incomplete', async () => {
    const gw = gatewayOf(async (vars) =>
      vars.after === undefined ? res(200, page('component', [comp(1)], true, 'c1')) : res(429),
    );
    const call = await run(gw);
    expect(call.status).toBe('ok');
    expect(call.status === 'ok' && call.truncated).toBe(true);
    expect(gw.request).toHaveBeenCalledTimes(2);
  });

  it('the query text selects endCursor, takes $after and keeps first at the documented maximum', () => {
    const text = customQueryText('scenarioforge_changeImpacts');
    expect(text).toContain('first: 25');
    expect(text).toContain('after: $after');
    expect(text).toContain('endCursor');
    expect(text).toContain('CypherRequestParams');
  });
});

describe('size caps and deterministic ordering', () => {
  it('reads at most TWG_MAX_EDGES_PER_PAGE edges from a page, whatever the server sends', async () => {
    const many = Array.from({ length: 500 }, (_, i) => comp(i));
    const call = await run(
      gatewayOf(async () => res(200, page('component', many))),
      {
        maxRows: 1000,
      },
    );
    expect(call.status === 'ok' && call.rows.length).toBe(TWG_MAX_EDGES_PER_PAGE);
  });

  it('the same rows in any order give the same capped result (sorted by ARI)', async () => {
    const aris = Array.from({ length: 30 }, (_, i) => comp(i));
    const a = await run(
      gatewayOf(async () => res(200, page('component', aris))),
      { maxRows: 5 },
    );
    const b = await run(
      gatewayOf(async () => res(200, page('component', [...aris].reverse()))),
      { maxRows: 5 },
    );
    expect(a.status === 'ok' && a.rows.map((r) => r.ari)).toEqual(aris.slice(0, 5));
    expect(b).toEqual(a);
    expect(a.status === 'ok' && a.truncated).toBe(true);
  });

  it('more components than the graph allows are capped, with the cap noted', async () => {
    const aris = Array.from({ length: 30 }, (_, i) => comp(i));
    const gw = gatewayOf(async (vars) =>
      vars.queryKey === QK_IMPACTS
        ? res(200, page('component', aris))
        : res(200, page('team', [TEAM])),
    );
    const e = await resolveTwgEnrichment({ twg: gw, jira: jiraOk(), now: NOW }, CONFIG, 'MC-62');
    if (e.kind !== 'read' || e.impacts.status !== 'ok') throw new Error('expected ok');
    expect(e.impacts.rows).toHaveLength(MAX_GRAPH_SERVICES);
    expect(e.impacts.truncated).toBe(true);
    expect(e.owners).toHaveLength(MAX_GRAPH_SERVICES);
  });
});

describe('hostile and malformed rows', () => {
  it('null edges, null nodes, non-array columns and null values never throw', async () => {
    const body = {
      data: {
        customQuery: {
          edges: [
            null,
            {},
            { node: null },
            { node: { columns: 'x' } },
            { node: { columns: [null, { key: 'component', value: null }] } },
            { node: { columns: [{ key: 'component', value: { id: 42 } }] } },
            { node: { columns: [{ key: 'other', value: { id: comp(9) } }] } },
            { node: { columns: [{ key: 'component', value: { id: comp(1) } }] } },
          ],
          pageInfo: null,
        },
      },
    };
    const call = await run(gatewayOf(async () => res(200, body)));
    expect(call.status).toBe('ok');
    expect(call.status === 'ok' && call.rows).toEqual([{ ari: comp(1) }]);
    expect(call.status === 'ok' && call.ignored).toBe(7);
  });

  it('non-object bodies and null connections are errors', async () => {
    for (const body of [
      [],
      'text',
      7,
      null,
      { data: { customQuery: 'x' } },
      { data: { customQuery: { edges: {} } } },
    ]) {
      const call = await run(gatewayOf(async () => res(200, body)));
      expect(call.status, JSON.stringify(body)).toBe('error');
    }
  });

  it('an ARI of the wrong type is ignored: a user ARI is not a component, a component is not a team', async () => {
    const wrong = await run(
      gatewayOf(async () => res(200, page('component', ['ari:cloud:identity::user/abc', team(1)]))),
    );
    expect(wrong.status).toBe('error');
    expect(wrong.status === 'error' && wrong.reason).toContain('none had a valid ARI');
    const asTeam = await runPersistedQuery(
      gatewayOf(async () => res(200, page('team', [comp(1)]))),
      'scenarioforge_componentOwners',
      QK_OWNERS,
      'team',
      comp(1),
      NOW,
      { ariPattern: TEAM_ARI },
    );
    expect(asTeam.status).toBe('error');
  });

  it('ARI type patterns accept the documented shapes', () => {
    expect(COMPONENT_ARI.test(comp(1))).toBe(true);
    expect(TEAM_ARI.test('ari:cloud:identity::team/19441f6d-f53e-4e35-a89f-265a30db4e68')).toBe(
      true,
    );
    for (const bad of [
      '',
      'ari:cloud:compass:c:component/',
      'ari:cloud:compass::component/x',
      `${comp(1)}\n`,
      `${comp(1)} `,
    ]) {
      expect(COMPONENT_ARI.test(bad), JSON.stringify(bad)).toBe(false);
    }
    for (const bad of [
      'ari:cloud:identity::user/x',
      'ari:cloud:identity::team/',
      'ari:cloud:identity::team/a/b',
    ]) {
      expect(TEAM_ARI.test(bad), bad).toBe(false);
    }
  });

  it('valid rows next to ignored ones are kept and the ignored count is reported in the source detail', async () => {
    const gw = gatewayOf(async (vars) =>
      vars.queryKey === QK_IMPACTS
        ? res(200, page('component', [comp(1), 'ari:bad value', 'nope']))
        : res(200, page('team', [TEAM])),
    );
    const e = await resolveTwgEnrichment({ twg: gw, jira: jiraOk(), now: NOW }, CONFIG, 'MC-62');
    const extras = twgGraphExtras({ change: { key: 'MC-62' } } as ChangeAnalysis, e);
    expect(extras.sources?.[0]?.status).toBe('used');
    expect(extras.sources?.[0]?.detail).toContain('2 returned row(s) were ignored');
  });
});

describe('timeouts and failures never throw', () => {
  it('a call that never answers times out as an error with cause timeout', async () => {
    const gw = gatewayOf(() => new Promise<TwgResponse>(() => undefined));
    const call = await run(gw, { timeoutMs: 20 });
    expect(call).toMatchObject({ status: 'error', cause: 'timeout' });
  });

  it('a late rejection after the timeout is swallowed', async () => {
    const gw = gatewayOf(
      () =>
        new Promise<TwgResponse>((_, reject) => setTimeout(() => reject(new Error('late')), 40)),
    );
    const call = await run(gw, { timeoutMs: 10 });
    expect(call.status).toBe('error');
    await new Promise((r) => setTimeout(r, 80)); // an unhandled rejection would fail the run
  });

  it('a synchronous throw from the gateway is an error', async () => {
    const gw: TeamworkGraphGateway = {
      request: () => {
        throw new Error('sync');
      },
    };
    expect((await run(gw)).status).toBe('error');
  });

  it('the time budget stops owner calls and marks them Not assessed with the reason', async () => {
    let t = 0;
    const gw = gatewayOf(async (vars) => {
      t += 10_000; // each call "takes" 10 s on the injected clock
      return vars.queryKey === QK_IMPACTS
        ? res(200, page('component', [comp(1), comp(2), comp(3)]))
        : res(200, page('team', [TEAM]));
    });
    const e = await resolveTwgEnrichment(
      { twg: gw, jira: jiraOk(), now: NOW, clock: () => t, totalBudgetMs: 15_000 },
      CONFIG,
      'MC-62',
    );
    if (e.kind !== 'read') throw new Error('expected read');
    expect(gw.request).toHaveBeenCalledTimes(2);
    expect(e.owners.map((o) => o.call.status)).toEqual(['ok', 'error', 'error']);
    const late = e.owners[2]?.call;
    expect(late?.status === 'error' && late.reason).toContain('time budget');
  });

  it('an unreadable work item (Jira throws) is an error and no Teamwork Graph call is made', async () => {
    const jira = {
      getIssue: vi.fn(async () => {
        throw new Error('x');
      }),
    } as unknown as JiraIssueGateway;
    const gw = gatewayOf(async () => res(200, page('component', [comp(1)])));
    const e = await resolveTwgEnrichment({ twg: gw, jira }, CONFIG, 'MC-62');
    expect(e.kind).toBe('error');
    expect(gw.request).not.toHaveBeenCalled();
  });

  it('a non-numeric work item id is refused before it can reach an ARI', async () => {
    for (const id of ['10062/../x', '1 2', '', 'abc', '1'.repeat(30)]) {
      const jira = {
        getIssue: vi.fn(async () => res(200, { id })),
      } as unknown as JiraIssueGateway;
      const gw = gatewayOf(async () => res(200, page('component', [comp(1)])));
      const e = await resolveTwgEnrichment({ twg: gw, jira }, CONFIG, 'MC-62');
      expect(e.kind, id).toBe('error');
      expect(gw.request).not.toHaveBeenCalled();
    }
  });
});

describe('operation names and query shape (pinned against the documented shape)', () => {
  it('both operations use the company_operation shape reported to avoid a silent 200 error', async () => {
    const gw = gatewayOf(async (vars) =>
      vars.queryKey === QK_IMPACTS
        ? res(200, page('component', [comp(1)]))
        : res(200, page('team', [TEAM])),
    );
    await resolveTwgEnrichment({ twg: gw, jira: jiraOk(), now: NOW }, CONFIG, 'MC-62');
    const ops = new Set(gw.request.mock.calls.map((c) => c[2]));
    expect([...ops].sort()).toEqual([
      'scenarioforge_changeImpacts',
      'scenarioforge_componentOwners',
    ]);
    for (const op of ops) expect(op).toMatch(/^[a-z]{3,}_[A-Za-z]{4,}$/);
    for (const call of gw.request.mock.calls) {
      expect(call[0]).toContain(`query ${call[2]}(`);
      expect(call[0]).toContain('customQuery(queryKey: $queryKey, queryParams: $queryParams');
    }
  });
});

describe('origin: fixtures are never presented as live', () => {
  const analysis = { change: { key: 'MC-62' } } as ChangeAnalysis;

  it('a real gateway (no origin) yields live nodes and evidence with source, ARI and retrievedAt', async () => {
    const gw = gatewayOf(async (vars) =>
      vars.queryKey === QK_IMPACTS
        ? res(200, page('component', [comp(1)]))
        : res(200, page('team', [TEAM])),
    );
    const e = await resolveTwgEnrichment({ twg: gw, jira: jiraOk(), now: NOW }, CONFIG, 'MC-62');
    const x = twgGraphExtras(analysis, e);
    expect(x.nodes?.every((n) => n.origin === 'live' && n.source === 'teamwork-graph')).toBe(true);
    const impacts = x.edges?.find((edge) => edge.kind === 'change-impacts-service');
    expect(impacts?.source).toBe('teamwork-graph');
    expect(impacts?.evidence[0]).toMatchObject({
      origin: 'live',
      kind: 'teamwork-graph',
      excerpt: comp(1),
      retrievedAt: '2026-11-16T12:00:00.000Z',
    });
    expect(impacts?.evidence[0]?.title).toContain(`ari:cloud:jira:${CLOUD}:issue/10062`);
    const owns = x.edges?.find((edge) => edge.kind === 'team-owns-service');
    expect(owns?.evidence[0]).toMatchObject({
      excerpt: TEAM,
      retrievedAt: '2026-11-16T12:00:00.000Z',
    });
    expect(owns?.evidence[0]?.title).toContain(comp(1));
    expect(x.sources?.[0]?.detail).not.toContain('Synthetic');
  });

  it('a fixture gateway must declare demo, and then everything is labelled synthetic', async () => {
    const gw = gatewayOf(
      async (vars) =>
        vars.queryKey === QK_IMPACTS
          ? res(200, page('component', [comp(1)]))
          : res(200, page('team', [TEAM])),
      'demo',
    );
    const e = await resolveTwgEnrichment({ twg: gw, jira: jiraOk(), now: NOW }, CONFIG, 'MC-62');
    expect(e).toMatchObject({ kind: 'read', origin: 'demo' });
    const x = twgGraphExtras(analysis, e);
    expect(x.nodes?.map((n) => n.origin)).toEqual(['demo', 'demo']);
    expect(x.edges?.every((edge) => edge.evidence.every((ev) => ev.origin === 'demo'))).toBe(true);
    expect(x.sources?.[0]?.detail).toMatch(/^Synthetic fixture, not a live Teamwork Graph read\./);
  });

  it('a fixture gateway that fails is labelled too', () => {
    const e: TwgEnrichment = {
      kind: 'read',
      origin: 'demo',
      issueKey: 'MC-62',
      issueAri: `ari:cloud:jira:${CLOUD}:issue/1`,
      impacts: {
        status: 'error',
        reason: 'HTTP 500',
        query: 'q',
        retrievedAt: NOW().toISOString(),
      },
      owners: [],
    };
    expect(twgGraphExtras(analysis, e).sources?.[0]?.detail).toMatch(/^Synthetic fixture/);
  });

  it('node ids stay deterministic for the same ARIs', () => {
    expect(twgServiceNodeId(comp(1))).toBe(`service:${comp(1)}`);
    expect(twgTeamNodeId(TEAM)).toBe(`team:${TEAM}`);
  });
});

describe('absent data is Not assessed with a reason', () => {
  const analysis = { change: { key: 'MC-62' } } as ChangeAnalysis;

  it('every non-ok owner call becomes an unassessed link with a reason; none becomes an edge', async () => {
    const outcomes = [
      res(200, page('team', [])),
      res(403),
      res(429),
      res(500),
      res(200, { errors: [{ extensions: { code: 'NOT_OWNER' } }] }),
    ];
    let i = 0;
    const gw = gatewayOf(async (vars) =>
      vars.queryKey === QK_IMPACTS
        ? res(200, page('component', [comp(1), comp(2), comp(3), comp(4), comp(5)]))
        : outcomes[i++ % outcomes.length]!,
    );
    const e = await resolveTwgEnrichment({ twg: gw, jira: jiraOk(), now: NOW }, CONFIG, 'MC-62');
    const x = twgGraphExtras(analysis, e);
    expect(x.edges?.filter((edge) => edge.kind === 'team-owns-service')).toHaveLength(0);
    // The 429 stops later calls, so some owners are "skipped", still unassessed with a reason.
    const unassessed = x.unassessed ?? [];
    expect(unassessed.length).toBe(5);
    for (const u of unassessed) {
      expect(u.source).toBe('teamwork-graph');
      expect(u.expected).toBe('team');
      expect(u.reason.length).toBeGreaterThan(10);
    }
  });

  it('with no owners entry for a returned service the team is Not assessed, not missing', () => {
    const e: TwgEnrichment = {
      kind: 'read',
      issueKey: 'MC-62',
      issueAri: 'ari:cloud:jira:c:issue/1',
      impacts: {
        status: 'ok',
        rows: [{ ari: comp(1) }],
        truncated: false,
        query: 'q',
        retrievedAt: NOW().toISOString(),
      },
      owners: [],
    };
    const x = twgGraphExtras(analysis, e);
    expect(x.unassessed?.[0]).toMatchObject({
      from: twgServiceNodeId(comp(1)),
      expected: 'team',
      source: 'teamwork-graph',
    });
    expect(x.unassessed?.[0]?.reason).toContain('was not queried');
  });
});
