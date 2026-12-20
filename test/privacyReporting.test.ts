import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { CACHE_INDEX_KEY, cacheEntryKey, canonicalKey } from '../shared/agents/cache';
import { InMemoryStorage } from '../shared/agents/storage';
import { indexKey, runKey, userPrefix } from '../shared/history/keys';
import { passportIndexKey, passportKey } from '../shared/passport/store';
import { roomKey } from '../src/crisis/resolvers';
import { roomIndexKey } from '../src/crisis/roomIndex';
import { withPersonalDataNote } from '../src/agents/forge';
import { eraseAccount } from '../src/privacy/erase';
import {
  MAX_REGISTRY_ACCOUNTS,
  noteAccount,
  readRegistry,
  REGISTRY_KEY,
  roomIdOf,
} from '../src/privacy/registry';
import { CYCLE_MS, runPrivacyCycle } from '../src/privacy/report';

const INST = 'ari:cloud:jira::site/11111111-2222-4333-8444-555555555555';
const A = '557058:aaaaaaaa-0000-4000-8000-000000000001';
const B = '557058:bbbbbbbb-0000-4000-8000-000000000002';
const ROOM = 'roomAAAAAAAAAAAAAAAA';
const ROOM_B = 'roomBBBBBBBBBBBBBBBB';
const T0 = new Date('2026-11-19T10:00:00.000Z');

async function registry(s: InMemoryStorage) {
  return readRegistry((await s.get(REGISTRY_KEY))?.value);
}

/** Stores history, a passport, rooms and a cache entry for one account. */
async function seed(
  h: InMemoryStorage,
  c: InMemoryStorage,
  g: InMemoryStorage,
  id: string,
  room: string,
) {
  const user = { installation: INST, accountId: id };
  await h.set(
    indexKey(user),
    { schemaVersion: 1, entries: [{ id: 'run-1', kind: 'run' }], pendingDeletes: [] },
    null,
  );
  await h.set(runKey(user, 'run-1'), { owner: id, approvedBy: id }, null);
  await h.set(
    passportIndexKey(user),
    { schemaVersion: 1, entries: [{ id: 'pp-' + 'a'.repeat(24) }] },
    null,
  );
  await h.set(passportKey(user, 'pp-' + 'a'.repeat(24)), { ownerHash: 'x' }, null);
  await c.set(
    roomIndexKey(INST, id),
    { schemaVersion: 1, entries: [{ id: room, at: '', expiresAt: '' }] },
    null,
  );
  await c.set(roomKey(INST, room), { owner: id, events: [{ actor: id, text: 'hello' }] }, null);
  const key = canonicalKey({
    operation: 'find-recovery-risks',
    scope: id,
    inputs: {},
    evidenceFingerprint: 'f',
  });
  const hash = id === A ? 'aaaaaaaaaaaaaaaa' : 'bbbbbbbbbbbbbbbb';
  const idx = await g.get<{ entries: Record<string, unknown> }>(CACHE_INDEX_KEY);
  await g.set(
    CACHE_INDEX_KEY,
    { entries: { ...(idx?.value.entries ?? {}), [hash]: { storedAtMs: 1, expiresAtMs: 2 } } },
    idx?.version ?? null,
  );
  await g.set(cacheEntryKey(hash), { canonicalKey: key, value: {} }, null);
}

