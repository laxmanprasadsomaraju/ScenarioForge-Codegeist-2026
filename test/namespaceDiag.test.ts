import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryStorage } from '../shared/agents/storage';
import { HistoryStore, indexKey } from '../shared/history';
import type { HistoryIndexEntry } from '../shared/history';
import type { ForgeActionDeps } from '../src/agents/forge';
import { createForgeActionHandlers, historyReaderFor } from '../src/agents/forge';
import { ruleEngine } from '../src/analysis/ruleEngine';
import {
  accountFormOf,
  bucketOf,
  countOwnRuns,
  installKindOf,
  namespaceShape,
  noteHistoryNamespace,
} from '../src/history/namespaceDiag';
import { createHistoryResolvers } from '../src/history/resolvers';

/**
 * The saved-rehearsal namespace diagnostic (SF_IDENTITY_DIAG): the browser
 * History read and the external-MCP `explain-outcome` lookup each write ONE
 * fixed-vocabulary `history-namespace` line, so the namespace each one built
 * can be compared without an identifier ever being logged. Offline; "Automated
 * tests passed" only. Nothing here proves what Forge sends in a live call.
 */

vi.mock('@forge/api', () => ({
  default: {},
  route: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
  getAppContext: () => {
    throw new Error('no runtime in tests');
  },
}));

const CLOUD = '0b6f3f3c-1111-2222-3333-444455556666';
const SITE_JIRA = `ari:cloud:jira::site/${CLOUD}`;
const SITE_CONFLUENCE = `ari:cloud:confluence::site/${CLOUD}`;
const INSTALLATION = 'ari:cloud:ecosystem::installation/48195886-8a1b-483c-99f7-5ba160a1eb7b';
const ACCOUNT = '712020:0d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6';
const ACCOUNT_HEX = '5b10ac8d82e05b22cc7d4ef5';
const SESSION = '0ea42de6-8fe7-440e-95c1-57c1504f990a';
const SECRETS = [
  CLOUD,
  SITE_JIRA,
  INSTALLATION,
  ACCOUNT,
  ACCOUNT_HEX,
  SESSION,
  'ari:cloud',
  'MC-62',
];

const KEYS = [
  'event',
  'surface',
  'outcome',
  'installKind',
  'installBucket',
  'accountForm',
  'accountBucket',
  'installHasCloudId',
  'installationField',
  'installationFieldSame',
  'installContextInContexts',
  'installContextIsInstallationAri',
  'installationContexts',
  'ownRuns',
];

type Line = Record<string, unknown>;
let lines: string[];
let info: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  lines = [];
  info = vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
    lines.push(String(args[0]));
  });
});
afterEach(() => {
  info.mockRestore();
});

const parsed = (): Line[] => lines.map((l) => JSON.parse(l) as Line);

describe('classification (fixed words only)', () => {
  it('classifies the installation string by kind', () => {
    expect(installKindOf(SITE_JIRA)).toBe('jira-site');
    expect(installKindOf(SITE_CONFLUENCE)).toBe('confluence-site');
    expect(installKindOf(INSTALLATION)).toBe('ecosystem-installation');
    expect(installKindOf('ari:cloud:rovo::workspace/abc')).toBe('other-ari');
    expect(installKindOf('some-opaque-string')).toBe('not-ari');
    expect(installKindOf('x'.repeat(129))).toBe('too-long');
    for (const v of [undefined, null, '', '   ', 42, {}, []])
      expect(installKindOf(v)).toBe('absent');
  });

  it('classifies the account id by form', () => {
    expect(accountFormOf(ACCOUNT)).toBe('colon-id');
    expect(accountFormOf(ACCOUNT_HEX)).toBe('hex-id');
    expect(accountFormOf('some_other-id1')).toBe('other');
    for (const v of [undefined, null, '', 'has space', 'a'.repeat(129), 7, {}])
      expect(accountFormOf(v)).toBe('absent');
  });

  it('buckets are stable, in range and carry no recoverable text', () => {
    for (const v of [SITE_JIRA, SITE_CONFLUENCE, INSTALLATION, ACCOUNT, ACCOUNT_HEX]) {
      const b = bucketOf(v);
      expect(Number.isInteger(b)).toBe(true);
      expect(b).toBeGreaterThanOrEqual(0);
      expect(b).toBeLessThanOrEqual(15);
      expect(bucketOf(v)).toBe(b);
    }
  });
});

