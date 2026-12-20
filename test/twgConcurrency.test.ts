import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TwgCall } from '../shared/graph/twg';
import { budgetedGateway } from '../src/twg/budget';
import { ECHO_TEXT, resolvePageEnrichment, runCuratedQuery } from '../src/twg/curated';
import type { TeamworkGraphGateway, TwgResponse } from '../src/twg/gateway';
import { createLimiter, mapLimit, TWG_CONCURRENCY } from '../src/twg/limit';
import { readPeople } from '../src/twg/people';

/** Fake gateways and a fake clock only; nothing here is a live Teamwork Graph read. */
const NOW = () => new Date('2026-11-18T12:00:00.000Z');
const CONFIG = { flag: 'enabled', cloudId: 'cloud-1' };
const user = (n: number) => `ari:cloud:identity::user/712020:u${n}`;

const echoOk = (): TwgResponse => ({
  ok: true,
  status: 200,
  json: async () => ({ data: { echo: ECHO_TEXT } }),
});
const rows = (field: string, ids: string[]): TwgResponse => ({
  ok: true,
  status: 200,
  json: async () => ({
    data: {
      [field]: {
        edges: ids.map((id) => ({
          node: { __typename: id.includes(':page/') ? 'ConfluencePage' : 'AtlassianUser', id },
        })),
        pageInfo: { hasNextPage: false },
      },
    },
  }),
});
const status = (s: number): TwgResponse => ({ ok: false, status: s, json: async () => ({}) });

/** A field answers with a user per page (page id from the ARI), so results are traceable. */
function answer(op: string, vars: Record<string, unknown>): TwgResponse {
  const field = op.replace('scenarioforge_', '');
  if (field === 'echo') return echoOk();
  if (field === 'atlassianUserInTeams') return rows(field, []);
  const page = Number(String(vars.id).split('/').pop());
  if (field === 'confluencePageLinkedConfluencePages')
    return rows(field, [`ari:cloud:confluence:cloud-1:page/${page + 100}`]);
  return rows(field, [user(page * 10 + field.length)]);
}

afterEach(() => {
  vi.useRealTimers();
});

describe('release concurrency', () => {
  // Chosen from live graph-test comparisons on MC-62 (docs/twg/TWG_EXTENDED_LIVE_TEST.md):
  // 2 in flight gave the most complete reads; 4 and 1 left more reads unanswered.
  it('is 2', () => {
    expect(TWG_CONCURRENCY).toBe(2);
  });
});

describe('mapLimit / createLimiter', () => {
  it('runs calls concurrently but never more than the limit in flight, in input order', async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 4, 2, 3, 0, 6, 2, 1, 3], 4, async (ms, i) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, ms));
      inFlight -= 1;
      return i;
    });
    expect(peak).toBe(4);
    expect(out).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('a shared limiter caps calls across sections', async () => {
    const limit = createLimiter(4);
    let inFlight = 0;
    let peak = 0;
    const task = async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight -= 1;
    };
    await Promise.all([
      mapLimit([1, 2, 3, 4, 5], limit, task),
      mapLimit([1, 2, 3, 4, 5], limit, task),
    ]);
    expect(peak).toBe(4);
  });
});