describe('personal-data registry', () => {
  it('records the account, its installation and room; rewrites at most daily', async () => {
    const s = new InMemoryStorage();
    expect(await noteAccount(s, { installation: INST, accountId: A, roomId: ROOM }, T0)).toBe(
      'NOTED',
    );
    expect(
      await noteAccount(s, { installation: INST, accountId: A }, new Date(T0.getTime() + 3600_000)),
    ).toBe('FRESH');
    expect(await noteAccount(s, { installation: INST, accountId: A, roomId: ROOM_B }, T0)).toBe(
      'NOTED',
    );
    const r = await registry(s);
    expect(r.accounts[A]).toEqual({
      updatedAt: T0.toISOString(),
      installations: [INST],
      rooms: [ROOM, ROOM_B],
    });
  });

  it('skips missing storage, missing identity and the "unknown" account; never throws', async () => {
    expect(await noteAccount(null, { installation: INST, accountId: A })).toBe('SKIPPED');
    expect(await noteAccount(new InMemoryStorage(), null)).toBe('SKIPPED');
    expect(
      await noteAccount(new InMemoryStorage(), { installation: INST, accountId: 'unknown' }),
    ).toBe('SKIPPED');
    const broken = {
      get: vi.fn().mockRejectedValue(new Error('down')),
      set: vi.fn(),
      delete: vi.fn(),
    };
    expect(await noteAccount(broken, { installation: INST, accountId: A })).toBe('FAILED');
  });

  it('stops adding accounts at the cap', async () => {
    const s = new InMemoryStorage();
    const accounts = Object.fromEntries(
      Array.from({ length: MAX_REGISTRY_ACCOUNTS }, (_, i) => [
        `acc-${i}`,
        { updatedAt: T0.toISOString(), installations: [INST], rooms: [] },
      ]),
    );
    await s.set(REGISTRY_KEY, { schemaVersion: 1, accounts }, null);
    expect(await noteAccount(s, { installation: INST, accountId: A }, T0)).toBe('FULL');
  });

  it('stores ids only: no names, emails or display data', async () => {
    const s = new InMemoryStorage();
    await noteAccount(s, { installation: INST, accountId: A, roomId: ROOM }, T0);
    const text = JSON.stringify((await s.get(REGISTRY_KEY))?.value);
    expect(text).not.toMatch(/@|displayName|email|name/i);
  });

  it('reads a room id only when well formed', () => {
    expect(roomIdOf({ roomId: ROOM }, null)).toBe(ROOM);
    expect(roomIdOf({}, { ok: true, data: { view: { roomId: ROOM_B } } })).toBe(ROOM_B);
    expect(roomIdOf({ roomId: '../x' }, { data: { roomId: 'bad id' } })).toBeNull();
  });
});

describe('eraseAccount', () => {
  it('erases every record of the closed account and nothing of another account', async () => {
    const h = new InMemoryStorage();
    const c = new InMemoryStorage();
    const g = new InMemoryStorage();
    await seed(h, c, g, A, ROOM);
    await seed(h, c, g, B, ROOM_B);
    const counts = await eraseAccount(
      { history: h, crisis: c, governance: g },
      { accountId: A, installations: [INST], rooms: [ROOM] },
    );
    expect(counts).toEqual({ historyRecords: 2, passports: 1, rooms: 1, cacheEntries: 1 });

    const ua = { installation: INST, accountId: A };
    const ub = { installation: INST, accountId: B };
    for (const k of [
      indexKey(ua),
      runKey(ua, 'run-1'),
      passportIndexKey(ua),
      passportKey(ua, 'pp-' + 'a'.repeat(24)),
    ])
      expect(await h.get(k)).toBeUndefined();
    expect(await c.get(roomKey(INST, ROOM))).toBeUndefined();
    expect(await c.get(roomIndexKey(INST, A))).toBeUndefined();
    expect(await g.get(cacheEntryKey('aaaaaaaaaaaaaaaa'))).toBeUndefined();

    expect(await h.get(indexKey(ub))).toBeDefined();
    expect(await h.get(runKey(ub, 'run-1'))).toBeDefined();
    expect(await c.get(roomKey(INST, ROOM_B))).toBeDefined();
    expect(await g.get(cacheEntryKey('bbbbbbbbbbbbbbbb'))).toBeDefined();
    const idx = await g.get<{ entries: Record<string, unknown> }>(CACHE_INDEX_KEY);
    expect(Object.keys(idx!.value.entries)).toEqual(['bbbbbbbbbbbbbbbb']);
  });

  it('deletes a room the account joined, but not a listed room that does not contain it', async () => {
    const c = new InMemoryStorage();
    await c.set(
      roomKey(INST, ROOM),
      { owner: B, events: [{ type: 'joined', accountId: A }] },
      null,
    );
    await c.set(roomKey(INST, ROOM_B), { owner: B, events: [] }, null);
    const n = await eraseAccount(
      { history: null, crisis: c, governance: null },
      { accountId: A, installations: [INST], rooms: [ROOM, ROOM_B] },
    );
    expect(n.rooms).toBe(1);
    expect(await c.get(roomKey(INST, ROOM_B))).toBeDefined();
  });

  it('only deletes pending keys under the account prefix', async () => {
    const h = new InMemoryStorage();
    const ua = { installation: INST, accountId: A };
    const other = `${userPrefix({ installation: INST, accountId: B })}:run:x`;
    await h.set(other, { keep: true }, null);
    await h.set(
      indexKey(ua),
      { schemaVersion: 1, entries: [], pendingDeletes: [other, `${userPrefix(ua)}:run:old`] },
      null,
    );
    await eraseAccount(
      { history: h, crisis: null, governance: null },
      { accountId: A, installations: [INST], rooms: [] },
    );
    expect(await h.get(other)).toBeDefined();
  });
});