describe('browser and MCP namespace comparison', () => {
  it('reports an identical pair identically on both surfaces', () => {
    const browser = namespaceShape(SITE_JIRA, ACCOUNT, { cloudId: CLOUD });
    const mcp = namespaceShape(SITE_JIRA, ACCOUNT, { cloudId: CLOUD });
    expect(mcp).toEqual(browser);
    expect(browser.installHasCloudId).toBe('yes');
  });

  it('shows a different installation string through its kind', () => {
    const browser = namespaceShape(SITE_JIRA, ACCOUNT, { cloudId: CLOUD });
    const mcp = namespaceShape(INSTALLATION, ACCOUNT, { cloudId: CLOUD });
    expect(mcp.installKind).not.toBe(browser.installKind);
    expect(mcp.installHasCloudId).toBe('no');
    expect(mcp.accountBucket).toBe(browser.accountBucket);
  });

  it('shows a different account through its form and bucket', () => {
    const browser = namespaceShape(SITE_JIRA, ACCOUNT, { cloudId: CLOUD });
    const other = namespaceShape(SITE_JIRA, ACCOUNT_HEX, { cloudId: CLOUD });
    expect(other.accountForm).not.toBe(browser.accountForm);
    expect(other.installBucket).toBe(browser.installBucket);
  });

  it('reports the separate installation field and whether it equals installContext', () => {
    expect(namespaceShape(SITE_JIRA, ACCOUNT, { installation: SITE_JIRA })).toMatchObject({
      installationField: 'jira-site',
      installationFieldSame: 'yes',
    });
    expect(namespaceShape(SITE_JIRA, ACCOUNT, { installation: INSTALLATION })).toMatchObject({
      installationField: 'ecosystem-installation',
      installationFieldSame: 'no',
    });
    expect(namespaceShape(SITE_JIRA, ACCOUNT, { installation: { id: 'x' } })).toMatchObject({
      installationField: 'object',
      installationFieldSame: 'n/a',
    });
    expect(namespaceShape(SITE_JIRA, ACCOUNT, {})).toMatchObject({
      installationField: 'absent',
      installationFieldSame: 'n/a',
    });
  });

  it('a missing identity reads as absent, never as a guess', () => {
    const none = namespaceShape(undefined, undefined, undefined);
    expect(none).toMatchObject({
      installKind: 'absent',
      installBucket: -1,
      accountForm: 'absent',
      accountBucket: -1,
      installHasCloudId: 'n/a',
    });
  });

  it('never throws on hostile contexts (throwing getters, proxies)', () => {
    const trap = new Proxy(
      {},
      {
        get() {
          throw new Error('trap');
        },
        has() {
          throw new Error('trap');
        },
        getOwnPropertyDescriptor() {
          throw new Error('trap');
        },
      },
    );
    const getter = {
      get cloudId(): string {
        throw new Error('getter');
      },
    };
    expect(() => namespaceShape(SITE_JIRA, ACCOUNT, trap)).not.toThrow();
    expect(() => namespaceShape(SITE_JIRA, ACCOUNT, getter)).not.toThrow();
  });
});

