import { describe, expect, it, vi } from 'vitest';
import type { TwgCall } from '../shared/graph/twg';
import type { IntelSectionResult } from '../shared/graph/twgIntel';
import { composeIntelView } from '../shared/graph/twgIntelView';
import { teamworkGraphPagesView } from '../shared/graph/twgView';
import { engineeringFindings } from '../shared/graph/twgEngineering';
import { getTeamworkGraph } from '../src/graph/getTeamworkGraph';
import { budgetedGateway } from '../src/twg/budget';
import type { JiraIssueGateway } from '../src/jira/client';
import type { TeamworkGraphGateway, TwgConfig, TwgResponse } from '../src/twg/gateway';
import { BUDGET_STATUS, readPage } from '../src/twg/gateway';

/** Fixes from the independent review of the recovery-intelligence integration. */
const AT = '2026-11-18T10:00:00.000Z';
const res = (status: number, body: unknown = {}): TwgResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});
const conn = (field: string, nodes: Array<Record<string, unknown>>) => ({
  data: { [field]: { edges: nodes.map((node) => ({ node })), pageInfo: { hasNextPage: false } } },
});

describe('review fix: synthetic engineering data is never "observed"', () => {
  it('a demo-origin pull request or deployment finding has observed: false', () => {
    const ok = (query: string, ari: string): TwgCall => ({
      status: 'ok',
      query,
      retrievedAt: AT,
      input: 'issue',
      origin: 'demo',
      truncated: false,
      rows: [{ ari }],
    });
    const result: Pick<IntelSectionResult, 'calls' | 'origin'> = {
      origin: 'demo',
      calls: [
        {
          spec: 'jiraWorkItemLinkedExternalPullRequests',
          input: 'issue',
          call: ok(
            'jiraWorkItemLinkedExternalPullRequests',
            'ari:cloud:bitbucket:s:pull-request/1',
          ),
        },
        {
          spec: 'jiraWorkItemLinkedExternalDeployments',
          input: 'issue',
          call: ok('jiraWorkItemLinkedExternalDeployments', 'ari:cloud:jira:s:deployment/1'),
        },
      ],
    };
    const findings = engineeringFindings(result);
    expect(findings.length).toBeGreaterThan(0);
    for (const f of findings) expect(f.observed).toBe(false);
  });
});

describe('review fix: one request-wide budget', () => {
  it('past the deadline no call is made; the gateway reports it as Not queried', async () => {
    let now = 0;
    const inner = { request: vi.fn(async () => res(200, {})) };
    const gw = budgetedGateway(inner, { deadlineAt: 100, clock: () => now });
    await gw.request('q', {}, 'op');
    now = 100;
    const skipped = await gw.request('q', {}, 'op');
    expect(inner.request).toHaveBeenCalledTimes(1);
    expect(skipped.status).toBe(BUDGET_STATUS);
    const page = await readPage(skipped, {
      query: 'op',
      retrievedAt: AT,
      input: 'x',
      origin: 'live',
    });
    expect(page).toMatchObject({
      status: 'error',
      cause: 'skipped',
      reason: expect.stringMatching(/^Not queried/),
    });
  });

  it('one HTTP 429 stops every later call in the view, across sections', async () => {
    let n = 0;
    const inner = { request: vi.fn(async () => (++n === 2 ? res(429) : res(200, {}))) };
    const gw = budgetedGateway(inner, { deadlineAt: Number.MAX_SAFE_INTEGER });
    for (let i = 0; i < 5; i++) await gw.request('q', {}, 'op');
    expect(inner.request).toHaveBeenCalledTimes(2);
    expect(gw.stopped()).toBe(true);
  });
});

