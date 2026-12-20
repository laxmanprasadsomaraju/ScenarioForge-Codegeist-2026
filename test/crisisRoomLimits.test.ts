import { describe, expect, it } from 'vitest';
import { InMemoryStorage, type WriteResult } from '../shared/agents/storage';
import { MAX_ROOM_HOURS } from '../shared/crisis';
import type { CrisisRoomResponse, CrisisRoomSnapshot } from '../shared/crisis';
import { KEY_PATTERN, MAX_KEY_LENGTH } from '../shared/history/keys';
import { authBackupRetiredScenario } from '../shared/simulation/scenarios/authBackupRetired';
import { authBackupRetiredRemediation } from '../shared/simulation/scenarios/authBackupRetiredRemediation';
import { createCrisisResolvers, roomKey, ROOM_HOURS } from '../src/crisis/resolvers';
import {
  MAX_INDEX_ENTRIES,
  MAX_OPEN_ROOMS_PER_USER,
  MAX_ROOMS_PER_DAY,
  MAX_ROOMS_PER_HOUR,
  ROOM_RETENTION_MS,
  roomIndexKey,
  type RoomIndex,
} from '../src/crisis/roomIndex';

/**
 * Per-user room cap, creation rate limit and pruning of the caller's own
 * expired rooms, inside the existing crisis-room entity. Automated tests on an
 * in-memory adapter only.
 */
const INSTALL = 'ari:cloud:ecosystem::installation/test-1';
const OTHER_INSTALL = 'ari:cloud:ecosystem::installation/test-2';
const ME = 'acc-me';
const OTHER = 'acc-other';
const ctx = (accountId: string, installContext = INSTALL) => ({ accountId, installContext });
const DEMO = { kind: 'demo', scenarioId: authBackupRetiredScenario.id } as const;
const T0 = Date.parse('2026-11-11T10:00:00.000Z');
const HOUR = 3_600_000;

class SpyStorage extends InMemoryStorage {
  deleted: string[] = [];
  failDelete: (key: string) => boolean = () => false;
  failGet: (key: string) => boolean = () => false;
  failSet: (key: string) => boolean = () => false;
  conflictOnce: (key: string) => boolean = () => false;
  override async get<T>(key: string) {
    if (this.failGet(key)) throw new Error('store down');
    return super.get<T>(key);
  }
  override async set<T>(key: string, value: T, expected: number | null): Promise<WriteResult> {
    if (this.failSet(key)) throw new Error('store down');
    if (this.conflictOnce(key)) return { ok: false, reason: 'CONFLICT' };
    return super.set(key, value, expected);
  }
  override async delete(key: string) {
    if (this.failDelete(key)) throw new Error('store down');
    this.deleted.push(key);
    return super.delete(key);
  }
}

function setup() {
  const storage = new SpyStorage();
  let clock = T0;
  let n = 0;
  const resolvers = createCrisisResolvers({
    crisisStorage: () => storage,
    historyStorage: () => null,
    trustedScenario: async () => ({
      ok: true,
      trusted: {
        scenario: authBackupRetiredScenario,
        remediation: authBackupRetiredRemediation,
        provenance: null,
      },
    }),
    now: () => new Date((clock += 1000)),
    random: (bytes) => `r${String(++n).padStart(4, '0')}`.padEnd(Math.ceil((bytes * 4) / 3), 'x'),
  });
  return {
    storage,
    resolvers,
    advance: (ms: number) => (clock += ms),
    open: async (who = ME, install = INSTALL) => {
      const r = await resolvers.crisisOpenRoom({
        payload: { source: DEMO },
        context: ctx(who, install),
      });
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      return r.data;
    },
    command: async (who: string, roomId: string, version: number, type: 'close') => {
      const r = await resolvers.crisisCommand({
        payload: { roomId, expectedVersion: version, command: { type } },
        context: ctx(who),
      });
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      return r.data;
    },
  };
}
type Env = ReturnType<typeof setup>;

