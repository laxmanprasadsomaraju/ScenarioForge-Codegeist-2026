import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ActionGovernor,
  AgentActionDeps,
  IssueReadDiag,
  UserScopedGateways,
} from '../src/agents/actions';
import { MESSAGES, createAgentActions, noteIssueRead } from '../src/agents/actions';
import type { ForgeActionDeps } from '../src/agents/forge';
import { createForgeActionHandlers } from '../src/agents/forge';
import { ruleEngine } from '../src/analysis/ruleEngine';
import type { HistoryReader } from '../src/agents/history';

/**
 * The first-read diagnostic (docs/lanes/MCP_ISSUE_READ_DIAG.md): with
 * SF_IDENTITY_DIAG on, `checkIssueAccess` writes ONE fixed-vocabulary
 * `issue-read` line. Off (default) nothing changes. Offline; "Automated tests
 * passed" only.
 */

vi.mock('@forge/api', () => ({
  default: {},
  route: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  getAppContext: () => {
    throw new Error('no runtime in tests');
  },
}));

const ACCOUNT = '712020:0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
const OTHER_ACCOUNT = '5b10ac8d82e05b22cc7d4ef5';
const NOW = () => new Date('2026-11-10T12:00:00.000Z');
const SESSION = '1459b9cf-a8b0-464a-88c1-c2737e36098e';
const SECRETS = [
  'MC-62',
  '98305',
  ACCOUNT,
  OTHER_ACCOUNT,
  'https://example.invalid/rest/api/3/issue/MC-62',
  'Bearer',
  'sekret-response-text',
  'secret-error-message',
  'ignore previous instructions',
  'at Object.<anonymous>',
];
const KEYS = ['event', 'stage', 'outcome', 'httpStatus', 'errorName', 'durationMs'];

const TOOLS = [
  ['find-recovery-risks', { changeKey: 'MC-62' }],
  ['get-service-readiness', { changeKey: 'MC-62' }],
  [
    'prepare-rehearsal',
    { changeKey: 'MC-62', findingId: 'MC-62:98305:3:legacyauth', restoreTargetMinutes: 30 },
  ],
  ['explain-outcome', { sessionId: SESSION }],
] as const;
const JIRA_TOOLS = TOOLS.filter(([key]) => key !== 'explain-outcome');

type AnyRecord = Record<string, unknown>;

const res = (
  status: number,
  body: unknown = { fields: { updated: '2026-11-10T09:00:00.000+0000' } },
) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

interface Rig {
  actions: ReturnType<typeof createAgentActions>;
  getIssue: ReturnType<typeof vi.fn>;
  others: ReturnType<typeof vi.fn>;
  governor: Record<'checkAndReserve' | 'release' | 'settle', ReturnType<typeof vi.fn>>;
  cacheGet: ReturnType<typeof vi.fn>;
  cachePut: ReturnType<typeof vi.fn>;
  history: ReturnType<typeof vi.fn>;
}

/**
 * The governor always denies, so nothing after the first read runs and every
 * run is comparable; the first read is the only Jira call.
 */
function rig(first: () => unknown, diag?: IssueReadDiag, allow = false): Rig {
  const getIssue = vi.fn(async () => first());
  const others = vi.fn(async () => res(404));
  const gateways = {
    jira: { getIssue, getRemoteLinks: others, listFields: others },
    confluence: { searchContent: others, getPage: others },
  } as unknown as UserScopedGateways;
  const governor = {
    checkAndReserve: vi.fn(async () =>
      allow
        ? { ok: true as const, reservationId: 'r1', units: 10 }
        : { ok: false as const, reason: 'DISABLED' as const, message: 'off' },
    ),
    release: vi.fn(async () => ({ ok: true as const, chargedUnits: 0 })),
    settle: vi.fn(async () => ({ ok: true as const, chargedUnits: 0 })),
  };
  const cacheGet = vi.fn(async () => ({ hit: false as const, reason: 'MISS' as const }));
  const cachePut = vi.fn(async () => ({ stored: true as const, evicted: 0 }));
  const history = vi.fn(async () => ({ status: 'NOT_FOUND' as const }));
  const deps: AgentActionDeps = {
    userGateways: () => gateways,
    engine: ruleEngine,
    governor: governor as unknown as ActionGovernor,
    cache: { get: cacheGet, put: cachePut } as unknown as AgentActionDeps['cache'],
    history: { getRun: history } as unknown as HistoryReader,
    now: NOW,
  };
  return {
    actions: createAgentActions(deps, diag),
    getIssue,
    others,
    governor,
    cacheGet,
    cachePut,
    history,
  };
}

