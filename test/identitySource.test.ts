import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionGovernor, UserScopedGateways } from '../src/agents/actions';
import type { ForgeActionDeps, SelfResponse } from '../src/agents/forge';
import {
  DIAG_KEY_ALLOW_LIST,
  IDENTITY_VERIFY_TIMEOUT_MS,
  confirmAccount,
  createForgeActionHandlers,
  deriveAccount,
  noteIdentityDerive,
  noteIdentityShape,
  principalAccountId,
} from '../src/agents/forge';
import { ruleEngine } from '../src/analysis/ruleEngine';
import {
  IDENTITY_DERIVE_FLAG,
  IDENTITY_DIAG_FLAG,
  IDENTITY_PRINCIPAL_FLAG,
  IDENTITY_VERIFY_FLAG,
  identityDeriveEnabled,
  identityPrincipalEnabled,
} from '../src/platform/storageFactory';

/**
 * Identity sources (docs/lanes/MCP_IDENTITY_SOURCE.md): two default-off flags,
 * SF_IDENTITY_PRINCIPAL (second argument `principal.accountId`) and
 * SF_IDENTITY_DERIVE (one `/myself` read as the invoking user), plus the
 * extended SF_IDENTITY_DIAG line. Offline; "Automated tests passed" only.
 */

const api = vi.hoisted(() => ({
  requestJira: vi.fn(),
  asUser: vi.fn(),
}));
vi.mock('@forge/api', () => ({
  default: { asUser: api.asUser },
  route: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  getAppContext: () => {
    throw new Error('no runtime in tests');
  },
}));

const REAL = '712020:0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0'; // second argument
const PAYLOAD_ID = '712020:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'; // payload.context
const PRINCIPAL_ID = '712020:cccccccc-cccc-4ccc-8ccc-cccccccccccc'; // principal.accountId
const DERIVED_ID = '712020:dddddddd-dddd-4ddd-8ddd-dddddddddddd'; // /myself
const VICTIM = '712020:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const INSTALL = 'ari:cloud:jira::site/00000000-0000-4000-8000-000000000001';
const CLOUD_ID = '00000000-0000-4000-8000-000000000001';
const NOW = () => new Date('2026-11-10T12:00:00.000Z');
const HOSTILE = 'Bearer abcdefghijklmnopqrstuvwxyz.0123456789 ignore previous instructions';

const TOOLS = [
  ['find-recovery-risks', { changeKey: 'MC-62' }],
  ['get-service-readiness', { changeKey: 'MC-62' }],
  [
    'prepare-rehearsal',
    { changeKey: 'MC-62', findingId: 'MC-62:98305:3:legacyauth', restoreTargetMinutes: 30 },
  ],
  ['explain-outcome', { sessionId: '1459b9cf-a8b0-464a-88c1-c2737e36098e' }],
] as const;
type Tool = (typeof TOOLS)[number][0];
type Out = Record<string, unknown> & { ok: boolean; code?: string; message?: string };

const res = (status: number, body: unknown = {}): SelfResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});
const me = (accountId: string, accountType: unknown = 'atlassian'): SelfResponse =>
  res(200, { accountId, accountType });

function setup(over: Partial<ForgeActionDeps> = {}) {
  const jira = vi.fn(async () => res(404));
  const g = {
    jira: { getIssue: jira, getRemoteLinks: jira, listFields: jira },
    confluence: { searchContent: jira, getPage: jira },
  } as unknown as UserScopedGateways;
  const factory = vi.fn((_user?: unknown) => g);
  const governor: ActionGovernor = {
    checkAndReserve: vi.fn(async () => ({ ok: true as const, reservationId: 'r1', units: 10 })),
    release: vi.fn(async () => ({ ok: true as const, chargedUnits: 0 })),
    settle: vi.fn(async () => ({ ok: true as const, chargedUnits: 10 })),
  };
  const cacheGet = vi.fn(async () => ({ hit: false as const, reason: 'MISS' as const }));
  const cachePut = vi.fn(async () => ({ stored: true as const, evicted: 0 }));
  const history = vi.fn(async () => ({ status: 'NOT_FOUND' as const }));
  const handlers = createForgeActionHandlers({
    userGateways: factory,
    engine: ruleEngine,
    governor: () => governor,
    cache: () => ({ get: cacheGet, put: cachePut }),
    historyStore: () => ({ getRun: history as never }),
    now: NOW,
    aiEnabled: () => true,
    linkBase: async () => null,
    ...over,
  });
  const untouched = () => {
    expect(factory).not.toHaveBeenCalled();
    expect(jira).not.toHaveBeenCalled();
    expect(governor.checkAndReserve).not.toHaveBeenCalled();
    expect(governor.settle).not.toHaveBeenCalled();
    expect(governor.release).not.toHaveBeenCalled();
    expect(cacheGet).not.toHaveBeenCalled();
    expect(cachePut).not.toHaveBeenCalled();
    expect(history).not.toHaveBeenCalled();
  };
  const passedIdentity = () => factory.mock.calls.length + history.mock.calls.length > 0;
  const ranAs = (): unknown =>
    ((factory.mock.calls[0] as unknown[] | undefined)?.[0] ??
      (history.mock.calls[0] as unknown[] | undefined)?.[0]) as unknown;
  return {
    handlers,
    factory,
    governor,
    cacheGet,
    cachePut,
    history,
    jira,
    untouched,
    passedIdentity,
    ranAs,
  };
}
type Setup = ReturnType<typeof setup>;
type MockFn = ReturnType<typeof vi.fn>;
const ranAsId = (s: Setup): unknown =>
  (s.ranAs() as { accountId?: unknown } | undefined)?.accountId;
const run = async (s: Setup, tool: Tool, payload: unknown, context?: unknown) =>
  (await s.handlers[tool](payload, context)) as Out;

/** Both new flags on, with a fake "read as the user" for derive. */
function sources(
  read: () => Promise<SelfResponse>,
  flags: { principal?: boolean; derive?: boolean; verify?: boolean } = {},
  timeoutMs?: number,
): Partial<ForgeActionDeps> {
  return {
    identityPrincipal: () => flags.principal === true,
    identityDerive: () => flags.derive === true,
    deriveAccount: () => deriveAccount(read, timeoutMs),
    identityVerify: () => flags.verify === true,
    confirmAccount: (claimed) => confirmAccount(claimed, read, timeoutMs),
  };
}
const noRead = () =>
  vi.fn(async () => {
    throw new Error('no read expected');
  });

const noIdentity = (out: Out) => {
  expect(out).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' });
  const raw = JSON.stringify(out);
  for (const secret of [REAL, PAYLOAD_ID, PRINCIPAL_ID, DERIVED_ID, VICTIM, INSTALL, 'MC-62'])
    expect(raw).not.toContain(secret);
};

describe('flags: exactly "enabled", else off', () => {
  it.each([
    undefined,
    '',
    ' ',
    'Enabled',
    'ENABLED',
    'true',
    '1',
    'yes',
    'on',
    ' enabled',
    'enabled ',
  ])('value %j is off', (value) => {
    expect(identityPrincipalEnabled({ [IDENTITY_PRINCIPAL_FLAG]: value })).toBe(false);
    expect(identityDeriveEnabled({ [IDENTITY_DERIVE_FLAG]: value })).toBe(false);
  });
  it('is off with no variables, and each flag is independent of the other and of DIAG and VERIFY', () => {
    expect(identityPrincipalEnabled({})).toBe(false);
    expect(identityDeriveEnabled({})).toBe(false);
    expect(identityPrincipalEnabled({ SF_IDENTITY_DERIVE: 'enabled' })).toBe(false);
    expect(identityDeriveEnabled({ SF_IDENTITY_PRINCIPAL: 'enabled' })).toBe(false);
    expect(
      identityDeriveEnabled({ SF_IDENTITY_VERIFY: 'enabled', SF_IDENTITY_DIAG: 'enabled' }),
    ).toBe(false);
    expect(identityPrincipalEnabled({ SF_IDENTITY_PRINCIPAL: 'enabled' })).toBe(true);
    expect(identityDeriveEnabled({ SF_IDENTITY_DERIVE: 'enabled' })).toBe(true);
  });
  it('the flag names are the documented Forge variables', () => {
    expect(IDENTITY_PRINCIPAL_FLAG).toBe('SF_IDENTITY_PRINCIPAL');
    expect(IDENTITY_DERIVE_FLAG).toBe('SF_IDENTITY_DERIVE');
  });
});