describe('runPrivacyCycle', () => {
  const stores = () => ({
    history: new InMemoryStorage(),
    crisis: new InMemoryStorage(),
    governance: new InMemoryStorage(),
  });

  it('reports registered accounts with their updatedAt, erases closed ones, keeps updated ones', async () => {
    const s = stores();
    await seed(s.history, s.crisis, s.governance, A, ROOM);
    await seed(s.history, s.crisis, s.governance, B, ROOM_B);
    await noteAccount(s.history, { installation: INST, accountId: A, roomId: ROOM }, T0);
    await noteAccount(s.history, { installation: INST, accountId: B, roomId: ROOM_B }, T0);
    const report = vi.fn().mockResolvedValue([
      { accountId: A, status: 'closed' },
      { accountId: B, status: 'updated' },
    ]);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const res = await runPrivacyCycle({
      stores: s,
      submitAccounts: report,
      now: () => T0,
    });

    expect(report).toHaveBeenCalledWith([
      { accountId: A, updatedAt: T0.toISOString() },
      { accountId: B, updatedAt: T0.toISOString() },
    ]);
    expect(res).toMatchObject({ status: 'OK', reported: 2, closed: 1, erased: 1, eraseFailed: 0 });
    const r = await registry(s.history);
    expect(Object.keys(r.accounts)).toEqual([B]);
    expect(r.lastReportAt).toBe(T0.toISOString());
    expect(await s.history.get(indexKey({ installation: INST, accountId: A }))).toBeUndefined();
    expect(await s.history.get(indexKey({ installation: INST, accountId: B }))).toBeDefined();
    expect(JSON.stringify(info.mock.calls)).not.toContain(A.split(':')[1]!);
    info.mockRestore();
  });

  it('does not report again inside the 7-day cycle', async () => {
    const s = stores();
    await noteAccount(s.history, { installation: INST, accountId: A }, T0);
    const report = vi.fn().mockResolvedValue([]);
    await runPrivacyCycle({ stores: s, submitAccounts: report, now: () => T0 });
    await runPrivacyCycle({
      stores: s,
      submitAccounts: report,
      now: () => new Date(T0.getTime() + 3 * 86_400_000),
    });
    expect(report).toHaveBeenCalledTimes(1);
    await runPrivacyCycle({
      stores: s,
      submitAccounts: report,
      now: () => new Date(T0.getTime() + CYCLE_MS),
    });
    expect(report).toHaveBeenCalledTimes(2);
  });

  it('a failed report changes nothing; a failed erasure is retried next run without reporting', async () => {
    const s = stores();
    await seed(s.history, s.crisis, s.governance, A, ROOM);
    await noteAccount(s.history, { installation: INST, accountId: A, roomId: ROOM }, T0);
    const failing = vi.fn().mockRejectedValue(new Error('403'));
    expect(
      (await runPrivacyCycle({ stores: s, submitAccounts: failing, now: () => T0 })).status,
    ).toBe('REPORT_FAILED');
    expect((await registry(s.history)).lastReportAt).toBeUndefined();

    const crisisDown = {
      get: vi.fn().mockRejectedValue(new Error('down')),
      set: vi.fn(),
      delete: vi.fn(),
    };
    const closed = vi.fn().mockResolvedValue([{ accountId: A, status: 'closed' }]);
    const partial = await runPrivacyCycle({
      stores: { ...s, crisis: crisisDown },
      submitAccounts: closed,
      now: () => T0,
    });
    expect(partial.status).toBe('PARTIAL');
    expect((await registry(s.history)).accounts[A]?.closed).toBe(true);

    const again = vi.fn().mockResolvedValue([]);
    const retried = await runPrivacyCycle({
      stores: s,
      submitAccounts: again,
      now: () => new Date(T0.getTime() + 3600_000),
    });
    expect(again).not.toHaveBeenCalled();
    expect(retried.erased).toBe(1);
    expect((await registry(s.history)).accounts[A]).toBeUndefined();
    expect(await s.crisis.get(roomKey(INST, ROOM))).toBeUndefined();
  });

  it('with storage off it makes no call', async () => {
    const report = vi.fn();
    const res = await runPrivacyCycle({
      stores: { history: null, crisis: null, governance: null },
      submitAccounts: report,
    });
    expect(res.status).toBe('NO_STORAGE');
    expect(report).not.toHaveBeenCalled();
  });
});

