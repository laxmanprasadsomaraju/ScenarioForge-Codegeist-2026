import {
  InMemoryStorage,
  type StorageAdapter,
  type WriteResult,
} from '../../shared/agents/storage';
import type {
  CrisisClientCommand,
  CrisisInviteResponse,
  CrisisRole,
  CrisisRoomResponse,
  CrisisRoomSnapshot,
  CrisisViewResponse,
} from '../../shared/crisis';
import type { SaveRehearsalResponse } from '../../shared/api';
import { authBackupRetiredScenario } from '../../shared/simulation/scenarios/authBackupRetired';
import { authBackupRetiredRemediation } from '../../shared/simulation/scenarios/authBackupRetiredRemediation';
import { createCrisisResolvers } from '../../src/crisis/resolvers';

/**
 * Deterministic multi-actor harness for the Crisis Room.
 *
 * Several authenticated contexts (different account ids, same or different
 * installation context) drive the REAL resolvers over one shared in-memory
 * storage adapter. Nothing here is real Forge: storage is a Map, time is an
 * injected clock, "latency" is a seeded number of microtask yields, and a
 * "conflict" is either a forced CONFLICT answer or, more realistically, another
 * actor's write that lands between this actor's read and its write.
 *
 * Everything is seeded: the same seed gives the same interleaving and the same
 * stored bytes. This shows that the resolver and engine logic holds under those
 * interleavings. It does not show that two real people on real Jira can use the
 * room: see docs/lanes/MULTIPLAYER_COMPLETE.md for what only a live run can prove.
 */

export const INSTALL_A = 'ari:cloud:ecosystem::installation/sim-install-a';
export const INSTALL_B = 'ari:cloud:ecosystem::installation/sim-install-b';
export const DEMO = { kind: 'demo', scenarioId: authBackupRetiredScenario.id } as const;
export const T0 = Date.parse('2026-11-11T10:00:00.000Z');

/** Small, fast, seedable PRNG (mulberry32). */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Hook = (key: string) => Promise<'ok' | 'conflict' | 'throw'> | 'ok' | 'conflict' | 'throw';

/** Shared storage with seeded latency and injected failures. */
export class ChaosStorage implements StorageAdapter {
  readonly inner = new InMemoryStorage();
  gets = 0;
  sets = 0;
  deletes: string[] = [];
  /** Run once, in order, before the next matching set. */
  private pending: { match: (key: string) => boolean; hook: Hook }[] = [];

  constructor(
    private readonly rng: () => number,
    /** Maximum microtask yields per call; 0 is instant. */
    private readonly latency = 0,
  ) {}

  /** The next set whose key matches runs `hook` first (which may write as another actor). */
  beforeNextSet(match: (key: string) => boolean, hook: Hook) {
    this.pending.push({ match, hook });
  }

  /** Forces the next `count` matching sets to answer CONFLICT without writing. */
  conflictNext(match: (key: string) => boolean, count: number) {
    for (let i = 0; i < count; i++) this.beforeNextSet(match, () => 'conflict');
  }

  private async pause() {
    const n = this.latency ? Math.floor(this.rng() * (this.latency + 1)) : 0;
    for (let i = 0; i < n; i++) await Promise.resolve();
  }

  async get<T>(key: string) {
    this.gets++;
    await this.pause();
    return this.inner.get<T>(key);
  }

  async set<T>(key: string, value: T, expected: number | null): Promise<WriteResult> {
    this.sets++;
    await this.pause();
    const index = this.pending.findIndex((p) => p.match(key));
    if (index >= 0) {
      const { hook } = this.pending.splice(index, 1)[0]!;
      const verdict = await hook(key);
      if (verdict === 'conflict') return { ok: false, reason: 'CONFLICT' };
      if (verdict === 'throw') throw new Error('storage down');
    }
    return this.inner.set(key, value, expected);
  }

  async delete(key: string) {
    this.deletes.push(key);
    await this.pause();
    return this.inner.delete(key);
  }
}

export interface WorldOptions {
  seed?: number;
  latency?: number;
}

/** One deployment: shared room storage, shared history storage, one clock. */
export function createWorld(options: WorldOptions = {}) {
  const rng = seeded(options.seed ?? 1);
  const storage = new ChaosStorage(rng, options.latency ?? 0);
  const history = new InMemoryStorage();
  let clock = T0;
  let n = 0;
  const transcript: { who: string; call: string; response: unknown }[] = [];
  const resolvers = createCrisisResolvers({
    crisisStorage: () => storage,
    historyStorage: () => history,
    trustedScenario: async () => ({
      ok: true,
      trusted: {
        scenario: authBackupRetiredScenario,
        remediation: authBackupRetiredRemediation,
        provenance: null,
      },
    }),
    now: () => new Date((clock += 1000)),
    random: (bytes) => `s${String(++n).padStart(5, '0')}`.padEnd(Math.ceil((bytes * 4) / 3), 'x'),
  });
  const actors: Actor[] = [];
  const world = {
    rng,
    storage,
    history,
    resolvers,
    transcript,
    actors,
    advance: (ms: number) => (clock += ms),
    now: () => clock,
    /** Every account id used so far; none may appear in any response. */
    accountIds: () => actors.map((a) => a.accountId),
    actor: (name: string, install = INSTALL_A) => {
      const actor = new Actor(world, name, `acct-sim-${name}-${actors.length + 1}`, install);
      actors.push(actor);
      return actor;
    },
  };
  return world;
}
export type World = ReturnType<typeof createWorld>;