describe('review fix: extended queries are off unless SF_TWG_EXTENDED=enabled', () => {
  const echo = res(200, { data: { echo: 'scenarioforge' } });
  const U = 'ari:cloud:identity::user/712020:al';
  const gateway = () => {
    const request = vi.fn(async (_q: string, _v: Record<string, unknown>, op: string) => {
      if (op === 'scenarioforge_echo') return echo;
      const field = op.replace(/^scenarioforge_/, '');
      if (field === 'confluencePageContributors' || field === 'confluencePageCreator')
        return res(200, conn(field, [{ __typename: 'AtlassianUser', id: U, name: 'Al' }]));
      return res(200, conn(field, []));
    });
    return { request } satisfies TeamworkGraphGateway;
  };
  const jira = {
    getIssue: vi.fn(async () => res(200, { id: '10062' })),
  } as unknown as JiraIssueGateway;
  const base: TwgConfig = {
    flag: 'enabled',
    impactsKey: undefined,
    ownersKey: undefined,
    cloudId: 'c1',
  };
  const ops = (gw: ReturnType<typeof gateway>) => gw.request.mock.calls.map((c) => c[2]);

  it('off: page creator runs (same scopes); team membership and Jira engineering queries never run', async () => {
    const gw = gateway();
    const r = await getTeamworkGraph({ twg: gw, jira }, base, {
      issueKey: 'MC-62',
      pageIds: ['98305'],
    });
    expect(r.ok && r.data.status).toBe('connected');
    expect(ops(gw)).toContain('scenarioforge_confluencePageCreator');
    expect(
      ops(gw).some((o) => /atlassianUserInTeams|jiraWorkItemLinkedExternal/.test(String(o))),
    ).toBe(false);
    expect(jira.getIssue).not.toHaveBeenCalled();
  });

  it('on: team membership and the engineering queries run', async () => {
    const gw = gateway();
    await getTeamworkGraph(
      { twg: gw, jira },
      { ...base, extended: 'enabled' },
      {
        issueKey: 'MC-62',
        pageIds: ['98305'],
      },
    );
    expect(ops(gw)).toContain('scenarioforge_atlassianUserInTeams');
    expect(ops(gw).some((o) => /jiraWorkItemLinkedExternal/.test(String(o)))).toBe(true);
  });
});

describe('review fix: failed engineering reads become Not assessed links', () => {
  it('a not-permitted pull-request read is a gap on the change, not silence', () => {
    const base = teamworkGraphPagesView('MC-62', {
      kind: 'read',
      origin: 'live',
      pages: [
        {
          pageId: '98305',
          pageAri: 'ari:cloud:confluence:c1:page/98305',
          calls: {
            confluencePageContributors: {
              status: 'ok',
              query: 'confluencePageContributors',
              retrievedAt: AT,
              input: 'p',
              origin: 'live',
              truncated: false,
              rows: [{ ari: 'ari:cloud:identity::user/712020:al', name: 'Al' }],
            },
            confluencePageOwners: {
              status: 'empty',
              query: 'confluencePageOwners',
              retrievedAt: AT,
              input: 'p',
              origin: 'live',
            },
            confluencePageLinkedConfluencePages: {
              status: 'empty',
              query: 'confluencePageLinkedConfluencePages',
              retrievedAt: AT,
              input: 'p',
              origin: 'live',
            },
          },
        },
      ],
    });
    const engineering: IntelSectionResult = {
      section: 'engineering',
      origin: 'live',
      calls: [
        {
          spec: 'jiraWorkItemLinkedExternalPullRequests',
          input: 'issue',
          call: {
            status: 'not-permitted',
            query: 'jiraWorkItemLinkedExternalPullRequests',
            retrievedAt: AT,
            input: 'issue',
            origin: 'live',
            reason: 'HTTP 403',
          },
        },
      ],
      nodes: [],
      edges: [],
      unassessed: [],
    };
    const v = composeIntelView(base, [engineering], []);
    expect(v.graph!.unassessed).toContainEqual(
      expect.objectContaining({
        from: 'change:MC-62',
        expected: 'pull-request',
        source: 'teamwork-graph',
      }),
    );
    expect(v.incomplete).toBe(true);
  });
});