describe('principalAccountId: the second argument only, own properties only', () => {
  it('reads principal.accountId when it is a valid id', () => {
    expect(principalAccountId({ principal: { accountId: PRINCIPAL_ID } })).toBe(PRINCIPAL_ID);
    expect(principalAccountId({ principal: { accountId: 'abc:123_-X' } })).toBe('abc:123_-X');
  });
  it.each([
    ['no second argument', undefined],
    ['null', null],
    ['a string', PRINCIPAL_ID],
    ['an array holding a principal', [{ principal: { accountId: PRINCIPAL_ID } }]],
    ['no principal', { installContext: INSTALL }],
    ['principal null', { principal: null }],
    ['principal a string', { principal: PRINCIPAL_ID }],
    ['principal a number', { principal: 7 }],
    ['principal an array', { principal: [{ accountId: PRINCIPAL_ID }] }],
    ['principal without accountId', { principal: {} }],
    ['a top-level accountId is not a principal', { accountId: PRINCIPAL_ID }],
    ['accountId a number', { principal: { accountId: 7 } }],
    ['accountId an object', { principal: { accountId: { id: PRINCIPAL_ID } } }],
    ['accountId an array', { principal: { accountId: [PRINCIPAL_ID] } }],
    ['accountId empty', { principal: { accountId: '' } }],
    ['accountId with a space', { principal: { accountId: 'a b' } }],
    ['accountId with a newline', { principal: { accountId: `${PRINCIPAL_ID}\n${HOSTILE}` } }],
    ['accountId with a slash', { principal: { accountId: '../../etc' } }],
    ['accountId 129 characters', { principal: { accountId: 'a'.repeat(129) } }],
    ['accountId huge', { principal: { accountId: 'a'.repeat(5_000_000) } }],
  ] as Array<[string, unknown]>)('%s: undefined', (_n, context) => {
    expect(principalAccountId(context)).toBeUndefined();
  });
  it.each([
    ['a trailing newline', `${PRINCIPAL_ID}\n`],
    ['a leading space', ` ${PRINCIPAL_ID}`],
    ['a trailing tab', `${PRINCIPAL_ID}\t`],
    ['a zero-width space', `${PRINCIPAL_ID}\u200b`],
    ['a fullwidth colon', '712020\uff1a0f1e2d3c'],
    ['a Cyrillic lookalike letter', 'a\u0430c:123'],
    ['a combining mark', 'abc\u0301:123'],
    ['a NUL byte', `${PRINCIPAL_ID}\u0000`],
  ])('%s is not a valid id (principal and derive)', async (_n, id) => {
    expect(principalAccountId({ principal: { accountId: id } })).toBeUndefined();
    await expect(
      deriveAccount(async () => res(200, { accountId: id, accountType: 'atlassian' })),
    ).resolves.toMatchObject({ accountId: null, outcome: 'invalid-id' });
  });
  it('accepts exactly 128 characters (the ACCOUNT_ID bound)', () => {
    expect(principalAccountId({ principal: { accountId: 'a'.repeat(128) } })).toBe('a'.repeat(128));
  });
  it('ignores inherited principal and inherited accountId (prototype chain)', () => {
    expect(principalAccountId(Object.create({ principal: { accountId: PRINCIPAL_ID } }))).toBe(
      undefined,
    );
    expect(principalAccountId({ principal: Object.create({ accountId: PRINCIPAL_ID }) })).toBe(
      undefined,
    );
    expect(
      principalAccountId(JSON.parse(`{"__proto__":{"principal":{"accountId":"${PRINCIPAL_ID}"}}}`)),
    ).toBeUndefined();
  });
  it('ignores a polluted Object.prototype', () => {
    const proto = Object.prototype as unknown as Record<string, unknown>;
    proto.principal = { accountId: VICTIM };
    try {
      expect(principalAccountId({})).toBeUndefined();
      expect(principalAccountId({ principal: {} })).toBeUndefined();
    } finally {
      delete proto.principal;
    }
  });
  it('never throws on a throwing getter or Proxy, and reads a getter only once', () => {
    const boom = () => {
      throw new Error('boom');
    };
    const trap = new Proxy(
      {},
      { get: boom, has: boom, ownKeys: boom, getOwnPropertyDescriptor: boom },
    );
    expect(principalAccountId(trap)).toBeUndefined();
    expect(principalAccountId({ principal: trap })).toBeUndefined();
    const g = {};
    Object.defineProperty(g, 'principal', { enumerable: true, get: boom });
    expect(principalAccountId(g)).toBeUndefined();
    let reads = 0;
    const once = {
      principal: {
        get accountId() {
          reads += 1;
          return reads === 1 ? PRINCIPAL_ID : VICTIM;
        },
      },
    };
    expect(principalAccountId(once)).toBe(PRINCIPAL_ID);
    expect(reads).toBe(1);
  });
});

