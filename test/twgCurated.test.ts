import { createLimiter } from '../src/twg/limit';
import { describe, expect, it, vi } from 'vitest';
import type { PageEnrichment, TwgCall } from '../shared/graph/twg';
import { teamworkGraphPagesView, wikiPath } from '../shared/graph/twgView';
import { getTeamworkGraph } from '../src/graph/getTeamworkGraph';
import type { JiraIssueGateway } from '../src/jira/client';
import {
  confluencePageAri,
  curatedQueryText,
  ECHO_QUERY,
  MAX_TWG_PAGES,
  resolvePageEnrichment,
  runCuratedQuery,
  runEcho,
} from '../src/twg/curated';
import type { TeamworkGraphGateway, TwgConfig, TwgResponse } from '../src/twg/gateway';
import { safeGraphqlMessage } from '../src/twg/gateway';

/**
 * Curated Teamwork Graph page queries (no Compass): echo diagnostic, page
 * ARIs, classification, and the Teamwork Graph view. Fake gateways only;
 * nothing here is a live Teamwork Graph read.
 */
const AT = '2026-11-17T12:00:00.000Z';
const NOW = () => new Date(AT);
const CLOUD = 'cloud-1';
const PAGE_ARI = 'ari:cloud:confluence:cloud-1:page/98305';
const U1 = 'ari:cloud:identity::user/712020:aaaa';
const U2 = 'ari:cloud:identity::user/712020:bbbb';
const LINKED = 'ari:cloud:confluence:cloud-1:page/77';

const res = (status: number, body: unknown = {}): TwgResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});
const conn = (field: string, nodes: Array<Record<string, unknown>>, hasNextPage = false) => ({
  data: { [field]: { edges: nodes.map((node) => ({ node })), pageInfo: { hasNextPage } } },
});
const echoOk = res(200, { data: { echo: 'scenarioforge' } });

/** Fake gateway answering by operation name. */
function gateway(answers: Record<string, TwgResponse | ((q: string) => TwgResponse)>) {
  const request = vi.fn(async (query: string, _v: Record<string, unknown>, op: string) => {
    const a = answers[op];
    if (!a) return res(500);
    return typeof a === 'function' ? a(query) : a;
  });
  return { request } satisfies TeamworkGraphGateway;
}

describe('confluencePageAri', () => {
  it('builds the documented page ARI', () => {
    expect(confluencePageAri(CLOUD, '98305')).toBe(PAGE_ARI);
  });
  it.each([
    [CLOUD, '98305/../x'],
    [CLOUD, 'abc'],
    [CLOUD, ''],
    ['cloud:1', '1'],
    ['', '1'],
    [undefined, '1'],
    [CLOUD, 1],
  ])('refuses %j / %j (nothing is interpolated)', (cloud, page) => {
    expect(confluencePageAri(cloud, page)).toBeNull();
  });
});

describe('query text', () => {
  it('uses the documented curated fields with first under the cap', () => {
    const q = curatedQueryText('confluencePageContributors');
    expect(q).toContain('confluencePageContributors(id: $id, first: 10)');
    expect(q).toContain('pageInfo { hasNextPage endCursor }');
  });

  // Live 2026-11-17: all three were rejected (ValidationError) because each query
  // spread fragments on both AtlassianUser and ConfluencePage. A fragment on a type
  // the node can never be is a GraphQL validation error.
  it.each([
    ['confluencePageContributors', 'AtlassianUser', 'ConfluencePage'],
    ['confluencePageOwners', 'AtlassianUser', 'ConfluencePage'],
    ['confluencePageLinkedConfluencePages', 'ConfluencePage', 'AtlassianUser'],
  ] as const)('%s selects only its own type (%s), never %s, in both forms', (field, own, other) => {
    for (const withNames of [true, false]) {
      const q = curatedQueryText(field, withNames);
      expect(q).toContain(`... on ${own} {`);
      expect(q).not.toContain(other);
      expect(q.match(/\.\.\. on /g)).toHaveLength(1);
    }
  });

  it('display fields are only the documented ones, and absent from the ids-only form', () => {
    expect(curatedQueryText('confluencePageOwners')).toContain('... on AtlassianUser { id name }');
    expect(curatedQueryText('confluencePageLinkedConfluencePages')).toContain(
      '... on ConfluencePage { id title webUrl }',
    );
    expect(curatedQueryText('confluencePageOwners', false)).toContain(
      '... on AtlassianUser { id }',
    );
    expect(curatedQueryText('confluencePageLinkedConfluencePages', false)).toContain(
      '... on ConfluencePage { id }',
    );
  });
  it('echo is the documented connectivity query', () => {
    expect(ECHO_QUERY).toContain('echo(myString: "scenarioforge")');
  });
});