describe('section states: not queried is never reported as "returned nothing"', () => {
  const call = (status: 'ok' | 'empty' | 'not-permitted' | 'error', cause?: 'skipped'): TwgCall =>
    status === 'ok'
      ? {
          status,
          query: 'q',
          retrievedAt: AT,
          input: 'x',
          origin: 'live',
          truncated: false,
          rows: [{ ari: 'ari:cloud:x:y/1' }],
        }
      : status === 'empty'
        ? { status, query: 'q', retrievedAt: AT, input: 'x', origin: 'live' }
        : {
            status,
            query: 'q',
            retrievedAt: AT,
            input: 'x',
            origin: 'live',
            reason: 'r',
            ...(cause ? { cause } : {}),
          };

  it.each([
    [[], 'deliberately off', 'not-queried'],
    [[call('ok')], undefined, 'results'],
    [[call('ok'), call('error')], undefined, 'partial'],
    [[call('empty')], undefined, 'no-results'],
    [[call('not-permitted')], undefined, 'permission-required'],
    [[call('error')], undefined, 'unavailable'],
    [[call('error', 'skipped')], undefined, 'not-queried'],
  ] as const)('%j (%s) → %s', async (calls, why, state) => {
    const { sectionState } = await import('../shared/graph/twgIntelView');
    expect(sectionState([...calls], why).state).toBe(state);
  });

  it('with the extended queries off, engineering is "not queried" with the scope reason', async () => {
    const echo = res(200, { data: { echo: 'scenarioforge' } });
    const gw = {
      request: vi.fn(async (_q: string, _v: Record<string, unknown>, op: string) => {
        if (op === 'scenarioforge_echo') return echo;
        const field = op.replace(/^scenarioforge_/, '');
        return field === 'confluencePageContributors'
          ? res(
              200,
              conn(field, [
                {
                  __typename: 'AtlassianUser',
                  id: 'ari:cloud:identity::user/712020:al',
                  name: 'Al',
                },
              ]),
            )
          : res(200, conn(field, []));
      }),
    } satisfies TeamworkGraphGateway;
    const jira = { getIssue: vi.fn() } as unknown as JiraIssueGateway;
    const r = await getTeamworkGraph(
      { twg: gw, jira },
      { flag: 'enabled', impactsKey: undefined, ownersKey: undefined, cloudId: 'c1' },
      { issueKey: 'MC-62', pageIds: ['98305'] },
    );
    if (!r.ok) throw new Error('expected ok');
    expect(r.data.sectionStates.engineering.state).toBe('not-queried');
    expect(r.data.sectionStates.engineering.reason).toMatch(
      /scopes this environment has not been granted/,
    );
    expect(r.data.sectionStates.people.state).toBe('results');
    expect(r.data.sectionStates.documentation.state).toBe('no-results');
  });
});

describe('final review fixes: section states never overclaim', () => {
  const okCut: TwgCall = {
    status: 'ok',
    query: 'q',
    retrievedAt: AT,
    input: 'x',
    origin: 'live',
    truncated: true,
    rows: [{ ari: 'ari:cloud:x:y/1' }],
  };
  const emptyCall: TwgCall = {
    status: 'empty',
    query: 'q',
    retrievedAt: AT,
    input: 'x',
    origin: 'live',
  };
  const err: TwgCall = {
    status: 'error',
    query: 'q',
    retrievedAt: AT,
    input: 'x',
    origin: 'live',
    reason: 'HTTP 500',
  };
  const skipped: TwgCall = { ...err, cause: 'skipped' } as TwgCall;

  it('truncated results are partial, not complete', async () => {
    const { sectionState } = await import('../shared/graph/twgIntelView');
    expect(sectionState([okCut]).state).toBe('partial');
  });

  it('an empty answer plus a failure or a skip is partial, never "not queried" or "unavailable"', async () => {
    const { sectionState } = await import('../shared/graph/twgIntelView');
    expect(sectionState([emptyCall, err]).state).toBe('partial');
    expect(sectionState([emptyCall, skipped]).state).toBe('partial');
  });

  it('a section that failed before any call is unavailable with its reason, never "nothing to ask"', () => {
    const base = teamworkGraphPagesView('MC-62', { kind: 'read', origin: 'live', pages: [] });
    const v = composeIntelView(base, [], [], {
      failed: { people: 'No usable site or page id for Teamwork Graph.' },
    });
    expect(v.sectionStates.people).toEqual({
      state: 'unavailable',
      reason: 'No usable site or page id for Teamwork Graph.',
    });
  });
});