describe('the log line', () => {
  const shape = namespaceShape(SITE_JIRA, ACCOUNT, { cloudId: CLOUD, installation: INSTALLATION });

  it('is silent unless enabled is exactly true', () => {
    for (const on of [false, undefined, null, 'enabled', 1] as unknown as boolean[]) {
      noteHistoryNamespace(on, 'mcp-explain', 'not-found', shape, 0);
    }
    expect(lines).toEqual([]);
  });

  it('writes one line with only the fixed keys and no identifier text', () => {
    noteHistoryNamespace(true, 'mcp-explain', 'not-found', shape, 3);
    expect(lines).toHaveLength(1);
    const [line] = parsed();
    expect(Object.keys(line!).sort()).toEqual([...KEYS].sort());
    expect(line).toMatchObject({
      event: 'history-namespace',
      surface: 'mcp-explain',
      outcome: 'not-found',
      installKind: 'jira-site',
      accountForm: 'colon-id',
      installHasCloudId: 'yes',
      installationField: 'ecosystem-installation',
      installationFieldSame: 'no',
      ownRuns: 3,
    });
    for (const secret of SECRETS) expect(lines[0]).not.toContain(secret);
    expect(JSON.stringify(line)).toMatch(/"installBucket":\d{1,2}/);
  });

  it('maps unknown words to fixed ones and never echoes a hostile value', () => {
    const hostile = {
      ...shape,
      installKind: SESSION,
      accountForm: ACCOUNT,
      installationField: INSTALLATION,
    } as unknown as typeof shape;
    noteHistoryNamespace(true, SESSION as never, ACCOUNT as never, hostile, null);
    for (const secret of SECRETS) expect(lines[0]).not.toContain(secret);
    expect(parsed()[0]).toMatchObject({
      surface: 'mcp-explain',
      outcome: 'error',
      installKind: 'absent',
      accountForm: 'absent',
      installationField: 'absent',
      ownRuns: -1,
    });
  });

  it('does not throw when logging itself fails', () => {
    info.mockImplementation(() => {
      throw new Error('log sink down');
    });
    expect(() => noteHistoryNamespace(true, 'browser-list', 'found', shape, 1)).not.toThrow();
  });
});

describe('countOwnRuns', () => {
  const store = (n: unknown) => ({ countRuns: vi.fn(async () => n) });

  it('counts only with a usable namespace and a read-only method', async () => {
    const ok = store(4);
    expect(await countOwnRuns(ok, SITE_JIRA, ACCOUNT)).toBe(4);
    expect(ok.countRuns).toHaveBeenCalledWith({ installation: SITE_JIRA, accountId: ACCOUNT });
    const never = store(1);
    expect(await countOwnRuns(never, undefined, ACCOUNT)).toBeNull();
    expect(await countOwnRuns(never, SITE_JIRA, undefined)).toBeNull();
    expect(await countOwnRuns(never, 'x'.repeat(129), ACCOUNT)).toBeNull();
    expect(never.countRuns).not.toHaveBeenCalled();
    expect(await countOwnRuns(null, SITE_JIRA, ACCOUNT)).toBeNull();
    expect(await countOwnRuns({}, SITE_JIRA, ACCOUNT)).toBeNull();
  });

  it('turns every failure and odd answer into null', async () => {
    expect(await countOwnRuns(store(-1), SITE_JIRA, ACCOUNT)).toBeNull();
    expect(await countOwnRuns(store(1.5), SITE_JIRA, ACCOUNT)).toBeNull();
    expect(await countOwnRuns(store('3'), SITE_JIRA, ACCOUNT)).toBeNull();
    const boom = {
      countRuns: vi.fn(async () => {
        throw new Error('storage down');
      }),
    };
    expect(await countOwnRuns(boom, SITE_JIRA, ACCOUNT)).toBeNull();
  });

  it('HistoryStore.countRuns reads only the caller index and writes nothing', async () => {
    const storage = new InMemoryStorage();
    const set = vi.spyOn(storage, 'set');
    const history = new HistoryStore({ storage, now: () => new Date('2026-11-16T12:00:00.000Z') });
    expect(await history.countRuns({ installation: SITE_JIRA, accountId: ACCOUNT })).toBe(0);
    expect(set).not.toHaveBeenCalled();
  });
});