const snap = (r: CrisisRoomResponse): CrisisRoomSnapshot => {
  if (r.status !== 'OK') throw new Error(`expected OK, got ${JSON.stringify(r)}`);
  return r.room;
};
const roomKeys = (s: InMemoryStorage) => s.keys().filter((k) => k.includes(':room:'));
const indexOf = async (s: InMemoryStorage, who = ME, install = INSTALL) =>
  (await s.get<RoomIndex>(roomIndexKey(install, who)))?.value;

async function openMany(t: Env, n: number, who = ME) {
  const rooms: CrisisRoomSnapshot[] = [];
  for (let i = 0; i < n; i++) rooms.push(snap(await t.open(who)));
  return rooms;
}

describe('the documented limits', () => {
  it('are the numbers the Help page and the lane doc state', () => {
    expect(MAX_OPEN_ROOMS_PER_USER).toBe(5);
    expect(MAX_ROOMS_PER_HOUR).toBe(8);
    expect(MAX_ROOMS_PER_DAY).toBe(20);
    expect(MAX_INDEX_ENTRIES).toBe(40);
    expect(ROOM_RETENTION_MS).toBe(24 * HOUR);
  });
});

describe('room index key', () => {
  it('is a valid storage key, holds no account id, and cannot collide with room keys', () => {
    const key = roomIndexKey(INSTALL, ME);
    expect(KEY_PATTERN.test(key)).toBe(true);
    expect(key.length).toBeLessThanOrEqual(MAX_KEY_LENGTH);
    expect(key).not.toContain(ME);
    expect(key).not.toContain(':room:');
    expect(roomIndexKey(INSTALL, ME)).toBe(key);
    expect(roomIndexKey(INSTALL, OTHER)).not.toBe(key);
    expect(roomIndexKey(OTHER_INSTALL, ME)).not.toBe(key);
    expect(key.startsWith(roomKey(INSTALL, 'x').split(':room:')[0]!)).toBe(true);
  });
});

describe('opening a room registers it in the caller’s own index', () => {
  it('records ids and times only (no account id, no token, no scenario)', async () => {
    const t = await setup();
    const [room] = await openMany(t, 1);
    const index = await indexOf(t.storage);
    expect(index?.entries).toHaveLength(1);
    expect(Object.keys(index!.entries[0]!).sort()).toEqual(['at', 'expiresAt', 'id']);
    expect(index!.entries[0]!.id).toBe(room!.view.roomId);
    expect(JSON.stringify(index)).not.toContain(ME);
    expect(Date.parse(index!.entries[0]!.expiresAt)).toBeLessThanOrEqual(
      T0 + (MAX_ROOM_HOURS + 1) * HOUR,
    );
  });
});

