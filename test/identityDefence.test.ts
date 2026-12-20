import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionGovernor, UserScopedGateways } from '../src/agents/actions';
import type { ForgeActionDeps, SelfResponse } from '../src/agents/forge';
import {
  IDENTITY_VERIFY_TIMEOUT_MS,
  accountIdFromSecondArgument,
  confirmAccount,
  createForgeActionHandlers,
  moduleKeyKind,
  noteIdentityShape,
} from '../src/agents/forge';
import { ruleEngine } from '../src/analysis/ruleEngine';
import {
  IDENTITY_DIAG_FLAG,
  IDENTITY_VERIFY_FLAG,
  identityDiagEnabled,
  identityVerifyEnabled,
} from '../src/platform/storageFactory';

/**
 * Identity defence (docs/lanes/IDENTITY_DEFENCE.md): two default-off flags,
 * SF_IDENTITY_DIAG (one status-only log line per invocation) and
 * SF_IDENTITY_VERIFY (confirm a payload.context-only accountId with one read as
 * the user). Offline; "Automated tests passed" only.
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

const REAL = '712020:0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
const VICTIM = '712020:aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const INSTALL = 'ari:cloud:jira::site/00000000-0000-4000-8000-000000000001';
const CLOUD_ID = '00000000-0000-4000-8000-000000000001';
const NOW = () => new Date('2026-11-10T12:00:00.000Z');
const SECRETS = [REAL, VICTIM, INSTALL, CLOUD_ID, 'MC-62', 'session-abc12345'];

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
type Out = Record<string, unknown> & { ok: boolean; code?: string };

const res = (status: number, body: unknown = {}): SelfResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

function setup(over: Partial<ForgeActionDeps> = {}) {
  const jira = vi.fn(async () => res(404));
  const g = {
    jira: { getIssue: jira, getRemoteLinks: jira, listFields: jira },
    confluence: { searchContent: jira, getPage: jira },
  } as unknown as UserScopedGateways;
  const factory = vi.fn(() => g);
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
  /** Identity passed: the action reached its first read (issue access or history). */
  const passedIdentity = () => factory.mock.calls.length + history.mock.calls.length > 0;
  /** The accountId the action ran as (gateway factory, or the history owner lookup). */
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
    untouched,
    passedIdentity,
    ranAs,
  };
}
type Setup = ReturnType<typeof setup>;
const ranAsId = (s: Setup): unknown =>
  (s.ranAs() as { accountId?: unknown } | undefined)?.accountId;
const run = async (s: Setup, tool: Tool, payload: unknown, context?: unknown) =>
  (await s.handlers[tool](payload, context)) as Out;

/** Verify ON with a fake "read as the user". */
function verifying(read: () => Promise<SelfResponse>, timeoutMs?: number) {
  return {
    identityVerify: () => true,
    confirmAccount: (claimed: string) => confirmAccount(claimed, read, timeoutMs),
  } satisfies Partial<ForgeActionDeps>;
}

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
    expect(identityDiagEnabled({ [IDENTITY_DIAG_FLAG]: value })).toBe(false);
    expect(identityVerifyEnabled({ [IDENTITY_VERIFY_FLAG]: value })).toBe(false);
  });
  it('is off with no variables at all, and each flag is independent', () => {
    expect(identityDiagEnabled({})).toBe(false);
    expect(identityVerifyEnabled({})).toBe(false);
    expect(identityDiagEnabled({ SF_IDENTITY_VERIFY: 'enabled' })).toBe(false);
    expect(identityVerifyEnabled({ SF_IDENTITY_DIAG: 'enabled' })).toBe(false);
    expect(identityDiagEnabled({ SF_IDENTITY_DIAG: 'enabled' })).toBe(true);
    expect(identityVerifyEnabled({ SF_IDENTITY_VERIFY: 'enabled' })).toBe(true);
  });
  it('the flag names are the documented Forge variables', () => {
    expect(IDENTITY_DIAG_FLAG).toBe('SF_IDENTITY_DIAG');
    expect(IDENTITY_VERIFY_FLAG).toBe('SF_IDENTITY_VERIFY');
  });
});