describe('MCP explain-outcome reader (historyReaderFor)', () => {
  const found = {
    status: 'NOT_FOUND' as const,
  };
  const fakeStore = (
    getRun: () => Promise<unknown>,
    count: () => Promise<number | null> = async () => 2,
  ) => ({
    getRun: vi.fn(getRun),
    countRuns: vi.fn(count),
  });

  it('diagnostics off: same answer, no extra read, no log', async () => {
    const store = fakeStore(async () => found);
    const reader = historyReaderFor(store as never, SITE_JIRA);
    expect(await reader.getRun(ACCOUNT, SESSION)).toEqual({ status: 'not-found' });
    expect(store.countRuns).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
    const withProbe = historyReaderFor(store as never, SITE_JIRA, { enabled: false, context: {} });
    expect(await withProbe.getRun(ACCOUNT, SESSION)).toEqual({ status: 'not-found' });
    expect(store.countRuns).not.toHaveBeenCalled();
    expect(lines).toEqual([]);
  });

  it('diagnostics on: same answer, one line, own-run count, no identifiers', async () => {
    const store = fakeStore(
      async () => found,
      async () => 1,
    );
    const reader = historyReaderFor(store as never, SITE_JIRA, {
      enabled: true,
      context: { cloudId: CLOUD, installation: INSTALLATION },
    });
    expect(await reader.getRun(ACCOUNT, SESSION)).toEqual({ status: 'not-found' });
    expect(lines).toHaveLength(1);
    expect(parsed()[0]).toMatchObject({
      surface: 'mcp-explain',
      outcome: 'not-found',
      installKind: 'jira-site',
      accountForm: 'colon-id',
      installationField: 'ecosystem-installation',
      ownRuns: 1,
    });
    for (const secret of SECRETS) expect(lines[0]).not.toContain(secret);
  });

  it('diagnostics on: a missing installation is unavailable and logged as absent', async () => {
    const store = fakeStore(async () => found);
    const reader = historyReaderFor(store as never, undefined, { enabled: true, context: {} });
    // The lookup says 'unscoped'; the log keeps its existing word 'unavailable'.
    expect(await reader.getRun(ACCOUNT, SESSION)).toEqual({ status: 'unscoped' });
    expect(store.getRun).not.toHaveBeenCalled();
    expect(store.countRuns).not.toHaveBeenCalled();
    expect(parsed()[0]).toMatchObject({
      outcome: 'unavailable',
      installKind: 'absent',
      installBucket: -1,
      ownRuns: -1,
    });
  });

  it('diagnostics on: a count failure never changes the answer', async () => {
    const store = fakeStore(
      async () => found,
      async () => {
        throw new Error('count failed');
      },
    );
    const reader = historyReaderFor(store as never, SITE_JIRA, { enabled: true, context: {} });
    expect(await reader.getRun(ACCOUNT, SESSION)).toEqual({ status: 'not-found' });
    expect(parsed()[0]).toMatchObject({ outcome: 'not-found', ownRuns: -1 });
  });

  it('diagnostics on: a lookup failure still propagates exactly as before, logged as error', async () => {
    const failure = new Error('lookup failed');
    const store = fakeStore(async () => {
      throw failure;
    });
    const reader = historyReaderFor(store as never, SITE_JIRA, { enabled: true, context: {} });
    await expect(reader.getRun(ACCOUNT, SESSION)).rejects.toBe(failure);
    expect(parsed()[0]).toMatchObject({ outcome: 'error' });
  });

  it('keeps ownership scoping: the lookup is made for exactly the given pair', async () => {
    const store = fakeStore(async () => found);
    const reader = historyReaderFor(store as never, SITE_JIRA, { enabled: true, context: {} });
    await reader.getRun(ACCOUNT, SESSION);
    expect(store.getRun).toHaveBeenCalledWith(
      { installation: SITE_JIRA, accountId: ACCOUNT },
      SESSION,
    );
    expect(store.countRuns).toHaveBeenCalledWith({ installation: SITE_JIRA, accountId: ACCOUNT });
  });
});

