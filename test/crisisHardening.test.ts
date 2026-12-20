import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { InMemoryStorage, type StorageAdapter, type WriteResult } from '../shared/agents/storage';
import {
  createRoom,
  CRISIS_ROLES,
  executeCommand,
  MAX_EVENTS,
  MAX_OPEN_INVITES,
  MAX_PARTICIPANTS,
  rebuildRoom,
  type CrisisClientCommand,
  type CrisisCommand,
  type CrisisEvent,
  type CrisisRole,
  type CrisisRoomResponse,
  type CrisisRoomSnapshot,
  type CrisisViewResponse,
} from '../shared/crisis';
import { authBackupRetiredScenario } from '../shared/simulation/scenarios/authBackupRetired';
import { authBackupRetiredRemediation } from '../shared/simulation/scenarios/authBackupRetiredRemediation';
import { createCrisisResolvers, roomKey, ROOM_HOURS } from '../src/crisis/resolvers';

/**
 * Lane 3 hardening: failure injection and adversarial cases for the Crisis
 * Room engine and resolvers, over fake storage adapters. Automated tests only;
 * none of this shows that two real Atlassian accounts can collaborate.
 */
const INSTALL = 'ari:cloud:ecosystem::installation/test-1';
const OTHER_INSTALL = 'ari:cloud:ecosystem::installation/test-2';
const OWNER = 'acc-owner';
const ctx = (accountId: string, installContext = INSTALL) => ({ accountId, installContext });
const DEMO = { kind: 'demo', scenarioId: authBackupRetiredScenario.id } as const;
const T0 = Date.parse('2026-11-11T10:00:00.000Z');

/** Storage wrapper that can inject conflicts, failures and interleavings. */
class FakeStorage implements StorageAdapter {
  readonly inner = new InMemoryStorage();
  getCalls = 0;
  setCalls = 0;
  /** Called before each get/set; may throw or return 'conflict'. */
  onGet: () => void | Promise<void> = () => undefined;
  onSet: (
    n: number,
    key: string,
  ) => 'conflict' | 'throw' | 'throw-after' | 'ok' | Promise<unknown> = () => 'ok';
  async get<T>(key: string) {
    this.getCalls++;
    await this.onGet();
    return this.inner.get<T>(key);
  }
  async set<T>(key: string, value: T, expected: number | null): Promise<WriteResult> {
    const n = ++this.setCalls;
    const verdict = await this.onSet(n, key);
    if (verdict === 'conflict') return { ok: false, reason: 'CONFLICT' };
    if (verdict === 'throw') throw new Error('storage down');
    const result = await this.inner.set(key, value, expected);
    if (verdict === 'throw-after') throw new Error('timeout after commit');
    return result;
  }
  delete(key: string) {
    return this.inner.delete(key);
  }
}

function setup(
  opts: {
    random?: (n: number) => string;
    history?: StorageAdapter | null;
    /** Extra bytes stored beside the log (the record also holds the remediation). */
    padding?: number;
  } = {},
) {
  const storage = new FakeStorage();
  let clock = T0;
  let n = 0;
  const env = {
    storage,
    advance: (ms: number) => (clock += ms),
    resolvers: createCrisisResolvers({
      crisisStorage: () => storage,
      historyStorage: () => opts.history ?? null,
      trustedScenario: async () => ({
        ok: true,
        trusted: {
          scenario: authBackupRetiredScenario,
          remediation: opts.padding
            ? ({ ...authBackupRetiredRemediation, pad: 'x'.repeat(opts.padding) } as never)
            : authBackupRetiredRemediation,
          provenance: null,
        },
      }),
      now: () => new Date((clock += 1000)),
      random:
        opts.random ??
        ((bytes) => `r${String(++n).padStart(4, '0')}`.padEnd(Math.ceil((bytes * 4) / 3), 'x')),
    }),
  };
  return env;
}

type Env = ReturnType<typeof setup>;