describe('resolvePageEnrichment under concurrency', () => {
  it('returns the same pages and calls, in the same order, as one call at a time', async () => {
    let inFlight = 0;
    let peak = 0;
    const delays = [7, 1, 5, 2, 9, 3, 1, 6, 4, 2];
    let n = 0;
    const slow = (): TeamworkGraphGateway => ({
      origin: 'demo',
      request: async (_q, vars, op) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, delays[n++ % delays.length]));
        inFlight -= 1;
        return answer(op, vars);
      },
    });
    const parallel = await resolvePageEnrichment({ twg: slow(), now: NOW }, CONFIG, [
      '1',
      '2',
      '3',
    ]);
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
    n = 0;
    const sequential = await resolvePageEnrichment(
      { twg: slow(), now: NOW, limiter: createLimiter(1) },
      CONFIG,
      ['1', '2', '3'],
    );
    expect(parallel).toEqual(sequential);
    if (parallel.kind !== 'read') throw new Error(parallel.kind);
    expect(parallel.pages.map((p) => p.pageId)).toEqual(['1', '2', '3']);
    expect(Object.keys(parallel.pages[0]!.calls)).toEqual(
      Object.keys(sequential.kind === 'read' ? sequential.pages[0]!.calls : {}),
    );
  });

  it('after a rate limit no new call starts; in-flight calls finish; the rest are Not queried', async () => {
    const started: string[] = [];
    const pending: Array<{
      op: string;
      resolve: (r: TwgResponse) => void;
      vars: Record<string, unknown>;
    }> = [];
    const gw: TeamworkGraphGateway = {
      request: (_q, vars, op) => {
        if (op === 'scenarioforge_echo') return Promise.resolve(echoOk());
        started.push(op);
        return new Promise((resolve) => pending.push({ op, resolve, vars }));
      },
    };
    const run = resolvePageEnrichment(
      { twg: budgetedGateway(gw, { deadlineAt: Infinity }), now: NOW, limiter: createLimiter(4) },
      CONFIG,
      ['1', '2', '3'],
    );
    await vi.waitFor(() => expect(pending).toHaveLength(4));
    pending[0]!.resolve(status(429)); // the first call is rate limited
    await new Promise((r) => setTimeout(r, 0));
    for (const p of pending.slice(1)) p.resolve(answer(p.op, p.vars)); // in flight: finish
    const r = await run;
    expect(started).toHaveLength(4); // no call started after the 429
    if (r.kind !== 'read') throw new Error(r.kind);
    const calls: TwgCall[] = r.pages.flatMap((p) => Object.values(p.calls));
    expect(calls).toHaveLength(9);
    expect(calls[0]).toMatchObject({ status: 'error', cause: 'rate-limited' });
    expect(calls.slice(1, 4).every((c) => c.status === 'ok')).toBe(true);
    for (const c of calls.slice(4)) {
      expect(c).toMatchObject({ status: 'error', cause: 'skipped' });
      expect(c.status === 'error' && c.reason).toMatch(/^Not queried/);
    }
  });
});

describe('timeouts and the view budget', () => {
  it('a slow call times out as an error, never as empty', async () => {
    vi.useFakeTimers();
    const never: TeamworkGraphGateway = { request: () => new Promise(() => undefined) };
    const p = runCuratedQuery(never, 'confluencePageOwners', 'ari:x', NOW, 5_000);
    await vi.advanceTimersByTimeAsync(5_000);
    const call = await p;
    expect(call).toMatchObject({ status: 'error', cause: 'timeout' });
    expect(call.status).not.toBe('empty');
  });

  /** Every call takes 1.5 s (fake clock; live calls answered faster); one 20 s budget and 5 s per-call timeout, as the view. */
  async function view(limit: number) {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-18T12:00:00.000Z'));
    const slow: TeamworkGraphGateway = {
      request: async (_q, vars, op) => {
        await new Promise((r) => setTimeout(r, 1_500));
        return answer(op, vars);
      },
    };
    const twg = budgetedGateway(slow, { deadlineAt: Date.now() + 20_000, clock: Date.now });
    const deps = { twg, now: NOW, timeoutMs: 5_000, limiter: createLimiter(limit) };
    const work = (async () => {
      const pages = await resolvePageEnrichment(deps, CONFIG, ['1', '2', '3']);
      if (pages.kind !== 'read') throw new Error(pages.kind);
      const prefetched = Object.fromEntries(
        pages.pages.map((p) => [
          p.pageId,
          {
            confluencePageOwners: p.calls.confluencePageOwners,
            confluencePageContributors: p.calls.confluencePageContributors,
          },
        ]),
      );
      const people = await readPeople(deps, CONFIG, {
        pageIds: ['1', '2', '3'],
        prefetched,
        includeTeams: true,
      });
      if ('kind' in people) throw new Error(people.kind);
      return [
        ...pages.pages.flatMap((p) => Object.values(p.calls)),
        ...people.pages.map((p) => p.calls.confluencePageCreator),
        ...people.people.map((p) => p.teams),
      ];
    })();
    await vi.runAllTimersAsync();
    return work;
  }

  it('3 pages of reads plus team reads finish inside the budget at the bounded limit', async () => {
    const calls = await view(TWG_CONCURRENCY);
    expect(calls.length).toBeGreaterThan(12);
    expect(calls.filter((c) => c.status === 'error')).toEqual([]);
  });

  it('one call at a time would not (later calls are Not queried, never empty)', async () => {
    const calls = await view(1);
    const notQueried = calls.filter((c) => c.status === 'error');
    expect(notQueried.length).toBeGreaterThan(0);
    for (const c of notQueried) expect(c.status === 'error' && c.reason).toMatch(/Not queried/);
  });
});
