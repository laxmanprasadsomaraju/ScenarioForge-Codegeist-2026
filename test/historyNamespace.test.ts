import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryStorage } from '../shared/agents/storage';
import { canonicalInstallation, HistoryStore, indexKey } from '../shared/history';
import type { HistoryIndexEntry } from '../shared/history';
import type { ForgeActionDeps } from '../src/agents/forge';
import {
  createForgeActionHandlers,
  historyReaderFor,
  trustedInstallationOf,
} from '../src/agents/forge';
import { ruleEngine } from '../src/analysis/ruleEngine';
import { createHistoryResolvers, historyUserOf } from '../src/history/resolvers';

/**
 * Canonical History namespace (shared/history/namespace.ts). Live on mcp-test
 * the browser was invoked with the Jira site ARI and external MCP with the
 * Confluence site ARI of the same site, so explain-outcome read an empty
 * namespace. Offline; "Automated tests passed" only.
 */

vi.mock('@forge/api', () => ({
  default: {},
  route: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  getAppContext: () => {
    throw new Error('no runtime in tests');
  },
}));

const CLOUD = '0b6f3f3c-1111-2222-3333-444455556666';
const OTHER_CLOUD = '9e9e9e9e-1111-2222-3333-444455556666';
const JIRA = `ari:cloud:jira::site/${CLOUD}`;
const CONF = `ari:cloud:confluence::site/${CLOUD}`;
const OTHER_JIRA = `ari:cloud:jira::site/${OTHER_CLOUD}`;
const ACCOUNT = '712020:0d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6';
const OTHER_ACCOUNT = '5b10ac8d82e05b22cc7d4ef5';
const RUN = 'run-aaaaaaaa';
const NOW = () => new Date('2026-11-16T12:00:00.000Z');

const ari = (text: string, cloudId?: string) => ({
  ...(cloudId ? { cloudId } : {}),
  toString: () => text,
});
const bothProducts = {
  ari: ari('ari:cloud:ecosystem::installation/x'),
  contexts: [ari(JIRA, CLOUD), ari(CONF, CLOUD)],
};