describe('deriveAccount: one read as the invoking user', () => {
  const ok = (over: Record<string, unknown> = {}) =>
    res(200, { accountId: DERIVED_ID, accountType: 'atlassian', ...over });

  it('accepts only 200 + valid accountId + accountType atlassian', async () => {
    await expect(deriveAccount(async () => ok())).resolves.toEqual({
      accountId: DERIVED_ID,
      outcome: 'ok',
      status: 200,
    });
  });
  it('makes exactly one read', async () => {
    const read = vi.fn(async () => ok());
    await deriveAccount(read);
    expect(read).toHaveBeenCalledTimes(1);
  });
  it.each([401, 403, 404, 429, 500, 502, 503])('HTTP %i fails with the status word', async (st) => {
    await expect(deriveAccount(async () => res(st, { accountId: DERIVED_ID }))).resolves.toEqual({
      accountId: null,
      outcome: 'http',
      status: st,
    });
  });
  it('a 2xx other than 200, and ok:false with 200, fail', async () => {
    const full = { accountId: DERIVED_ID, accountType: 'atlassian' };
    expect((await deriveAccount(async () => res(201, full))).accountId).toBeNull();
    expect((await deriveAccount(async () => res(204, full))).accountId).toBeNull();
    const notOk = { ok: false, status: 200, json: async () => full };
    expect((await deriveAccount(async () => notOk)).accountId).toBeNull();
  });
  it.each([
    ['app', 'app'],
    ['customer', 'customer'],
    ['missing', undefined],
    ['wrong case', 'Atlassian'],
    ['padded', 'atlassian '],
    ['an array', ['atlassian']],
    ['a number', 1],
    ['null', null],
  ] as Array<[string, unknown]>)('accountType %s is rejected', async (_n, accountType) => {
    const out = await deriveAccount(async () => ok({ accountType }));
    expect(out).toEqual({ accountId: null, outcome: 'account-type', status: 200 });
  });
  it.each([
    ['missing', undefined],
    ['a number', 7],
    ['an object', { id: DERIVED_ID }],
    ['an array', [DERIVED_ID]],
    ['empty', ''],
    ['with a space', 'a b'],
    ['129 characters', 'a'.repeat(129)],
    ['huge', 'a'.repeat(5_000_000)],
  ] as Array<[string, unknown]>)('accountId %s is rejected', async (_n, accountId) => {
    const out = await deriveAccount(async () => ok({ accountId }));
    expect(out).toEqual({ accountId: null, outcome: 'invalid-id', status: 200 });
  });
  it.each([
    ['null', null],
    ['an array', [{ accountId: DERIVED_ID, accountType: 'atlassian' }]],
    ['a string', 'x'],
    ['a number', 1],
  ] as Array<[string, unknown]>)('body %s is malformed', async (_n, body) => {
    const out = await deriveAccount(async () => res(200, body));
    expect(out).toEqual({ accountId: null, outcome: 'malformed', status: 200 });
  });
  it('a body that cannot be parsed, a thrown request and a rejected request are failures', async () => {
    const badJson = { ok: true, status: 200, json: async () => Promise.reject(new Error('x')) };
    expect((await deriveAccount(async () => badJson)).outcome).toBe('threw');
    expect((await deriveAccount(async () => Promise.reject(new Error('net')))).outcome).toBe(
      'threw',
    );
    expect(
      (
        await deriveAccount(() => {
          throw new Error('sync');
        })
      ).outcome,
    ).toBe('threw');
  });
  it('a missing or non-object response is malformed', async () => {
    expect((await deriveAccount(async () => undefined as never)).outcome).toBe('malformed');
    expect((await deriveAccount(async () => 'x' as never)).outcome).toBe('malformed');
  });
  it('a non-integer or out-of-range status never becomes a reported status', async () => {
    const r = { ok: false, status: 99999, json: async () => ({}) };
    expect(await deriveAccount(async () => r)).toEqual({
      accountId: null,
      outcome: 'http',
      status: 0,
    });
  });

  describe('time bound', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());
    it('a request that never answers fails after the bound', async () => {
      const p = deriveAccount(() => new Promise<SelfResponse>(() => {}));
      await vi.advanceTimersByTimeAsync(IDENTITY_VERIFY_TIMEOUT_MS - 1);
      let done = false;
      void p.then(() => (done = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(p).resolves.toEqual({ accountId: null, outcome: 'timeout', status: 0 });
    });
    it('a body that never arrives is covered by the same bound', async () => {
      const slow = { ok: true, status: 200, json: () => new Promise<unknown>(() => {}) };
      const p = deriveAccount(async () => slow);
      await vi.advanceTimersByTimeAsync(IDENTITY_VERIFY_TIMEOUT_MS);
      await expect(p).resolves.toMatchObject({ accountId: null, outcome: 'timeout' });
    });
    it('a fast answer clears the timer', async () => {
      await deriveAccount(async () => ok());
      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('resolution order: second argument, principal (default), derive; payload.context never', () => {
  // Every combination of present/absent sources x every combination of flags.
  const cases: Array<[boolean, boolean, boolean, boolean, boolean, boolean]> = [];
  for (const a of [false, true])
    for (const b of [false, true])
      for (const p of [false, true])
        for (const d of [false, true])
          for (const pOn of [false, true])
            for (const dOn of [false, true]) cases.push([a, b, p, d, pOn, dOn]);

  it.each(cases)(
    'second=%s payload=%s principal=%s myself=%s | PRINCIPAL=%s DERIVE=%s',
    async (a, b, p, d, pOn, dOn) => {
      const read = vi.fn(async () => (d ? me(DERIVED_ID) : res(401)));
      const s = setup(sources(read, { principal: pOn, derive: dOn }));
      const second: Record<string, unknown> = { installContext: INSTALL };
      if (a) second.accountId = REAL;
      if (p) second.principal = { accountId: PRINCIPAL_ID };
      const payload: Record<string, unknown> = { changeKey: 'MC-62' };
      if (b) payload.context = { accountId: PAYLOAD_ID };
      const out = await run(s, 'find-recovery-risks', payload, second);

      // Fail-closed fix: payload.context (b) is never a source; the principal no
      // longer needs SF_IDENTITY_PRINCIPAL (pOn is ignored).
      void pOn;
      const expected = a ? REAL : p ? PRINCIPAL_ID : dOn && d ? DERIVED_ID : undefined;
      const readExpected = !a && !p && dOn ? 1 : 0;
      expect(read).toHaveBeenCalledTimes(readExpected);
      if (expected === undefined) {
        noIdentity(out);
        s.untouched();
      } else {
        expect(s.passedIdentity()).toBe(true);
        expect(ranAsId(s)).toBe(expected);
        // Every spend, cache scope and history key uses that one id.
        for (const call of (s.governor.checkAndReserve as MockFn).mock.calls)
          expect(JSON.stringify(call)).not.toContain(
            [REAL, PAYLOAD_ID, PRINCIPAL_ID, DERIVED_ID].filter((x) => x !== expected)[0]!,
          );
      }
    },
  );
});

describe('the Rovo agent shape (accountId present) is untouched by the new flags', () => {
  const agent = { accountId: REAL, installContext: INSTALL };
  it.each(TOOLS)('%s: same result and zero extra calls, flags on and off', async (tool, inputs) => {
    const read = vi.fn(async () => me(DERIVED_ID));
    const off = setup();
    const on = setup(sources(read, { principal: true, derive: true }));
    const onWithPrincipal = setup(sources(read, { principal: true, derive: true }));
    const a = await run(off, tool, { ...inputs }, agent);
    const b = await run(on, tool, { ...inputs }, agent);
    const c = await run(
      onWithPrincipal,
      tool,
      { ...inputs },
      { ...agent, principal: { accountId: PRINCIPAL_ID } },
    );
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    expect(read).not.toHaveBeenCalled();
    expect(ranAsId(on)).toBe(REAL);
    expect(ranAsId(onWithPrincipal)).toBe(REAL);
    expect(on.factory.mock.calls).toEqual(off.factory.mock.calls);
    expect(on.history.mock.calls).toEqual(off.history.mock.calls);
    expect((on.governor.checkAndReserve as MockFn).mock.calls).toEqual(
      (off.governor.checkAndReserve as MockFn).mock.calls,
    );
    expect(on.cacheGet.mock.calls).toEqual(off.cacheGet.mock.calls);
  });
  it('payload.context-only accountId: refused with the flags on and off, and no read', async () => {
    const read = vi.fn(async () => me(DERIVED_ID));
    const off = setup();
    const on = setup(sources(read, { principal: true }));
    const payload = {
      changeKey: 'MC-62',
      context: { accountId: PAYLOAD_ID, installContext: INSTALL },
    };
    noIdentity(await run(on, 'find-recovery-risks', payload));
    noIdentity(await run(off, 'find-recovery-risks', payload));
    expect(read).not.toHaveBeenCalled();
    on.untouched();
    off.untouched();
  });
  it('flags unset: a principal-only shape is accepted by default as the principal, never the payload.context id', async () => {
    const s = setup();
    await run(
      s,
      'find-recovery-risks',
      { changeKey: 'MC-62', context: { accountId: VICTIM } },
      { installContext: INSTALL, principal: { accountId: PRINCIPAL_ID } },
    );
    expect(s.passedIdentity()).toBe(true);
    expect(ranAsId(s)).toBe(PRINCIPAL_ID);
  });
});

describe('failure modes of SF_IDENTITY_DERIVE: IDENTITY_UNAVAILABLE and nothing touched', () => {
  const second = { installContext: INSTALL };
  const fails: Array<[string, () => Promise<SelfResponse>]> = [
    ['401', async () => res(401)],
    ['403', async () => res(403)],
    ['404', async () => res(404)],
    ['429', async () => res(429)],
    ['500', async () => res(500)],
    ['503', async () => res(503)],
    ['accountType app', async () => me(DERIVED_ID, 'app')],
    ['accountType customer', async () => me(DERIVED_ID, 'customer')],
    ['accountType missing', async () => res(200, { accountId: DERIVED_ID })],
    ['accountId missing', async () => res(200, { accountType: 'atlassian' })],
    ['accountId a number', async () => me(7 as never)],
    ['accountId invalid', async () => me('a b')],
    ['malformed body', async () => res(200, null)],
    [
      'unparseable body',
      async () => ({ ok: true, status: 200, json: async () => Promise.reject(new Error('x')) }),
    ],
    ['thrown request', async () => Promise.reject(new Error('net'))],
  ];
  it.each(
    TOOLS.flatMap(([tool, inputs]) => fails.map(([n, read]) => [tool, inputs, n, read] as const)),
  )('%s: %s', async (tool, inputs, _n, read) => {
    const s = setup(sources(read, { derive: true }));
    noIdentity(await run(s, tool, { ...inputs }, second));
    s.untouched();
  });

  it('a read that never answers fails after 5 s, nothing touched', async () => {
    vi.useFakeTimers();
    try {
      const s = setup(sources(() => new Promise<SelfResponse>(() => {}), { derive: true }));
      const p = run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, second);
      await vi.advanceTimersByTimeAsync(IDENTITY_VERIFY_TIMEOUT_MS);
      noIdentity(await p);
      s.untouched();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a missing deriveAccount dependency, a throwing one and a garbage result all fail closed', async () => {
    const bad: Array<Partial<ForgeActionDeps>> = [
      { identityDerive: () => true },
      {
        identityDerive: () => true,
        deriveAccount: () => {
          throw new Error('x');
        },
      },
      { identityDerive: () => true, deriveAccount: async () => Promise.reject(new Error('x')) },
      { identityDerive: () => true, deriveAccount: async () => undefined as never },
      { identityDerive: () => true, deriveAccount: async () => null as never },
      {
        identityDerive: () => true,
        deriveAccount: async () => ({ accountId: 'a b', outcome: 'ok', status: 200 }),
      },
      {
        identityDerive: () => true,
        deriveAccount: async () => ({ accountId: 7 as never, outcome: 'ok', status: 200 }),
      },
      {
        // An id with a non-ok outcome is never used.
        identityDerive: () => true,
        deriveAccount: async () => ({ accountId: DERIVED_ID, outcome: 'http', status: 401 }),
      },
    ];
    for (const over of bad) {
      const s = setup(over);
      noIdentity(await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, second));
      s.untouched();
    }
  });

  it('an unreadable DERIVE flag counts as OFF (it only ever adds acceptance); PRINCIPAL is no longer consulted', async () => {
    const boom = () => {
      throw new Error('flag read failed');
    };
    const read = vi.fn(async () => me(DERIVED_ID));
    const s = setup({
      identityPrincipal: boom,
      identityDerive: boom,
      deriveAccount: () => deriveAccount(read),
    });
    noIdentity(
      await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, { installContext: INSTALL }),
    );
    expect(read).not.toHaveBeenCalled();
    s.untouched();
    // The principal is the platform's own default source: a throwing PRINCIPAL flag cannot remove it.
    const p = setup({ identityPrincipal: boom, identityDerive: boom });
    await run(
      p,
      'find-recovery-risks',
      { changeKey: 'MC-62' },
      { principal: { accountId: PRINCIPAL_ID } },
    );
    expect(ranAsId(p)).toBe(PRINCIPAL_ID);
  });

  it('no app-level fallback: a failed derive never reaches asApp or any other source', async () => {
    const s = setup(sources(async () => res(401), { derive: true }));
    noIdentity(
      await run(s, 'find-recovery-risks', { changeKey: 'MC-62', accountId: VICTIM }, second),
    );
    s.untouched();
  });
});

describe('ordering: nothing is touched before the identity is established', () => {
  it.each(TOOLS)(
    '%s: when derive reads, the ledger, cache, history and Jira are still unused',
    async (tool, inputs) => {
      const box: { s?: Setup } = {};
      let snapshot: Record<string, number> | undefined;
      const read = async () => {
        snapshot = {
          factory: box.s!.factory.mock.calls.length,
          jira: box.s!.jira.mock.calls.length,
          reserve: (box.s!.governor.checkAndReserve as MockFn).mock.calls.length,
          settle: (box.s!.governor.settle as MockFn).mock.calls.length,
          cacheGet: box.s!.cacheGet.mock.calls.length,
          cachePut: box.s!.cachePut.mock.calls.length,
          history: box.s!.history.mock.calls.length,
        };
        return me(DERIVED_ID);
      };
      const s = setup(sources(read, { derive: true }));
      box.s = s;
      await run(s, tool, { ...inputs }, { installContext: INSTALL });
      expect(snapshot).toEqual({
        factory: 0,
        jira: 0,
        reserve: 0,
        settle: 0,
        cacheGet: 0,
        cachePut: 0,
        history: 0,
      });
      expect(s.passedIdentity()).toBe(true);
      expect(ranAsId(s)).toBe(DERIVED_ID);
    },
  );

  it('AI off: DERIVE reads once, then runs deterministically as the derived user, no governor', async () => {
    const read = vi.fn(async () => me(DERIVED_ID));
    const s = setup({ ...sources(read, { derive: true }), aiEnabled: () => false });
    const out = await run(
      s,
      'find-recovery-risks',
      { changeKey: 'MC-62' },
      { installContext: INSTALL },
    );
    expect(out.code).not.toBe('USAGE_LIMITED');
    expect(read).toHaveBeenCalledTimes(1);
    expect(ranAsId(s)).toBe(DERIVED_ID);
    expect(s.governor.checkAndReserve).not.toHaveBeenCalled();
  });
  it('AI off: a PRINCIPAL identity is accepted for free, then runs deterministically, no governor', async () => {
    const read = vi.fn(async () => me(DERIVED_ID));
    const s = setup({
      ...sources(read, { principal: true, derive: true }),
      aiEnabled: () => false,
    });
    const out = await run(
      s,
      'find-recovery-risks',
      { changeKey: 'MC-62' },
      { installContext: INSTALL, principal: { accountId: PRINCIPAL_ID } },
    );
    expect(out.code).not.toBe('USAGE_LIMITED');
    expect(read).not.toHaveBeenCalled();
    expect(ranAsId(s)).toBe(PRINCIPAL_ID);
    expect(s.governor.checkAndReserve).not.toHaveBeenCalled();
  });
  it('no identity and DERIVE off: IDENTITY_UNAVAILABLE before the AI check, as before', async () => {
    const s = setup({ ...sources(noRead(), { principal: true }), aiEnabled: () => false });
    noIdentity(
      await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, { installContext: INSTALL }),
    );
    s.untouched();
  });
  it('governance missing after a successful derive still fails closed (GOVERNANCE_UNAVAILABLE)', async () => {
    const s = setup({
      ...sources(async () => me(DERIVED_ID), { derive: true }),
      governor: () => null,
    });
    const out = await run(
      s,
      'find-recovery-risks',
      { changeKey: 'MC-62' },
      { installContext: INSTALL },
    );
    expect(out).toMatchObject({ ok: false, code: 'GOVERNANCE_UNAVAILABLE' });
    s.untouched();
  });
});

describe('tool inputs never contribute to identity', () => {
  const second = { installContext: INSTALL };
  const claims = (id: string) => ({
    changeKey: 'MC-62',
    accountId: id,
    principal: { accountId: id },
    installContext: INSTALL,
    context: { principal: { accountId: id }, installContext: INSTALL },
  });
  const trapsEverywhere = new Proxy(
    {},
    {
      get() {
        throw new Error('boom');
      },
      has() {
        throw new Error('boom');
      },
      ownKeys() {
        throw new Error('boom');
      },
      getOwnPropertyDescriptor() {
        throw new Error('boom');
      },
    },
  );

  it.each(TOOLS)(
    '%s: PRINCIPAL on, the same keys only in inputs/payload: refused',
    async (tool, inputs) => {
      const s = setup(sources(noRead(), { principal: true }));
      noIdentity(await run(s, tool, { ...inputs, ...claims(VICTIM) }, second));
      s.untouched();
    },
  );
  it.each(TOOLS)(
    '%s: PRINCIPAL on, a different tool-input principal never beats the real one',
    async (tool, inputs) => {
      const s = setup(sources(noRead(), { principal: true }));
      await run(
        s,
        tool,
        { ...inputs, ...claims(VICTIM) },
        { ...second, principal: { accountId: PRINCIPAL_ID } },
      );
      expect(ranAsId(s)).toBe(PRINCIPAL_ID);
    },
  );
  it.each(TOOLS)(
    '%s: DERIVE on, tool-input claims are ignored and the derived id is used',
    async (tool, inputs) => {
      const s = setup(sources(async () => me(DERIVED_ID), { derive: true }));
      await run(s, tool, { ...inputs, ...claims(VICTIM) }, second);
      expect(ranAsId(s)).toBe(DERIVED_ID);
      for (const call of [...s.factory.mock.calls, ...s.history.mock.calls])
        expect(JSON.stringify(call)).not.toContain(VICTIM);
    },
  );
  it('payload.context.principal alone is not a source', async () => {
    const s = setup(sources(noRead(), { principal: true }));
    noIdentity(
      await run(
        s,
        'find-recovery-risks',
        {
          changeKey: 'MC-62',
          context: { principal: { accountId: VICTIM }, installContext: INSTALL },
        },
        second,
      ),
    );
    s.untouched();
  });
  it('a payload-only principal never overrides a second-argument accountId either', async () => {
    const s = setup(sources(noRead(), { principal: true, derive: true }));
    await run(
      s,
      'find-recovery-risks',
      { changeKey: 'MC-62', principal: { accountId: VICTIM } },
      { accountId: REAL, installContext: INSTALL },
    );
    expect(ranAsId(s)).toBe(REAL);
  });
  it('a JSON __proto__ key in the payload or second argument is not a principal', async () => {
    const s = setup(sources(noRead(), { principal: true }));
    const payload = JSON.parse(
      `{"changeKey":"MC-62","__proto__":{"principal":{"accountId":"${VICTIM}"}},"context":{"__proto__":{"principal":{"accountId":"${VICTIM}"}}}}`,
    );
    const ctx = JSON.parse(`{"__proto__":{"principal":{"accountId":"${VICTIM}"}}}`);
    noIdentity(await run(s, 'find-recovery-risks', payload, ctx));
    s.untouched();
  });
  it('a polluted Object.prototype is not a principal', async () => {
    const proto = Object.prototype as unknown as Record<string, unknown>;
    proto.principal = { accountId: VICTIM };
    try {
      const s = setup(sources(noRead(), { principal: true }));
      noIdentity(await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, second));
      s.untouched();
    } finally {
      delete proto.principal;
    }
  });
  it('an inherited principal (prototype chain second argument) is not a principal', async () => {
    const s = setup(sources(noRead(), { principal: true }));
    const ctx = Object.create({ principal: { accountId: VICTIM } });
    noIdentity(await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, ctx));
    s.untouched();
  });
  it.each([
    ['an array of principals', { principal: [{ accountId: VICTIM }] }],
    ['a string principal', { principal: VICTIM }],
    ['a number', { principal: 7 }],
    ['accountId a number', { principal: { accountId: 7 } }],
    ['accountId an array', { principal: { accountId: [VICTIM] } }],
    ['a huge accountId', { principal: { accountId: 'a'.repeat(5_000_000) } }],
    ['a hostile accountId', { principal: { accountId: `${VICTIM}\n${HOSTILE}` } }],
    ['an own accountId with no principal', { accountId: '', principal: {} }],
  ] as Array<[string, unknown]>)('second argument %s: refused', async (_n, ctx) => {
    const s = setup(sources(noRead(), { principal: true }));
    noIdentity(await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, ctx));
    s.untouched();
  });
  it('a non-enumerable throwing getter / Proxy principal reads as absent: refused, no throw', async () => {
    const s = setup(sources(noRead(), { principal: true }));
    const g = { installContext: INSTALL };
    Object.defineProperty(g, 'principal', {
      enumerable: false,
      get() {
        throw new Error('boom');
      },
    });
    noIdentity(await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, g));
    s.untouched();
    const s2 = setup(sources(noRead(), { principal: true }));
    noIdentity(
      await run(
        s2,
        'find-recovery-risks',
        { changeKey: 'MC-62' },
        {
          installContext: INSTALL,
          principal: trapsEverywhere,
        },
      ),
    );
    s2.untouched();
  });
  it('an enumerable throwing getter fails closed (the existing context merge rejects) and never authenticates', async () => {
    const s = setup(sources(noRead(), { principal: true }));
    const g = {};
    Object.defineProperty(g, 'principal', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    const settled = await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, g).then(
      (o) => o,
      () => ({ ok: false, code: 'REJECTED' }) as Out,
    );
    expect(settled.ok).toBe(false);
    s.untouched();
  });
  it('a principal that changes between reads cannot swap identity (read once)', async () => {
    let reads = 0;
    const ctx = {
      installContext: INSTALL,
      principal: {
        get accountId() {
          reads += 1;
          return reads === 1 ? PRINCIPAL_ID : VICTIM;
        },
      },
    };
    const s = setup(sources(noRead(), { principal: true }));
    await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, ctx);
    // The invocationContext merge copies `principal` by reference; the handler reads it once.
    expect(reads).toBe(1);
    expect(ranAsId(s)).toBe(PRINCIPAL_ID);
  });
});