describe('runEcho (diagnostic)', () => {
  it('ok only when the exact string comes back', async () => {
    expect(await runEcho(gateway({ scenarioforge_echo: echoOk }))).toEqual({ status: 'ok' });
    expect(
      (await runEcho(gateway({ scenarioforge_echo: res(200, { data: { echo: 'x' } }) }))).status,
    ).toBe('error');
  });
  it('403 is not permitted; 500 and a GraphQL error are errors', async () => {
    expect((await runEcho(gateway({ scenarioforge_echo: res(403) }))).status).toBe('not-permitted');
    expect((await runEcho(gateway({ scenarioforge_echo: res(500) }))).status).toBe('error');
    const gql = res(200, { errors: [{ message: 'boom', extensions: { code: 'INTERNAL' } }] });
    expect(await runEcho(gateway({ scenarioforge_echo: gql }))).toMatchObject({ status: 'error' });
  });
  it('a hung call times out instead of waiting forever', async () => {
    const hung: TeamworkGraphGateway = { request: () => new Promise<TwgResponse>(() => undefined) };
    expect(await runEcho(hung, 5)).toMatchObject({
      status: 'error',
      reason: expect.stringMatching(/in time/),
    });
  });
});

describe('runCuratedQuery', () => {
  const op = 'scenarioforge_confluencePageContributors';
  it('returns validated rows with names, sorted, and flags more pages', async () => {
    const gw = gateway({
      [op]: res(
        200,
        conn(
          'confluencePageContributors',
          [
            { __typename: 'AtlassianUser', id: U2, name: 'Bea' },
            { __typename: 'AtlassianUser', id: U1, name: ' Al\n' },
          ],
          true,
        ),
      ),
    });
    const call = await runCuratedQuery(gw, 'confluencePageContributors', PAGE_ARI, NOW);
    expect(call).toMatchObject({ status: 'ok', truncated: true, input: PAGE_ARI });
    expect(call.status === 'ok' && call.rows).toEqual([
      { ari: U1, name: 'Al' },
      { ari: U2, name: 'Bea' },
    ]);
  });
  it('a row of the wrong type is ignored; only wrong rows is an error, not empty', async () => {
    const gw = gateway({
      [op]: res(200, conn('confluencePageContributors', [{ id: LINKED }, { id: '<script>' }])),
    });
    const call = await runCuratedQuery(gw, 'confluencePageContributors', PAGE_ARI, NOW);
    expect(call).toMatchObject({
      status: 'error',
      reason: expect.stringMatching(/none had a valid id/),
    });
  });
  it('no rows is empty', async () => {
    const gw = gateway({ [op]: res(200, conn('confluencePageContributors', [])) });
    expect((await runCuratedQuery(gw, 'confluencePageContributors', PAGE_ARI, NOW)).status).toBe(
      'empty',
    );
  });
  it('a schema rejection of the display fields retries once with ids only', async () => {
    const gw = gateway({
      [op]: (q) =>
        q.includes('{ id name }')
          ? res(200, {
              errors: [
                {
                  message: "Cannot query field 'name'",
                  extensions: { code: 'GRAPHQL_VALIDATION_FAILED' },
                },
              ],
            })
          : res(200, conn('confluencePageContributors', [{ id: U1 }])),
    });
    const call = await runCuratedQuery(gw, 'confluencePageContributors', PAGE_ARI, NOW);
    expect(call.status === 'ok' && call.rows).toEqual([{ ari: U1 }]);
    expect(gw.request).toHaveBeenCalledTimes(2);
  });
  it('401/403 is not-permitted; 429 is rate-limited and not retried', async () => {
    expect(
      (
        await runCuratedQuery(
          gateway({ [op]: res(403) }),
          'confluencePageContributors',
          PAGE_ARI,
          NOW,
        )
      ).status,
    ).toBe('not-permitted');
    const limited = gateway({ [op]: res(429) });
    const call = await runCuratedQuery(limited, 'confluencePageContributors', PAGE_ARI, NOW);
    expect(call).toMatchObject({ status: 'error', cause: 'rate-limited' });
    expect(limited.request).toHaveBeenCalledTimes(1);
  });
  it('sends only the page ARI as a variable (no account id, nothing from the caller)', async () => {
    const gw = gateway({ [op]: res(200, conn('confluencePageContributors', [])) });
    await runCuratedQuery(gw, 'confluencePageContributors', PAGE_ARI, NOW);
    expect(gw.request.mock.calls[0]![1]).toEqual({ id: PAGE_ARI });
  });
});