describe('canonicalInstallation', () => {
  it('keeps a Jira site ARI unchanged (existing keys stay valid)', () => {
    expect(canonicalInstallation(JIRA)).toBe(JIRA);
    expect(canonicalInstallation(JIRA, bothProducts)).toBe(JIRA);
    expect(canonicalInstallation('ari:cloud:jira::site/abc')).toBe('ari:cloud:jira::site/abc');
  });

  it('maps a Confluence site ARI to the same site Jira ARI when the Jira context is listed', () => {
    expect(canonicalInstallation(CONF, bothProducts)).toBe(JIRA);
  });

  it('maps with live-shaped plain JSON entries that carry the same cloudId (mcp-test 2026-11-17)', () => {
    expect(
      canonicalInstallation(CONF, { contexts: [{ cloudId: CLOUD }, { cloudId: CLOUD }] }),
    ).toBe(JIRA);
    expect(
      canonicalInstallation(CONF, { contexts: [{ cloudId: CLOUD, name: 'confluence' }] }),
    ).toBe(JIRA);
    expect(
      canonicalInstallation(CONF, { contexts: [{ cloudId: CLOUD }, { cloudId: OTHER_CLOUD }] }),
    ).toBeNull();
    expect(canonicalInstallation(CONF, { contexts: [{ cloudId: OTHER_CLOUD }] })).toBeNull();
    expect(
      canonicalInstallation(CONF, { contexts: [{ cloudId: CLOUD }, ari(OTHER_JIRA)] }),
    ).toBeNull();
  });

  it('accepts contexts given as plain ARI strings', () => {
    expect(canonicalInstallation(CONF, { contexts: [JIRA, CONF] })).toBe(JIRA);
  });

  it('fails closed without a trusted installation object or a Jira context', () => {
    expect(canonicalInstallation(CONF)).toBeNull();
    expect(canonicalInstallation(CONF, null)).toBeNull();
    expect(canonicalInstallation(CONF, {})).toBeNull();
    expect(canonicalInstallation(CONF, { contexts: [] })).toBeNull();
    expect(canonicalInstallation(CONF, { contexts: [{ name: 'jira' }] })).toBeNull();
    expect(canonicalInstallation(CONF, { contexts: [{ cloudId: '' }] })).toBeNull();
    expect(canonicalInstallation(CONF, { contexts: [{ cloudId: 7 }] })).toBeNull();
    // A readable matching entry does not excuse an unreadable one next to it.
    expect(
      canonicalInstallation(CONF, { contexts: [{ cloudId: CLOUD }, { cloudId: 7 }] }),
    ).toBeNull();
    expect(
      canonicalInstallation(CONF, { contexts: [{ cloudId: CLOUD }, { name: 'jira' }] }),
    ).toBeNull();
    expect(
      canonicalInstallation(CONF, { contexts: [{ cloudId: CLOUD }, 'ari:cloud:ecosystem::x/y'] }),
    ).toBeNull();
    expect(canonicalInstallation(CONF, { contexts: [{ cloudId: CLOUD }, null] })).toBeNull();
  });

  it('fails closed on a mismatched or contradictory cloud id', () => {
    expect(canonicalInstallation(CONF, { contexts: [ari(OTHER_JIRA, OTHER_CLOUD)] })).toBeNull();
    expect(
      canonicalInstallation(CONF, { contexts: [ari(JIRA, CLOUD), ari(OTHER_JIRA)] }),
    ).toBeNull();
    expect(canonicalInstallation(CONF, { contexts: [ari(JIRA, OTHER_CLOUD)] })).toBeNull();
    expect(
      canonicalInstallation(CONF, { contexts: [ari(JIRA), { cloudId: OTHER_CLOUD }] }),
    ).toBeNull();
    expect(canonicalInstallation(JIRA, { contexts: [ari(JIRA), ari(OTHER_JIRA)] })).toBeNull();
  });

  it('fails closed on malformed values and contexts', () => {
    for (const bad of [
      undefined,
      null,
      7,
      {},
      '',
      '   ',
      'x'.repeat(129),
      'ari:cloud:jira::site/',
      'ari:cloud:confluence::site/a/b',
      'ari:cloud:jira::site/has space',
    ])
      expect(canonicalInstallation(bad, bothProducts)).toBeNull();
    expect(
      canonicalInstallation(CONF, { contexts: ['ari:cloud:jira::site/bad id', JIRA] }),
    ).toBeNull();
    expect(canonicalInstallation(CONF, { contexts: 'not-an-array' })).toBeNull();
    expect(
      canonicalInstallation(CONF, { contexts: Array.from({ length: 17 }, () => JIRA) }),
    ).toBeNull();
  });

  it('never throws on hostile objects', () => {
    const trap = new Proxy(
      {},
      {
        get() {
          throw new Error('trap');
        },
        getOwnPropertyDescriptor() {
          throw new Error('trap');
        },
      },
    );
    const bad = {
      toString() {
        throw new Error('boom');
      },
    };
    expect(canonicalInstallation(CONF, trap)).toBeNull();
    expect(canonicalInstallation(CONF, { contexts: [bad, JIRA] })).toBeNull();
    expect(canonicalInstallation(CONF, { contexts: [trap] })).toBeNull();
  });

  it('leaves other non-empty strings unchanged (pre-existing behaviour)', () => {
    expect(canonicalInstallation('i1')).toBe('i1');
  });
});