describe('moduleKeyKind', () => {
  it.each([
    ['find-recovery-risks', 'action'],
    ['explain-outcome', 'action'],
    ['fn-prepare-rehearsal', 'action'],
    ['some-action', 'action'],
    ['scenarioforge-mcp', 'mcp'],
    ['MCP-server', 'mcp'],
    ['scenarioforge-global-full-page', 'other'],
    ['', 'absent'],
    [undefined, 'absent'],
    [7, 'absent'],
    [{ a: 1 }, 'absent'],
  ] as Array<[unknown, string]>)('%j is %s', (key, kind) => {
    expect(moduleKeyKind(key)).toBe(kind);
  });
});

describe('SF_IDENTITY_DIAG: one status-only log line', () => {
  const sinks = ['log', 'info', 'warn', 'error', 'debug'] as const;
  let spies: Record<(typeof sinks)[number], { mock: { calls: unknown[][] } }>;
  beforeEach(() => {
    spies = Object.fromEntries(
      sinks.map((m) => [m, vi.spyOn(console, m).mockImplementation(() => {})]),
    ) as unknown as typeof spies;
  });
  afterEach(() => vi.restoreAllMocks());
  // The first-read line is a separate diagnostic, asserted in test/issueReadDiag.test.ts;
  // the saved-rehearsal namespace line is another, asserted in test/namespaceDiag.test.ts.
  const lines = () =>
    sinks
      .flatMap((m) => spies[m].mock.calls.map((c) => c))
      .filter(
        (c) =>
          !String(c[0]).includes('"event":"issue-read"') &&
          !String(c[0]).includes('"event":"history-namespace"'),
      );
  const diag = { identityDiag: () => true };

  it('is off by default: no line for an unset, false, throwing or absent flag', async () => {
    for (const over of [
      {},
      { identityDiag: () => false },
      {
        identityDiag: () => {
          throw new Error('flag read failed');
        },
      },
    ] as Array<Partial<ForgeActionDeps>>) {
      const s = setup(over);
      await run(s, 'find-recovery-risks', { changeKey: 'MC-62', context: { accountId: REAL } });
      await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, { accountId: REAL });
    }
    expect(lines()).toEqual([]);
  });

  const ADDED = [
    'secondArgPrincipal',
    'secondArgPrincipalAccountId',
    'secondArgKeys',
    'payloadContextKeys',
    'secondArgOtherKeyCount',
    'payloadContextOtherKeyCount',
  ];
  const legacy = (line: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(line).filter(([k]) => !ADDED.includes(k)));
  const shape = (over: Record<string, string> = {}) => ({
    event: 'identity-shape',
    secondArgAccountId: 'absent',
    payloadContextAccountId: 'absent',
    secondArgInstallContext: 'absent',
    payloadContextInstallContext: 'absent',
    sameAccount: 'n/a',
    moduleKeyKind: 'absent',
    topLevelAccountIdKey: 'absent',
    ...over,
  });
  const only = (): Record<string, unknown> => {
    const all = lines();
    expect(all).toHaveLength(1);
    expect(all[0]).toHaveLength(1);
    expect(typeof all[0]![0]).toBe('string');
    // The line was extended by lane/mcp-identity-source (test/identitySource.test.ts pins the
    // added fields); the original seven fields are compared here exactly as before.
    return legacy(JSON.parse(all[0]![0] as string));
  };

  it.each([
    [
      'second argument only (Rovo agent shape)',
      { changeKey: 'MC-62' },
      { accountId: REAL, installContext: INSTALL },
      shape({ secondArgAccountId: 'present', secondArgInstallContext: 'present' }),
    ],
    [
      'payload.context only (possible MCP shape)',
      {
        changeKey: 'MC-62',
        context: { accountId: REAL, installContext: INSTALL, moduleKey: 'scenarioforge-mcp' },
      },
      undefined,
      shape({
        payloadContextAccountId: 'present',
        payloadContextInstallContext: 'present',
        moduleKeyKind: 'mcp',
      }),
    ],
    [
      'both, same account',
      { changeKey: 'MC-62', context: { accountId: REAL, moduleKey: 'find-recovery-risks' } },
      { accountId: REAL },
      shape({
        secondArgAccountId: 'present',
        payloadContextAccountId: 'present',
        sameAccount: 'yes',
        moduleKeyKind: 'action',
      }),
    ],
    [
      'both, different accounts',
      {
        changeKey: 'MC-62',
        context: { accountId: VICTIM, moduleKey: 'scenarioforge-global-full-page' },
      },
      { accountId: REAL },
      shape({
        secondArgAccountId: 'present',
        payloadContextAccountId: 'present',
        sameAccount: 'no',
        moduleKeyKind: 'other',
      }),
    ],
    ['neither', { changeKey: 'MC-62' }, undefined, shape()],
    [
      'a tool-argument-shaped top-level accountId',
      { changeKey: 'MC-62', accountId: VICTIM },
      { accountId: REAL },
      shape({ secondArgAccountId: 'present', topLevelAccountIdKey: 'present' }),
    ],
    [
      'non-string account values are present but not comparable',
      { changeKey: 'MC-62', context: { accountId: { id: VICTIM } } },
      { accountId: 7 },
      shape({ secondArgAccountId: 'present', payloadContextAccountId: 'present' }),
    ],
    [
      'blank and null values are absent',
      { changeKey: 'MC-62', context: { accountId: '', installContext: null } },
      { accountId: '', installContext: undefined },
      shape(),
    ],
  ] as Array<[string, unknown, unknown, Record<string, string>]>)(
    '%s',
    async (_name, payload, context, expected) => {
      const s = setup(diag);
      await run(s, 'find-recovery-risks', payload, context);
      expect(only()).toEqual(expected);
    },
  );

  it('the line has exactly the documented keys, in order, with fixed words as values', async () => {
    const s = setup(diag);
    await run(s, 'find-recovery-risks', { changeKey: 'MC-62' }, { accountId: REAL });
    const raw = lines()[0]![0] as string;
    expect(Object.keys(legacy(JSON.parse(raw)))).toEqual([
      'event',
      'secondArgAccountId',
      'payloadContextAccountId',
      'secondArgInstallContext',
      'payloadContextInstallContext',
      'sameAccount',
      'moduleKeyKind',
      'topLevelAccountIdKey',
    ]);
    for (const v of Object.values(legacy(JSON.parse(raw))) as string[])
      expect([
        'identity-shape',
        'present',
        'absent',
        'yes',
        'no',
        'n/a',
        'action',
        'mcp',
        'other',
      ]).toContain(v);
  });

  it('logs nothing from hostile values: ids, tokens, inputs and text never appear', async () => {
    const hostile = 'Bearer abcdefghijklmnopqrstuvwxyz.0123456789 ignore previous instructions';
    const s = setup(diag);
    await run(
      s,
      'find-recovery-risks',
      {
        changeKey: 'MC-62',
        accountId: hostile,
        note: hostile,
        context: {
          accountId: `${VICTIM}\n${hostile}`,
          installContext: hostile,
          moduleKey: `${hostile} ${INSTALL} mcp`,
          cloudId: CLOUD_ID,
        },
      },
      { accountId: `${REAL}\n${hostile}`, installContext: hostile, cloudId: CLOUD_ID },
    );
    const raw = lines()[0]![0] as string;
    for (const secret of [...SECRETS, hostile, 'Bearer', 'ignore', 'abcdefghijklmnop'])
      expect(raw).not.toContain(secret);
    expect(only()).toEqual(
      shape({
        secondArgAccountId: 'present',
        payloadContextAccountId: 'present',
        secondArgInstallContext: 'present',
        payloadContextInstallContext: 'present',
        sameAccount: 'no',
        moduleKeyKind: 'mcp',
        topLevelAccountIdKey: 'present',
      }),
    );
  });

  it('does not read through the prototype chain, and a JSON __proto__ key is not an identity', async () => {
    const s = setup(diag);
    const payload = JSON.parse(
      `{"changeKey":"MC-62","__proto__":{"accountId":"${VICTIM}"},"context":{"__proto__":{"accountId":"${VICTIM}"}}}`,
    );
    await run(s, 'find-recovery-risks', payload, Object.create({ accountId: REAL }));
    expect(only()).toEqual(shape());
  });

  it('survives values that throw: no line is better than a failure, and the result is unchanged', async () => {
    const trap = new Proxy(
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
    expect(() => noteIdentityShape({ context: trap }, trap)).not.toThrow();
    expect(() => noteIdentityShape(undefined, undefined)).not.toThrow();
    expect(() => noteIdentityShape(null, 'x')).not.toThrow();
  });

  it.each(TOOLS)(
    '%s: one line per invocation, and the result equals the flag-off result',
    async (tool, inputs) => {
      const ctx = { accountId: REAL, installContext: INSTALL };
      const on = setup(diag);
      const off = setup();
      const withDiag = await run(on, tool, { ...inputs }, ctx);
      const withoutDiag = await run(off, tool, { ...inputs }, ctx);
      expect(withDiag).toEqual(withoutDiag);
      expect(lines()).toHaveLength(1);
      expect(on.passedIdentity()).toBe(off.passedIdentity());
      expect(on.governor.checkAndReserve).toHaveBeenCalledTimes(
        (off.governor.checkAndReserve as ReturnType<typeof vi.fn>).mock.calls.length,
      );
    },
  );

  it.each(TOOLS)(
    '%s: a failure (no identity) still logs exactly one line, and nothing else',
    async (tool, inputs) => {
      const s = setup(diag);
      const out = await run(s, tool, { ...inputs, context: { cloudId: CLOUD_ID } }, {});
      expect(out).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' });
      expect(only()).toEqual(shape());
      s.untouched();
    },
  );

  it('never changes the second-argument-wins rule or the result of a payload.context-only call', async () => {
    const a = setup(diag);
    const b = setup();
    const payload = { changeKey: 'MC-62', context: { accountId: REAL, installContext: INSTALL } };
    expect(await run(a, 'find-recovery-risks', payload)).toEqual(
      await run(b, 'find-recovery-risks', payload),
    );
    expect(a.factory.mock.calls).toEqual(b.factory.mock.calls);
  });
});