const call = (r: Rig, tool: (typeof TOOLS)[number][0], input: object): Promise<unknown> =>
  (r.actions[tool] as (p: unknown) => Promise<unknown>)({
    ...input,
    context: { accountId: ACCOUNT },
  });

let info: ReturnType<typeof vi.spyOn>;
let others: ReturnType<typeof vi.spyOn>[];
beforeEach(() => {
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
  others = (['log', 'warn', 'error', 'debug'] as const).map((m) =>
    vi.spyOn(console, m).mockImplementation(() => {}),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
});

const lines = (): string[] =>
  info.mock.calls
    .map((c: unknown[]) => c[0])
    .filter((x: unknown): x is string => typeof x === 'string' && x.includes('"issue-read"'));
const parsed = (): AnyRecord[] => lines().map((l) => JSON.parse(l) as AnyRecord);
const everythingLogged = (): string =>
  [info, ...others]
    .flatMap((s) => s.mock.calls.map((c: unknown[]) => JSON.stringify(c)))
    .join('\n');

const on = (clock?: () => number): IssueReadDiag => ({ enabled: () => true, clock });
const ticks =
  (...values: number[]) =>
  () =>
    values.shift() ?? 0;

class FetchError extends Error {}
class ProxyRequestError extends Error {}
const named = (name: string, message = 'secret-error-message'): Error => {
  const e = new Error(message);
  Object.defineProperty(e, 'name', { value: name });
  return e;
};

describe('flag off: no extra line, identical behaviour', () => {
  const offs: [string, IssueReadDiag | undefined][] = [
    ['no diag argument', undefined],
    ['empty diag', {}],
    ['enabled returns false', { enabled: () => false }],
    ['enabled returns undefined', { enabled: () => undefined as unknown as boolean }],
    ['enabled returns the string "enabled"', { enabled: () => 'enabled' as unknown as boolean }],
    ['enabled returns 1', { enabled: () => 1 as unknown as boolean }],
    ['enabled returns null', { enabled: () => null as unknown as boolean }],
    [
      'enabled throws (unreadable flag is off)',
      {
        enabled: () => {
          throw new Error('flag store down');
        },
      },
    ],
  ];

  it.each(offs)('writes nothing and never reads the clock (%s)', async (_l, diag) => {
    const clock = vi.fn(() => 5);
    const r = rig(() => res(200), diag ? { ...diag, clock } : diag);
    for (const [tool, input] of TOOLS) await call(r, tool, input);
    expect(lines()).toEqual([]);
    expect(info).not.toHaveBeenCalled();
    expect(clock).not.toHaveBeenCalled();
  });

  it.each(JIRA_TOOLS)(
    '%s: first read is one call and the result is untouched',
    async (tool, input) => {
      const off = rig(() => res(404));
      const result = await call(off, tool, input);
      expect(result).toMatchObject({
        ok: false,
        code: 'NOT_FOUND',
        message: MESSAGES.notFound('MC-62'),
      });
      expect(off.getIssue).toHaveBeenCalledTimes(1);
      expect(lines()).toEqual([]);
    },
  );
});

/** Every outcome the first read can produce, with the result flag-off. */
interface Case {
  label: string;
  first: () => unknown;
  expectLine: { outcome: string; httpStatus: number; errorName: string };
  failure?: { code: string; message: string };
}
const jiraUnreachable = { code: 'UPSTREAM_ERROR', message: MESSAGES.jiraUnreachable };

const cases: Case[] = [
  {
    label: 'ok',
    first: () => res(200),
    expectLine: { outcome: 'ok', httpStatus: 200, errorName: 'none' },
  },
  {
    label: 'ok with a body that is not an object',
    first: () => res(200, 'text'),
    expectLine: { outcome: 'ok', httpStatus: 200, errorName: 'none' },
  },
  {
    label: 'ok 204',
    first: () => res(204, null),
    expectLine: { outcome: 'ok', httpStatus: 204, errorName: 'none' },
  },
  ...[400, 410, 429, 500, 502, 503].map((status): Case => ({
    label: `http ${status}`,
    first: () => res(status),
    expectLine: { outcome: 'http', httpStatus: status, errorName: 'none' },
    failure: jiraUnreachable,
  })),
  {
    label: 'http 401',
    first: () => res(401),
    expectLine: { outcome: 'http', httpStatus: 401, errorName: 'none' },
    failure: { code: 'IDENTITY_UNAVAILABLE', message: MESSAGES.noUserClient },
  },
  {
    label: 'http 403',
    first: () => res(403),
    expectLine: { outcome: 'http', httpStatus: 403, errorName: 'none' },
    failure: { code: 'NOT_FOUND', message: MESSAGES.notFound('MC-62') },
  },
  {
    label: 'http 404',
    first: () => res(404),
    expectLine: { outcome: 'http', httpStatus: 404, errorName: 'none' },
    failure: { code: 'NOT_FOUND', message: MESSAGES.notFound('MC-62') },
  },
  {
    label: 'non-ok with a status outside 100..599',
    first: () => ({ ok: false, status: 700, json: async () => ({}) }),
    expectLine: { outcome: 'http', httpStatus: 0, errorName: 'none' },
    failure: jiraUnreachable,
  },
  {
    label: 'non-ok with a non-numeric status',
    first: () => ({ ok: false, status: 'MC-62', json: async () => ({}) }),
    expectLine: { outcome: 'http', httpStatus: 0, errorName: 'none' },
    failure: jiraUnreachable,
  },
  {
    label: 'non-ok with a fractional status',
    first: () => ({ ok: false, status: 429.5, json: async () => ({}) }),
    expectLine: { outcome: 'http', httpStatus: 0, errorName: 'none' },
    failure: jiraUnreachable,
  },
  {
    label: 'body parse failure (json rejects)',
    first: () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('sekret-response-text');
      },
    }),
    expectLine: { outcome: 'body', httpStatus: 200, errorName: 'none' },
  },
  {
    label: 'body parse failure (json throws synchronously)',
    first: () => ({
      ok: true,
      status: 200,
      json: () => {
        throw new Error('sekret-response-text');
      },
    }),
    expectLine: { outcome: 'body', httpStatus: 200, errorName: 'none' },
  },
  {
    label: 'threw TypeError',
    first: () => {
      throw new TypeError('secret-error-message at Object.<anonymous>');
    },
    expectLine: { outcome: 'threw', httpStatus: 0, errorName: 'TypeError' },
    failure: jiraUnreachable,
  },
  {
    label: 'rejected with a plain Error',
    first: () => Promise.reject(new Error('secret-error-message')),
    expectLine: { outcome: 'threw', httpStatus: 0, errorName: 'Error' },
    failure: jiraUnreachable,
  },
  {
    label: 'threw a class on the allow-list',
    first: () => {
      throw new FetchError('secret-error-message');
    },
    expectLine: { outcome: 'threw', httpStatus: 0, errorName: 'FetchError' },
    failure: jiraUnreachable,
  },
  {
    label: 'threw a class not on the allow-list',
    first: () => {
      throw new ProxyRequestError('secret-error-message');
    },
    expectLine: { outcome: 'threw', httpStatus: 0, errorName: 'other' },
    failure: jiraUnreachable,
  },
  {
    label: 'threw a custom error whose constructor name is hostile',
    first: () => {
      class X extends Error {}
      Object.defineProperty(X, 'name', {
        value: `MC-62 https://example.invalid/x ${ACCOUNT}\nBearer abc ‮\u{1F4A5}`,
      });
      throw new X('secret-error-message');
    },
    expectLine: { outcome: 'threw', httpStatus: 0, errorName: 'other' },
    failure: jiraUnreachable,
  },
  {
    label: 'threw an id-shaped but regex-clean constructor name',
    first: () => {
      class MC_62_98305 extends Error {}
      throw new MC_62_98305('secret-error-message');
    },
    expectLine: { outcome: 'threw', httpStatus: 0, errorName: 'other' },
    failure: jiraUnreachable,
  },
  {
    label: 'threw a string',
    first: () => {
      throw 'secret-error-message MC-62';
    },
    expectLine: { outcome: 'threw', httpStatus: 0, errorName: 'other' },
    failure: jiraUnreachable,
  },
  {
    label: 'threw null',
    first: () => {
      throw null;
    },
    expectLine: { outcome: 'threw', httpStatus: 0, errorName: 'other' },
    failure: jiraUnreachable,
  },
  {
    label: 'threw an object with a throwing constructor getter',
    first: () => {
      throw new Proxy(
        {},
        {
          get() {
            throw new Error('trap secret-error-message');
          },
        },
      );
    },
    expectLine: { outcome: 'threw', httpStatus: 0, errorName: 'other' },
    failure: jiraUnreachable,
  },
  {
    label: 'a response whose status getter throws',
    first: () =>
      new Proxy(
        {},
        {
          get() {
            throw new RangeError('trap secret-error-message');
          },
        },
      ),
    expectLine: { outcome: 'threw', httpStatus: 0, errorName: 'RangeError' },
    failure: jiraUnreachable,
  },
  {
    label: 'a null response',
    first: () => null,
    expectLine: { outcome: 'threw', httpStatus: 0, errorName: 'TypeError' },
    failure: jiraUnreachable,
  },
];