describe('historyUserOf (browser History, Crisis Room identity)', () => {
  it('Jira context: unchanged; Confluence context with the Jira context listed: the same namespace', () => {
    const browser = historyUserOf({ accountId: ACCOUNT, installContext: JIRA });
    const other = historyUserOf({
      accountId: ACCOUNT,
      installContext: CONF,
      installation: bothProducts,
    });
    expect(browser).toEqual({ installation: JIRA, accountId: ACCOUNT });
    expect(other).toEqual(browser);
  });

  it('keeps the account in the namespace and fails closed without a verified Jira context', () => {
    expect(
      historyUserOf({ accountId: OTHER_ACCOUNT, installContext: CONF, installation: bothProducts }),
    ).toEqual({
      installation: JIRA,
      accountId: OTHER_ACCOUNT,
    });
    expect(historyUserOf({ accountId: ACCOUNT, installContext: CONF })).toBeNull();
    expect(historyUserOf({ installContext: JIRA })).toBeNull();
  });
});

const entry = (id = RUN): HistoryIndexEntry => ({
  id,
  kind: 'run',
  completedAt: '2026-11-16T11:00:00.000Z',
  scenarioId: 's',
  scenarioVersion: 1,
  metCount: 4,
  totalCount: 4,
  digest: 'd',
});

async function seeded() {
  const storage = new InMemoryStorage();
  await storage.set(
    indexKey({ installation: JIRA, accountId: ACCOUNT }),
    { schemaVersion: 1, entries: [entry()], pendingDeletes: [] },
    null,
  );
  return storage;
}

describe('MCP explain-outcome reader', () => {
  it('a Confluence context reaches the run saved under the Jira namespace (existing record, no migration)', async () => {
    const storage = await seeded();
    const store = new HistoryStore({ storage, now: NOW });
    const getRun = vi.spyOn(store, 'getRun');
    const reader = historyReaderFor(store, CONF, undefined, bothProducts);
    // The record body is not seeded, so a found index entry reports as found-but-unverifiable.
    const out = await reader.getRun(ACCOUNT, RUN);
    expect(out.status).toBe('found');
    expect(getRun).toHaveBeenCalledWith({ installation: JIRA, accountId: ACCOUNT }, RUN);
  });

  it('another account still sees nothing (isolation)', async () => {
    const store = new HistoryStore({ storage: await seeded(), now: NOW });
    expect(
      await historyReaderFor(store, CONF, undefined, bothProducts).getRun(OTHER_ACCOUNT, RUN),
    ).toEqual({ status: 'not-found' });
  });

  it('fails closed with no storage read when the Jira context is not verified', async () => {
    const storage = await seeded();
    const get = vi.spyOn(storage, 'get');
    const store = new HistoryStore({ storage, now: NOW });
    expect(await historyReaderFor(store, CONF).getRun(ACCOUNT, RUN)).toEqual({
      status: 'unscoped',
    });
    expect(
      await historyReaderFor(store, CONF, undefined, { contexts: [ari(OTHER_JIRA)] }).getRun(
        ACCOUNT,
        RUN,
      ),
    ).toEqual({ status: 'unscoped' });
    expect(get).not.toHaveBeenCalled();
  });

  it('one index read and one record read per lookup, no writes', async () => {
    const storage = await seeded();
    const get = vi.spyOn(storage, 'get');
    const set = vi.spyOn(storage, 'set');
    const del = vi.spyOn(storage, 'delete');
    const store = new HistoryStore({ storage, now: NOW });
    await historyReaderFor(store, JIRA).getRun(ACCOUNT, RUN);
    const jiraReads = get.mock.calls.length;
    get.mockClear();
    await historyReaderFor(store, CONF, undefined, bothProducts).getRun(ACCOUNT, RUN);
    expect(get.mock.calls.length).toBe(jiraReads);
    expect(set).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });
});

describe('trustedInstallationOf (MCP handler)', () => {
  it('uses the installation only when payload.context supplied neither installContext nor installation', () => {
    expect(
      trustedInstallationOf(
        { changeKey: 'MC-62', context: { cloudId: CLOUD } },
        { installation: bothProducts },
      ),
    ).toBe(bothProducts);
    expect(
      trustedInstallationOf({ context: { installContext: CONF } }, { installation: bothProducts }),
    ).toBeUndefined();
    expect(
      trustedInstallationOf(
        { context: { installation: bothProducts } },
        { installation: bothProducts },
      ),
    ).toBeUndefined();
  });
});