describe('browser History resolvers', () => {
  function setup(diag: boolean | undefined) {
    const storage = new InMemoryStorage();
    const historyStorage = vi.fn(() => storage);
    const resolvers = createHistoryResolvers({
      historyStorage,
      jira: { getIssue: vi.fn(), getRemoteLinks: vi.fn() } as never,
      confluence: { searchContent: vi.fn(), getPage: vi.fn() } as never,
      engine: ruleEngine,
      now: () => new Date('2026-11-16T12:00:00.000Z'),
      ...(diag === undefined ? {} : { namespaceDiag: () => diag }),
    });
    return { resolvers, storage, historyStorage };
  }
  const request = { accountId: ACCOUNT, installContext: SITE_JIRA, cloudId: CLOUD };

  it('diagnostics off or absent: no line, no extra storage access, same response', async () => {
    const off = setup(false);
    const absent = setup(undefined);
    const a = await off.resolvers.listRehearsalHistory({ context: request });
    const b = await absent.resolvers.listRehearsalHistory({ context: request });
    expect(a).toEqual(b);
    expect(lines).toEqual([]);
    expect(off.historyStorage).toHaveBeenCalledTimes(1);
  });

  it('diagnostics on: the response is identical and one browser-list line is written', async () => {
    const off = setup(false);
    const on = setup(true);
    const expected = await off.resolvers.listRehearsalHistory({ context: request });
    const actual = await on.resolvers.listRehearsalHistory({ context: request });
    expect(actual).toEqual(expected);
    expect(lines).toHaveLength(1);
    expect(parsed()[0]).toMatchObject({
      event: 'history-namespace',
      surface: 'browser-list',
      outcome: 'found',
      installKind: 'jira-site',
      accountForm: 'colon-id',
      installHasCloudId: 'yes',
      ownRuns: 0,
    });
    for (const secret of SECRETS) expect(lines[0]).not.toContain(secret);
  });

  it('diagnostics on: a run that is not there reads as not-found with the same shape fields', async () => {
    const on = setup(true);
    const response = await on.resolvers.getRehearsalRun({
      context: request,
      payload: { runId: SESSION },
    });
    expect(response).toEqual({ ok: true, data: { status: 'NOT_FOUND' } });
    expect(parsed()[0]).toMatchObject({ surface: 'browser-get', outcome: 'not-found', ownRuns: 0 });
  });

  it('diagnostics on: a missing identity is logged as no-identity and the answer is unchanged', async () => {
    const off = setup(false);
    const on = setup(true);
    for (const context of [undefined, {}, { accountId: ACCOUNT }, { installContext: SITE_JIRA }]) {
      lines.length = 0;
      const expected = await off.resolvers.listRehearsalHistory({ context });
      const actual = await on.resolvers.listRehearsalHistory({ context });
      expect(actual).toEqual(expected);
      expect(parsed()[0]).toMatchObject({ outcome: 'no-identity', ownRuns: -1 });
    }
  });

  it('diagnostics on: a failing flag read or storage read never reaches the caller', async () => {
    const storage = new InMemoryStorage();
    let reads = 0;
    const resolvers = createHistoryResolvers({
      historyStorage: () => {
        reads += 1;
        if (reads > 1) throw new Error('storage factory failed');
        return storage;
      },
      jira: { getIssue: vi.fn(), getRemoteLinks: vi.fn() } as never,
      confluence: { searchContent: vi.fn(), getPage: vi.fn() } as never,
      engine: ruleEngine,
      namespaceDiag: () => true,
    });
    const response = await resolvers.listRehearsalHistory({ context: request });
    expect(response).toMatchObject({ ok: true, data: { status: 'OK' } });
    const broken = createHistoryResolvers({
      historyStorage: () => storage,
      jira: { getIssue: vi.fn(), getRemoteLinks: vi.fn() } as never,
      confluence: { searchContent: vi.fn(), getPage: vi.fn() } as never,
      engine: ruleEngine,
      namespaceDiag: () => {
        throw new Error('flag unreadable');
      },
    });
    expect(await broken.listRehearsalHistory({ context: request })).toMatchObject({ ok: true });
  });
});

const entry = (over: Partial<HistoryIndexEntry>): HistoryIndexEntry => ({
  id: 'run-aaaaaaaa',
  kind: 'run',
  completedAt: '2026-11-16T11:00:00.000Z',
  scenarioId: 'rehearsal:MC-62',
  scenarioVersion: 1,
  metCount: 4,
  totalCount: 4,
  digest: 'd',
  ...over,
});