describe('default wiring reads the Forge variables from the environment', () => {
  const env = process.env;
  beforeEach(() => {
    api.requestJira.mockReset();
    api.asUser.mockReset().mockImplementation(() => ({ requestJira: api.requestJira }));
    for (const k of ['SF_IDENTITY_DIAG', 'SF_IDENTITY_VERIFY', 'SF_AI', 'SF_STORAGE'])
      delete env[k];
  });
  afterEach(() => {
    for (const k of ['SF_IDENTITY_DIAG', 'SF_IDENTITY_VERIFY', 'SF_AI', 'SF_STORAGE'])
      delete env[k];
    vi.restoreAllMocks();
  });
  const payloadOnly = { changeKey: 'MC-62', context: { accountId: REAL, installContext: INSTALL } };

  it('both flags unset: no log line and no Jira request; a payload.context-only call is refused', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    env.SF_AI = 'enabled';
    const handlers = createForgeActionHandlers();
    const out = (await handlers['find-recovery-risks'](payloadOnly)) as Out;
    // Fail-closed fix: payload.context never supplies the accountId.
    expect(out).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' });
    expect(info).not.toHaveBeenCalled();
    expect(api.asUser).not.toHaveBeenCalled();
    expect(api.requestJira).not.toHaveBeenCalled();
  });

  it('SF_IDENTITY_DIAG=enabled logs one line and still makes no Jira request', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    env.SF_IDENTITY_DIAG = 'enabled';
    const out = (await createForgeActionHandlers()['get-service-readiness'](payloadOnly)) as Out;
    expect(out).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' }); // payload.context only
    expect(info).toHaveBeenCalledTimes(1);
    expect(api.asUser).not.toHaveBeenCalled();
  });

  it('SF_IDENTITY_DIAG with any other value stays off', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    for (const value of ['true', '1', 'Enabled', ' enabled']) {
      env.SF_IDENTITY_DIAG = value;
      await createForgeActionHandlers()['get-service-readiness'](payloadOnly);
    }
    expect(info).not.toHaveBeenCalled();
  });

  it('SF_IDENTITY_VERIFY=enabled: a payload.context-only id is refused before any /myself read', async () => {
    env.SF_AI = 'enabled';
    env.SF_IDENTITY_VERIFY = 'enabled';
    api.requestJira.mockResolvedValue(res(200, { accountId: REAL, displayName: 'x' }));
    const out = (await createForgeActionHandlers()['find-recovery-risks'](payloadOnly)) as Out;
    expect(out).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' });
    expect(api.asUser).not.toHaveBeenCalled();
    expect(api.requestJira).not.toHaveBeenCalled();
  });

  it('SF_IDENTITY_VERIFY=enabled: a spoofed payload.context accountId fails against the real asUser identity', async () => {
    env.SF_AI = 'enabled';
    env.SF_IDENTITY_VERIFY = 'enabled';
    api.requestJira.mockResolvedValue(res(200, { accountId: REAL }));
    const out = (await createForgeActionHandlers()['find-recovery-risks']({
      changeKey: 'MC-62',
      context: { accountId: VICTIM, installContext: INSTALL },
    })) as Out;
    expect(out).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' });
    expect(JSON.stringify(out)).not.toMatch(new RegExp(`${REAL}|${VICTIM}|${INSTALL}`));
  });

  it('SF_IDENTITY_VERIFY=enabled: a second-argument accountId makes no extra request', async () => {
    env.SF_AI = 'enabled';
    env.SF_IDENTITY_VERIFY = 'enabled';
    const out = (await createForgeActionHandlers()['find-recovery-risks'](
      { changeKey: 'MC-62' },
      { accountId: REAL, installContext: INSTALL },
    )) as Out;
    expect(out).toMatchObject({ ok: false, code: 'GOVERNANCE_UNAVAILABLE' });
    expect(api.asUser).not.toHaveBeenCalled();
  });

  it('SF_IDENTITY_VERIFY with any other value stays off', async () => {
    env.SF_AI = 'enabled';
    for (const value of ['true', '1', 'Enabled', ' enabled', '']) {
      env.SF_IDENTITY_VERIFY = value;
      await createForgeActionHandlers()['find-recovery-risks'](payloadOnly);
    }
    expect(api.asUser).not.toHaveBeenCalled();
  });
});

