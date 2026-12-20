import { describe, expect, it } from 'vitest';
import type { BudgetPolicy, ReserveResult } from '../shared/agents/budget';
import { DEFAULT_POLICY, SETTINGS_KEY, UsageGovernor } from '../shared/agents/budget';
import { detectSourceInstructions } from '../shared/agents/grounding';
import type { StorageAdapter } from '../shared/agents/storage';
import { InMemoryStorage } from '../shared/agents/storage';
import { denialToFailure, formatUtcReset } from '../src/agents/actions';

const ALICE = '557058:alice';
type Denial = Extract<ReserveResult, { ok: false }>;

function ids() {
  let n = 0;
  return () => `id-${++n}`;
}

const BASE: BudgetPolicy = {
  ...DEFAULT_POLICY,
  rateLimit: { capacity: 100, refillPerMinute: 100 },
};

/** Real governor, injected clock; exhausts the chosen cap with one call. */
async function denial(
  kind: 'daily' | 'monthly' | 'rate',
  nowIso: string,
): Promise<{ denied: Denial; message: string; retryAfterSeconds?: number }> {
  const storage = new InMemoryStorage();
  await storage.set(SETTINGS_KEY, { aiEnabled: true }, null);
  const policy: BudgetPolicy =
    kind === 'daily'
      ? { ...BASE, perUserDailyCap: 10, monthlyUnitCap: 1000 }
      : kind === 'monthly'
        ? { ...BASE, perUserDailyCap: 1000, monthlyUnitCap: 10 }
        : {
            ...BASE,
            perUserDailyCap: 1000,
            monthlyUnitCap: 1000,
            rateLimit: { capacity: 1, refillPerMinute: 1 },
          };
  const governor = new UsageGovernor({
    storage,
    now: () => new Date(nowIso),
    policy,
    newId: ids(),
  });
  const first = await governor.checkAndReserve({ operation: 'explain-outcome', accountId: ALICE });
  expect(first.ok).toBe(true);
  const denied = await governor.checkAndReserve({ operation: 'explain-outcome', accountId: ALICE });
  if (denied.ok) throw new Error('expected a denial');
  const failure = denialToFailure(denied);
  expect(failure.code).toBe('USAGE_LIMITED');
  return { denied, message: failure.message, retryAfterSeconds: failure.retryAfterSeconds };
}

const STILL_WORKS = /readiness checks, evidence, rehearsals, History/i;

describe('usage-limit messages: which limit', () => {
  it('daily: says daily, per user, with the next UTC midnight', async () => {
    const { message, retryAfterSeconds } = await denial('daily', '2026-11-16T12:00:00.000Z');
    expect(message).toContain('You have reached your daily ScenarioForge AI allowance');
    expect(message).toContain('It resets on 17 November 2026 at 00:00 UTC.');
    expect(message).not.toMatch(/monthly|short time/i);
    expect(message).toMatch(STILL_WORKS);
    expect(message).toContain('separately from Atlassian Rovo credits');
    expect(retryAfterSeconds).toBe(12 * 3600);
  });

  it('monthly: says monthly, site-wide, with the 1st of next month', async () => {
    const { message, retryAfterSeconds } = await denial('monthly', '2026-11-16T12:00:00.000Z');
    expect(message).toContain('This site has reached its monthly ScenarioForge AI allowance');
    expect(message).toContain('It resets on 1 December 2026 at 00:00 UTC.');
    expect(message).not.toMatch(/daily|short time/i);
    expect(message).toMatch(STILL_WORKS);
    expect(message).toContain('separately from Atlassian Rovo credits');
    expect(retryAfterSeconds).toBe(14 * 86400 + 12 * 3600);
  });

  it('rate limit: distinct wording, a wait in seconds, not an allowance', async () => {
    const { message, retryAfterSeconds } = await denial('rate', '2026-11-16T12:00:00.000Z');
    expect(message).toContain('Too many ScenarioForge AI requests in a short time');
    expect(message).toContain('Try again in 60 seconds.');
    expect(message).toContain('not your daily or monthly allowance');
    expect(message).not.toMatch(/resets|00:00/i);
    expect(message).toMatch(STILL_WORKS);
    expect(retryAfterSeconds).toBe(60);
  });

  it('rate limit with a one second wait is singular; an unusable wait is not guessed', () => {
    const base: Denial = { ok: false, reason: 'RATE_LIMITED', message: 'x', retryAfterSeconds: 1 };
    expect(denialToFailure(base).message).toContain('Try again in 1 second.');
    for (const bad of [undefined, 0, -3, 1.5, Number.NaN]) {
      const failure = denialToFailure({ ...base, retryAfterSeconds: bad });
      expect(failure.message).toContain('the exact wait time was not reported');
      expect(failure.message).not.toMatch(/\d+ seconds?/);
      expect(failure).not.toHaveProperty('retryAfterSeconds');
    }
  });

  it('AI off (kill switch and no admin opt-in): not an allowance, no retry time', async () => {
    const storage = new InMemoryStorage();
    for (const policy of [{ ...BASE, enabled: false }, BASE]) {
      const governor = new UsageGovernor({ storage, now: () => new Date(), policy });
      const denied = await governor.checkAndReserve({
        operation: 'explain-outcome',
        accountId: ALICE,
      });
      if (denied.ok) throw new Error('expected a denial');
      expect(denied.reason).toBe('DISABLED');
      const failure = denialToFailure(denied);
      expect(failure.code).toBe('USAGE_LIMITED');
      expect(failure.message).toContain('AI features are switched off for this app.');
      expect(failure.message).toContain('no usage allowance was used up');
      expect(failure.message).toMatch(STILL_WORKS);
      expect(failure.message).not.toMatch(/resets|reached|daily|monthly/i);
      expect(failure).not.toHaveProperty('retryAfterSeconds');
    }
  });

  it('governance unavailable is NOT a usage limit and says so', async () => {
    const broken: StorageAdapter = {
      get: async () => {
        throw new Error('store down');
      },
      set: async () => {
        throw new Error('store down');
      },
      delete: async () => undefined,
    };
    const governor = new UsageGovernor({ storage: broken, now: () => new Date(), policy: BASE });
    const denied = await governor.checkAndReserve({
      operation: 'explain-outcome',
      accountId: ALICE,
    });
    if (denied.ok) throw new Error('expected a denial');
    expect(denied.reason).toBe('UNAVAILABLE');
    const failure = denialToFailure(denied);
    expect(failure.code).toBe('GOVERNANCE_UNAVAILABLE');
    expect(failure.message).toContain('This is not a usage limit');
    expect(failure.message).not.toMatch(/allowance|resets/i);
    expect(failure).not.toHaveProperty('retryAfterSeconds');
  });

  it('an allowance denial with no scope names neither cap and does not guess', () => {
    const failure = denialToFailure({ ok: false, reason: 'BUDGET_EXHAUSTED', message: 'x' });
    expect(failure.code).toBe('USAGE_LIMITED');
    expect(failure.message).toContain('did not say whether it is the daily or the monthly');
    expect(failure.message).toContain('The reset time was not reported');
    expect(failure.message).toMatch(STILL_WORKS);
  });
});