describe('Forge handler wiring (explain-outcome)', () => {
  let info: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    info = vi.spyOn(console, 'info').mockImplementation(() => {});
  });
  afterEach(() => info.mockRestore());

  function handlers(over: Partial<ForgeActionDeps> = {}) {
    const getRun = vi.fn(async () => ({ status: 'NOT_FOUND' as const }));
    const h = createForgeActionHandlers({
      userGateways: () => ({}) as never,
      engine: ruleEngine,
      governor: () => ({
        checkAndReserve: vi.fn(async () => ({ ok: true as const, reservationId: 'r', units: 10 })),
        release: vi.fn(async () => ({ ok: true as const, chargedUnits: 0 })),
        settle: vi.fn(async () => ({ ok: true as const, chargedUnits: 10 })),
      }),
      cache: () => ({
        get: async () => ({ hit: false as const, reason: 'MISS' as const }),
        put: async () => ({ stored: true as const, evicted: 0 }),
      }),
      historyStore: () => ({ getRun }) as never,
      now: NOW,
      aiEnabled: () => true,
      linkBase: async () => null,
      identityPrincipal: () => true,
      ...over,
    });
    return { h, getRun };
  }
  const mcpSecond = {
    principal: { accountId: ACCOUNT },
    installContext: CONF,
    installation: bothProducts,
  };

  it('the live MCP shape looks up the canonical Jira namespace', async () => {
    const { h, getRun } = handlers();
    await h['explain-outcome']({ sessionId: 'session-12345678' }, mcpSecond);
    expect(getRun).toHaveBeenCalledWith(
      { installation: JIRA, accountId: ACCOUNT },
      'session-12345678',
    );
  });

  it('a tool-supplied payload.context cannot select or verify the namespace', async () => {
    const { h, getRun } = handlers();
    const out = await h['explain-outcome'](
      {
        sessionId: 'session-12345678',
        context: { installContext: CONF, installation: bothProducts },
      },
      { principal: { accountId: ACCOUNT } },
    );
    expect(getRun).not.toHaveBeenCalled();
    expect(out).toMatchObject({ ok: false });
  });

  it('a Jira second argument is unchanged from before', async () => {
    const { h, getRun } = handlers();
    await h['explain-outcome'](
      { sessionId: 'session-12345678' },
      { accountId: ACCOUNT, installContext: JIRA },
    );
    expect(getRun).toHaveBeenCalledWith(
      { installation: JIRA, accountId: ACCOUNT },
      'session-12345678',
    );
  });
});

describe('browser History resolvers', () => {
  it('list from a Jira context and from a verified Confluence context return the same records', async () => {
    const storage = await seeded();
    const resolvers = createHistoryResolvers({
      historyStorage: () => storage,
      jira: { getIssue: vi.fn(), getRemoteLinks: vi.fn() } as never,
      confluence: { searchContent: vi.fn(), getPage: vi.fn() } as never,
      engine: ruleEngine,
      now: NOW,
    });
    const a = await resolvers.listRehearsalHistory({
      context: { accountId: ACCOUNT, installContext: JIRA },
    });
    const b = await resolvers.listRehearsalHistory({
      context: { accountId: ACCOUNT, installContext: CONF, installation: bothProducts },
    });
    expect(a).toMatchObject({ ok: true, data: { status: 'OK' } });
    expect(b).toEqual(a);
    expect((a as { data: { items: unknown[] } }).data.items).toHaveLength(1);
    const c = await resolvers.listRehearsalHistory({
      context: { accountId: ACCOUNT, installContext: CONF },
    });
    expect(c).toMatchObject({ ok: true, data: { status: 'IDENTITY_UNAVAILABLE' } });
  });
});