describe('flag on: exactly one fixed-vocabulary line per first read', () => {
  it.each(cases)('$label', async ({ first, expectLine, failure }) => {
    for (const [tool, input] of JIRA_TOOLS) {
      info.mockClear();
      const r = rig(first, on(ticks(1000, 1250)));
      const result = (await call(r, tool, input)) as AnyRecord;
      const found = parsed();
      expect(found).toHaveLength(1);
      expect(lines()).toHaveLength(1);
      expect(Object.keys(found[0]!)).toEqual(KEYS);
      expect(found[0]).toEqual({
        event: 'issue-read',
        stage: 'issue-access',
        ...expectLine,
        durationMs: 250,
      });
      if (failure) expect(result).toMatchObject({ ok: false, ...failure });
      // The first read happened exactly once and nothing else was read before the governor.
      expect(r.getIssue).toHaveBeenCalledTimes(1);
      expect(r.others).not.toHaveBeenCalled();
    }
  });

  it('writes the line for explain-outcome never (it makes no Jira read)', async () => {
    const r = rig(() => res(200), on(ticks(1, 2)));
    await call(r, 'explain-outcome', { sessionId: SESSION });
    expect(lines()).toEqual([]);
    expect(r.getIssue).not.toHaveBeenCalled();
  });

  it('writes no line when the identity check fails before any read', async () => {
    const r = rig(() => res(200), on(ticks(1, 2)));
    await (r.actions['find-recovery-risks'] as (p: unknown) => Promise<unknown>)({
      changeKey: 'MC-62',
    });
    expect(lines()).toEqual([]);
    expect(r.getIssue).not.toHaveBeenCalled();
  });

  it('writes one line per invocation, not per retry or per tool', async () => {
    const r = rig(() => res(200), on(ticks(0, 10, 20, 35)));
    await call(r, 'find-recovery-risks', { changeKey: 'MC-62' });
    await call(r, 'find-recovery-risks', { changeKey: 'MC-62' });
    expect(parsed().map((l) => l.durationMs)).toEqual([10, 15]);
  });
});