const dataOf = <T>(r: { ok: true; data: T } | { ok: false; error: unknown }): T => {
  if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`);
  return r.data;
};

export const snapOf = (r: CrisisRoomResponse | CrisisViewResponse | CrisisInviteResponse) => {
  if (r.status !== 'OK') throw new Error(`expected OK, got ${JSON.stringify(r)}`);
  return r.room;
};

/** One authenticated context, with the small client state a browser tab would keep. */
export class Actor {
  /** The newest snapshot this actor has seen, per room: what its screen shows. */
  readonly screen = new Map<string, CrisisRoomSnapshot>();

  constructor(
    readonly world: World,
    readonly name: string,
    readonly accountId: string,
    readonly install: string,
  ) {}

  private get context() {
    return { accountId: this.accountId, installContext: this.install };
  }

  private async record<T>(
    call: string,
    work: Promise<{ ok: true; data: T } | { ok: false; error: unknown }>,
  ) {
    const response = await work;
    this.world.transcript.push({ who: this.name, call, response });
    return dataOf(response);
  }

  private remember<T extends CrisisRoomResponse | CrisisViewResponse | CrisisInviteResponse>(
    response: T,
  ): T {
    if (response.status === 'OK') {
      const known = this.screen.get(response.room.view.roomId);
      // Like the hook: a slower, older answer never rolls the screen back.
      if (!known || response.room.view.version >= known.view.version) {
        this.screen.set(response.room.view.roomId, response.room);
      }
    }
    return response;
  }

  async open() {
    const r = await this.record(
      'open',
      this.world.resolvers.crisisOpenRoom({ payload: { source: DEMO }, context: this.context }),
    );
    return this.remember(r);
  }

  async view(roomId: string, knownVersion?: number) {
    const r = await this.record(
      'view',
      this.world.resolvers.crisisView({
        payload: { roomId, ...(knownVersion ? { knownVersion } : {}) },
        context: this.context,
      }),
    );
    return this.remember(r);
  }

  /** What this actor's screen last showed (throws if it never loaded the room). */
  seen(roomId: string): CrisisRoomSnapshot {
    const s = this.screen.get(roomId);
    if (!s) throw new Error(`${this.name} has not seen ${roomId}`);
    return s;
  }

  /** A write at the version this actor's screen shows (or an explicit one). */
  async send(roomId: string, command: CrisisClientCommand, expectedVersion?: number) {
    const version = expectedVersion ?? this.screen.get(roomId)?.view.version ?? 1;
    const r = await this.record(
      `command:${command.type}`,
      this.world.resolvers.crisisCommand({
        payload: { roomId, expectedVersion: version, command },
        context: this.context,
      }),
    );
    return this.remember(r);
  }

  /** Like the UI: on a stale version, re-read once and send again. */
  async sendWithRetry(roomId: string, command: CrisisClientCommand, tries = 3) {
    let last: CrisisRoomResponse | undefined;
    for (let i = 0; i < tries; i++) {
      last = await this.send(roomId, command);
      if (last.status !== 'REJECTED' || last.reason !== 'STALE_VERSION') return last;
      await this.view(roomId);
    }
    return last!;
  }

  async invite(roomId: string, role: CrisisRole, expectedVersion?: number) {
    const version = expectedVersion ?? this.screen.get(roomId)?.view.version ?? 1;
    const r = await this.record(
      'invite',
      this.world.resolvers.crisisInviteToken({
        payload: { roomId, expectedVersion: version, role },
        context: this.context,
      }),
    );
    return this.remember(r);
  }

  async join(roomId: string, token: string) {
    const r = await this.record(
      'join',
      this.world.resolvers.crisisCommand({
        payload: { roomId, expectedVersion: 0, command: { type: 'join', token } },
        context: this.context,
      }),
    );
    return this.remember(r);
  }

  async saveDebrief(roomId: string): Promise<SaveRehearsalResponse> {
    return this.record(
      'save',
      this.world.resolvers.crisisSaveDebrief({ payload: { roomId }, context: this.context }),
    );
  }

  /** Invite + join in one step. The owner is `this`; `guest` joins. */
  async seat(roomId: string, guest: Actor, role: CrisisRole) {
    // The previous guest's join moved the room on: read it before issuing the next invite.
    await this.view(roomId);
    const inv = await this.invite(roomId, role);
    if (inv.status !== 'OK') throw new Error(`invite refused: ${JSON.stringify(inv)}`);
    const joined = await guest.join(roomId, inv.invite.token);
    if (joined.status !== 'OK') throw new Error(`join refused: ${JSON.stringify(joined)}`);
    return joined.room;
  }
}

export const ROLES_FOR_FIVE: CrisisRole[] = [
  'engineering-responder',
  'security-responder',
  'communications-lead',
  'observer',
];

/** An owner plus one guest per non-commander role, all seated in one room. */
export async function seatedRoom(world: World) {
  const owner = world.actor('owner');
  const eng = world.actor('eng');
  const sec = world.actor('sec');
  const comms = world.actor('comms');
  const obs = world.actor('obs');
  const created = snapOf(await owner.open());
  const roomId = created.view.roomId;
  const guests: [Actor, CrisisRole][] = [
    [eng, 'engineering-responder'],
    [sec, 'security-responder'],
    [comms, 'communications-lead'],
    [obs, 'observer'],
  ];
  for (const [actor, role] of guests) await owner.seat(roomId, actor, role);
  for (const actor of [owner, ...guests.map(([a]) => a)]) await actor.view(roomId);
  return { owner, eng, sec, comms, obs, everyone: [owner, eng, sec, comms, obs], roomId };
}

/** Collects every string in a JSON-like value, for leak scans. */
export function allText(value: unknown): string {
  return JSON.stringify(value);
}
