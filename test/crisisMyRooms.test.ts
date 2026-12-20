import { describe, expect, it } from 'vitest';
import { InMemoryStorage, type WriteResult } from '../shared/agents/storage';
import type {
  CrisisMyRoomsResponse,
  CrisisRoomResponse,
  CrisisRoomSnapshot,
} from '../shared/crisis';
import { MAX_LISTED_ROOMS } from '../shared/crisis';
import { authBackupRetiredScenario } from '../shared/simulation/scenarios/authBackupRetired';
import { authBackupRetiredRemediation } from '../shared/simulation/scenarios/authBackupRetiredRemediation';
import { createCrisisResolvers, ROOM_HOURS } from '../src/crisis/resolvers';
import { MAX_OPEN_ROOMS_PER_USER, roomIndexKey } from '../src/crisis/roomIndex';

/**
 * "Your open rooms" (crisisMyRooms): only the caller's own open rooms, read
 * from their own index, re-verified, never anyone else's, and read-only.
 * Automated tests on an in-memory adapter only.
 */
const INSTALL = 'ari:cloud:ecosystem::installation/test-1';
const OTHER_INSTALL = 'ari:cloud:ecosystem::installation/test-2';
const ME = 'acc-me-000001';
const OTHER = 'acc-other-0002';
const ctx = (accountId: string, installContext = INSTALL) => ({ accountId, installContext });
const DEMO = { kind: 'demo', scenarioId: authBackupRetiredScenario.id } as const;
const T0 = Date.parse('2026-11-11T10:00:00.000Z');
const HOUR = 3_600_000;

class SpyStorage extends InMemoryStorage {
  writes = 0;
  deletes = 0;
  failGet: (key: string) => boolean = () => false;
  override async get<T>(key: string) {
    if (this.failGet(key)) throw new Error('store down');
    return super.get<T>(key);
  }
  override async set<T>(key: string, value: T, expected: number | null): Promise<WriteResult> {
    this.writes++;
    return super.set(key, value, expected);
  }
  override async delete(key: string) {
    this.deletes++;
    return super.delete(key);
  }
}

function setup(opts: { storage?: boolean } = {}) {
  const storage = new SpyStorage();
  let clock = T0;
  let n = 0;
  const resolvers = createCrisisResolvers({
    crisisStorage: () => (opts.storage === false ? null : storage),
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
  const snap = (r: CrisisRoomResponse): CrisisRoomSnapshot => {
    if (r.status !== 'OK') throw new Error(`expected OK, got ${JSON.stringify(r)}`);
    return r.room;
  };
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
      return snap(r.data);
    },
    close: async (who: string, room: CrisisRoomSnapshot) => {
      const r = await resolvers.crisisCommand({
        payload: {
          roomId: room.view.roomId,
          expectedVersion: room.view.version,
          command: { type: 'close' },
        },
        context: ctx(who),
      });
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      return r.data;
    },
    mine: async (context: object = ctx(ME)): Promise<CrisisMyRoomsResponse> => {
      const r = await resolvers.crisisMyRooms({ payload: {}, context });
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      return r.data;
    },
  };
}

const rooms = (r: CrisisMyRoomsResponse) => {
  if (r.status !== 'OK') throw new Error(`expected OK, got ${JSON.stringify(r)}`);
  return r.rooms;
};

describe('crisisMyRooms: your own open rooms', () => {
  it('lists the rooms you opened, newest first, with a seat count and no identities', async () => {
    const t = setup();
    const first = await t.open();
    const second = await t.open();
    const out = await t.mine();
    const list = rooms(out);
    expect(list.map((r) => r.roomId)).toEqual([second.view.roomId, first.view.roomId]);
    expect(list[0]).toEqual({
      roomId: second.view.roomId,
      scenarioTitle: authBackupRetiredScenario.title,
      synthetic: true,
      status: 'lobby',
      participants: 1,
      expiresAt: second.expiresAt,
    });
    const raw = JSON.stringify(out);
    expect(raw).not.toContain(ME);
    expect(raw).not.toContain(INSTALL);
  });

  it('is empty for someone who opened nothing, even on the same site', async () => {
    const t = setup();
    await t.open(ME);
    expect(rooms(await t.mine(ctx(OTHER)))).toEqual([]);
  });

  it('is per installation: the same person on another site sees only that site', async () => {
    const t = setup();
    await t.open(ME, INSTALL);
    expect(rooms(await t.mine(ctx(ME, OTHER_INSTALL)))).toEqual([]);
  });

  it('leaves out closed rooms', async () => {
    const t = setup();
    const kept = await t.open();
    const closed = await t.open();
    await t.close(ME, closed);
    expect(rooms(await t.mine()).map((r) => r.roomId)).toEqual([kept.view.roomId]);
  });

  it('leaves out expired rooms', async () => {
    const t = setup();
    await t.open();
    t.advance(ROOM_HOURS * HOUR + 1);
    expect(rooms(await t.mine())).toEqual([]);
  });

  it('never lists a room the caller does not own, even if their index names it', async () => {
    const t = setup();
    const theirs = await t.open(OTHER);
    const key = roomIndexKey(INSTALL, ME);
    await t.storage.set(
      key,
      {
        schemaVersion: 1,
        entries: [
          { id: theirs.view.roomId, at: new Date(T0).toISOString(), expiresAt: theirs.expiresAt },
        ],
      },
      null,
    );
    expect(rooms(await t.mine())).toEqual([]);
  });

  it('ignores malformed index entries instead of turning them into keys', async () => {
    const t = setup();
    await t.storage.set(
      roomIndexKey(INSTALL, ME),
      { schemaVersion: 1, entries: [{ id: '../history/x', at: '', expiresAt: '' }, 'junk', null] },
      null,
    );
    expect(rooms(await t.mine())).toEqual([]);
  });

  it('is read-only: no write and no delete', async () => {
    const t = setup();
    await t.open();
    const before = { writes: t.storage.writes, deletes: t.storage.deletes };
    await t.mine();
    expect({ writes: t.storage.writes, deletes: t.storage.deletes }).toEqual(before);
  });

  it(`lists at most ${MAX_LISTED_ROOMS} rooms, above the open-room cap of ${MAX_OPEN_ROOMS_PER_USER}`, async () => {
    expect(MAX_LISTED_ROOMS).toBeGreaterThanOrEqual(MAX_OPEN_ROOMS_PER_USER);
    const t = setup();
    for (let i = 0; i < MAX_OPEN_ROOMS_PER_USER; i++) await t.open();
    expect(rooms(await t.mine())).toHaveLength(MAX_OPEN_ROOMS_PER_USER);
  });
});

describe('crisisMyRooms: fails closed', () => {
  it('says UNAVAILABLE when crisis storage is off', async () => {
    const t = setup({ storage: false });
    expect((await t.mine()).status).toBe('UNAVAILABLE');
  });

  it('says IDENTITY_UNAVAILABLE without an account', async () => {
    const t = setup();
    expect((await t.mine({ installContext: INSTALL })).status).toBe('IDENTITY_UNAVAILABLE');
  });

  it('says UNREADABLE, never an empty list, when the index cannot be read', async () => {
    const t = setup();
    await t.open();
    t.storage.failGet = (key) => key.includes(':ridx:');
    expect((await t.mine()).status).toBe('UNREADABLE');
  });

  it('skips a room that cannot be read and still lists the rest', async () => {
    const t = setup();
    const broken = await t.open();
    const ok = await t.open();
    t.storage.failGet = (key) => key.endsWith(broken.view.roomId);
    expect(rooms(await t.mine()).map((r) => r.roomId)).toEqual([ok.view.roomId]);
  });
});