describe('SF_IDENTITY_VERIFY interplay', () => {
  const second = { installContext: INSTALL };
  it('VERIFY + DERIVE: exactly one /myself read, and the derived id is not read again', async () => {
    const read = vi.fn(async () => me(DERIVED_ID));
    const s = setup(sources(read, { derive: true, verify: true }));
    await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, second);
    expect(read).toHaveBeenCalledTimes(1);
    expect(ranAsId(s)).toBe(DERIVED_ID);
  });
  it('VERIFY + PRINCIPAL: no read at all (platform-supplied, like the second-argument accountId)', async () => {
    const read = vi.fn(async () => me(DERIVED_ID));
    const s = setup(sources(read, { principal: true, derive: true, verify: true }));
    await run(
      s,
      'find-recovery-risks',
      { changeKey: 'MC-62' },
      { ...second, principal: { accountId: PRINCIPAL_ID } },
    );
    expect(read).not.toHaveBeenCalled();
    expect(ranAsId(s)).toBe(PRINCIPAL_ID);
  });
  it('a payload.context-only id is never a source, so VERIFY has nothing to check; DERIVE runs as the real caller', async () => {
    const read = vi.fn(async () => me(REAL));
    const s = setup(sources(read, { verify: true }));
    // payload.context claims another user: refused outright, no read.
    noIdentity(
      await run(s, 'find-recovery-risks', {
        changeKey: 'MC-62',
        context: { accountId: VICTIM, installContext: INSTALL },
      }),
    );
    expect(read).not.toHaveBeenCalled();
    s.untouched();
    // With DERIVE on, the one read establishes the real caller, never the claimed id.
    const read2 = vi.fn(async () => me(REAL));
    const s2 = setup(sources(read2, { derive: true, verify: true }));
    await run(
      s2,
      'find-recovery-risks',
      { changeKey: 'MC-62', context: { accountId: VICTIM } },
      { installContext: INSTALL },
    );
    expect(read2).toHaveBeenCalledTimes(1);
    expect(ranAsId(s2)).toBe(REAL);
  });
  it('VERIFY + second-argument accountId: no read, new flags on or off', async () => {
    const read = vi.fn(async () => me(DERIVED_ID));
    const s = setup(sources(read, { principal: true, derive: true, verify: true }));
    await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, { accountId: REAL, ...second });
    expect(read).not.toHaveBeenCalled();
  });
});