describe('review fix: a rate limit inside an HTTP 200 also stops the whole view', () => {
  it('GraphQL errors[] classified as rate limited stop later calls across sections', async () => {
    let n = 0;
    const limited = {
      errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATE_LIMITED' } }],
    };
    const inner = { request: vi.fn(async () => (++n === 2 ? res(200, limited) : res(200, {}))) };
    const gw = budgetedGateway(inner, { deadlineAt: Number.MAX_SAFE_INTEGER });
    await gw.request('q', {}, 'op');
    const second = await gw.request('q', {}, 'op');
    // The caller still sees the same body and classifies it itself.
    expect(await second.json()).toEqual(limited);
    for (let i = 0; i < 3; i++) {
      expect((await gw.request('q', {}, 'op')).status).toBe(BUDGET_STATUS);
    }
    expect(inner.request).toHaveBeenCalledTimes(2);
    expect(gw.stopped()).toBe(true);
  });

  it('other GraphQL errors and unreadable bodies do not stop the view and are passed through', async () => {
    const schema = { errors: [{ message: 'Cannot query field "x"' }] };
    const bad: TwgResponse = {
      ok: true,
      status: 200,
      json: async () => {
        throw new Error('bad json');
      },
    };
    let n = 0;
    const inner = { request: vi.fn(async () => (++n === 1 ? res(200, schema) : bad)) };
    const gw = budgetedGateway(inner, { deadlineAt: Number.MAX_SAFE_INTEGER });
    expect(await (await gw.request('q', {}, 'op')).json()).toEqual(schema);
    await expect((await gw.request('q', {}, 'op')).json()).rejects.toThrow('bad json');
    expect(gw.stopped()).toBe(false);
  });
});

describe('review fix: a refusal is never reported as "not queried"', () => {
  const base = { query: 'q', retrievedAt: AT, input: 'x', origin: 'live' as const };
  const refused: TwgCall = { ...base, status: 'not-permitted', reason: 'HTTP 403' };
  const skip: TwgCall = { ...base, status: 'error', reason: 'r', cause: 'skipped' } as TwgCall;
  const fail: TwgCall = { ...base, status: 'error', reason: 'HTTP 500' };
  it('refused + skipped is permission-required and names the skips', async () => {
    const { sectionState } = await import('../shared/graph/twgIntelView');
    const s = sectionState([refused, skip]);
    expect(s.state).toBe('permission-required');
    expect(s.reason).toMatch(/1 of these reads/);
    expect(s.reason).toMatch(/not queried/);
  });
  it('only skipped stays not-queried; failed + skipped is unavailable', async () => {
    const { sectionState } = await import('../shared/graph/twgIntelView');
    expect(sectionState([skip, skip]).state).toBe('not-queried');
    expect(sectionState([fail, skip]).state).toBe('unavailable');
  });
});

describe('final review: a refusal mixed with a failure is still named', () => {
  const base = { query: 'q', retrievedAt: AT, input: 'x', origin: 'live' as const };
  it('refused + HTTP 500 is unavailable and says a read was not permitted', async () => {
    const { sectionState } = await import('../shared/graph/twgIntelView');
    const s = sectionState([
      { ...base, status: 'not-permitted', reason: 'HTTP 403' },
      { ...base, status: 'error', reason: 'HTTP 500' },
    ] as TwgCall[]);
    expect(s.state).toBe('unavailable');
    expect(s.reason).toMatch(/did not permit 1 read\./);
  });
});