describe('resolvePageEnrichment', () => {
  const on = { flag: 'enabled', cloudId: CLOUD };
  const all = (contributors: TwgResponse, owners: TwgResponse, linked: TwgResponse) =>
    gateway({
      scenarioforge_echo: echoOk,
      scenarioforge_confluencePageContributors: contributors,
      scenarioforge_confluencePageOwners: owners,
      scenarioforge_confluencePageLinkedConfluencePages: linked,
    });

  it('flag off: not connected and no call at all', async () => {
    const gw = all(res(200), res(200), res(200));
    expect(
      (await resolvePageEnrichment({ twg: gw }, { flag: undefined, cloudId: CLOUD }, ['98305']))
        .kind,
    ).toBe('not-connected');
    expect(gw.request).not.toHaveBeenCalled();
  });
  it('a bad page or site id: error and no call', async () => {
    const gw = all(res(200), res(200), res(200));
    expect((await resolvePageEnrichment({ twg: gw }, on, ['9/1'])).kind).toBe('error');
    expect(
      (await resolvePageEnrichment({ twg: gw }, { flag: 'enabled', cloudId: 'a b' }, ['1'])).kind,
    ).toBe('error');
    expect(gw.request).not.toHaveBeenCalled();
  });
  it('a failed echo stops before any relationship query', async () => {
    const gw = gateway({ scenarioforge_echo: res(403) });
    const r = await resolvePageEnrichment({ twg: gw }, on, ['98305']);
    expect(r).toMatchObject({ kind: 'echo-failed', status: 'not-permitted' });
    expect(gw.request).toHaveBeenCalledTimes(1);
  });
  it('runs echo then three queries per page, at most MAX_TWG_PAGES pages', async () => {
    const empty = (f: string) => res(200, conn(f, []));
    const gw = all(
      empty('confluencePageContributors'),
      empty('confluencePageOwners'),
      empty('confluencePageLinkedConfluencePages'),
    );
    const r = await resolvePageEnrichment({ twg: gw }, on, ['1', '2', '3', '4']);
    expect(r.kind === 'read' && r.pages.map((p) => p.pageId)).toEqual(['1', '2', '3']);
    expect(gw.request).toHaveBeenCalledTimes(1 + 3 * MAX_TWG_PAGES);
  });
  it('a rate limit marks every later call not queried, without calling', async () => {
    const gw = all(res(429), res(200), res(200));
    // One call at a time, so every call after the 429 is one not yet started.
    const r = await resolvePageEnrichment({ twg: gw, limiter: createLimiter(1) }, on, ['1', '2']);
    if (r.kind !== 'read') throw new Error(r.kind);
    expect(r.pages[0]!.calls.confluencePageOwners).toMatchObject({
      status: 'error',
      cause: 'skipped',
    });
    expect(r.pages[1]!.calls.confluencePageContributors).toMatchObject({ cause: 'skipped' });
    expect(gw.request).toHaveBeenCalledTimes(2); // echo + the rate-limited call
  });
});