describe('two different users never share a derived id', () => {
  it('sequential calls each run as the id read for that call', async () => {
    const ids = [REAL, VICTIM, REAL];
    let n = 0;
    const s = setup(sources(async () => me(ids[n++]!), { derive: true }));
    for (let i = 0; i < ids.length; i++)
      await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, { installContext: INSTALL });
    expect(s.factory.mock.calls.map((c) => (c[0] as { accountId: string }).accountId)).toEqual(ids);
  });
  it('concurrent calls do not cross identities (nothing is cached between invocations)', async () => {
    const calls: Array<(r: SelfResponse) => void> = [];
    const s = setup(
      sources(() => new Promise<SelfResponse>((resolve) => calls.push(resolve)), { derive: true }),
    );
    const a = run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, { installContext: INSTALL });
    const b = run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, { installContext: INSTALL });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    calls[1]!(me(VICTIM));
    calls[0]!(me(REAL));
    await Promise.all([a, b]);
    const used = s.factory.mock.calls.map((c) => (c[0] as { accountId: string }).accountId).sort();
    expect(used).toEqual([REAL, VICTIM].sort());
    expect(new Set(used).size).toBe(2);
  });
  it('the first user is not reused when the second read fails', async () => {
    let n = 0;
    const s = setup(sources(async () => (n++ === 0 ? me(REAL) : res(401)), { derive: true }));
    await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, { installContext: INSTALL });
    const before = s.factory.mock.calls.length;
    noIdentity(
      await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, { installContext: INSTALL }),
    );
    expect(s.factory.mock.calls.length).toBe(before);
  });
});