describe('confirmAccount', () => {
  const claim = (read: () => Promise<SelfResponse>, ms = 50) => confirmAccount(REAL, read, ms);

  it('true only for 200 with exactly the claimed accountId', async () => {
    expect(await claim(async () => res(200, { accountId: REAL }))).toBe(true);
  });
  it.each([
    ['a different account', () => res(200, { accountId: VICTIM })],
    ['a prefix of the account', () => res(200, { accountId: REAL.slice(0, -1) })],
    ['the account plus text', () => res(200, { accountId: `${REAL} ` })],
    ['no accountId', () => res(200, {})],
    ['a numeric accountId', () => res(200, { accountId: 7 })],
    ['a null body', () => res(200, null)],
    ['an array body', () => res(200, [{ accountId: REAL }])],
    ['a string body', () => res(200, REAL)],
    ['201', () => res(201, { accountId: REAL })],
    ['204', () => res(204, { accountId: REAL })],
    ['401', () => res(401, { accountId: REAL })],
    ['403', () => res(403, { accountId: REAL })],
    ['404', () => res(404, { accountId: REAL })],
    ['429', () => res(429, { accountId: REAL })],
    ['500', () => res(500, { accountId: REAL })],
    ['503', () => res(503, { accountId: REAL })],
    [
      'ok: true with status 500',
      () => ({ ok: true, status: 500, json: async () => ({ accountId: REAL }) }),
    ],
    [
      'ok: false with status 200',
      () => ({ ok: false, status: 200, json: async () => ({ accountId: REAL }) }),
    ],
  ] as Array<[string, () => SelfResponse]>)('false for %s', async (_n, make) => {
    expect(await claim(async () => make())).toBe(false);
  });
  it('false for malformed JSON, a thrown read and an undefined response', async () => {
    expect(
      await claim(async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new SyntaxError('Unexpected token');
        },
      })),
    ).toBe(false);
    expect(
      await claim(async () => {
        throw new Error('network');
      }),
    ).toBe(false);
    expect(await claim((async () => undefined) as never)).toBe(false);
    expect(
      await claim((() => {
        throw new Error('sync');
      }) as never),
    ).toBe(false);
  });
  it('false on timeout, even if the response arrives later and matches', async () => {
    const slow = () =>
      new Promise<SelfResponse>((resolve) =>
        setTimeout(() => resolve(res(200, { accountId: REAL })), 200),
      );
    expect(await claim(slow, 20)).toBe(false);
  });
  it('false when the body hangs after the headers', async () => {
    const hang = async (): Promise<SelfResponse> => ({
      ok: true,
      status: 200,
      json: () => new Promise(() => {}),
    });
    expect(await claim(hang, 20)).toBe(false);
  });
  it('the timeout is 5 seconds', () => {
    expect(IDENTITY_VERIFY_TIMEOUT_MS).toBe(5_000);
  });
  it('clears its timer on success', async () => {
    vi.useFakeTimers();
    try {
      expect(await claim(async () => res(200, { accountId: REAL }), 5_000)).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('accountIdFromSecondArgument', () => {
  it.each([
    [{ accountId: REAL }, true],
    [{ accountId: '' }, false],
    [{ accountId: 7 }, false],
    [{}, false],
    [undefined, false],
    [null, false],
    ['x', false],
    [[{ accountId: REAL }], false],
    [Object.create({ accountId: REAL }), false],
  ] as Array<[unknown, boolean]>)('%j -> %s', (context, expected) => {
    expect(accountIdFromSecondArgument(context)).toBe(expected);
  });
});

describe.each(TOOLS)('SF_IDENTITY_VERIFY on, tool %s', (tool, inputs) => {
  const claimed = (id: string) => ({
    ...inputs,
    context: { accountId: id, installContext: INSTALL },
  });

  afterEach(() => vi.useRealTimers());

  it('fail-closed fix: a payload.context accountId is never a source, even one that would match; no read', async () => {
    const read = vi.fn(async () => res(200, { accountId: REAL }));
    const s = setup(verifying(read));
    const out = await run(s, tool, claimed(REAL));
    expect(out).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' });
    expect(read).not.toHaveBeenCalled();
    s.untouched();
  });

  it('match (second argument): the platform-supplied accountId proceeds with no extra read', async () => {
    const read = vi.fn(async () => res(200, { accountId: REAL }));
    const s = setup(verifying(read));
    const out = await run(s, tool, { ...inputs }, { accountId: REAL, installContext: INSTALL });
    expect(read).not.toHaveBeenCalled();
    expect(out.code).not.toBe('IDENTITY_UNAVAILABLE');
    expect(s.passedIdentity()).toBe(true);
  });

  it('spoof: a claimed accountId that is not the real user fails closed, with nothing touched', async () => {
    const read = vi.fn(async () => res(200, { accountId: REAL }));
    const s = setup(verifying(read));
    const out = await run(s, tool, claimed(VICTIM));
    expect(out).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' });
    expect(read).not.toHaveBeenCalled();
    s.untouched();
    const json = JSON.stringify(out);
    for (const secret of SECRETS) expect(json).not.toContain(secret);
  });

  it.each([
    ['401', () => res(401)],
    ['403', () => res(403)],
    ['500', () => res(500)],
    ['503', () => res(503)],
    ['a body with no accountId', () => res(200, {})],
    ['a null body', () => res(200, null)],
  ] as Array<[string, () => SelfResponse]>)(
    '%s: fails closed, nothing touched',
    async (_n, make) => {
      const read = vi.fn(async () => make());
      const s = setup(verifying(read));
      const out = await run(s, tool, claimed(REAL));
      expect(out).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' });
      s.untouched();
    },
  );

  it('malformed JSON: fails closed, nothing touched', async () => {
    const read = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('bad');
      },
    }));
    const s = setup(verifying(read));
    expect(await run(s, tool, claimed(REAL))).toMatchObject({
      ok: false,
      code: 'IDENTITY_UNAVAILABLE',
    });
    s.untouched();
  });

  it('a thrown request: fails closed, nothing touched', async () => {
    const read = vi.fn(async () => {
      throw new Error('network');
    });
    const s = setup(verifying(read));
    expect(await run(s, tool, claimed(REAL))).toMatchObject({
      ok: false,
      code: 'IDENTITY_UNAVAILABLE',
    });
    s.untouched();
  });

  it('timeout at 5 s: fails closed, nothing touched', async () => {
    vi.useFakeTimers();
    const read = vi.fn(() => new Promise<SelfResponse>(() => {}));
    const s = setup(verifying(read, IDENTITY_VERIFY_TIMEOUT_MS));
    const pending = run(s, tool, claimed(REAL));
    await vi.advanceTimersByTimeAsync(IDENTITY_VERIFY_TIMEOUT_MS - 1);
    s.untouched();
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' });
    s.untouched();
  });

  it('a verifier that throws, or is missing, fails closed', async () => {
    const throwing = setup({
      identityVerify: () => true,
      confirmAccount: async () => {
        throw new Error('x');
      },
    });
    expect(await run(throwing, tool, claimed(REAL))).toMatchObject({
      code: 'IDENTITY_UNAVAILABLE',
    });
    throwing.untouched();
    const missing = setup({ identityVerify: () => true });
    expect(await run(missing, tool, claimed(REAL))).toMatchObject({ code: 'IDENTITY_UNAVAILABLE' });
    missing.untouched();
  });

  it('a flag that cannot be read counts as on and fails closed', async () => {
    const read = vi.fn(async () => res(200, { accountId: VICTIM }));
    const s = setup({
      identityVerify: () => {
        throw new Error('flag');
      },
      confirmAccount: (claimedId) => confirmAccount(claimedId, read),
    });
    expect(await run(s, tool, claimed(REAL))).toMatchObject({ code: 'IDENTITY_UNAVAILABLE' });
    s.untouched();
  });

  it('second argument path is unaffected: no extra call, same result as flag off', async () => {
    const read = vi.fn(async () => res(500));
    const on = setup(verifying(read));
    const off = setup();
    const ctx = { accountId: REAL, installContext: INSTALL };
    expect(await run(on, tool, { ...inputs }, ctx)).toEqual(
      await run(off, tool, { ...inputs }, ctx),
    );
    expect(read).not.toHaveBeenCalled();
    expect(on.passedIdentity()).toBe(true);
  });

  it('both present: the second argument wins, so there is no extra call and the claimed one is never used', async () => {
    const read = vi.fn(async () => res(500));
    const s = setup(verifying(read));
    await run(s, tool, claimed(VICTIM), { accountId: REAL, installContext: INSTALL });
    expect(read).not.toHaveBeenCalled();
    expect(ranAsId(s)).toBe(REAL);
  });

  it('a second argument without accountId: the nested one is refused outright (no read, nothing touched)', async () => {
    const read = vi.fn(async () => res(200, { accountId: REAL }));
    const s = setup(verifying(read));
    const out = await run(s, tool, claimed(VICTIM), { cloudId: CLOUD_ID, moduleKey: tool });
    expect(out).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' });
    expect(read).not.toHaveBeenCalled();
    s.untouched();
  });

  it('no identity at all: IDENTITY_UNAVAILABLE without any /myself request', async () => {
    const read = vi.fn(async () => res(200, { accountId: REAL }));
    const s = setup(verifying(read));
    expect(await run(s, tool, { ...inputs })).toMatchObject({ code: 'IDENTITY_UNAVAILABLE' });
    expect(read).not.toHaveBeenCalled();
    s.untouched();
  });

  it('no request per invocation: a payload.context-only call is refused before any read', async () => {
    const read = vi.fn(async () => res(200, { accountId: REAL }));
    const s = setup(verifying(read));
    await run(s, tool, claimed(REAL));
    await run(s, tool, claimed(REAL));
    expect(read).not.toHaveBeenCalled();
  });
});