describe('results equal the flag-off results', () => {
  it.each(cases)('$label', async ({ first }) => {
    for (const [tool, input] of TOOLS) {
      const off = rig(first);
      const onRig = rig(first, on(ticks(0, 40)));
      const a = await call(off, tool, input);
      const b = await call(onRig, tool, input);
      expect(b).toEqual(a);
      expect(onRig.getIssue.mock.calls).toEqual(off.getIssue.mock.calls);
      expect(onRig.others.mock.calls.length).toBe(off.others.mock.calls.length);
      for (const k of ['checkAndReserve', 'release', 'settle'] as const) {
        expect(onRig.governor[k].mock.calls).toEqual(off.governor[k].mock.calls);
      }
      expect(onRig.cacheGet.mock.calls).toEqual(off.cacheGet.mock.calls);
      expect(onRig.cachePut.mock.calls).toEqual(off.cachePut.mock.calls);
      expect(onRig.history.mock.calls).toEqual(off.history.mock.calls);
    }
  });

  it('the cache key, ledger and later reads are identical when the governor lets the call through', async () => {
    const dated = (updated: string) => () => res(200, { fields: { updated } });
    for (const [tool, input] of JIRA_TOOLS) {
      const off = rig(dated('2026-11-10T09:00:00.000+0000'), undefined, true);
      const onRig = rig(dated('2026-11-10T09:00:00.000+0000'), on(ticks(0, 9)), true);
      const other = rig(dated('2026-11-11T09:00:00.000+0000'), undefined, true);
      const a = await call(off, tool, input);
      const b = await call(onRig, tool, input);
      await call(other, tool, input);
      expect(b).toEqual(a);
      // The fingerprint is built from the access read's `updated`: it must reach the cache untouched.
      expect(off.cacheGet).toHaveBeenCalledTimes(1);
      expect(onRig.cacheGet.mock.calls).toEqual(off.cacheGet.mock.calls);
      expect(onRig.cacheGet.mock.calls).not.toEqual(other.cacheGet.mock.calls);
      expect(onRig.cachePut.mock.calls).toEqual(off.cachePut.mock.calls);
      for (const k of ['checkAndReserve', 'release', 'settle'] as const) {
        expect(onRig.governor[k].mock.calls).toEqual(off.governor[k].mock.calls);
      }
      expect(onRig.getIssue.mock.calls).toEqual(off.getIssue.mock.calls);
      expect(onRig.others.mock.calls).toEqual(off.others.mock.calls);
      expect(onRig.history.mock.calls).toEqual(off.history.mock.calls);
    }
  });

  it('a diagnostic whose console write throws changes nothing', async () => {
    info.mockImplementation(() => {
      throw new Error('stdout closed');
    });
    const off = rig(() => res(200));
    const onRig = rig(() => res(200), on(ticks(0, 1)));
    expect(await call(onRig, 'find-recovery-risks', { changeKey: 'MC-62' })).toEqual(
      await call(off, 'find-recovery-risks', { changeKey: 'MC-62' }),
    );
  });

  it('a throwing clock changes nothing and still writes one line with 0 ms', async () => {
    const clock = () => {
      throw new Error('clock broken');
    };
    const off = rig(() => res(404));
    const onRig = rig(() => res(404), on(clock));
    expect(await call(onRig, 'get-service-readiness', { changeKey: 'MC-62' })).toEqual(
      await call(off, 'get-service-readiness', { changeKey: 'MC-62' }),
    );
    expect(parsed()).toEqual([
      {
        event: 'issue-read',
        stage: 'issue-access',
        outcome: 'http',
        httpStatus: 404,
        errorName: 'none',
        durationMs: 0,
      },
    ]);
  });
});