describe('usage-limit messages: reset time from the injected clock (UTC)', () => {
  const cases: [string, 'daily' | 'monthly', string, number][] = [
    ['31 Dec 23:59:59, daily', 'daily', '2026-12-31T23:59:59.000Z', 1],
    ['31 Dec 23:59:59, monthly', 'monthly', '2026-12-31T23:59:59.000Z', 1],
    ['30 Nov 23:59:59, daily', 'daily', '2026-11-30T23:59:59.000Z', 1],
    ['31 Jan 23:59:59, monthly', 'monthly', '2026-01-31T23:59:59.000Z', 1],
    ['28 Feb 2027 (not a leap year), daily', 'daily', '2027-02-28T12:00:00.000Z', 12 * 3600],
    ['28 Feb 2027 (not a leap year), monthly', 'monthly', '2027-02-28T12:00:00.000Z', 12 * 3600],
    ['28 Feb 2028 (leap year), daily', 'daily', '2028-02-28T12:00:00.000Z', 12 * 3600],
    ['29 Feb 2028 (leap day), daily', 'daily', '2028-02-29T23:59:59.000Z', 1],
    ['29 Feb 2028 (leap day), monthly', 'monthly', '2028-02-29T00:00:00.000Z', 86400],
    ['1 Jan 00:00:00 exactly, daily', 'daily', '2027-01-01T00:00:00.000Z', 86400],
    ['US DST change day, daily', 'daily', '2026-03-08T12:00:00.000Z', 12 * 3600],
  ];
  const expected: Record<string, string> = {
    '31 Dec 23:59:59, daily': '1 January 2027 at 00:00 UTC',
    '31 Dec 23:59:59, monthly': '1 January 2027 at 00:00 UTC',
    '30 Nov 23:59:59, daily': '1 December 2026 at 00:00 UTC',
    '31 Jan 23:59:59, monthly': '1 February 2026 at 00:00 UTC',
    '28 Feb 2027 (not a leap year), daily': '1 March 2027 at 00:00 UTC',
    '28 Feb 2027 (not a leap year), monthly': '1 March 2027 at 00:00 UTC',
    '28 Feb 2028 (leap year), daily': '29 February 2028 at 00:00 UTC',
    '29 Feb 2028 (leap day), daily': '1 March 2028 at 00:00 UTC',
    '29 Feb 2028 (leap day), monthly': '1 March 2028 at 00:00 UTC',
    '1 Jan 00:00:00 exactly, daily': '2 January 2027 at 00:00 UTC',
    'US DST change day, daily': '9 March 2026 at 00:00 UTC',
  };

  it.each(cases)('%s', async (label, kind, nowIso, retry) => {
    const { message, retryAfterSeconds } = await denial(kind, nowIso);
    expect(message).toContain(`It resets on ${expected[label]}.`);
    expect(retryAfterSeconds).toBe(retry);
  });

  it('is independent of the process time zone', async () => {
    const previous = process.env.TZ;
    try {
      process.env.TZ = 'Pacific/Auckland';
      const a = await denial('daily', '2026-12-31T23:59:59.000Z');
      process.env.TZ = 'America/Los_Angeles';
      const b = await denial('daily', '2026-12-31T23:59:59.000Z');
      expect(a.message).toBe(b.message);
      expect(a.message).toContain('1 January 2027 at 00:00 UTC');
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it('formatUtcReset accepts only a UTC-midnight instant (1st of a month when monthly)', () => {
    expect(formatUtcReset('2026-12-01T00:00:00.000Z', true)).toBe('1 December 2026 at 00:00 UTC');
    expect(formatUtcReset('2026-12-02T00:00:00.000Z', true)).toBeNull();
    expect(formatUtcReset('2026-12-02T00:00:00.000Z', false)).toBe('2 December 2026 at 00:00 UTC');
    for (const bad of [
      undefined,
      null,
      5,
      '',
      'tomorrow',
      '2026-12-01T00:00:01.000Z',
      '2026-12-01T05:00:00+05:00x',
    ]) {
      expect(formatUtcReset(bad, false)).toBeNull();
    }
  });

  it('formatUtcReset does not turn lenient Date.parse strings into a made-up date', () => {
    // Date.parse reads these as a UTC (or, with TZ=UTC, local) midnight; they are not the
    // governor's ISO instant, so they must not be rendered as a reset date.
    for (const bad of [
      '2026',
      '2026-12',
      'Nov 5',
      '1 Dec 2026 00:00:00 GMT',
      '2026-12-01',
      '2026-02-30T00:00:00.000Z',
      '2026-12-01T00:00:00.000+00:00',
    ]) {
      expect(formatUtcReset(bad, false), bad).toBeNull();
    }
    expect(formatUtcReset('2026-12-01T00:00:00.000Z', false)).toBe('1 December 2026 at 00:00 UTC');
    expect(formatUtcReset('2026-12-01T00:00:00Z', false)).toBe('1 December 2026 at 00:00 UTC');
  });

  it('with no reliable reset time, says so instead of guessing a date', () => {
    for (const resetsAt of [undefined, 'garbage', '2026-12-01T00:00:01.000Z']) {
      const daily = denialToFailure({
        ok: false,
        reason: 'BUDGET_EXHAUSTED',
        message: 'x',
        scope: 'user',
        resetsAt,
      });
      expect(daily.message).toContain('It resets at 00:00 UTC; the exact date was not reported.');
      expect(daily.message).not.toMatch(/\d{4}/);
      const monthly = denialToFailure({
        ok: false,
        reason: 'BUDGET_EXHAUSTED',
        message: 'x',
        scope: 'installation',
        resetsAt,
      });
      expect(monthly.message).toContain(
        'It resets on the 1st of next month at 00:00 UTC; the exact date was not reported.',
      );
      expect(monthly.message).not.toMatch(/\d{4}/);
    }
  });
});

describe('usage-limit messages: safety and shape', () => {
  const all = async () => [
    (await denial('daily', '2026-11-16T12:00:00.000Z')).message,
    (await denial('monthly', '2026-11-16T12:00:00.000Z')).message,
    (await denial('rate', '2026-11-16T12:00:00.000Z')).message,
    denialToFailure({
      ok: false,
      reason: 'DISABLED',
      message: 'AI features are switched off for this app.',
    }).message,
    denialToFailure({ ok: false, reason: 'BUDGET_EXHAUSTED', message: 'x' }).message,
    denialToFailure({ ok: false, reason: 'RATE_LIMITED', message: 'x' }).message,
  ];

  it('is short and has no codes, account ids, caps or unit counts', async () => {
    for (const message of await all()) {
      expect(message.length).toBeLessThanOrEqual(480);
      expect(message).not.toMatch(
        /BUDGET_EXHAUSTED|RATE_LIMITED|DISABLED|UNAVAILABLE|USAGE_LIMITED/,
      );
      expect(message).not.toContain(ALICE);
      expect(message).not.toMatch(/557058|accountId/i);
      // The only digits allowed are a reset date, "00:00", or a wait in seconds.
      const stripped = message
        .replace(/\d{1,2} [A-Z][a-z]+ \d{4} at 00:00 UTC/g, '')
        .replace(/00:00 UTC/g, '')
        .replace(/in \d+ seconds?/g, '')
        .replace(/1st/g, '');
      expect(stripped).not.toMatch(/\d/);
      expect(message).not.toMatch(/units?\b.*\b(of|left|remaining)\b|\bcredits? (left|remaining)/i);
    }
  });

  it('never claims anything about Atlassian billing beyond "counted separately"', async () => {
    for (const message of await all()) {
      expect(message).not.toMatch(/bill|charge|cost|price|\$/i);
    }
  });

  it('is plain text the injection scanner does not flag', async () => {
    for (const message of await all()) {
      expect(detectSourceInstructions([{ evidenceId: 'x', texts: [message] }])).toEqual([]);
    }
  });
});