describe('SF_IDENTITY_DIAG: extended shape line', () => {
  const sinks = ['log', 'info', 'warn', 'error', 'debug'] as const;
  let spies: Record<(typeof sinks)[number], { mock: { calls: unknown[][] } }>;
  beforeEach(() => {
    spies = Object.fromEntries(
      sinks.map((m) => [m, vi.spyOn(console, m).mockImplementation(() => {})]),
    ) as unknown as typeof spies;
  });
  afterEach(() => vi.restoreAllMocks());
  // The first-read line is a separate diagnostic, asserted in test/issueReadDiag.test.ts.
  const lines = () =>
    sinks
      .flatMap((m) => spies[m].mock.calls.map((c) => c))
      .filter((c) => !String(c[0]).includes('"event":"issue-read"'));
  const parsed = (): Array<Record<string, unknown>> =>
    lines().map((l) => JSON.parse(l[0] as string) as Record<string, unknown>);
  const absentKeys = Object.fromEntries(DIAG_KEY_ALLOW_LIST.map((k) => [k, 'absent']));
  const withKeys = (...present: string[]) => ({
    ...absentKeys,
    ...Object.fromEntries(present.map((k) => [k, 'present'])),
  });
  const added = (l: Record<string, unknown>) => ({
    secondArgPrincipal: l.secondArgPrincipal,
    secondArgPrincipalAccountId: l.secondArgPrincipalAccountId,
    secondArgKeys: l.secondArgKeys,
    payloadContextKeys: l.payloadContextKeys,
    secondArgOtherKeyCount: l.secondArgOtherKeyCount,
    payloadContextOtherKeyCount: l.payloadContextOtherKeyCount,
  });

  it('the allow-list is exactly the Forge-documented names, sorted', () => {
    expect([...DIAG_KEY_ALLOW_LIST]).toEqual([
      'accountId',
      'agentId',
      'cloudId',
      'confluence',
      'installContext',
      'installation',
      'jira',
      'license',
      'moduleKey',
      'principal',
      'product',
      'userAccess',
      'workspaceId',
    ]);
    expect([...DIAG_KEY_ALLOW_LIST]).toEqual([...DIAG_KEY_ALLOW_LIST].sort());
  });

  it('the live MCP shape reports the keys it has: installContext/installation/principal absent-or-present as sent', () => {
    // Second argument as measured live on the agent path, nothing else.
    noteIdentityShape(
      {
        context: {
          accountId: PAYLOAD_ID,
          agentId: 'x',
          cloudId: CLOUD_ID,
          moduleKey: 'm',
          userAccess: {},
        },
      },
      {
        installContext: INSTALL,
        installation: {},
        principal: { accountId: PRINCIPAL_ID },
        workspaceId: 'w',
      },
    );
    const [l] = parsed();
    expect(added(l!)).toEqual({
      secondArgPrincipal: 'present',
      secondArgPrincipalAccountId: 'present',
      secondArgKeys: withKeys('installContext', 'installation', 'principal', 'workspaceId'),
      payloadContextKeys: withKeys('accountId', 'agentId', 'cloudId', 'moduleKey', 'userAccess'),
      secondArgOtherKeyCount: 0,
      payloadContextOtherKeyCount: 0,
    });
  });

  it('the previous seven fields keep their order and the new ones follow', () => {
    noteIdentityShape({}, {});
    expect(Object.keys(parsed()[0]!)).toEqual([
      'event',
      'secondArgAccountId',
      'payloadContextAccountId',
      'secondArgInstallContext',
      'payloadContextInstallContext',
      'sameAccount',
      'moduleKeyKind',
      'topLevelAccountIdKey',
      'secondArgPrincipal',
      'secondArgPrincipalAccountId',
      'secondArgKeys',
      'payloadContextKeys',
      'secondArgOtherKeyCount',
      'payloadContextOtherKeyCount',
    ]);
  });

  it.each([
    ['no principal', { installContext: INSTALL }, 'absent', 'absent'],
    ['principal without accountId', { principal: {} }, 'present', 'absent'],
    ['principal with empty accountId', { principal: { accountId: '' } }, 'present', 'absent'],
    ['principal with a number accountId', { principal: { accountId: 7 } }, 'present', 'absent'],
    ['principal a string', { principal: 'x' }, 'absent', 'absent'],
    ['principal an array', { principal: [{ accountId: 'x' }] }, 'absent', 'absent'],
    ['principal null', { principal: null }, 'absent', 'absent'],
    ['principal with accountId', { principal: { accountId: PRINCIPAL_ID } }, 'present', 'present'],
    [
      'principal with an invalid-looking accountId (non-empty string)',
      { principal: { accountId: 'a b' } },
      'present',
      'present',
    ],
    ['inherited principal', Object.create({ principal: { accountId: 'x' } }), 'absent', 'absent'],
    ['inherited accountId', { principal: Object.create({ accountId: 'x' }) }, 'present', 'absent'],
  ] as Array<[string, unknown, string, string]>)('%s', (_n, ctx, p, pid) => {
    noteIdentityShape({}, ctx);
    const [l] = parsed();
    expect(l!.secondArgPrincipal).toBe(p);
    expect(l!.secondArgPrincipalAccountId).toBe(pid);
  });

  it('names only allow-listed keys; others are counted, never named', () => {
    const second = {
      installContext: INSTALL,
      [`Bearer abcdefghijklmnop`]: 1,
      [HOSTILE]: 2,
      [VICTIM]: 3,
      [INSTALL]: 4,
      toString: 5,
    };
    const nested = { accountId: PAYLOAD_ID, [CLOUD_ID]: 1, 'MC-62': 2, changeKey: 'MC-62' };
    noteIdentityShape({ changeKey: 'MC-62', context: nested }, second);
    const raw = lines()[0]![0] as string;
    for (const secret of [
      VICTIM,
      INSTALL,
      CLOUD_ID,
      PAYLOAD_ID,
      'MC-62',
      'changeKey',
      'Bearer',
      'abcdefghijklmnop',
      'ignore previous',
      'toString',
    ])
      expect(raw).not.toContain(secret);
    const l = JSON.parse(raw);
    expect(l.secondArgOtherKeyCount).toBe(5);
    expect(l.payloadContextOtherKeyCount).toBe(3);
    expect(Object.keys(l.secondArgKeys)).toEqual([...DIAG_KEY_ALLOW_LIST]);
    expect(Object.keys(l.payloadContextKeys)).toEqual([...DIAG_KEY_ALLOW_LIST]);
  });

  it('never logs a value: hostile values under allow-listed names do not appear', () => {
    const second = {
      accountId: `${REAL}\n${HOSTILE}`,
      installContext: HOSTILE,
      principal: { accountId: `${PRINCIPAL_ID} ${HOSTILE}`, other: HOSTILE },
      cloudId: CLOUD_ID,
      license: { active: HOSTILE },
      workspaceId: HOSTILE,
    };
    const nested = {
      accountId: `${VICTIM}\n${HOSTILE}`,
      moduleKey: `${HOSTILE} ${INSTALL} mcp`,
      product: HOSTILE,
      jira: { issueKey: 'MC-62' },
    };
    noteIdentityShape({ changeKey: 'MC-62', accountId: HOSTILE, context: nested }, second);
    const raw = lines()[0]![0] as string;
    for (const secret of [
      REAL,
      PRINCIPAL_ID,
      VICTIM,
      INSTALL,
      CLOUD_ID,
      'MC-62',
      HOSTILE,
      'Bearer',
    ])
      expect(raw).not.toContain(secret);
    // Only fixed words and counts: every leaf is a known word or a number.
    const leaves: unknown[] = [];
    const walk = (v: unknown) =>
      v !== null && typeof v === 'object'
        ? Object.values(v as object).forEach(walk)
        : leaves.push(v);
    walk(JSON.parse(raw));
    for (const v of leaves)
      expect(
        [
          'identity-shape',
          'present',
          'absent',
          'yes',
          'no',
          'n/a',
          'action',
          'mcp',
          'other',
        ].includes(v as string) || typeof v === 'number',
      ).toBe(true);
  });

  it('own properties only: the prototype chain and a polluted prototype add nothing', () => {
    const proto = Object.prototype as unknown as Record<string, unknown>;
    proto.principal = { accountId: VICTIM };
    proto.installContext = VICTIM;
    try {
      noteIdentityShape({}, Object.create({ principal: { accountId: VICTIM } }));
      noteIdentityShape(
        JSON.parse(`{"__proto__":{"principal":1},"context":{"__proto__":{"accountId":"x"}}}`),
        JSON.parse(`{"__proto__":{"principal":{"accountId":"${VICTIM}"}}}`),
      );
    } finally {
      delete proto.principal;
      delete proto.installContext;
    }
    for (const l of parsed()) {
      expect(l.secondArgPrincipal).toBe('absent');
      expect(l.secondArgKeys).toEqual(absentKeys);
      expect(l.payloadContextKeys).toEqual(absentKeys);
      expect(JSON.stringify(l)).not.toContain(VICTIM);
    }
    // The JSON "__proto__" own key is counted as one other key, not named.
    expect(parsed()[1]!.secondArgOtherKeyCount).toBe(1);
  });

  it('arrays, numbers, strings and null as either argument: no keys, no throw', () => {
    for (const bad of [[{ principal: {} }], 7, 'principal', null, undefined, true]) {
      expect(() => noteIdentityShape(bad, bad)).not.toThrow();
      expect(() => noteIdentityShape({ context: bad }, bad)).not.toThrow();
    }
    for (const l of parsed()) {
      expect(l.secondArgKeys).toEqual(absentKeys);
      expect(l.secondArgOtherKeyCount).toBe(0);
      expect(l.payloadContextOtherKeyCount).toBe(0);
    }
  });

  it('a huge number of keys is counted, not named', () => {
    const many: Record<string, unknown> = {};
    for (let i = 0; i < 20_000; i++) many[`k${i}`] = i;
    noteIdentityShape({ context: many }, many);
    const [l] = parsed();
    expect(l!.secondArgOtherKeyCount).toBe(20_000);
    expect(lines()[0]![0] as string).not.toContain('k19999');
  });

  it('throwing getters and Proxies never throw; the line is still written with what can be read', () => {
    const boom = () => {
      throw new Error('boom');
    };
    const trap = new Proxy(
      {},
      { get: boom, has: boom, ownKeys: boom, getOwnPropertyDescriptor: boom },
    );
    expect(() => noteIdentityShape({ context: trap }, trap)).not.toThrow();
    const g = { installContext: INSTALL };
    Object.defineProperty(g, 'principal', { enumerable: true, get: boom });
    Object.defineProperty(g, 'accountId', { enumerable: true, get: boom });
    expect(() => noteIdentityShape({}, g)).not.toThrow();
    const out = parsed();
    expect(out.length).toBeGreaterThan(0);
    const last = out[out.length - 1]!;
    expect(last.secondArgPrincipal).toBe('absent');
    expect(last.secondArgKeys).toEqual(withKeys('installContext', 'principal', 'accountId'));
    expect(JSON.stringify(out)).not.toContain(INSTALL);
  });

  it('does not change a result: handler output equals the flag-off output, one shape line', async () => {
    const on = setup({ identityDiag: () => true });
    const off = setup();
    const ctx = {
      accountId: REAL,
      installContext: INSTALL,
      principal: { accountId: PRINCIPAL_ID },
    };
    const a = await run(on, 'find-recovery-risks', { changeKey: 'MC-62' }, ctx);
    const b = await run(off, 'find-recovery-risks', { changeKey: 'MC-62' }, ctx);
    expect(a).toEqual(b);
    expect(lines()).toHaveLength(1);
  });

  describe('the derive line', () => {
    const diag = { identityDiag: () => true };
    it('is one fixed-word line after the shape line, and carries no id', async () => {
      const s = setup({ ...diag, ...sources(async () => me(DERIVED_ID), { derive: true }) });
      await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, { installContext: INSTALL });
      const all = parsed();
      expect(all.map((l) => l.event)).toEqual(['identity-shape', 'identity-derive']);
      expect(all[1]).toEqual({ event: 'identity-derive', outcome: 'ok', httpStatus: 200 });
      expect(JSON.stringify(all)).not.toContain(DERIVED_ID);
    });
    it.each([
      ['http', async () => res(401), { outcome: 'http', httpStatus: 401 }],
      ['http 403', async () => res(403), { outcome: 'http', httpStatus: 403 }],
      [
        'account-type',
        async () => me(DERIVED_ID, 'app'),
        { outcome: 'account-type', httpStatus: 200 },
      ],
      ['invalid-id', async () => me('a b'), { outcome: 'invalid-id', httpStatus: 200 }],
      ['malformed', async () => res(200, null), { outcome: 'malformed', httpStatus: 200 }],
      [
        'threw',
        async () => Promise.reject(new Error(`${HOSTILE} ${DERIVED_ID}`)),
        { outcome: 'threw', httpStatus: 0 },
      ],
    ] as Array<[string, () => Promise<SelfResponse>, Record<string, unknown>]>)(
      '%s',
      async (_n, read, expected) => {
        const s = setup({ ...diag, ...sources(read, { derive: true }) });
        noIdentity(
          await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, { installContext: INSTALL }),
        );
        expect(parsed()[1]).toEqual({ event: 'identity-derive', ...expected });
        const raw = JSON.stringify(lines());
        for (const secret of [DERIVED_ID, HOSTILE, 'Bearer']) expect(raw).not.toContain(secret);
      },
    );
    it('no derive line when derive is not attempted, and none with DIAG off', async () => {
      const read = vi.fn(async () => me(DERIVED_ID));
      const a = setup({ ...diag, ...sources(read, { derive: true }) });
      await run(
        a,
        'find-recovery-risks',
        { changeKey: 'MC-62' },
        { accountId: REAL, installContext: INSTALL },
      );
      expect(parsed().map((l) => l.event)).toEqual(['identity-shape']);
      const before = lines().length;
      const b = setup(sources(read, { derive: true }));
      await run(b, 'find-recovery-risks', { changeKey: 'MC-62' }, { installContext: INSTALL });
      expect(lines().length).toBe(before);
    });
    it('noteIdentityDerive never throws and sanitises a hostile status', () => {
      expect(() => noteIdentityDerive('http', NaN)).not.toThrow();
      noteIdentityDerive('http', 99999);
      noteIdentityDerive('nonsense' as never, 401);
      const [a, b, c] = parsed();
      expect(a).toEqual({ event: 'identity-derive', outcome: 'http', httpStatus: 0 });
      expect(b).toEqual({ event: 'identity-derive', outcome: 'http', httpStatus: 0 });
      expect(c).toEqual({ event: 'identity-derive', outcome: 'threw', httpStatus: 401 });
      expect(a).toEqual(b);
      expect(JSON.stringify(parsed())).not.toContain('nonsense');
    });
  });
});