async function seed(
  storage: InMemoryStorage,
  user: { installation: string; accountId: string },
  entries: HistoryIndexEntry[],
) {
  await storage.set(indexKey(user), { schemaVersion: 1, entries, pendingDeletes: [] }, null);
}

describe('real counts on a seeded index', () => {
  const NOW = () => new Date('2026-11-16T12:00:00.000Z');
  const pair = { installation: SITE_JIRA, accountId: ACCOUNT };

  it('counts runs only: not retests, not expired entries; reads without writing or deleting', async () => {
    const storage = new InMemoryStorage();
    await seed(storage, pair, [
      entry({ id: 'run-aaaaaaaa' }),
      entry({ id: 'run-bbbbbbbb', completedAt: '2026-11-15T09:00:00.000Z' }),
      entry({ id: 'run-oldoldol', completedAt: '2026-01-01T00:00:00.000Z' }),
      entry({ id: 'retest-cccccc', kind: 'retest', retestOf: 'run-aaaaaaaa' }),
    ]);
    const set = vi.spyOn(storage, 'set');
    const del = vi.spyOn(storage, 'delete');
    const history = new HistoryStore({ storage, now: NOW });
    expect(await history.countRuns(pair)).toBe(2);
    expect(set).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });

  it('is scoped to the caller: another account or installation sees none', async () => {
    const storage = new InMemoryStorage();
    await seed(storage, pair, [entry({})]);
    const history = new HistoryStore({ storage, now: NOW });
    expect(await history.countRuns(pair)).toBe(1);
    expect(await history.countRuns({ ...pair, accountId: ACCOUNT_HEX })).toBe(0);
    expect(await history.countRuns({ ...pair, installation: INSTALLATION })).toBe(0);
  });

  it('a malformed index or an unreadable store gives null, never a throw', async () => {
    const storage = new InMemoryStorage();
    await storage.set(indexKey(pair), { schemaVersion: 9, nonsense: true }, null);
    const history = new HistoryStore({ storage, now: NOW });
    expect(await history.countRuns(pair)).toBeNull();
    const down = new HistoryStore({
      storage: {
        get: async () => {
          throw new Error('down');
        },
        set: async () => ({ ok: false as const, reason: 'CONFLICT' as const }),
        delete: async () => {},
      },
      now: NOW,
    });
    expect(await down.countRuns(pair)).toBeNull();
    expect(await countOwnRuns(down, pair.installation, pair.accountId)).toBeNull();
    expect(await countOwnRuns(history, pair.installation, 'not a valid id!')).toBeNull();
  });

  it('browser list and MCP lookup see the same count for the same pair, and none for a different one', async () => {
    const storage = new InMemoryStorage();
    await seed(storage, pair, [entry({})]);
    const history = new HistoryStore({ storage, now: NOW });
    const resolvers = createHistoryResolvers({
      historyStorage: () => storage,
      jira: { getIssue: vi.fn(), getRemoteLinks: vi.fn() } as never,
      confluence: { searchContent: vi.fn(), getPage: vi.fn() } as never,
      engine: ruleEngine,
      now: NOW,
      namespaceDiag: () => true,
    });
    await resolvers.listRehearsalHistory({
      context: { accountId: ACCOUNT, installContext: SITE_JIRA, cloudId: CLOUD },
    });
    const sameMcp = historyReaderFor(history, SITE_JIRA, { enabled: true, context: {} });
    await sameMcp.getRun(ACCOUNT, SESSION);
    const otherMcp = historyReaderFor(history, INSTALLATION, { enabled: true, context: {} });
    await otherMcp.getRun(ACCOUNT, SESSION);
    const [browser, same, other] = parsed();
    expect(browser).toMatchObject({ surface: 'browser-list', outcome: 'found', ownRuns: 1 });
    expect(same).toMatchObject({ surface: 'mcp-explain', outcome: 'not-found', ownRuns: 1 });
    expect(same!.installBucket).toBe(browser!.installBucket);
    expect(same!.accountBucket).toBe(browser!.accountBucket);
    // A different installation string finds nothing: the symptom seen live.
    expect(other).toMatchObject({
      surface: 'mcp-explain',
      outcome: 'not-found',
      installKind: 'ecosystem-installation',
      ownRuns: 0,
    });
    expect(other!.installKind).not.toBe(browser!.installKind);
  });
});