describe('teamworkGraphPagesView', () => {
  const okCall = (
    query: string,
    rows: Array<{ ari: string; name?: string; url?: string }>,
  ): TwgCall => ({
    status: 'ok',
    query,
    retrievedAt: AT,
    input: PAGE_ARI,
    origin: 'live',
    truncated: false,
    rows,
  });
  const failed = (
    query: string,
    status: 'error' | 'not-permitted',
    reason = 'HTTP 403',
  ): TwgCall => ({
    status,
    query,
    retrievedAt: AT,
    input: PAGE_ARI,
    origin: 'live',
    reason,
  });
  const emptyCall = (query: string): TwgCall => ({
    status: 'empty',
    query,
    retrievedAt: AT,
    input: PAGE_ARI,
    origin: 'live',
  });
  const read = (calls: Record<string, TwgCall>): PageEnrichment => ({
    kind: 'read',
    origin: 'live',
    pages: [{ pageId: '98305', pageAri: PAGE_ARI, calls: calls as never }],
  });

  it('maps not connected, a failed echo (permission or error) and a bad id to plain statuses', () => {
    expect(teamworkGraphPagesView('MC-62', { kind: 'not-connected', detail: 'x' }).status).toBe(
      'not-connected',
    );
    expect(teamworkGraphPagesView('MC-62', { kind: 'error', detail: 'x' }).status).toBe(
      'unavailable',
    );
    const denied = teamworkGraphPagesView('MC-62', {
      kind: 'echo-failed',
      status: 'not-permitted',
      reason: 'HTTP 403',
    });
    expect(denied).toMatchObject({
      status: 'permission-required',
      connectivity: 'failed',
      graph: null,
    });
    expect(
      teamworkGraphPagesView('MC-62', { kind: 'echo-failed', status: 'error', reason: 'HTTP 500' })
        .status,
    ).toBe('unavailable');
  });

  it('every query not permitted is Permission required; all empty is Connected, nothing found', () => {
    const denied = teamworkGraphPagesView(
      'MC-62',
      read({
        confluencePageContributors: failed('confluencePageContributors', 'not-permitted'),
        confluencePageOwners: failed('confluencePageOwners', 'not-permitted'),
        confluencePageLinkedConfluencePages: failed(
          'confluencePageLinkedConfluencePages',
          'not-permitted',
        ),
      }),
    );
    expect(denied).toMatchObject({ status: 'permission-required', connectivity: 'ok' });
    const none = teamworkGraphPagesView(
      'MC-62',
      read({
        confluencePageContributors: emptyCall('confluencePageContributors'),
        confluencePageOwners: emptyCall('confluencePageOwners'),
        confluencePageLinkedConfluencePages: emptyCall('confluencePageLinkedConfluencePages'),
      }),
    );
    expect(none.status).toBe('connected-empty');
    expect(none.detail).toMatch(/not evidence that none exists/);
  });

  it('errors with no rows are Temporarily unavailable', () => {
    const v = teamworkGraphPagesView(
      'MC-62',
      read({
        confluencePageContributors: failed('confluencePageContributors', 'error', 'HTTP 500'),
        confluencePageOwners: emptyCall('confluencePageOwners'),
        confluencePageLinkedConfluencePages: emptyCall('confluencePageLinkedConfluencePages'),
      }),
    );
    expect(v.status).toBe('unavailable');
    // The failure is named and the empty answers are not lost.
    expect(v.detail).toBe('1 query failed (HTTP 500). 2 other queries returned nothing.');
  });

  describe('connected', () => {
    const v = teamworkGraphPagesView(
      'MC-62',
      read({
        confluencePageContributors: okCall('confluencePageContributors', [
          { ari: U1, name: 'Al' },
          { ari: U2 },
        ]),
        confluencePageOwners: okCall('confluencePageOwners', [{ ari: U1, name: 'Al' }]),
        confluencePageLinkedConfluencePages: failed(
          'confluencePageLinkedConfluencePages',
          'error',
          'HTTP 500',
        ),
      }),
    );
    const g = v.graph!;

    it('is connected but marked incomplete, with the failed relationship Not assessed', () => {
      expect(v).toMatchObject({
        status: 'connected',
        incomplete: true,
        people: 2,
        documents: 0,
        connectivity: 'ok',
      });
      expect(v.detail).toMatch(/could not be read/);
      expect(g.unassessed).toEqual([
        expect.objectContaining({
          from: 'page:98305',
          expected: 'linked-page',
          reason: expect.stringMatching(/HTTP 500/),
        }),
      ]);
    });

    it('the only non-Teamwork Graph edge is the labelled ScenarioForge bridge to the runbook', () => {
      const other = g.edges.filter((e) => e.source !== 'teamwork-graph');
      expect(other).toHaveLength(1);
      expect(other[0]).toMatchObject({
        kind: 'finding-reaches-page',
        source: 'm3-analysis',
        to: 'page:98305',
      });
    });

    it('a person appears once, with a contributor edge and an owner edge, never as a recovery owner', () => {
      expect(g.nodes.filter((n) => n.kind === 'person')).toHaveLength(2);
      // People have opaque ids (their ARI holds the account id).
      const al = g.nodes.find((n) => n.label === 'Al')!.id;
      expect(al).toBe('person:1');
      const kinds = g.edges
        .filter((e) => e.to === al)
        .map((e) => e.kind)
        .sort();
      expect(kinds).toEqual(['page-has-contributor', 'page-has-owner']);
      for (const e of g.edges.filter((x) => x.to === al))
        expect(e.basis).toMatch(/not a verified recovery owner/);
    });

    it('a person with no returned name gets a neutral label, never a guess', () => {
      expect(g.nodes.find((n) => n.id === 'person:2')!.label).toBe('Person (name not returned)');
    });

    it('never shows a person ARI (it holds the account id) in evidence', () => {
      const personEvidence = g.edges
        .filter((e) => e.to.startsWith('person:'))
        .flatMap((e) => e.evidence);
      for (const ev of personEvidence) {
        expect(ev.excerpt).toBeUndefined();
        expect(ev.title).toMatch(/^Teamwork Graph confluencePage/);
      }
    });
  });

  it('linked pages become documents with a same-site link only', () => {
    const v = teamworkGraphPagesView(
      'MC-62',
      read({
        confluencePageContributors: emptyCall('confluencePageContributors'),
        confluencePageOwners: emptyCall('confluencePageOwners'),
        confluencePageLinkedConfluencePages: okCall('confluencePageLinkedConfluencePages', [
          {
            ari: LINKED,
            name: 'RB-AUTH-02',
            url: 'https://example.atlassian.net/wiki/spaces/X/pages/77',
          },
        ]),
      }),
    );
    const doc = v.graph!.nodes.find((n) => n.kind === 'document')!;
    expect(doc).toMatchObject({
      label: 'RB-AUTH-02',
      path: '/wiki/spaces/X/pages/77',
      source: 'teamwork-graph',
    });
    expect(wikiPath('https://evil.example/wiki/x')).toBeUndefined();
    expect(wikiPath('https://example.atlassian.net/compass/x')).toBeUndefined();
  });
});