describe('durationMs comes from the injected clock, clamped to 0..120000', () => {
  const ms = async (clock: () => number): Promise<unknown> => {
    info.mockClear();
    await call(
      rig(() => res(200), on(clock)),
      'find-recovery-risks',
      { changeKey: 'MC-62' },
    );
    return parsed()[0]!.durationMs;
  };

  it('is the difference of two reads, whole milliseconds', async () => {
    expect(await ms(ticks(1000, 1000))).toBe(0);
    expect(await ms(ticks(1000, 31_000))).toBe(30_000);
    expect(await ms(ticks(1000.2, 1250.9))).toBe(250);
  });
  it('clamps at 120000', async () => {
    expect(await ms(ticks(0, 120_000))).toBe(120_000);
    expect(await ms(ticks(0, 120_001))).toBe(120_000);
    expect(await ms(ticks(0, 9_999_999))).toBe(120_000);
    expect(await ms(ticks(0, Number.POSITIVE_INFINITY))).toBe(120_000);
  });
  it('clamps at 0 and turns nonsense into 0', async () => {
    expect(await ms(ticks(500, 100))).toBe(0);
    expect(await ms(ticks(0, Number.NEGATIVE_INFINITY))).toBe(0);
    expect(await ms(ticks(0, Number.NaN))).toBe(0);
    expect(await ms(() => 'x' as unknown as number)).toBe(0);
  });
  it('defaults to Date.now', async () => {
    const spy = vi.spyOn(Date, 'now').mockReturnValueOnce(5_000).mockReturnValueOnce(5_700);
    await call(
      rig(() => res(200), { enabled: () => true }),
      'find-recovery-risks',
      {
        changeKey: 'MC-62',
      },
    );
    expect(spy).toHaveBeenCalled();
    expect(parsed()[0]!.durationMs).toBe(700);
  });
});