describe('the contract-shaped installation object', () => {
  const ari = {
    installationId: '48195886-8a1b-483c-99f7-5ba160a1eb7b',
    toString: () => INSTALLATION,
  };
  const jiraCtx = { cloudId: CLOUD, toString: () => SITE_JIRA };
  const confCtx = { cloudId: CLOUD, toString: () => SITE_CONFLUENCE };

  it('says whether installContext is one of the listed contexts and whether it is the installation ARI', () => {
    const installation = { ari, contexts: [jiraCtx, confCtx] };
    expect(namespaceShape(SITE_JIRA, ACCOUNT, { installation })).toMatchObject({
      installationField: 'object',
      installContextInContexts: 'yes',
      installContextIsInstallationAri: 'no',
      installationContexts: 2,
    });
    expect(namespaceShape(INSTALLATION, ACCOUNT, { installation })).toMatchObject({
      installContextInContexts: 'no',
      installContextIsInstallationAri: 'yes',
    });
    expect(
      namespaceShape('ari:cloud:rovo::workspace/zzz', ACCOUNT, { installation }),
    ).toMatchObject({ installContextInContexts: 'no', installContextIsInstallationAri: 'no' });
  });

  it('compares a plain-data installation ARI by its installationId', () => {
    const installation = {
      ari: { installationId: '48195886-8a1b-483c-99f7-5ba160a1eb7b' },
      contexts: [],
    };
    expect(namespaceShape(INSTALLATION, ACCOUNT, { installation })).toMatchObject({
      installContextIsInstallationAri: 'yes',
    });
    expect(namespaceShape(SITE_JIRA, ACCOUNT, { installation })).toMatchObject({
      installContextIsInstallationAri: 'no',
    });
  });

  it('matches a context by its own cloudId text when the entry has no readable ARI', () => {
    const installation = { ari, contexts: [{ cloudId: CLOUD }] };
    expect(namespaceShape(SITE_JIRA, ACCOUNT, { installation })).toMatchObject({
      installContextInContexts: 'yes',
    });
  });

  it('is n/a when there is no installation object, no contexts, or no usable installContext', () => {
    expect(namespaceShape(SITE_JIRA, ACCOUNT, {})).toMatchObject({
      installContextInContexts: 'n/a',
      installContextIsInstallationAri: 'n/a',
      installationContexts: -1,
    });
    expect(namespaceShape(SITE_JIRA, ACCOUNT, { installation: { ari } })).toMatchObject({
      installContextInContexts: 'n/a',
      installationContexts: -1,
    });
    expect(
      namespaceShape(undefined, ACCOUNT, { installation: { ari, contexts: [jiraCtx] } }),
    ).toMatchObject({
      installContextInContexts: 'n/a',
      installContextIsInstallationAri: 'n/a',
    });
  });

  it('survives hostile entries and caps the count', () => {
    const hostile = {
      toString() {
        throw new Error('boom');
      },
    };
    const many = Array.from({ length: 40 }, () => jiraCtx);
    expect(() =>
      namespaceShape(SITE_JIRA, ACCOUNT, {
        installation: { ari: hostile, contexts: [hostile, null, 7] },
      }),
    ).not.toThrow();
    expect(
      namespaceShape(SITE_JIRA, ACCOUNT, { installation: { ari, contexts: many } }),
    ).toMatchObject({
      installationContexts: 9,
    });
  });

  it('logs only fixed words and a small number for it', () => {
    noteHistoryNamespace(
      true,
      'mcp-explain',
      'not-found',
      namespaceShape(SITE_JIRA, ACCOUNT, { installation: { ari, contexts: [jiraCtx, confCtx] } }),
      0,
    );
    expect(parsed()[0]).toMatchObject({
      installContextInContexts: 'yes',
      installContextIsInstallationAri: 'no',
      installationContexts: 2,
    });
    for (const secret of SECRETS) expect(lines[0]).not.toContain(secret);
    expect(lines[0]).not.toContain('48195886');
  });
});