describe('getTeamworkGraph resolver with page ids', () => {
  const jira = { getIssue: vi.fn() } as unknown as JiraIssueGateway;
  const on: TwgConfig = {
    flag: 'enabled',
    impactsKey: undefined,
    ownersKey: undefined,
    cloudId: CLOUD,
  };

  it.each([
    [{ issueKey: 'MC-62', pageIds: 'nope' }],
    [{ issueKey: 'MC-62', pageIds: ['1', '2', '3', '4'] }],
    [{ issueKey: 'MC-62', pageIds: ['1/2'] }],
    [{ issueKey: 'MC-62', pageIds: [1] }],
  ])('rejects malformed page ids without a call: %j', async (payload) => {
    const request = vi.fn();
    const r = await getTeamworkGraph({ twg: { request }, jira }, on, payload);
    expect(r.ok).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  it('without Compass query keys the Compass queries are never called (and Jira is not read)', async () => {
    const gw = gateway({
      scenarioforge_echo: echoOk,
      scenarioforge_confluencePageContributors: res(
        200,
        conn('confluencePageContributors', [{ id: U1, name: 'Al' }]),
      ),
      scenarioforge_confluencePageOwners: res(200, conn('confluencePageOwners', [])),
      scenarioforge_confluencePageLinkedConfluencePages: res(
        200,
        conn('confluencePageLinkedConfluencePages', []),
      ),
    });
    const r = await getTeamworkGraph({ twg: gw, jira }, on, {
      issueKey: 'MC-62',
      pageIds: ['98305', '98305'],
    });
    expect(r.ok && r.data.status).toBe('connected');
    const ops = gw.request.mock.calls.map((c) => c[2] as string);
    // Compass (persisted queries) is never asked without its keys.
    expect(ops).not.toContain('scenarioforge_changeImpacts');
    expect(ops).not.toContain('scenarioforge_componentOwners');
    // The duplicate page id is asked once, and owners/contributors are read once
    // (the people section reuses the page reads instead of asking again).
    expect(ops.filter((o) => o === 'scenarioforge_confluencePageContributors')).toHaveLength(1);
    expect(ops.filter((o) => o === 'scenarioforge_confluencePageOwners')).toHaveLength(1);
    expect(ops.filter((o) => o === 'scenarioforge_echo')).toHaveLength(1);
    // Jira is read only for the engineering section's issue id (fields=none), never otherwise.
    for (const call of vi.mocked(jira.getIssue).mock.calls) {
      expect(String(call[1])).toBe('fields=none');
    }
    // No account id anywhere in what the browser receives.
    expect(JSON.stringify(r.ok && r.data)).not.toContain('identity::user');
  });
});

describe('review fixes: privacy and honest statuses', () => {
  const PAGE = 'ari:cloud:confluence:cloud-1:page/98305';
  const ok = (query: string, rows: Array<{ ari: string; name?: string }>): TwgCall => ({
    status: 'ok',
    query,
    retrievedAt: AT,
    input: PAGE,
    origin: 'live',
    truncated: false,
    rows,
  });
  const st = (query: string, status: 'empty' | 'not-permitted'): TwgCall =>
    status === 'empty'
      ? { status, query, retrievedAt: AT, input: PAGE, origin: 'live' }
      : { status, query, retrievedAt: AT, input: PAGE, origin: 'live', reason: 'HTTP 403' };
  const page = (calls: Record<string, TwgCall>): PageEnrichment => ({
    kind: 'read',
    origin: 'live',
    pages: [{ pageId: '98305', pageAri: PAGE, calls: calls as never }],
  });

  it('no user ARI or account id appears anywhere in the view sent to the browser', () => {
    const v = teamworkGraphPagesView(
      'MC-62',
      page({
        confluencePageContributors: ok('confluencePageContributors', [
          { ari: U1, name: 'Al' },
          { ari: U2 },
        ]),
        confluencePageOwners: ok('confluencePageOwners', [{ ari: U1 }]),
        confluencePageLinkedConfluencePages: st('confluencePageLinkedConfluencePages', 'empty'),
      }),
    );
    const raw = JSON.stringify(v);
    expect(raw).not.toContain('identity::user');
    expect(raw).not.toContain('712020');
    expect(v.people).toBe(2);
  });

  it('no runbook page: says nothing was queried, never "returned none"', () => {
    const v = teamworkGraphPagesView('MC-62', { kind: 'read', origin: 'live', pages: [] });
    expect(v.status).toBe('connected-empty');
    expect(v.detail).toMatch(/nothing was queried/);
    expect(v.detail).not.toMatch(/returned no/);
  });

  it('not permitted mixed with empty keeps the empty answers in the detail', () => {
    const v = teamworkGraphPagesView(
      'MC-62',
      page({
        confluencePageContributors: st('confluencePageContributors', 'not-permitted'),
        confluencePageOwners: st('confluencePageOwners', 'empty'),
        confluencePageLinkedConfluencePages: st('confluencePageLinkedConfluencePages', 'empty'),
      }),
    );
    expect(v.status).toBe('permission-required');
    expect(v.detail).toBe(
      '1 query was not permitted (HTTP 403). 2 other queries returned nothing.',
    );
  });

  it('a failed Compass owners call marks a connected view incomplete', () => {
    const COMP = 'ari:cloud:compass:cloud-1:component/x/a';
    const v = teamworkGraphPagesView(
      'MC-62',
      page({
        confluencePageContributors: ok('confluencePageContributors', [{ ari: U1 }]),
        confluencePageOwners: st('confluencePageOwners', 'empty'),
        confluencePageLinkedConfluencePages: st('confluencePageLinkedConfluencePages', 'empty'),
      }),
      {
        kind: 'read',
        issueKey: 'MC-62',
        issueAri: 'ari:cloud:jira:cloud-1:issue/1',
        impacts: {
          status: 'ok',
          query: 'scenarioforge_changeImpacts',
          retrievedAt: AT,
          input: 'i',
          truncated: false,
          rows: [{ ari: COMP }],
        },
        owners: [
          {
            serviceAri: COMP,
            call: {
              status: 'error',
              query: 'scenarioforge_componentOwners',
              retrievedAt: AT,
              input: COMP,
              reason: 'HTTP 500',
            },
          },
        ],
      },
    );
    expect(v).toMatchObject({ status: 'connected', incomplete: true });
    expect(v.detail).toMatch(/could not be read/);
  });
});

describe('validation diagnostics are shown, safely', () => {
  it('a schema rejection carries the scrubbed GraphQL message', async () => {
    const msg =
      "Validation error (InvalidFragment@[confluencePageContributors/edges/node]) : Fragment cannot be spread here as objects of type 'X' can never be of type 'ConfluencePage' for ari:cloud:identity::user/712020:abcd";
    const gw: TeamworkGraphGateway = {
      request: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          errors: [{ message: msg, extensions: { classification: 'ValidationError' } }],
        }),
      }),
    };
    const call = await runCuratedQuery(gw, 'confluencePageContributors', PAGE_ARI, NOW);
    expect(call.status).toBe('error');
    const reason = (call as { reason: string }).reason;
    expect(reason).toMatch(/Fragment cannot be spread here/);
    expect(reason).not.toContain('identity::user');
    expect(reason).not.toContain('712020');
    expect(reason.length).toBeLessThan(260);
  });

  it('safeGraphqlMessage scrubs ids and e-mails and bounds length', () => {
    expect(
      safeGraphqlMessage(
        'a ari:cloud:x:1/2 b 0f0f0f0f-0000-0000-0000-000000000001 c user@example.com',
      ),
    ).toBe('a <ari> b <id> c <email>');
    expect(safeGraphqlMessage('x'.repeat(400))!.length).toBe(160);
    expect(safeGraphqlMessage(7)).toBeUndefined();
  });
});