describe('cap on open rooms per person per installation', () => {
  it('refuses the room after the cap, with words, and creates nothing', async () => {
    const t = setup();
    await openMany(t, MAX_OPEN_ROOMS_PER_USER);
    const before = roomKeys(t.storage).length;
    const refused = await t.open();
    expect(refused).toMatchObject({ status: 'REJECTED', reason: 'ROOM_LIMIT', version: null });
    expect((refused as { message: string }).message).toMatch(/open team rooms/i);
    expect(roomKeys(t.storage)).toHaveLength(before);
  });

  it('closing a room frees a slot', async () => {
    const t = setup();
    const rooms = await openMany(t, MAX_OPEN_ROOMS_PER_USER);
    const first = rooms[0]!;
    const closed = await t.command(ME, first.view.roomId, first.view.version, 'close');
    expect(closed.status).toBe('OK');
    expect((await t.open()).status).toBe('OK');
    expect((await t.open()).status).toBe('REJECTED');
  });

  it('an expired room frees a slot', async () => {
    const t = setup();
    await openMany(t, MAX_OPEN_ROOMS_PER_USER);
    t.advance(ROOM_HOURS * HOUR + 1000);
    expect((await t.open()).status).toBe('OK');
  });

  it('is per person: someone else can still open rooms', async () => {
    const t = setup();
    await openMany(t, MAX_OPEN_ROOMS_PER_USER);
    expect((await t.open(OTHER)).status).toBe('OK');
  });

  it('is per installation: the same account elsewhere is not limited', async () => {
    const t = setup();
    await openMany(t, MAX_OPEN_ROOMS_PER_USER);
    expect((await t.open(ME, OTHER_INSTALL)).status).toBe('OK');
  });

  it('two simultaneous opens at the last slot admit exactly one', async () => {
    const t = setup();
    await openMany(t, MAX_OPEN_ROOMS_PER_USER - 1);
    const [a, b] = await Promise.all([t.open(), t.open()]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual(['OK', 'REJECTED']);
  });
});

describe('creation rate limit', () => {
  it('limits creations per hour even when every room is closed straight away', async () => {
    const t = setup();
    for (let i = 0; i < MAX_ROOMS_PER_HOUR; i++) {
      const room = snap(await t.open());
      await t.command(ME, room.view.roomId, room.view.version, 'close');
    }
    const refused = await t.open();
    expect(refused).toMatchObject({ status: 'REJECTED', reason: 'ROOM_LIMIT' });
    expect((refused as { message: string }).message).toMatch(/too quickly|try again/i);
    t.advance(HOUR + 1000);
    expect((await t.open()).status).toBe('OK');
  });

  it('limits creations per day', async () => {
    const t = setup();
    let made = 0;
    for (let h = 0; made < MAX_ROOMS_PER_DAY && h < 24; h++) {
      for (let i = 0; i < MAX_ROOMS_PER_HOUR && made < MAX_ROOMS_PER_DAY; i++) {
        const room = snap(await t.open());
        made++;
        await t.command(ME, room.view.roomId, room.view.version, 'close');
      }
      t.advance(HOUR + 1000);
    }
    expect(made).toBe(MAX_ROOMS_PER_DAY);
    expect(await t.open()).toMatchObject({ status: 'REJECTED', reason: 'ROOM_LIMIT' });
  });

  it('the index stays bounded however long a person keeps opening rooms', async () => {
    const t = setup();
    for (let day = 0; day < 6; day++) {
      for (let i = 0; i < 4; i++) {
        const r = await t.open();
        if (r.status === 'OK')
          await t.command(ME, r.room.view.roomId, r.room.view.version, 'close');
        t.advance(3 * HOUR);
      }
    }
    const index = await indexOf(t.storage);
    expect(index!.entries.length).toBeLessThanOrEqual(40);
  });
});

describe('pruning the caller’s own expired rooms when they open another', () => {
  it('deletes only rooms past expiry plus the retention window, and only the caller’s', async () => {
    const t = setup();
    const [old, recent] = await openMany(t, 2);
    const theirs = snap(await t.open(OTHER));
    // `old` expires; `recent` is still live; `theirs` belongs to someone else.
    t.advance(ROOM_HOURS * HOUR + ROOM_RETENTION_MS + 60_000);
    const fresh = snap(await t.open());
    expect(t.storage.deleted).toContain(roomKey(INSTALL, old!.view.roomId));
    expect(t.storage.deleted).toContain(roomKey(INSTALL, recent!.view.roomId));
    expect(t.storage.deleted).not.toContain(roomKey(INSTALL, theirs.view.roomId));
    expect(t.storage.deleted).not.toContain(roomKey(INSTALL, fresh.view.roomId));
    expect(await t.storage.get(roomKey(INSTALL, theirs.view.roomId))).toBeDefined();
    const index = await indexOf(t.storage);
    expect(index!.entries.map((e) => e.id)).toEqual([fresh.view.roomId]);
  });

  it('keeps an expired room through the retention window (its debrief can still be saved)', async () => {
    const t = setup();
    const [old] = await openMany(t, 1);
    t.advance(ROOM_HOURS * HOUR + ROOM_RETENTION_MS / 2);
    await t.open();
    expect(t.storage.deleted).toEqual([]);
    expect(await t.storage.get(roomKey(INSTALL, old!.view.roomId))).toBeDefined();
  });

  it('only ever deletes keys that are room keys of this installation', async () => {
    const t = setup();
    await openMany(t, 3);
    // Neighbouring keys that share prefixes or look like rooms must survive.
    const sentinels = [
      'sfh1:history:run:abc',
      'remediation-approval:abc',
      roomIndexKey(INSTALL, OTHER),
      roomKey(OTHER_INSTALL, 'r9999xxxxxxxxxxxxxxxxxxx'),
    ];
    for (const key of sentinels) await t.storage.set(key, { keep: true }, null);
    t.advance(ROOM_HOURS * HOUR + ROOM_RETENTION_MS + 60_000);
    await t.open();
    for (const key of t.storage.deleted) {
      expect(key.startsWith(roomKey(INSTALL, ''))).toBe(true);
      expect(key).toMatch(/:room:[A-Za-z0-9_-]{16,64}$/);
    }
    for (const key of sentinels) expect(await t.storage.get(key)).toBeDefined();
  });

  it('a forged index entry for someone else’s room, or a malformed id, deletes nothing', async () => {
    const t = setup();
    const theirs = snap(await t.open(OTHER));
    const stored = await t.storage.get<{ events: { at: string }[] }>(
      roomKey(INSTALL, theirs.view.roomId),
    );
    expect(stored).toBeDefined();
    const old = new Date(T0 - 100 * HOUR).toISOString();
    await t.storage.set(
      roomIndexKey(INSTALL, ME),
      {
        schemaVersion: 1,
        entries: [
          { id: theirs.view.roomId, at: old, expiresAt: old },
          { id: '../../history', at: old, expiresAt: old },
          { id: 'sfh1:x', at: old, expiresAt: old },
        ],
      },
      null,
    );
    t.advance(ROOM_HOURS * HOUR + ROOM_RETENTION_MS + 60_000);
    // `theirs` is itself long expired by now, which is the point: it is still not ME's to delete.
    expect((await t.open()).status).toBe('OK');
    expect(t.storage.deleted).not.toContain(roomKey(INSTALL, theirs.view.roomId));
    expect(await t.storage.get(roomKey(INSTALL, theirs.view.roomId))).toBeDefined();
    expect(t.storage.deleted.every((k) => /:room:[A-Za-z0-9_-]{16,64}$/.test(k))).toBe(true);
  });

  it('trusts the room over the index: an own room the index calls old but that is still inside retention is kept', async () => {
    const t = setup();
    const [room] = await openMany(t, 1);
    const id = room!.view.roomId;
    const old = new Date(T0 - 100 * HOUR).toISOString();
    const existing = await t.storage.get(roomIndexKey(INSTALL, ME));
    const written = await t.storage.set(
      roomIndexKey(INSTALL, ME),
      { schemaVersion: 1, entries: [{ id, at: old, expiresAt: old }] },
      existing!.version,
    );
    expect(written.ok).toBe(true);
    expect((await t.open()).status).toBe('OK');
    expect(t.storage.deleted).toEqual([]);
    expect(await t.storage.get(roomKey(INSTALL, id))).toBeDefined();
  });

  it('a stored record whose own room id differs from the key it sits under is never deleted', async () => {
    const t = setup();
    const id = 'mismatch0123456789a';
    const old = new Date(T0 - 100 * HOUR).toISOString();
    await t.storage.set(
      roomKey(INSTALL, id),
      {
        events: [
          { actor: ME, roomId: 'someotherroom01234567', type: 'room-created', expiresAt: old },
        ],
      },
      null,
    );
    await t.storage.set(
      roomIndexKey(INSTALL, ME),
      { schemaVersion: 1, entries: [{ id, at: old, expiresAt: old }] },
      null,
    );
    expect((await t.open()).status).toBe('OK');
    expect(t.storage.deleted).toEqual([]);
    expect(await t.storage.get(roomKey(INSTALL, id))).toBeDefined();
  });

  it('an index entry with a malformed id is never turned into a storage key at all', async () => {
    const t = setup();
    const old = new Date(T0 - 100 * HOUR).toISOString();
    const bad = [
      '../../history',
      'sfh1:x',
      'short',
      'a:room:b'.padEnd(20, 'x'),
      `${'x'.repeat(65)}`,
    ];
    await t.storage.set(
      roomIndexKey(INSTALL, ME),
      {
        schemaVersion: 1,
        entries: bad.map((id) => ({ id, at: old, expiresAt: old })),
      },
      null,
    );
    const touched: string[] = [];
    t.storage.failGet = (k) => {
      touched.push(k);
      return false;
    };
    expect((await t.open()).status).toBe('OK');
    expect(touched).toEqual([roomIndexKey(INSTALL, ME)]);
    expect(t.storage.deleted).toEqual([]);
  });

  it.each([
    ['no expiry', undefined],
    ['an unparseable expiry', 'not-a-date'],
  ])(
    'an own room record with %s cannot make opening a room throw, and is not deleted',
    async (_n, expiresAt) => {
      const t = setup();
      const id = 'oddroom0123456789ab';
      const old = new Date(T0 - 100 * HOUR).toISOString();
      await t.storage.set(
        roomKey(INSTALL, id),
        { events: [{ actor: ME, roomId: id, type: 'room-created', expiresAt }] },
        null,
      );
      await t.storage.set(
        roomIndexKey(INSTALL, ME),
        { schemaVersion: 1, entries: [{ id, at: old, expiresAt: old }] },
        null,
      );
      expect((await t.open()).status).toBe('OK');
      expect(t.storage.deleted).toEqual([]);
      expect(await t.storage.get(roomKey(INSTALL, id))).toBeDefined();
    },
  );

  it('a room whose deletion fails stays listed and is retried next time', async () => {
    const t = setup();
    const [old] = await openMany(t, 1);
    t.advance(ROOM_HOURS * HOUR + ROOM_RETENTION_MS + 60_000);
    t.storage.failDelete = () => true;
    expect((await t.open()).status).toBe('OK');
    expect((await indexOf(t.storage))!.entries.map((e) => e.id)).toContain(old!.view.roomId);
    t.storage.failDelete = () => false;
    expect((await t.open()).status).toBe('OK');
    expect((await indexOf(t.storage))!.entries.map((e) => e.id)).not.toContain(old!.view.roomId);
    expect(await t.storage.get(roomKey(INSTALL, old!.view.roomId))).toBeUndefined();
  });

  it('a room that is already gone is just dropped from the index', async () => {
    const t = setup();
    const [old] = await openMany(t, 1);
    await t.storage.delete(roomKey(INSTALL, old!.view.roomId));
    t.advance(ROOM_HOURS * HOUR + ROOM_RETENTION_MS + 60_000);
    expect((await t.open()).status).toBe('OK');
    expect((await indexOf(t.storage))!.entries.map((e) => e.id)).not.toContain(old!.view.roomId);
  });
});

describe('storage failures while opening a room', () => {
  it('an unreadable index answers UNAVAILABLE and creates nothing', async () => {
    const t = setup();
    t.storage.failGet = (k) => k === roomIndexKey(INSTALL, ME);
    const r = await t.open();
    expect(r.status).toBe('UNAVAILABLE');
    expect(roomKeys(t.storage)).toEqual([]);
  });

  it('an index write that never succeeds creates no room', async () => {
    const t = setup();
    t.storage.failSet = (k) => k === roomIndexKey(INSTALL, ME);
    expect((await t.open()).status).toBe('UNAVAILABLE');
    expect(roomKeys(t.storage)).toEqual([]);
  });

  it('a lost race on the index is retried', async () => {
    const t = setup();
    let first = true;
    t.storage.conflictOnce = (k) => {
      if (k === roomIndexKey(INSTALL, ME) && first) {
        first = false;
        return true;
      }
      return false;
    };
    expect((await t.open()).status).toBe('OK');
  });

  it('a room write that fails after the index was written leaves an entry that does not count as open', async () => {
    const t = setup();
    t.storage.failSet = (k) => k.includes(':room:');
    expect((await t.open()).status).toBe('UNAVAILABLE');
    t.storage.failSet = () => false;
    // The orphan still counts toward the hour limit, but never toward the open-room cap.
    t.advance(HOUR + 1000);
    for (let i = 0; i < MAX_OPEN_ROOMS_PER_USER; i++) expect((await t.open()).status).toBe('OK');
    expect((await t.open()).status).toBe('REJECTED');
  });
});