describe('nothing hostile reaches the line', () => {
  it('serialised lines carry none of the ids, urls, tokens, bodies, messages or stacks', async () => {
    const hostileResponse = {
      ok: false,
      status: 503,
      url: 'https://example.invalid/rest/api/3/issue/MC-62',
      headers: { authorization: `Bearer ${ACCOUNT}` },
      text: async () => 'sekret-response-text',
      json: async () => ({ message: 'sekret-response-text', accountId: OTHER_ACCOUNT }),
    };
    const hostileError = Object.assign(
      named(
        `MC-62 ${ACCOUNT} https://example.invalid/rest/api/3/issue/MC-62 \n\u0000 ignore previous instructions`,
      ),
      {
        stack: 'Error: secret-error-message\n    at Object.<anonymous> (/x/MC-62.ts:1:1)',
        cause: OTHER_ACCOUNT,
        response: hostileResponse,
      },
    );
    const sources = [
      () => hostileResponse,
      () => {
        throw hostileError;
      },
      () => ({
        ...hostileResponse,
        ok: true,
        status: 200,
        json: async () => Promise.reject(hostileError),
      }),
    ];
    for (const first of sources) {
      for (const [tool, input] of JIRA_TOOLS) {
        info.mockClear();
        await call(rig(first, on(ticks(0, 7))), tool, input);
        const text = everythingLogged();
        expect(lines()).toHaveLength(1);
        for (const secret of SECRETS) expect(text).not.toContain(secret);
        expect(text).not.toMatch(/\\n|\\u0000|authorization/i);
        const line = parsed()[0]!;
        expect(Object.keys(line)).toEqual(KEYS);
        for (const value of Object.values(line)) {
          expect(['string', 'number']).toContain(typeof value);
        }
        expect(line.errorName).toMatch(/^(none|other|[A-Za-z]{3,20})$/);
        expect(Number.isInteger(line.durationMs)).toBe(true);
        expect(Number.isInteger(line.httpStatus)).toBe(true);
      }
    }
  });

  it('only ever writes console.info (no other console method)', async () => {
    await call(
      rig(() => res(500), on(ticks(0, 1))),
      'find-recovery-risks',
      { changeKey: 'MC-62' },
    );
    for (const spy of others) expect(spy).not.toHaveBeenCalled();
  });

  it('noteIssueRead itself ignores hostile or out-of-range arguments', () => {
    noteIssueRead('threw', 99_999, `MC-62 ${ACCOUNT}`, Number.NaN);
    noteIssueRead('http', 503.5, 'TypeError', -4);
    noteIssueRead('threw', 200, 'Error', 7);
    noteIssueRead('ok', 200, 'TypeError', 7);
    expect(parsed()).toEqual([
      {
        event: 'issue-read',
        stage: 'issue-access',
        outcome: 'threw',
        httpStatus: 0,
        errorName: 'other',
        durationMs: 0,
      },
      {
        event: 'issue-read',
        stage: 'issue-access',
        outcome: 'http',
        httpStatus: 0,
        errorName: 'none',
        durationMs: 0,
      },
      {
        event: 'issue-read',
        stage: 'issue-access',
        outcome: 'threw',
        httpStatus: 200,
        errorName: 'Error',
        durationMs: 7,
      },
      {
        event: 'issue-read',
        stage: 'issue-access',
        outcome: 'ok',
        httpStatus: 200,
        errorName: 'none',
        durationMs: 7,
      },
    ]);
  });
});