describe('wiring through the Forge handlers (SF_IDENTITY_DIAG)', () => {
  function handlers(
    over: Partial<ForgeActionDeps> = {},
    count: () => Promise<number | null> = async () => 1,
  ) {
    const getRun = vi.fn(async () => ({ status: 'NOT_FOUND' as const }));
    const countRuns = vi.fn(count);
    const governor = {
      checkAndReserve: vi.fn(async () => ({ ok: true as const, reservationId: 'r1', units: 10 })),
      release: vi.fn(async () => ({ ok: true as const, chargedUnits: 0 })),
      settle: vi.fn(async () => ({ ok: true as const, chargedUnits: 10 })),
    };
    const h = createForgeActionHandlers({
      userGateways: () => ({}) as never,
      engine: ruleEngine,
      governor: () => governor,
      cache: () => ({
        get: async () => ({ hit: false as const, reason: 'MISS' as const }),
        put: async () => ({ stored: true as const, evicted: 0 }),
      }),
      historyStore: () => ({ getRun, countRuns }) as never,
      now: () => new Date('2026-11-16T12:00:00.000Z'),
      aiEnabled: () => true,
      linkBase: async () => null,
      // As deployed on mcp-test: identity from the second argument's principal.
      identityPrincipal: () => true,
      ...over,
    });
    return { h, getRun, countRuns };
  }
  // The MCP second argument as seen live: principal, installContext, an installation object.
  const second = {
    principal: { accountId: ACCOUNT },
    installContext: SITE_JIRA,
    installation: { ari: { installationId: 'x' }, contexts: [{ cloudId: CLOUD }] },
  };
  const call = (h: ReturnType<typeof handlers>['h']) =>
    h['explain-outcome']({ sessionId: SESSION }, second);

  it('flag on: one mcp-explain line from the real handler, result unchanged', async () => {
    const on = handlers({ identityDiag: () => true });
    const off = handlers({ identityDiag: () => false });
    const withDiag = await call(on.h);
    const without = await call(off.h);
    expect(withDiag).toEqual(without);
    const shapes = lines.filter((l) => l.includes('"event":"identity-shape"'));
    const namespace = parsed().filter((l) => l.event === 'history-namespace');
    expect(shapes).toHaveLength(1);
    expect(namespace).toHaveLength(1);
    expect(namespace[0]).toMatchObject({
      surface: 'mcp-explain',
      outcome: 'not-found',
      installKind: 'jira-site',
      accountForm: 'colon-id',
      installationField: 'object',
      installContextInContexts: 'yes',
      ownRuns: 1,
    });
    expect(on.countRuns).toHaveBeenCalledTimes(1);
    for (const secret of SECRETS) expect(lines.join('\n')).not.toContain(secret);
  });

  it.each([
    ['absent', undefined],
    ['false', () => false],
    ['"enabled" string', () => 'enabled' as unknown as boolean],
    [
      'throws',
      () => {
        throw new Error('env unreadable');
      },
    ],
  ])('flag %s: no line, no extra read, same result', async (_label, flag) => {
    const s = handlers({ identityDiag: flag as ForgeActionDeps['identityDiag'] });
    const baseline = handlers({ identityDiag: undefined });
    expect(await call(s.h)).toEqual(await call(baseline.h));
    expect(lines).toEqual([]);
    expect(s.countRuns).not.toHaveBeenCalled();
  });

  it('flag on: a failing count never changes the answer', async () => {
    const s = handlers({ identityDiag: () => true }, async () => {
      throw new Error('count failed');
    });
    const baseline = handlers({ identityDiag: () => false });
    expect(await call(s.h)).toEqual(await call(baseline.h));
    expect(parsed().filter((l) => l.event === 'history-namespace')[0]).toMatchObject({
      ownRuns: -1,
    });
  });
});