describe('response cache note', () => {
  it('notes the cache scope after a stored put, and never fails the put', async () => {
    const put = vi.fn().mockResolvedValue({ stored: true, evicted: 0 });
    const note = vi.fn().mockRejectedValue(new Error('down'));
    const cache = withPersonalDataNote({ get: vi.fn(), put }, INST, note)!;
    const parts = {
      operation: 'find-recovery-risks' as const,
      scope: A,
      inputs: {},
      evidenceFingerprint: 'f',
    };
    await expect(cache.put(parts, { ok: true } as never, [])).resolves.toEqual({
      stored: true,
      evicted: 0,
    });
    expect(note).toHaveBeenCalledWith({ installation: INST, accountId: A });
  });
});

describe('manifests/judged-release-privacy.yml (proposed, not deployed)', () => {
  const root = join(__dirname, '..');
  const load = (p: string) => parse(readFileSync(join(root, p), 'utf8'));
  const base = load('manifests/judged-release.yml');
  const next = load('manifests/judged-release-privacy.yml');

  it('adds exactly one scope, report:personal-data', () => {
    const added = next.permissions.scopes.filter(
      (s: string) => !base.permissions.scopes.includes(s),
    );
    expect(added).toEqual(['report:personal-data']);
    expect(
      base.permissions.scopes.filter((s: string) => !next.permissions.scopes.includes(s)),
    ).toEqual([]);
  });

  it('adds one weekly scheduled trigger and its function, nothing else', () => {
    expect(next.modules.scheduledTrigger).toEqual([
      { key: 'privacy-report-weekly', function: 'fn-privacy-report', interval: 'week' },
    ]);
    expect(
      next.modules.function.filter(
        (f: { key: string }) =>
          !base.modules.function.some((b: { key: string }) => b.key === f.key),
      ),
    ).toEqual([{ key: 'fn-privacy-report', handler: 'index.privacyReport' }]);
    const omit = (m: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(m).filter(([k]) => k !== 'scheduledTrigger' && k !== 'function'),
      );
    expect(omit(next.modules)).toEqual(omit(base.modules));
    expect(next.app).toEqual(base.app);
    expect(next.permissions.external).toEqual(base.permissions.external);
  });

  it('the shipped judged manifest is unchanged by this work', () => {
    expect(base.permissions.scopes).not.toContain('report:personal-data');
    expect(base.modules.scheduledTrigger).toBeUndefined();
  });
});