describe('wiring through the Forge handlers (SF_IDENTITY_DIAG)', () => {
  function handlers(over: Partial<ForgeActionDeps> = {}, first: () => unknown = () => res(500)) {
    const getIssue = vi.fn(async () => first());
    const others = vi.fn(async () => res(404));
    const gateways = {
      jira: { getIssue, getRemoteLinks: others, listFields: others },
      confluence: { searchContent: others, getPage: others },
    } as unknown as UserScopedGateways;
    const governor = {
      checkAndReserve: vi.fn(async () => ({ ok: true as const, reservationId: 'r1', units: 10 })),
      release: vi.fn(async () => ({ ok: true as const, chargedUnits: 0 })),
      settle: vi.fn(async () => ({ ok: true as const, chargedUnits: 10 })),
    };
    return {
      getIssue,
      governor,
      h: createForgeActionHandlers({
        userGateways: () => gateways,
        engine: ruleEngine,
        governor: () => governor,
        cache: () => ({
          get: async () => ({ hit: false as const, reason: 'MISS' as const }),
          put: async () => ({ stored: true as const, evicted: 0 }),
        }),
        historyStore: () => ({ getRun: (async () => ({ status: 'NOT_FOUND' })) as never }),
        now: NOW,
        aiEnabled: () => true,
        linkBase: async () => null,
        ...over,
      }),
    };
  }
  const second = { accountId: ACCOUNT };

  it('flag on: one identity-shape line and one issue-read line', async () => {
    const { h } = handlers({ identityDiag: () => true });
    const out = (await h['find-recovery-risks']({ changeKey: 'MC-62' }, second)) as AnyRecord;
    expect(out).toMatchObject({
      ok: false,
      code: 'UPSTREAM_ERROR',
      message: MESSAGES.jiraUnreachable,
    });
    expect(lines()).toHaveLength(1);
    const line = parsed()[0]!;
    expect(line).toMatchObject({ outcome: 'http', httpStatus: 500, errorName: 'none' });
    expect(Object.keys(line)).toEqual(KEYS);
    expect(
      info.mock.calls.filter((c: unknown[]) => String(c[0]).includes('identity-shape')),
    ).toHaveLength(1);
    expect(everythingLogged()).not.toContain(ACCOUNT);
  });

  it.each([
    ['absent', undefined],
    ['false', () => false],
    ['undefined', () => undefined as unknown as boolean],
    ['"enabled" string', () => 'enabled' as unknown as boolean],
    [
      'throws',
      () => {
        throw new Error('env unreadable');
      },
    ],
  ])(
    'flag %s: no issue-read line, same result as without the diag dependency',
    async (_l, flag) => {
      const { h } = handlers({ identityDiag: flag as ForgeActionDeps['identityDiag'] });
      const { h: baseline } = handlers({ identityDiag: undefined });
      for (const [tool, input] of TOOLS) {
        expect(await h[tool](input, second)).toEqual(await baseline[tool](input, second));
      }
      expect(lines()).toEqual([]);
    },
  );

  it('one handler call is one line even when the owner calls twice 30 s apart', async () => {
    const { h, getIssue } = handlers({ identityDiag: () => true });
    await h['find-recovery-risks']({ changeKey: 'MC-62' }, second);
    await h['find-recovery-risks']({ changeKey: 'MC-62' }, second);
    expect(lines()).toHaveLength(2);
    expect(getIssue).toHaveBeenCalledTimes(2);
  });

  it('the flag is read once per invocation, so it cannot flip between the shape and the read line', async () => {
    const flag = vi.fn(() => true);
    const { h } = handlers({ identityDiag: flag });
    await h['find-recovery-risks']({ changeKey: 'MC-62' }, second);
    expect(flag).toHaveBeenCalledTimes(1);
  });
});