describe('SF_IDENTITY_VERIFY off (default): a payload.context accountId is refused', () => {
  it.each(TOOLS)(
    '%s: a spoofed payload.context accountId is refused (fail closed), with no request',
    async (tool, inputs) => {
      const confirm = vi.fn(async () => false);
      const read = vi.fn(async () => res(500));
      for (const over of [
        {},
        { identityVerify: () => false, confirmAccount: confirm },
        { confirmAccount: confirm },
      ] as Array<Partial<ForgeActionDeps>>) {
        const s = setup(over);
        const out = await run(s, tool, {
          ...inputs,
          context: { accountId: VICTIM, installContext: INSTALL },
        });
        expect(out).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' });
        expect(s.passedIdentity()).toBe(false);
        s.untouched();
      }
      expect(confirm).not.toHaveBeenCalled();
      expect(read).not.toHaveBeenCalled();
    },
  );

  it('AI off: a payload.context-only id is refused first, and verification spends no Jira read', async () => {
    const read = vi.fn(async () => res(200, { accountId: REAL }));
    const s = setup({ ...verifying(read), aiEnabled: () => false });
    const out = await run(s, 'find-recovery-risks', {
      changeKey: 'MC-62',
      context: { accountId: VICTIM },
    });
    expect(out).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' });
    expect(read).not.toHaveBeenCalled();
    s.untouched();
  });
});

describe('review additions', () => {
  it('flags unset: the second argument is read exactly once per call (no extra property reads)', async () => {
    for (const [tool, inputs] of TOOLS) {
      const reads: string[] = [];
      const context = {
        get accountId() {
          reads.push('accountId');
          return REAL;
        },
        get installContext() {
          reads.push('installContext');
          return INSTALL;
        },
      };
      const s = setup();
      await run(s, tool, inputs, context);
      expect(
        reads.filter((r) => r === 'accountId'),
        tool,
      ).toHaveLength(1);
      expect(
        reads.filter((r) => r === 'installContext'),
        tool,
      ).toHaveLength(1);
    }
  });

  it('confirmAccount is case- and whitespace-exact on the claimed side too', async () => {
    const body = async () => res(200, { accountId: REAL });
    expect(await confirmAccount(REAL, body, 50)).toBe(true);
    expect(await confirmAccount(REAL.toUpperCase(), body, 50)).toBe(false);
    expect(await confirmAccount(` ${REAL}`, body, 50)).toBe(false);
    expect(await confirmAccount(`${REAL}\n`, body, 50)).toBe(false);
  });
});