function ok<T>(r: { ok: true; data: T } | { ok: false; error: unknown }): T {
  if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`);
  return r.data;
}
function snap(r: CrisisRoomResponse | CrisisViewResponse): CrisisRoomSnapshot {
  if (r.status !== 'OK') throw new Error(`expected OK, got ${JSON.stringify(r)}`);
  return r.room;
}

class Driver {
  roomId = '';
  version = 0;
  constructor(readonly env: Env) {}
  static async open(env: Env) {
    const d = new Driver(env);
    const first = snap(
      ok(await env.resolvers.crisisOpenRoom({ payload: { source: DEMO }, context: ctx(OWNER) })),
    );
    d.roomId = first.view.roomId;
    d.version = first.view.version;
    return d;
  }
  run(who: string, command: CrisisClientCommand, expected = this.version, install = INSTALL) {
    return this.env.resolvers
      .crisisCommand({
        payload: { roomId: this.roomId, expectedVersion: expected, command },
        context: ctx(who, install),
      })
      .then(ok);
  }
  view(who: string, install = INSTALL, knownVersion?: number) {
    return this.env.resolvers
      .crisisView({
        payload: { roomId: this.roomId, ...(knownVersion ? { knownVersion } : {}) },
        context: ctx(who, install),
      })
      .then(ok);
  }
  async invite(role: CrisisRole, who = OWNER) {
    const res = ok(
      await this.env.resolvers.crisisInviteToken({
        payload: { roomId: this.roomId, expectedVersion: this.version, role },
        context: ctx(who),
      }),
    );
    if (res.status !== 'OK') throw new Error(JSON.stringify(res));
    this.version = res.room.view.version;
    return res.invite.token;
  }
  async seat(who: string, role: CrisisRole) {
    const token = await this.invite(role);
    const joined = snap(await this.run(who, { type: 'join', token }));
    this.version = joined.view.version;
    return token;
  }
  async sync() {
    this.version = snap(await this.view(OWNER)).view.version;
    return this.version;
  }
}

async function seated(env = setup()) {
  const d = await Driver.open(env);
  const people = { eng: 'acc-eng', sec: 'acc-sec', comms: 'acc-comms', obs: 'acc-obs' };
  await d.seat(people.eng, 'engineering-responder');
  await d.seat(people.sec, 'security-responder');
  await d.seat(people.comms, 'communications-lead');
  await d.seat(people.obs, 'observer');
  return { d, people };
}

describe('crisis hardening: outsiders learn nothing', () => {
  it('a non-participant gets the unknown-room answer for every command, whatever version it sends', async () => {
    const d = await Driver.open(setup());
    const unknown = ok(
      await d.env.resolvers.crisisCommand({
        payload: { roomId: 'does-not-exist-0000', expectedVersion: 1, command: { type: 'start' } },
        context: ctx('stranger'),
      }),
    );
    const commands: CrisisClientCommand[] = [
      { type: 'start' },
      { type: 'close' },
      { type: 'leave' },
      { type: 'revoke-invite', inviteId: 'abc' },
      { type: 'communicate', kind: 'status-update', text: 'hi' },
      { type: 'propose', decisionId: 'x', rationale: '' },
      { type: 'commit-decision', decisionId: 'x' },
    ];
    for (const command of commands) {
      for (const expected of [1, 7, 399]) {
        const answer = await d.run('stranger', command, expected);
        expect(answer, `${command.type}@${expected}`).toEqual(unknown);
      }
    }
    const invite = ok(
      await d.env.resolvers.crisisInviteToken({
        payload: { roomId: d.roomId, expectedVersion: 7, role: 'observer' },
        context: ctx('stranger'),
      }),
    );
    expect(invite).toEqual(unknown);
    // The refused calls changed nothing.
    expect(snap(await d.view(OWNER)).view.version).toBe(d.version);
  });

  it('a failed join reveals neither the room version nor why the token failed', async () => {
    const d = await Driver.open(setup());
    const unknownRoom = ok(
      await d.env.resolvers.crisisCommand({
        payload: {
          roomId: 'does-not-exist-0000',
          expectedVersion: 1,
          command: { type: 'join', token: 'a'.repeat(43) },
        },
        context: ctx('stranger'),
      }),
    );
    const wrongToken = await d.run('stranger', { type: 'join', token: 'a'.repeat(43) });
    expect(wrongToken).toMatchObject({ status: 'REJECTED', reason: 'INVITE_INVALID' });
    expect((wrongToken as { version: number | null }).version).toBeNull();
    // An unknown room reads exactly like a bad token (no existence oracle for join).
    expect(unknownRoom).toEqual(wrongToken);
  });

  it('save-debrief answers a non-participant exactly like an unknown room', async () => {
    const d = await Driver.open(setup());
    const save = (roomId: string, who: string) =>
      d.env.resolvers
        .crisisSaveDebrief({ payload: { roomId }, context: ctx(who) })
        .then((r) => ok(r));
    expect(await save(d.roomId, 'stranger')).toEqual(await save('does-not-exist-0000', 'stranger'));
  });

  it('an invite for installation A is useless in installation B, and B cannot see the room', async () => {
    const d = await Driver.open(setup());
    const token = await d.invite('observer');
    expect(await d.run('visitor', { type: 'join', token }, 1, OTHER_INSTALL)).toMatchObject({
      status: 'REJECTED',
      reason: 'INVITE_INVALID',
    });
    expect(await d.view(OWNER, OTHER_INSTALL)).toMatchObject({ reason: 'NOT_PARTICIPANT' });
    // The token is still unused in the right installation.
    expect(snap(await d.run('visitor', { type: 'join', token })).view.role).toBe('observer');
  });
});

describe('crisis hardening: invites', () => {
  it('real tokens are 256-bit, unique, URL-safe and never stored in clear', async () => {
    const d = await Driver.open(
      setup({ random: (bytes) => randomBytes(bytes).toString('base64url') }),
    );
    const tokens: string[] = [];
    for (let i = 0; i < 12; i++) {
      tokens.push(await d.invite('observer'));
      // Keep the open-invite count under the cap.
      const room = snap(await d.view(OWNER));
      const open = room.invites.filter((x) => x.state === 'open');
      if (open.length >= MAX_OPEN_INVITES - 1) break;
    }
    expect(new Set(tokens).size).toBe(tokens.length);
    for (const t of tokens) {
      expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(t, 'base64url')).toHaveLength(32);
    }
    const raw = JSON.stringify(await d.env.storage.inner.get(roomKey(INSTALL, d.roomId)));
    for (const t of tokens) expect(raw).not.toContain(t);
    // Even the owner's own listing never carries a token.
    expect(JSON.stringify(snap(await d.view(OWNER)))).not.toContain(tokens[0]);
  });

  it('every kind of failed token gets the same answer (reuse, revoked, expired, wrong, malformed)', async () => {
    const d = await Driver.open(setup());
    const used = await d.seat('acc-a', 'observer');
    const revokedToken = await d.invite('observer');
    const inviteId = snap(await d.view(OWNER)).invites.find((i) => i.state === 'open')!.inviteId;
    snap(await d.run(OWNER, { type: 'revoke-invite', inviteId }));
    await d.sync();
    const expiring = await d.invite('observer');
    // Expire it by moving the clock past the invite lifetime but inside the room's life.
    d.env.advance(5 * 3_600_000);
    const answers = [
      await d.run('acc-b', { type: 'join', token: used }),
      await d.run('acc-b', { type: 'join', token: revokedToken }),
      await d.run('acc-b', { type: 'join', token: expiring }),
      await d.run('acc-b', { type: 'join', token: 'z'.repeat(43) }),
    ];
    for (const a of answers) expect(a).toEqual(answers[0]);
    expect(answers[0]).toMatchObject({ status: 'REJECTED', reason: 'INVITE_INVALID' });
    // Malformed tokens are refused before storage is touched.
    const gets = d.env.storage.getCalls;
    const bad = await d.run('acc-b', { type: 'join', token: 'short' });
    expect(bad).toMatchObject({ status: 'REJECTED', reason: 'INVALID_INPUT' });
    expect(d.env.storage.getCalls).toBe(gets);
  });

  it('brute force: 200 guesses all fail identically and add nothing to the log', async () => {
    const d = await Driver.open(setup());
    const before = d.version;
    for (let i = 0; i < 200; i++) {
      const guess = randomBytes(32).toString('base64url');
      const answer = await d.run('attacker', { type: 'join', token: guess });
      expect(answer).toMatchObject({ status: 'REJECTED', reason: 'INVITE_INVALID' });
    }
    expect(snap(await d.view(OWNER)).view.version).toBe(before);
    expect(d.env.storage.setCalls).toBe(2); // only the room index and the room creation, before any guess
  });

  it('only the owner can list invites or create them', async () => {
    const { d, people } = await seated();
    for (const who of Object.values(people)) {
      expect(snap(await d.view(who)).invites).toEqual([]);
      const res = ok(
        await d.env.resolvers.crisisInviteToken({
          payload: { roomId: d.roomId, expectedVersion: d.version, role: 'observer' },
          context: ctx(who),
        }),
      );
      expect(res).toMatchObject({ status: 'REJECTED', reason: 'FORBIDDEN' });
    }
    expect(snap(await d.view(OWNER)).invites.length).toBeGreaterThan(0);
  });

  it('an invite never outlives its room', async () => {
    const d = await Driver.open(setup());
    // Move to 7h into an 8h room, then ask for the 4h invite.
    d.env.advance(7 * 3_600_000);
    const res = ok(
      await d.env.resolvers.crisisInviteToken({
        payload: { roomId: d.roomId, expectedVersion: d.version, role: 'observer' },
        context: ctx(OWNER),
      }),
    );
    if (res.status !== 'OK') throw new Error(JSON.stringify(res));
    expect(Date.parse(res.invite.expiresAt)).toBeLessThanOrEqual(Date.parse(res.room.expiresAt));
    expect(
      res.room.invites.every((i) => Date.parse(i.expiresAt) <= Date.parse(res.room.expiresAt)),
    ).toBe(true);
  });

  it('replaying your own join (lost response, back button) lands you in the room; others stay out', async () => {
    const d = await Driver.open(setup());
    const token = await d.invite('engineering-responder');
    const first = snap(await d.run('acc-a', { type: 'join', token }));
    const again = await d.run('acc-a', { type: 'join', token });
    expect(snap(again).view.role).toBe('engineering-responder');
    expect(snap(again).view.version).toBe(first.view.version);
    // Replay is not a second event.
    expect(snap(await d.view(OWNER)).view.version).toBe(first.view.version);
    // Someone else holding the used token is still refused.
    expect(await d.run('acc-b', { type: 'join', token })).toMatchObject({
      reason: 'INVITE_INVALID',
    });
  });
});

describe('crisis hardening: joining races and limits', () => {
  it('two accounts joining with one invite at once: exactly one gets in', async () => {
    const d = await Driver.open(setup());
    const token = await d.invite('observer');
    // Interleave: both read before either writes.
    let gate: () => void = () => undefined;
    const released = new Promise<void>((r) => (gate = r));
    let waiting = 0;
    d.env.storage.onGet = async () => {
      if (++waiting <= 2) {
        if (waiting === 2) gate();
        await released;
      }
    };
    const [a, b] = await Promise.all([
      d.run('acc-a', { type: 'join', token }),
      d.run('acc-b', { type: 'join', token }),
    ]);
    d.env.storage.onGet = () => undefined;
    const statuses = [a, b].map((x) => x.status);
    expect(statuses.filter((s) => s === 'OK')).toHaveLength(1);
    const loser = [a, b].find((x) => x.status === 'REJECTED')!;
    expect(loser).toMatchObject({ reason: 'INVITE_INVALID' });
    const room = snap(await d.view(OWNER));
    expect(room.view.participants.filter((p) => p.role === 'observer')).toHaveLength(1);
  });

  it('a join that loses the write race to an unrelated event retries and succeeds', async () => {
    const d = await Driver.open(setup());
    const token = await d.invite('observer');
    d.env.storage.onSet = (n) => (n === d.env.storage.setCalls && n === 4 ? 'conflict' : 'ok');
    const res = await d.run('acc-a', { type: 'join', token });
    expect(snap(res).view.role).toBe('observer');
  });

  it('retries are bounded: a join that keeps losing gives up with STALE_VERSION, never loops', async () => {
    const d = await Driver.open(setup());
    const token = await d.invite('observer');
    const before = d.env.storage.setCalls;
    d.env.storage.onSet = () => 'conflict';
    const res = await d.run('acc-a', { type: 'join', token });
    expect(res).toMatchObject({ status: 'REJECTED', reason: 'STALE_VERSION' });
    expect(d.env.storage.setCalls - before).toBe(3);
    d.env.storage.onSet = () => 'ok';
    // Nothing was written; the invite still works.
    expect(snap(await d.run('acc-a', { type: 'join', token })).view.role).toBe('observer');
  });

  it(`the room holds ${MAX_PARTICIPANTS} people; the next join is ROOM_FULL and its invite stays usable`, async () => {
    const d = await Driver.open(setup());
    for (let i = 1; i < MAX_PARTICIPANTS; i++) await d.seat(`acc-${i}`, 'observer');
    const late = await d.invite('observer');
    expect(await d.run('acc-late', { type: 'join', token: late })).toMatchObject({
      status: 'REJECTED',
      reason: 'ROOM_FULL',
    });
    // Someone leaves; the same invite now works.
    expect(await d.run('acc-1', { type: 'leave' }, await d.sync())).toMatchObject({
      status: 'REJECTED',
      reason: 'NOT_PARTICIPANT',
      message: 'You have left this room.',
    });
    await d.sync();
    expect(snap(await d.run('acc-late', { type: 'join', token: late })).view.role).toBe('observer');
  });

  it(`the ${MAX_OPEN_INVITES + 1}th open invite is refused; revoking one frees a slot`, async () => {
    const d = await Driver.open(setup());
    for (let i = 0; i < MAX_OPEN_INVITES; i++) await d.invite('observer');
    const res = ok(
      await d.env.resolvers.crisisInviteToken({
        payload: { roomId: d.roomId, expectedVersion: d.version, role: 'observer' },
        context: ctx(OWNER),
      }),
    );
    expect(res).toMatchObject({ status: 'REJECTED', reason: 'ROOM_FULL' });
    const open = snap(await d.view(OWNER)).invites[0]!;
    snap(await d.run(OWNER, { type: 'revoke-invite', inviteId: open.inviteId }));
    await d.sync();
    await d.invite('observer');
  });

  it('a participant who left can rejoin only with a fresh invite and sees the whole history', async () => {
    const { d, people } = await seated();
    const v = await d.sync();
    expect(await d.run(people.obs, { type: 'leave' }, v)).toMatchObject({
      message: 'You have left this room.',
    });
    expect(await d.view(people.obs)).toMatchObject({
      status: 'REJECTED',
      reason: 'NOT_PARTICIPANT',
    });
    await d.sync();
    const fresh = await d.invite('observer');
    const back = snap(await d.run(people.obs, { type: 'join', token: fresh }));
    expect(back.timeline.filter((e) => e.type === 'participant-joined').length).toBeGreaterThan(4);
  });
});

describe('crisis hardening: permissions and visibility per role', () => {
  async function started() {
    const t = await seated();
    const v = await t.d.sync();
    snap(await t.d.run(OWNER, { type: 'start' }, v));
    await t.d.sync();
    return t;
  }

  const WHO: Record<CrisisRole, string> = {
    'incident-commander': OWNER,
    'engineering-responder': 'acc-eng',
    'security-responder': 'acc-sec',
    'communications-lead': 'acc-comms',
    observer: 'acc-obs',
  };

  it('five roles: what each may do and see (options, can, invites, evidence)', async () => {
    const { d } = await started();
    const matrix: Record<
      CrisisRole,
      { propose: boolean; commit: boolean; kinds: string[]; options: boolean }
    > = {
      'incident-commander': {
        propose: false,
        commit: true,
        kinds: ['status-update', 'stakeholder-notice'],
        options: true,
      },
      'engineering-responder': {
        propose: true,
        commit: false,
        kinds: ['status-update'],
        options: true,
      },
      'security-responder': {
        propose: true,
        commit: false,
        kinds: ['status-update'],
        options: true,
      },
      'communications-lead': {
        propose: true,
        commit: false,
        kinds: ['status-update', 'stakeholder-notice'],
        options: true,
      },
      observer: { propose: false, commit: false, kinds: [], options: false },
    };
    for (const role of CRISIS_ROLES) {
      const room = snap(await d.view(WHO[role]));
      const want = matrix[role];
      expect(room.view.role).toBe(role);
      expect(room.view.can.propose, role).toBe(want.propose);
      expect(room.view.can.commit, role).toBe(want.commit);
      expect(room.view.can.communicate, role).toEqual(want.kinds);
      expect(room.view.options.length > 0, role).toBe(want.options);
      expect(room.view.can.manage, role).toBe(role === 'incident-commander');
      expect(room.isOwner, role).toBe(role === 'incident-commander');
      expect(room.invites.length > 0, role).toBe(role === 'incident-commander');
    }
  });

  it('role gate on each command: wrong roles are FORBIDDEN, observers can do nothing, no event is added', async () => {
    const { d } = await started();
    const v = await d.sync();
    const stepOption = snap(await d.view('acc-eng')).view.options[0]!.id;
    const forbidden: [string, CrisisClientCommand][] = [
      ['acc-eng', { type: 'commit-decision', decisionId: stepOption }],
      ['acc-sec', { type: 'commit-decision', decisionId: stepOption }],
      ['acc-comms', { type: 'commit-decision', decisionId: stepOption }],
      ['acc-obs', { type: 'commit-decision', decisionId: stepOption }],
      ['acc-obs', { type: 'propose', decisionId: stepOption, rationale: '' }],
      [OWNER, { type: 'propose', decisionId: stepOption, rationale: '' }],
      ['acc-obs', { type: 'communicate', kind: 'status-update', text: 'x' }],
      ['acc-eng', { type: 'communicate', kind: 'stakeholder-notice', text: 'x' }],
      ['acc-sec', { type: 'communicate', kind: 'stakeholder-notice', text: 'x' }],
      ['acc-obs', { type: 'communicate', kind: 'stakeholder-notice', text: 'x' }],
      ['acc-eng', { type: 'close' }],
      ['acc-comms', { type: 'start' }],
      ['acc-eng', { type: 'revoke-invite', inviteId: 'whatever' }],
    ];
    for (const [who, command] of forbidden) {
      const answer = await d.run(who, command, v);
      expect(answer, `${who} ${command.type}`).toMatchObject({
        status: 'REJECTED',
        reason: expect.stringMatching(/FORBIDDEN|INVALID_STATE/),
      });
    }
    expect(await d.sync()).toBe(v);
    const meView = snap(await d.view('acc-eng')).view.viewer;
    // Owner-only management through opaque ids is also closed to non-owners.
    for (const who of ['acc-eng', 'acc-obs']) {
      expect(
        await d.run(who, { type: 'assign-role', participantId: meView, role: 'observer' }, v),
      ).toMatchObject({ reason: 'FORBIDDEN' });
      expect(
        await d.run(who, { type: 'hand-off-command', toParticipantId: meView }, v),
      ).toMatchObject({ reason: expect.stringMatching(/FORBIDDEN|INVALID_STATE/) });
    }
    expect(await d.sync()).toBe(v);
  });

  it('after a hand-off the old commander loses commit and the new one gains it and all evidence', async () => {
    const { d } = await started();
    const eng = snap(await d.view('acc-eng')).view.viewer;
    const v = await d.sync();
    snap(await d.run(OWNER, { type: 'hand-off-command', toParticipantId: eng }, v));
    const oldCommander = snap(await d.view(OWNER));
    const newCommander = snap(await d.view('acc-eng'));
    expect(oldCommander.view.can.commit).toBe(false);
    expect(oldCommander.view.role).toBe('engineering-responder');
    expect(oldCommander.isOwner).toBe(true);
    expect(oldCommander.view.can.manage).toBe(true);
    expect(newCommander.view.can.commit).toBe(true);
    const kinds = new Set(newCommander.view.evidence.map((e) => e.kind));
    expect(kinds.size).toBeGreaterThanOrEqual(
      new Set(oldCommander.view.evidence.map((e) => e.kind)).size,
    );
    expect(
      await d.run(
        OWNER,
        { type: 'commit-decision', decisionId: newCommander.view.options[0]!.id },
        await d.sync(),
      ),
    ).toMatchObject({ reason: 'FORBIDDEN' });
  });

  it('observers see no decision options and no evidence in any status', async () => {
    const { d } = await started();
    const room = snap(await d.view('acc-obs'));
    expect(room.view.options).toEqual([]);
    expect(room.view.evidence).toEqual([]);
  });
});

describe('crisis hardening: concurrent decisions and lost updates', () => {
  async function running() {
    const t = await seated();
    snap(await t.d.run(OWNER, { type: 'start' }, await t.d.sync()));
    await t.d.sync();
    return t;
  }

  it('two commander approvals at once: one commits, the other is STALE and nothing is applied twice', async () => {
    const { d } = await running();
    const option = snap(await d.view(OWNER)).view.options[0]!.id;
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    let reads = 0;
    d.env.storage.onGet = async () => {
      if (++reads <= 2) {
        if (reads === 2) release();
        await gate;
      }
    };
    const v = d.version;
    const [a, b] = await Promise.all([
      d.run(OWNER, { type: 'commit-decision', decisionId: option }, v),
      d.run(OWNER, { type: 'commit-decision', decisionId: option }, v),
    ]);
    d.env.storage.onGet = () => undefined;
    expect([a.status, b.status].sort()).toEqual(['OK', 'REJECTED']);
    expect([a, b].find((x) => x.status === 'REJECTED')).toMatchObject({ reason: 'STALE_VERSION' });
    const room = snap(await d.view(OWNER));
    expect(room.view.decisions).toHaveLength(1);
    expect(room.view.version).toBe(v + 1);
  });

  it('a proposal that lands first makes a stale approval fail; reloading then adopts it (no lost update)', async () => {
    const { d } = await running();
    const v = await d.sync();
    const option = snap(await d.view('acc-eng')).view.options[0]!.id;
    snap(await d.run('acc-eng', { type: 'propose', decisionId: option, rationale: 'go' }, v));
    const stale = await d.run(OWNER, { type: 'commit-decision', decisionId: option }, v);
    expect(stale).toMatchObject({ reason: 'STALE_VERSION', version: v + 1 });
    const fresh = snap(await d.view(OWNER));
    expect(fresh.view.openProposals).toHaveLength(1);
    const adopted = snap(
      await d.run(
        OWNER,
        {
          type: 'commit-decision',
          decisionId: option,
          proposalId: fresh.view.openProposals[0]!.proposalId,
        },
        fresh.view.version,
      ),
    );
    expect(adopted.view.decisions).toHaveLength(1);
    expect(adopted.view.openProposals).toHaveLength(0);
  });

  it('three writers at the same version: exactly one write lands', async () => {
    const { d } = await running();
    const v = await d.sync();
    const option = snap(await d.view('acc-eng')).view.options[0]!.id;
    const results = await Promise.all([
      d.run('acc-eng', { type: 'propose', decisionId: option, rationale: '1' }, v),
      d.run('acc-sec', { type: 'propose', decisionId: option, rationale: '2' }, v),
      d.run('acc-comms', { type: 'communicate', kind: 'status-update', text: '3' }, v),
    ]);
    expect(results.filter((r) => r.status === 'OK')).toHaveLength(1);
    expect(snap(await d.view(OWNER)).view.version).toBe(v + 1);
  });

  it('the same command resent at the same version is applied once (duplicate delivery)', async () => {
    const { d } = await running();
    const v = await d.sync();
    const command: CrisisClientCommand = {
      type: 'communicate',
      kind: 'status-update',
      text: 'duplicate',
    };
    const first = await d.run('acc-eng', command, v);
    const second = await d.run('acc-eng', command, v);
    expect(first.status).toBe('OK');
    expect(second).toMatchObject({ reason: 'STALE_VERSION' });
    const room = snap(await d.view(OWNER));
    expect(room.view.communications.filter((c) => c.text === 'duplicate')).toHaveLength(1);
  });

  it('a write whose response was lost (throw after commit) is visible on reload and not applied again', async () => {
    const { d } = await running();
    const v = await d.sync();
    d.env.storage.onSet = () => 'throw-after';
    const lost = await d.run(
      'acc-eng',
      { type: 'communicate', kind: 'status-update', text: 'once' },
      v,
    );
    d.env.storage.onSet = () => 'ok';
    expect(lost).toMatchObject({ status: 'UNAVAILABLE' });
    const retry = await d.run(
      'acc-eng',
      { type: 'communicate', kind: 'status-update', text: 'once' },
      v,
    );
    expect(retry).toMatchObject({ reason: 'STALE_VERSION' });
    const room = snap(await d.view('acc-eng'));
    expect(room.view.communications.filter((c) => c.text === 'once')).toHaveLength(1);
  });
});

describe('crisis hardening: storage failures', () => {
  it('every resolver answers UNAVAILABLE (not a throw) when storage cannot be read', async () => {
    const d = await Driver.open(setup());
    d.env.storage.onGet = () => {
      throw new Error('down');
    };
    const view = await d.view(OWNER);
    const command = await d.run(OWNER, { type: 'start' });
    const invite = ok(
      await d.env.resolvers.crisisInviteToken({
        payload: { roomId: d.roomId, expectedVersion: d.version, role: 'observer' },
        context: ctx(OWNER),
      }),
    );
    const save = ok(
      await d.env.resolvers.crisisSaveDebrief({
        payload: { roomId: d.roomId },
        context: ctx(OWNER),
      }),
    );
    for (const r of [view, command, invite, save])
      expect(r).toMatchObject({ status: 'UNAVAILABLE' });
    expect(JSON.stringify([view, command, invite, save])).not.toContain('down');
  });

  it('a failed write changes nothing and a later retry at the same version succeeds', async () => {
    const d = await Driver.open(setup());
    d.env.storage.onSet = () => 'throw';
    expect(await d.run(OWNER, { type: 'start' })).toMatchObject({ status: 'UNAVAILABLE' });
    d.env.storage.onSet = () => 'ok';
    expect(snap(await d.view(OWNER)).view.status).toBe('lobby');
    expect(snap(await d.run(OWNER, { type: 'start' })).view.status).toBe('running');
  });

  it('room creation that fails or conflicts reports it and leaves no half-room', async () => {
    const env = setup();
    env.storage.onSet = () => 'throw';
    const failed = ok(
      await env.resolvers.crisisOpenRoom({ payload: { source: DEMO }, context: ctx(OWNER) }),
    );
    expect(failed).toMatchObject({ status: 'UNAVAILABLE' });
    expect(env.storage.inner.keys()).toEqual([]);
  });

  it('corrupt stored records are ROOM_INVALID or unavailable, never a thrown error or a served room', async () => {
    const d = await Driver.open(setup());
    const key = roomKey(INSTALL, d.roomId);
    const good = (await d.env.storage.inner.get<{ events: unknown[] }>(key))!;
    const bad: unknown[] = [
      null,
      'text',
      42,
      {},
      { schema: 1 },
      { schema: 1, events: 'nope' },
      { ...good.value, events: [null] },
      { ...good.value, events: [good.value.events[0], null] },
      { ...good.value, events: [good.value.events[0], 5] },
      { ...good.value, events: [good.value.events[0], { seq: 2, type: 'nope', actor: OWNER }] },
      { ...good.value, events: [] },
    ];
    for (const value of bad) {
      let v = (await d.env.storage.inner.get(key))!.version;
      await d.env.storage.inner.set(key, value, v);
      for (const r of [
        await d.view(OWNER),
        await d.run(OWNER, { type: 'start' }),
        ok(
          await d.env.resolvers.crisisSaveDebrief({
            payload: { roomId: d.roomId },
            context: ctx(OWNER),
          }),
        ),
      ]) {
        expect(r.status, JSON.stringify(value)).not.toBe('OK');
      }
      v = (await d.env.storage.inner.get(key))!.version;
      await d.env.storage.inner.set(key, good.value, v);
    }
    expect(snap(await d.view(OWNER)).view.status).toBe('lobby');
  });
});

describe('crisis hardening: expiry and closing', () => {
  it('after expiry reads still work, every write but close is ROOM_EXPIRED, invites read as expired', async () => {
    const { d, people } = await seated();
    const open = await d.invite('observer');
    d.env.advance((ROOM_HOURS + 1) * 3_600_000);
    const room = snap(await d.view(people.eng));
    expect(room.view.status).toBe('lobby');
    const v = room.view.version;
    for (const [who, command] of [
      [OWNER, { type: 'start' }],
      [people.eng, { type: 'communicate', kind: 'status-update', text: 'late' }],
      [OWNER, { type: 'revoke-invite', inviteId: 'x' }],
      [people.obs, { type: 'leave' }],
      ['acc-late', { type: 'join', token: open }],
    ] as [string, CrisisClientCommand][]) {
      expect(await d.run(who, command, v), command.type).toMatchObject({
        status: 'REJECTED',
        reason: 'ROOM_EXPIRED',
      });
    }
    expect(
      ok(
        await d.env.resolvers.crisisInviteToken({
          payload: { roomId: d.roomId, expectedVersion: v, role: 'observer' },
          context: ctx(OWNER),
        }),
      ),
    ).toMatchObject({ reason: 'ROOM_EXPIRED' });
    expect(snap(await d.view(OWNER)).invites.every((i) => i.state !== 'open')).toBe(true);
    // The owner can still close it, and only then is it closed.
    expect(snap(await d.run(OWNER, { type: 'close' }, v)).view.status).toBe('closed');
  });

  it('a closed room is readable, refuses every write, and cannot be closed twice', async () => {
    const { d, people } = await seated();
    const v = await d.sync();
    snap(await d.run(OWNER, { type: 'close' }, v));
    const closed = snap(await d.view(people.obs));
    expect(closed.view.status).toBe('closed');
    expect(closed.view.can).toEqual({
      propose: false,
      commit: false,
      communicate: [],
      manage: false,
    });
    for (const [who, command] of [
      [OWNER, { type: 'close' }],
      [OWNER, { type: 'start' }],
      [people.eng, { type: 'communicate', kind: 'status-update', text: 'x' }],
    ] as [string, CrisisClientCommand][]) {
      expect(await d.run(who, command, v + 1)).toMatchObject({ reason: 'ROOM_CLOSED' });
    }
  });

  it('a finished exercise can still be saved after the room closes or expires', async () => {
    const history = new InMemoryStorage();
    const { d } = await seated(setup({ history }));
    snap(await d.run(OWNER, { type: 'start' }, await d.sync()));
    let room = snap(await d.view(OWNER));
    while (room.view.status === 'running') {
      room = snap(
        await d.run(
          OWNER,
          { type: 'commit-decision', decisionId: room.view.options[0]!.id },
          room.view.version,
        ),
      );
    }
    snap(await d.run(OWNER, { type: 'close' }, room.view.version));
    d.env.advance((ROOM_HOURS + 1) * 3_600_000);
    const save = () =>
      d.env.resolvers
        .crisisSaveDebrief({ payload: { roomId: d.roomId }, context: ctx(OWNER) })
        .then(ok);
    const first = await save();
    expect(first.status).toBe('SAVED');
    // Saving twice must not duplicate the run.
    const second = await save();
    expect(['SAVED', 'REJECTED']).toContain(second.status);
    const keys = history.keys();
    expect(keys.filter((k) => k.includes('run')).length).toBeLessThanOrEqual(2);
  });
});

describe('crisis hardening: size limits', () => {
  it('the event cap is graceful: LOG_FULL, the room stays readable, and nothing throws', async () => {
    const d = await Driver.open(setup());
    await d.seat('acc-eng', 'engineering-responder');
    snap(await d.run(OWNER, { type: 'start' }, await d.sync()));
    let version = await d.sync();
    let refused: unknown = null;
    for (let i = 0; i < MAX_EVENTS + 5; i++) {
      const r = await d.run(
        'acc-eng',
        { type: 'communicate', kind: 'status-update', text: `m${i}` },
        version,
      );
      if (r.status === 'OK') version = snap(r).view.version;
      else {
        refused = r;
        break;
      }
    }
    expect(refused).toMatchObject({ status: 'REJECTED', reason: 'LOG_FULL' });
    expect(snap(await d.view('acc-eng')).view.version).toBe(version);
    expect(version).toBeLessThanOrEqual(MAX_EVENTS);
  });

  it('chatter cannot starve the exercise: the commander can still commit and the owner can still close', async () => {
    const d = await Driver.open(setup());
    await d.seat('acc-eng', 'engineering-responder');
    snap(await d.run(OWNER, { type: 'start' }, await d.sync()));
    let version = await d.sync();
    for (;;) {
      const r = await d.run(
        'acc-eng',
        { type: 'communicate', kind: 'status-update', text: 'spam' },
        version,
      );
      if (r.status !== 'OK') {
        expect(r).toMatchObject({ reason: 'LOG_FULL' });
        break;
      }
      version = snap(r).view.version;
    }
    // The exercise has 3 steps; each still has to be decidable, then the room closable.
    let room = snap(await d.view(OWNER));
    while (room.view.status === 'running') {
      const r = await d.run(
        OWNER,
        { type: 'commit-decision', decisionId: room.view.options[0]!.id },
        room.view.version,
      );
      expect(r.status, JSON.stringify(r)).toBe('OK');
      room = snap(r);
    }
    expect(room.view.status).toBe('debrief');
    expect(snap(await d.run(OWNER, { type: 'close' }, room.view.version)).view.status).toBe(
      'closed',
    );
  });

  it('the byte cap is graceful too: long messages end in LOG_FULL, not a storage error', async () => {
    const d = await Driver.open(setup());
    await d.seat('acc-eng', 'engineering-responder');
    snap(await d.run(OWNER, { type: 'start' }, await d.sync()));
    let version = await d.sync();
    const text = 'x'.repeat(1000);
    let last: Awaited<ReturnType<Driver['run']>> | null = null;
    for (let i = 0; i < MAX_EVENTS; i++) {
      last = await d.run('acc-eng', { type: 'communicate', kind: 'status-update', text }, version);
      if (last.status !== 'OK') break;
      version = snap(last).view.version;
    }
    expect(last).toMatchObject({ status: 'REJECTED', reason: 'LOG_FULL' });
    const raw = await d.env.storage.inner.get(roomKey(INSTALL, d.roomId));
    expect(JSON.stringify(raw).length).toBeLessThan(240 * 1024);
    expect(snap(await d.view('acc-eng')).view.communications.length).toBeGreaterThan(100);
  });
});

describe('crisis hardening: engine ordering and clocks', () => {
  const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
  const create = () =>
    createRoom({
      roomId: 'room-clock',
      owner: OWNER,
      scenario: authBackupRetiredScenario,
      at: at(0),
      expiresAt: at(8 * 60),
    });

  function drive(times: number[]) {
    let events: CrisisEvent[] = create();
    const cmds: CrisisCommand[] = [
      {
        type: 'issue-invite',
        inviteId: 'i1',
        token: 't'.repeat(40),
        role: 'observer',
        expiresAt: at(120),
      },
      { type: 'join', token: 't'.repeat(40) },
      { type: 'start' },
      { type: 'communicate', kind: 'status-update', text: 'hi' },
    ];
    cmds.forEach((command, i) => {
      const r = executeCommand(events, command, {
        actor: command.type === 'join' ? 'acc-o' : OWNER,
        at: at(times[i]!),
        expectedVersion: events.length,
      });
      if (!r.ok) throw new Error(r.reason);
      events = r.events;
    });
    return events;
  }

  it('is deterministic: the same commands and injected clock give byte-identical logs', () => {
    expect(JSON.stringify(drive([1, 2, 3, 4]))).toBe(JSON.stringify(drive([1, 2, 3, 4])));
  });

  it('seq is the log position and rebuild rejects gaps, duplicates and reordering', () => {
    const events = drive([1, 2, 3, 4]);
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
    const dup = [...events.slice(0, 3), events[2]!, ...events.slice(3)];
    expect(() => rebuildRoom(dup)).toThrow();
    const swapped = [events[0]!, events[2]!, events[1]!, ...events.slice(3)];
    expect(() => rebuildRoom(swapped)).toThrow();
    expect(() => rebuildRoom(events.filter((e) => e.seq !== 3))).toThrow();
  });

  it('a clock that steps backwards between invocations never makes the log run backwards', () => {
    const events = drive([10, 5, 20, 1]);
    const stamps = events.map((e) => Date.parse(e.at));
    expect(stamps).toEqual([...stamps].sort((a, b) => a - b));
    // And the whole thing still replays.
    expect(rebuildRoom(events).version).toBe(5);
  });
});

describe('crisis hardening: opaque ids under every path', () => {
  it('no account id appears in any payload for any role, including a 12-person closed room', async () => {
    const d = await Driver.open(setup());
    const ids = [OWNER];
    for (let i = 1; i < MAX_PARTICIPANTS; i++) {
      const id = `acc-secret-${i}-0123456789`;
      ids.push(id);
      await d.seat(id, CRISIS_ROLES[1 + (i % 4)]!);
    }
    snap(await d.run(OWNER, { type: 'start' }, await d.sync()));
    const responses: unknown[] = [];
    for (const id of ids) responses.push(await d.view(id));
    snap(await d.run(OWNER, { type: 'close' }, await d.sync()));
    for (const id of ids) responses.push(await d.view(id));
    const text = JSON.stringify(responses);
    for (const id of ids) expect(text).not.toContain(id);
  });
});

describe('crisis review: join answers never reveal a room', () => {
  const GARBAGE = 'a'.repeat(43);
  const join = (d: Driver, roomId: string, who = 'stranger', token = GARBAGE) =>
    d.env.resolvers
      .crisisCommand({
        payload: { roomId, expectedVersion: 1, command: { type: 'join', token } },
        context: ctx(who),
      })
      .then(ok);

  it('a join with a token that is not an invite of the room answers the same for an unknown, live, closed and expired room', async () => {
    const live = await Driver.open(setup());
    const unknown = await join(live, 'does-not-exist-0000');
    expect(unknown).toMatchObject({ status: 'REJECTED', reason: 'INVITE_INVALID', version: null });
    expect(await join(live, live.roomId)).toEqual(unknown);

    const closed = await Driver.open(setup());
    snap(await closed.run(OWNER, { type: 'close' }));
    expect(await join(closed, closed.roomId)).toEqual(unknown);

    const expired = await Driver.open(setup());
    expired.env.advance((ROOM_HOURS + 1) * 3_600_000);
    expect(await join(expired, expired.roomId)).toEqual(unknown);
  });

  it('a real invite on a closed room still says the room is closed (the invitee needs to know)', async () => {
    const d = await Driver.open(setup());
    const token = await d.invite('observer');
    snap(await d.run(OWNER, { type: 'close' }));
    expect(await join(d, d.roomId, 'visitor', token)).toMatchObject({
      status: 'REJECTED',
      reason: 'ROOM_CLOSED',
    });
  });
});

describe('crisis review: reads and the stored-record budget', () => {
  it('a stranger who knows the current version still gets the unknown-room answer from view', async () => {
    const d = await Driver.open(setup());
    const unknown = await d.env.resolvers
      .crisisView({
        payload: { roomId: 'does-not-exist-0000', knownVersion: d.version },
        context: ctx('stranger'),
      })
      .then(ok);
    expect(await d.view('stranger', INSTALL, d.version)).toEqual(unknown);
    expect(unknown).toMatchObject({ status: 'REJECTED', reason: 'NOT_PARTICIPANT', version: null });
  });

  it('when the stored record (not the log) is what fills up, commit and close still fit', async () => {
    // 70 KB beside the log: the record reaches its budget before the log reaches 200 KiB.
    const d = await Driver.open(setup({ padding: 70_000 }));
    await d.seat('acc-eng', 'engineering-responder');
    snap(await d.run(OWNER, { type: 'start' }, await d.sync()));
    let version = await d.sync();
    for (;;) {
      const r = await d.run(
        'acc-eng',
        { type: 'communicate', kind: 'status-update', text: 'x'.repeat(900) },
        version,
      );
      if (r.status !== 'OK') {
        expect(r).toMatchObject({ reason: 'LOG_FULL' });
        break;
      }
      version = snap(r).view.version;
    }
    const raw = await d.env.storage.inner.get(roomKey(INSTALL, d.roomId));
    const left = 240 * 1024 - JSON.stringify(raw).length;
    expect(left).toBeGreaterThan(0);
    let room = snap(await d.view(OWNER));
    while (room.view.status === 'running') {
      const r = await d.run(
        OWNER,
        { type: 'commit-decision', decisionId: room.view.options[0]!.id },
        room.view.version,
      );
      expect(r.status, JSON.stringify(r)).toBe('OK');
      room = snap(r);
    }
    expect(snap(await d.run(OWNER, { type: 'close' }, room.view.version)).view.status).toBe(
      'closed',
    );
  });
});

describe('crisis review: the log reserve cannot be spent by hand-offs', () => {
  it('colluding hand-offs cannot leave a room the owner cannot close, or a commander who cannot commit', async () => {
    const d = await Driver.open(setup());
    await d.seat('acc-eng', 'engineering-responder');
    await d.seat('acc-sec', 'security-responder');
    snap(await d.run(OWNER, { type: 'start' }, await d.sync()));
    const room = snap(await d.view(OWNER));
    const [, eng, sec] = room.view.participants.map((p) => p.participantId);
    let r = await d.run(
      OWNER,
      { type: 'hand-off-command', toParticipantId: eng! },
      room.view.version,
    );
    let who = 'acc-eng';
    for (let i = 0; i < MAX_EVENTS; i++) {
      const version = snap(r).view.version;
      const next = await d.run(
        who,
        { type: 'hand-off-command', toParticipantId: who === 'acc-eng' ? sec! : eng! },
        version,
      );
      if (next.status !== 'OK') {
        r = next;
        break;
      }
      r = next;
      who = who === 'acc-eng' ? 'acc-sec' : 'acc-eng';
    }
    expect(r).toMatchObject({ status: 'REJECTED', reason: 'LOG_FULL' });
    // `who` is the current commander: it can still decide, and the owner can still close.
    const mine = snap(await d.view(who));
    const decided = await d.run(
      who,
      { type: 'commit-decision', decisionId: mine.view.options[0]!.id },
      mine.view.version,
    );
    expect(decided.status, JSON.stringify(decided)).toBe('OK');
    const latest = snap(await d.view(OWNER));
    expect(snap(await d.run(OWNER, { type: 'close' }, latest.view.version)).view.status).toBe(
      'closed',
    );
  });
});