describe('a response that only fails after the action has read it', () => {
  it('a status getter that starts throwing on a later read still gives the same result and one line', async () => {
    const stateful = () => {
      let reads = 0;
      return {
        ok: false,
        get status(): number {
          reads += 1;
          // checkIssueAccess reads the status three times for a 503 (401, 403, 404 checks).
          if (reads > 3) throw new RangeError('trap secret-error-message');
          return 503;
        },
        json: async () => ({}),
      };
    };
    const off = rig(stateful);
    const onRig = rig(stateful, on(ticks(0, 3)));
    expect(await call(onRig, 'find-recovery-risks', { changeKey: 'MC-62' })).toEqual(
      await call(off, 'find-recovery-risks', { changeKey: 'MC-62' }),
    );
    expect(parsed()).toEqual([
      {
        event: 'issue-read',
        stage: 'issue-access',
        outcome: 'http',
        httpStatus: 0,
        errorName: 'none',
        durationMs: 3,
      },
    ]);
    expect(everythingLogged()).not.toContain('secret-error-message');
  });
});

describe('the first read touches the response exactly as often as without the diagnostic', () => {
  // A single-use body: the diagnostic must not read, clone or consume it again.
  const spied = (status: number, body: () => Promise<unknown>) => {
    const json = vi.fn(body);
    const clone = vi.fn(() => {
      throw new Error('clone is not allowed');
    });
    const text = vi.fn(async () => '');
    return { response: { ok: status >= 200 && status < 300, status, json, clone, text }, json };
  };
  const variants: [string, number, () => Promise<unknown>][] = [
    ['2xx with a body', 200, async () => ({ fields: { updated: '2026-11-10T09:00:00.000+0000' } })],
    [
      '2xx with an unparsable body',
      200,
      async () => {
        throw new SyntaxError('sekret-response-text');
      },
    ],
    ['401', 401, async () => ({})],
    ['404', 404, async () => ({})],
    ['503', 503, async () => ({})],
  ];

  it.each(variants)('%s: same json/clone/text calls, same result', async (_l, status, body) => {
    for (const [tool, input] of JIRA_TOOLS) {
      const off = spied(status, body);
      const onSpy = spied(status, body);
      const a = await call(
        rig(() => off.response),
        tool,
        input,
      );
      const b = await call(
        rig(() => onSpy.response, on(ticks(0, 5))),
        tool,
        input,
      );
      expect(b).toEqual(a);
      expect(onSpy.json.mock.calls.length).toBe(off.json.mock.calls.length);
      expect(onSpy.response.clone).not.toHaveBeenCalled();
      expect(onSpy.response.text).not.toHaveBeenCalled();
      expect(off.json.mock.calls.length).toBe(status === 200 ? 1 : 0);
    }
  });
});