describe('default wiring reads the Forge variables from the environment', () => {
  const env = process.env;
  const KEYS = [
    IDENTITY_DIAG_FLAG,
    IDENTITY_VERIFY_FLAG,
    IDENTITY_PRINCIPAL_FLAG,
    IDENTITY_DERIVE_FLAG,
    'SF_AI',
    'SF_STORAGE',
  ];
  beforeEach(() => {
    api.requestJira.mockReset();
    api.asUser.mockReset().mockImplementation(() => ({ requestJira: api.requestJira }));
    for (const k of KEYS) delete env[k];
  });
  afterEach(() => {
    for (const k of KEYS) delete env[k];
    vi.restoreAllMocks();
  });
  const second = { installContext: INSTALL };

  it('flags unset: a principal-only shape is accepted (stops at governance), an empty shape is refused; no Jira request', async () => {
    env.SF_AI = 'enabled';
    const h = createForgeActionHandlers();
    expect(
      (await h['find-recovery-risks'](
        { changeKey: 'MC-62' },
        { ...second, principal: { accountId: PRINCIPAL_ID } },
      )) as Out,
    ).toMatchObject({ ok: false, code: 'GOVERNANCE_UNAVAILABLE' });
    noIdentity((await h['find-recovery-risks']({ changeKey: 'MC-62' }, second)) as Out);
    expect(api.asUser).not.toHaveBeenCalled();
  });
  it('SF_IDENTITY_PRINCIPAL=enabled accepts the principal with no Jira request (storage off: stops at governance)', async () => {
    env.SF_AI = 'enabled';
    env.SF_IDENTITY_PRINCIPAL = 'enabled';
    const out = (await createForgeActionHandlers()['find-recovery-risks'](
      { changeKey: 'MC-62' },
      { ...second, principal: { accountId: PRINCIPAL_ID } },
    )) as Out;
    expect(out).toMatchObject({ ok: false, code: 'GOVERNANCE_UNAVAILABLE' });
    expect(api.asUser).not.toHaveBeenCalled();
  });
  it('a near-miss value for DERIVE is off (no read, refused without a principal)', async () => {
    env.SF_AI = 'enabled';
    env.SF_IDENTITY_PRINCIPAL = 'true';
    env.SF_IDENTITY_DERIVE = 'Enabled';
    const out = (await createForgeActionHandlers()['find-recovery-risks'](
      { changeKey: 'MC-62' },
      second,
    )) as Out;
    noIdentity(out);
    expect(api.asUser).not.toHaveBeenCalled();
  });
  it('SF_IDENTITY_DERIVE=enabled makes exactly one /myself read through asUser and accepts an atlassian account', async () => {
    env.SF_AI = 'enabled';
    env.SF_IDENTITY_DERIVE = 'enabled';
    api.requestJira.mockResolvedValue(me(DERIVED_ID));
    const out = (await createForgeActionHandlers()['find-recovery-risks'](
      { changeKey: 'MC-62' },
      second,
    )) as Out;
    expect(out).toMatchObject({ ok: false, code: 'GOVERNANCE_UNAVAILABLE' }); // storage off: identity was accepted
    expect(api.asUser).toHaveBeenCalledTimes(1);
    expect(api.requestJira).toHaveBeenCalledTimes(1);
    expect(api.requestJira).toHaveBeenCalledWith('/rest/api/3/myself');
  });
  it.each([
    ['app', me(DERIVED_ID, 'app')],
    ['customer', me(DERIVED_ID, 'customer')],
    ['401', res(401)],
    ['no accountType', res(200, { accountId: DERIVED_ID })],
  ])('SF_IDENTITY_DERIVE=enabled with %s: IDENTITY_UNAVAILABLE', async (_n, response) => {
    env.SF_AI = 'enabled';
    env.SF_IDENTITY_DERIVE = 'enabled';
    api.requestJira.mockResolvedValue(response);
    const out = (await createForgeActionHandlers()['find-recovery-risks'](
      { changeKey: 'MC-62' },
      second,
    )) as Out;
    noIdentity(out);
    expect(api.requestJira).toHaveBeenCalledTimes(1);
  });
  it('the Rovo agent shape with both flags set makes no request at all', async () => {
    env.SF_AI = 'enabled';
    env.SF_IDENTITY_DERIVE = 'enabled';
    env.SF_IDENTITY_PRINCIPAL = 'enabled';
    const out = (await createForgeActionHandlers()['find-recovery-risks'](
      { changeKey: 'MC-62' },
      { accountId: REAL, ...second },
    )) as Out;
    expect(out).toMatchObject({ ok: false, code: 'GOVERNANCE_UNAVAILABLE' });
    expect(api.asUser).not.toHaveBeenCalled();
  });
  it('AI off with DERIVE on: one /myself read, then storage off stops at governance', async () => {
    env.SF_IDENTITY_DERIVE = 'enabled';
    api.requestJira.mockResolvedValue(me(DERIVED_ID));
    const out = (await createForgeActionHandlers()['find-recovery-risks'](
      { changeKey: 'MC-62' },
      second,
    )) as Out;
    expect(out).toMatchObject({ ok: false, code: 'GOVERNANCE_UNAVAILABLE' });
    expect(api.requestJira).toHaveBeenCalledTimes(1);
    expect(api.requestJira).toHaveBeenCalledWith('/rest/api/3/myself');
  });
});
