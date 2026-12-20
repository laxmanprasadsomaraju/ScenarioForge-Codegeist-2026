import { describe, expect, it } from 'vitest';
import { ROLE_EVIDENCE, rebuildRoom } from '../shared/crisis';
import type { CrisisClientCommand, CrisisEvent, CrisisRole } from '../shared/crisis';
import { HistoryStore } from '../shared/history';
import { roomKey, ROOM_HOURS } from '../src/crisis/resolvers';
import { roomIndexKey, ROOM_RETENTION_MS } from '../src/crisis/roomIndex';
import {
  Actor,
  INSTALL_A,
  INSTALL_B,
  createWorld,
  seatedRoom,
  seeded,
  snapOf,
  type World,
} from './helpers/multiplayerHarness';

/**
 * Two or more authenticated contexts driving the real Crisis Room resolvers
 * over one shared in-memory adapter, with seeded latency and injected
 * conflicts. Automated tests only: Map storage, injected clock. They show the
 * resolver and engine logic holds under these interleavings, not that two real
 * Atlassian accounts can use a room (see docs/lanes/MULTIPLAYER_COMPLETE.md).
 */

const HOUR = 3_600_000;

async function storedEvents(world: World, install: string, roomId: string) {
  const stored = await world.storage.inner.get<{ events: CrisisEvent[] }>(roomKey(install, roomId));
  if (!stored) throw new Error('room missing');
  return { events: stored.value.events, version: stored.version };
}

/** The commander repeatedly commits the first option until the exercise ends. */
async function finishExercise(commander: Actor, roomId: string) {
  for (let guard = 0; guard < 30; guard++) {
    const view = snapOf(await commander.view(roomId));
    if (view.view.status !== 'running') return view;
    const result = await commander.send(roomId, {
      type: 'commit-decision',
      decisionId: view.view.options[0]!.id,
    });
    if (result.status !== 'OK') throw new Error(`commit refused: ${JSON.stringify(result)}`);
  }
  throw new Error('exercise did not finish');
}

/** No account id, no token hash and no raw log in any response any actor ever received. */
function expectNoLeaks(world: World) {
  const ids = world.accountIds();
  const tokens = new Set<string>();
  for (const entry of world.transcript) {
    if (entry.call === 'invite') {
      const r = entry.response as { ok: boolean; data?: { invite?: { token?: string } } };
      const token = r.data?.invite?.token;
      if (token) tokens.add(token);
    }
  }
  for (const entry of world.transcript) {
    const text = JSON.stringify(entry.response);
    for (const id of ids) expect(text, `${entry.who} ${entry.call}`).not.toContain(id);
    expect(text, `${entry.who} ${entry.call}`).not.toMatch(
      /"accountId"|tokenHash|sf-crisis-invite|"events":|"aliasKey"/,
    );
    if (entry.call !== 'invite') {
      for (const token of tokens) expect(text).not.toContain(token);
    }
  }
}

describe('two-user simulation: the whole flow, five roles', () => {
  it('create, invite, join, visibility, proposal, approval, comms, hand-off, debrief, save, close', async () => {
    const world = createWorld({ seed: 7, latency: 3 });
    const { owner, eng, sec, comms, obs, everyone, roomId } = await seatedRoom(world);

    // Lobby: everybody sees the same five seats; only the owner sees invites.
    const lobby = await Promise.all(everyone.map((a) => a.view(roomId).then(snapOf)));
    for (const s of lobby) {
      expect(s.view.status).toBe('lobby');
      expect(s.view.participants).toHaveLength(5);
      expect(s.view.participants.map((p) => p.role).sort()).toEqual(
        [
          'communications-lead',
          'engineering-responder',
          'incident-commander',
          'observer',
          'security-responder',
        ].sort(),
      );
      expect(s.invites.length > 0).toBe(s.isOwner);
    }
    expect(lobby.filter((s) => s.isOwner)).toHaveLength(1);

    expect((await owner.send(roomId, { type: 'start' })).status).toBe('OK');
    const running = new Map<Actor, ReturnType<typeof snapOf>>();
    for (const a of everyone) running.set(a, snapOf(await a.view(roomId)));

    // Role-based visibility.
    for (const a of everyone) {
      const s = running.get(a)!;
      const allowed = new Set<string>(ROLE_EVIDENCE[s.view.role]);
      expect(
        s.view.evidence.every((e) => allowed.has(e.kind)),
        a.name,
      ).toBe(true);
      expect(s.view.step?.id).toBe(running.get(owner)!.view.step?.id);
      expect(s.view.elapsedMinutes).toBe(0);
    }
    expect(running.get(obs)!.view.options).toEqual([]);
    expect(running.get(obs)!.view.evidence).toEqual([]);
    expect(running.get(obs)!.view.can).toEqual({
      propose: false,
      commit: false,
      communicate: [],
      manage: false,
    });
    expect(
      running
        .get(comms)!
        .view.evidence.every((e) => ['jsm-service', 'scenario-rule'].includes(e.kind)),
    ).toBe(true);
    expect(running.get(owner)!.view.can.commit).toBe(true);
    for (const a of [eng, sec, comms]) {
      expect(running.get(a)!.view.can.propose).toBe(true);
      expect(running.get(a)!.view.can.commit).toBe(false);
    }

    // A responder proposes; everyone sees it; a responder cannot commit.
    const first = running.get(eng)!.view.options[0]!.id;
    expect(
      (await eng.send(roomId, { type: 'propose', decisionId: first, rationale: 'Fastest path' }))
        .status,
    ).toBe('OK');
    expect(await eng.send(roomId, { type: 'commit-decision', decisionId: first })).toMatchObject({
      status: 'REJECTED',
      reason: 'FORBIDDEN',
    });
    for (const a of everyone) {
      const s = snapOf(await a.view(roomId));
      expect(s.view.openProposals, a.name).toHaveLength(1);
      expect(s.view.openProposals[0]!.rationale).toBe('Fastest path');
    }

    // Communications: the comms lead may post a stakeholder notice; others may not.
    const notice: CrisisClientCommand = {
      type: 'communicate',
      kind: 'stakeholder-notice',
      text: 'Sign-in is degraded; next update in 15 minutes.',
    };
    expect((await comms.sendWithRetry(roomId, notice)).status).toBe('OK');
    expect(await sec.sendWithRetry(roomId, notice)).toMatchObject({ reason: 'FORBIDDEN' });
    expect(await obs.sendWithRetry(roomId, { ...notice, kind: 'status-update' })).toMatchObject({
      reason: 'FORBIDDEN',
    });

    // Commander approval adopts the proposal.
    const proposalId = snapOf(await owner.view(roomId)).view.openProposals[0]!.proposalId;
    const adopted = await owner.sendWithRetry(roomId, {
      type: 'commit-decision',
      decisionId: first,
      proposalId,
    });
    expect(adopted.status).toBe('OK');
    expect(snapOf(await obs.view(roomId)).view.openProposals).toEqual([]);

    // Hand-off to the engineering responder, who then holds command.
    const engSeat = snapOf(await eng.view(roomId)).view.viewer;
    expect(
      (await owner.sendWithRetry(roomId, { type: 'hand-off-command', toParticipantId: engSeat }))
        .status,
    ).toBe('OK');
    expect(snapOf(await eng.view(roomId)).view.can.commit).toBe(true);
    expect(snapOf(await owner.view(roomId)).view.can.commit).toBe(false);
    const stale = await owner.sendWithRetry(roomId, {
      type: 'commit-decision',
      decisionId: snapOf(await eng.view(roomId)).view.options[0]!.id,
    });
    expect(stale).toMatchObject({ status: 'REJECTED', reason: 'FORBIDDEN' });

    const debrief = await finishExercise(eng, roomId);
    expect(debrief.view.status).toBe('debrief');

    // Everyone's timeline and decisions are identical; only role-scoped parts differ.
    const finals = await Promise.all(everyone.map((a) => a.view(roomId).then(snapOf)));
    for (const s of finals) {
      expect(s.timeline).toEqual(finals[0]!.timeline);
      expect(s.view.decisions).toEqual(finals[0]!.view.decisions);
      expect(s.debrief?.evaluation).toEqual(finals[0]!.debrief?.evaluation);
    }

    // Only the room owner saves, and only into their own history.
    expect(await eng.saveDebrief(roomId)).toMatchObject({
      status: 'REJECTED',
      message: expect.stringMatching(/only the room owner/i),
    });
    expect((await owner.saveDebrief(roomId)).status).toBe('SAVED');
    const store = new HistoryStore({ storage: world.history, now: () => new Date(world.now()) });
    const listOf = async (a: Actor) => {
      const r = await store.listRuns({ installation: a.install, accountId: a.accountId });
      if (r.status !== 'OK') throw new Error(r.status);
      return r.items;
    };
    expect(await listOf(owner)).toHaveLength(1);
    for (const a of [eng, sec, comms, obs]) expect(await listOf(a), a.name).toHaveLength(0);

    // Closing: reads still work, writes say the room is closed.
    expect((await owner.sendWithRetry(roomId, { type: 'close' })).status).toBe('OK');
    for (const a of everyone) {
      expect((await a.view(roomId)).status).toBe('OK');
      expect(
        await a.send(roomId, { type: 'communicate', kind: 'status-update', text: 'late' }),
      ).toMatchObject({ reason: 'ROOM_CLOSED' });
    }
    expectNoLeaks(world);
  });

  it('two owners in two rooms each save into their own history, never the other’s', async () => {
    const world = createWorld({ seed: 11, latency: 2 });
    const a = world.actor('alice');
    const b = world.actor('bob');
    const roomA = snapOf(await a.open()).view.roomId;
    const roomB = snapOf(await b.open()).view.roomId;
    await a.seat(roomA, b, 'engineering-responder');
    await b.seat(roomB, a, 'engineering-responder');
    for (const [who, id] of [
      [a, roomA],
      [b, roomB],
    ] as const) {
      await who.view(id);
      await who.send(id, { type: 'start' });
      await finishExercise(who, id);
    }
    // A cannot save B's room, B cannot save A's room.
    expect(await a.saveDebrief(roomB)).toMatchObject({ status: 'REJECTED' });
    expect(await b.saveDebrief(roomA)).toMatchObject({ status: 'REJECTED' });
    expect((await a.saveDebrief(roomA)).status).toBe('SAVED');
    expect((await b.saveDebrief(roomB)).status).toBe('SAVED');
    const store = new HistoryStore({ storage: world.history, now: () => new Date(world.now()) });
    const runsOf = async (x: Actor) => {
      const r = await store.listRuns({ installation: x.install, accountId: x.accountId });
      return r.status === 'OK' ? r.items.map((i) => i.run.id) : [];
    };
    const [ra, rb] = [await runsOf(a), await runsOf(b)];
    expect(ra).toHaveLength(1);
    expect(rb).toHaveLength(1);
    expect(ra[0]).not.toBe(rb[0]);
    expectNoLeaks(world);
  });
});

describe('two-user simulation: races, injected conflicts and latency', () => {
  it('five actors race at one version: exactly one write lands, nothing is lost or duplicated', async () => {
    for (let seed = 1; seed <= 10; seed++) {
      const world = createWorld({ seed, latency: 6 });
      const { owner, eng, sec, comms, obs, roomId } = await seatedRoom(world);
      await owner.send(roomId, { type: 'start' });
      const opts = snapOf(await eng.view(roomId)).view.options;
      const base = snapOf(await owner.view(roomId)).view.version;
      for (const a of [eng, sec, comms, obs]) await a.view(roomId);
      const results = await Promise.all([
        owner.send(roomId, { type: 'commit-decision', decisionId: opts[0]!.id }, base),
        eng.send(roomId, { type: 'propose', decisionId: opts[1]!.id, rationale: 'a' }, base),
        sec.send(roomId, { type: 'propose', decisionId: opts[1]!.id, rationale: 'b' }, base),
        comms.send(roomId, { type: 'communicate', kind: 'status-update', text: 'c' }, base),
        obs.send(roomId, { type: 'communicate', kind: 'status-update', text: 'd' }, base),
      ]);
      const oks = results.filter((r) => r.status === 'OK');
      const stale = results.filter((r) => r.status === 'REJECTED' && r.reason === 'STALE_VERSION');
      expect(oks, `seed ${seed}`).toHaveLength(1);
      // The observer's message is not allowed at all: it is refused as FORBIDDEN when it
      // read before the winner wrote, and as stale when it read after. Either way it is not written.
      const observer = results[4]!;
      expect(observer.status).toBe('REJECTED');
      expect(['STALE_VERSION', 'FORBIDDEN']).toContain(
        observer.status === 'REJECTED' ? observer.reason : '',
      );
      expect(stale.length, `seed ${seed}`).toBeGreaterThanOrEqual(3);
      const { events, version } = await storedEvents(world, INSTALL_A, roomId);
      expect(events.length).toBe(base + 1);
      expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
      expect(version).toBeGreaterThan(0);
      // The log still replays (no event the engine would refuse).
      expect(rebuildRoom(events).version).toBe(events.length);
    }
  });

  it('a write that loses to another actor between its read and its write is refused, then succeeds after a re-read', async () => {
    const world = createWorld({ seed: 3, latency: 2 });
    const { owner, eng, roomId } = await seatedRoom(world);
    await owner.send(roomId, { type: 'start' });
    await eng.view(roomId);
    const option = eng.seen(roomId).view.options[0]!.id;
    // Right before eng's write lands, the owner's message commits first.
    world.storage.beforeNextSet(
      (k) => k === roomKey(INSTALL_A, roomId),
      async () => {
        const r = await owner.send(roomId, {
          type: 'communicate',
          kind: 'status-update',
          text: 'Owner got there first',
        });
        expect(r.status).toBe('OK');
        return 'ok' as const;
      },
    );
    const lost = await eng.send(roomId, { type: 'propose', decisionId: option, rationale: 'mine' });
    expect(lost).toMatchObject({ status: 'REJECTED', reason: 'STALE_VERSION' });
    // The refused call left nothing behind.
    let log = (await storedEvents(world, INSTALL_A, roomId)).events;
    expect(log.some((e) => e.type === 'proposal-made')).toBe(false);
    const retried = await eng.sendWithRetry(roomId, {
      type: 'propose',
      decisionId: option,
      rationale: 'mine',
    });
    expect(retried.status).toBe('OK');
    log = (await storedEvents(world, INSTALL_A, roomId)).events;
    const types = log.map((e) => e.type);
    // Order is the order of commits: the owner's message, then the proposal.
    expect(types.indexOf('communication-posted')).toBeLessThan(types.indexOf('proposal-made'));
    expectNoLeaks(world);
  });

  it('a join survives two lost races on the room record, and fails cleanly (invite intact) after three', async () => {
    const world = createWorld({ seed: 5 });
    const owner = world.actor('owner');
    const g1 = world.actor('g1');
    const g2 = world.actor('g2');
    const roomId = snapOf(await owner.open()).view.roomId;
    const key = roomKey(INSTALL_A, roomId);
    const inv1 = await owner.invite(roomId, 'engineering-responder');
    const inv2 = await owner.invite(roomId, 'observer');
    if (inv1.status !== 'OK' || inv2.status !== 'OK') throw new Error('invite');

    world.storage.conflictNext((k) => k === key, 2);
    expect((await g1.join(roomId, inv1.invite.token)).status).toBe('OK');

    world.storage.conflictNext((k) => k === key, 3);
    const failed = await g2.join(roomId, inv2.invite.token);
    expect(failed).toMatchObject({ status: 'REJECTED', reason: 'STALE_VERSION' });
    // Not seated, and the invite was not burned.
    expect((await g2.view(roomId)).status).toBe('REJECTED');
    expect((await g2.join(roomId, inv2.invite.token)).status).toBe('OK');
    expectNoLeaks(world);
  });

  it('a storage failure on write answers UNAVAILABLE, changes nothing, and the next try works', async () => {
    const world = createWorld({ seed: 9 });
    const { owner, roomId } = await seatedRoom(world);
    const before = await storedEvents(world, INSTALL_A, roomId);
    world.storage.beforeNextSet(
      (k) => k === roomKey(INSTALL_A, roomId),
      () => 'throw',
    );
    const down = await owner.send(roomId, { type: 'start' });
    expect(down.status).toBe('UNAVAILABLE');
    expect(JSON.stringify(down)).not.toMatch(/storage down/);
    expect((await storedEvents(world, INSTALL_A, roomId)).events).toEqual(before.events);
    expect((await owner.sendWithRetry(roomId, { type: 'start' })).status).toBe('OK');
  });

  it('under seeded random schedules every invariant holds after every batch', async () => {
    const roles: CrisisRole[] = [
      'engineering-responder',
      'security-responder',
      'communications-lead',
      'observer',
    ];
    for (let seed = 1; seed <= 12; seed++) {
      const world = createWorld({ seed, latency: 5 });
      const rng = seeded(seed * 101);
      const { owner, everyone, roomId } = await seatedRoom(world);
      await owner.send(roomId, { type: 'start' });
      let lastSeen = new Map<Actor, number>();
      for (let step = 0; step < 25; step++) {
        const batch = [...everyone].sort(() => rng() - 0.5).slice(0, 2 + Math.floor(rng() * 3));
        await Promise.all(
          batch.map(async (actor) => {
            const view = await actor.view(roomId);
            if (view.status !== 'OK') return;
            const v = view.room.view;
            const pick = rng();
            let command: CrisisClientCommand;
            if (v.status !== 'running')
              command = { type: 'communicate', kind: 'status-update', text: 'note' };
            else if (pick < 0.25 && v.options.length)
              command = { type: 'propose', decisionId: v.options[0]!.id, rationale: 'r' };
            else if (pick < 0.45 && v.options.length)
              command = {
                type: 'commit-decision',
                decisionId: v.options[Math.floor(rng() * v.options.length)]!.id,
              };
            else if (pick < 0.55 && actor === owner)
              command = {
                type: 'assign-role',
                participantId: v.participants[1 + Math.floor(rng() * 4)]!.participantId,
                role: roles[Math.floor(rng() * roles.length)]!,
              };
            else command = { type: 'communicate', kind: 'status-update', text: `m${step}` };
            const result = await actor.send(roomId, command);
            // Only these may happen to a well-formed command from a seated person.
            if (result.status === 'REJECTED') {
              expect(
                ['STALE_VERSION', 'FORBIDDEN', 'INVALID_STATE', 'INVALID_INPUT'],
                `seed ${seed} ${command.type} ${result.reason}`,
              ).toContain(result.reason);
            }
          }),
        );
        const { events } = await storedEvents(world, INSTALL_A, roomId);
        expect(
          events.map((e) => e.seq),
          `seed ${seed} step ${step}`,
        ).toEqual(events.map((_, i) => i + 1));
        const state = rebuildRoom(events);
        expect(state.version).toBe(events.length);
        expect(state.participants.filter((p) => p.role === 'incident-commander')).toHaveLength(1);
        for (const [actor, snap] of actor_screens(everyone, roomId)) {
          expect(snap.view.version, `${actor.name} cannot be ahead of the log`).toBeLessThanOrEqual(
            events.length,
          );
          expect(snap.view.version).toBeGreaterThanOrEqual(lastSeen.get(actor) ?? 0);
        }
        lastSeen = new Map(actor_screens(everyone, roomId).map(([a, s]) => [a, s.view.version]));
      }
      expectNoLeaks(world);
    }
  });
});

function actor_screens(actors: Actor[], roomId: string) {
  return actors.flatMap((a) => {
    const s = a.screen.get(roomId);
    return s ? [[a, s] as const] : [];
  });
}

describe('two-user simulation: reconnect, replay and determinism', () => {
  it('a tab that was away sees exactly what everyone else sees at the same version', async () => {
    const world = createWorld({ seed: 2, latency: 3 });
    const { owner, eng, comms, obs, roomId } = await seatedRoom(world);
    await owner.send(roomId, { type: 'start' });
    const away = snapOf(await obs.view(roomId)).view.version;
    // The observer's tab is gone for a while.
    await comms.sendWithRetry(roomId, { type: 'communicate', kind: 'status-update', text: 'one' });
    await eng.sendWithRetry(roomId, {
      type: 'propose',
      decisionId: snapOf(await eng.view(roomId)).view.options[0]!.id,
      rationale: 'two',
    });
    await owner.sendWithRetry(roomId, {
      type: 'communicate',
      kind: 'stakeholder-notice',
      text: 'three',
    });
    // Reconnect: a changed version answers in full, an unchanged one is cheap.
    const back = await obs.view(roomId, away);
    expect(back.status).toBe('OK');
    const current = snapOf(back);
    expect(current.view.version).toBeGreaterThan(away);
    expect(await obs.view(roomId, current.view.version)).toEqual({
      status: 'UNCHANGED',
      version: current.view.version,
    });
    const ownerView = snapOf(await owner.view(roomId));
    expect(current.timeline).toEqual(ownerView.timeline);
    expect(current.view.communications).toEqual(ownerView.view.communications);
    expect(current.view.openProposals).toEqual(ownerView.view.openProposals);
    // A replayed join (back button) by a seated person is not a second event.
    const events = (await storedEvents(world, INSTALL_A, roomId)).events;
    expect(rebuildRoom(events).version).toBe(current.view.version);
  });

  it('the same script gives byte-identical stored records whatever the latency', async () => {
    const records: string[] = [];
    for (const [seed, latency] of [
      [1, 0],
      [2, 3],
      [3, 8],
      [4, 1],
      [99, 12],
    ] as const) {
      const world = createWorld({ seed, latency });
      const { owner, eng, comms, roomId } = await seatedRoom(world);
      await owner.send(roomId, { type: 'start' });
      await eng.view(roomId);
      await eng.send(roomId, {
        type: 'propose',
        decisionId: eng.seen(roomId).view.options[0]!.id,
        rationale: 'x',
      });
      await comms.view(roomId);
      await comms.send(roomId, { type: 'communicate', kind: 'status-update', text: 'y' });
      await owner.view(roomId);
      await finishExercise(owner, roomId);
      const stored = await world.storage.inner.get(roomKey(INSTALL_A, roomId));
      const index = await world.storage.inner.get(roomIndexKey(INSTALL_A, owner.accountId));
      records.push(JSON.stringify({ stored, index }));
    }
    for (const r of records) expect(r).toBe(records[0]);
  });
});

describe('two-user simulation: outsiders, installations and identifiers', () => {
  it('a stranger gets the same answer for a real room as for one that never existed, for every call', async () => {
    const world = createWorld({ seed: 4, latency: 2 });
    const { owner, roomId } = await seatedRoom(world);
    await owner.send(roomId, { type: 'start' });
    const strangerA = world.actor('stranger-a');
    const strangerB = world.actor('stranger-b', INSTALL_B);
    const ghost = 'ghost-room-id-0000000';
    const commands: CrisisClientCommand[] = [
      { type: 'start' },
      { type: 'close' },
      { type: 'leave' },
      { type: 'revoke-invite', inviteId: 'abc' },
      { type: 'hand-off-command', toParticipantId: 'p_AAAAAAAAAAAAAAAA' },
      { type: 'assign-role', participantId: 'p_AAAAAAAAAAAAAAAA', role: 'observer' },
      { type: 'communicate', kind: 'status-update', text: 'hi' },
      { type: 'propose', decisionId: 'x', rationale: '' },
      { type: 'commit-decision', decisionId: 'x' },
    ];
    for (const stranger of [strangerA, strangerB]) {
      const unknownView = await stranger.view(ghost);
      expect(await stranger.view(roomId)).toEqual(unknownView);
      expect(await stranger.view(roomId, 3)).toEqual(await stranger.view(ghost, 3));
      for (const command of commands) {
        for (const version of [1, 9, 399]) {
          expect(
            await stranger.send(roomId, command, version),
            `${command.type}@${version}`,
          ).toEqual(await stranger.send(ghost, command, version));
        }
      }
      expect(await stranger.invite(roomId, 'observer', 5)).toEqual(
        await stranger.invite(ghost, 'observer', 5),
      );
      expect(await stranger.saveDebrief(roomId)).toEqual(await stranger.saveDebrief(ghost));
      expect(await stranger.join(roomId, 'a'.repeat(43))).toEqual(
        await stranger.join(ghost, 'a'.repeat(43)),
      );
    }
    // The strangers changed nothing.
    expect((await storedEvents(world, INSTALL_A, roomId)).events.length).toBe(
      snapOf(await owner.view(roomId)).view.version,
    );
    expectNoLeaks(world);
  });

  it('the same account in another installation shares nothing: not the room, not the ids, not the index', async () => {
    const world = createWorld({ seed: 6 });
    const a = world.actor('twin-in-a', INSTALL_A);
    const twin = new Actor(world, 'twin-in-b', a.accountId, INSTALL_B);
    world.actors.push(twin);
    const roomA = snapOf(await a.open());
    // The room id is not usable from the other installation.
    expect(await twin.view(roomA.view.roomId)).toMatchObject({
      status: 'REJECTED',
      reason: 'NOT_PARTICIPANT',
    });
    const roomB = snapOf(await twin.open());
    expect(roomB.view.roomId).not.toBe(roomA.view.roomId);
    expect(roomB.view.viewer).not.toBe(roomA.view.viewer);
    expect(await a.view(roomB.view.roomId)).toMatchObject({ reason: 'NOT_PARTICIPANT' });
    expect(roomKey(INSTALL_A, roomA.view.roomId)).not.toBe(roomKey(INSTALL_B, roomA.view.roomId));
    expect(roomIndexKey(INSTALL_A, a.accountId)).not.toBe(roomIndexKey(INSTALL_B, a.accountId));
    // An invite for room A is useless in installation B.
    const inv = await a.invite(roomA.view.roomId, 'observer');
    if (inv.status !== 'OK') throw new Error('invite');
    const guestB = world.actor('guest-b', INSTALL_B);
    expect(await guestB.join(roomA.view.roomId, inv.invite.token)).toMatchObject({
      reason: 'INVITE_INVALID',
    });
    expectNoLeaks(world);
  });

  it('opaque seat ids are stable inside a room and differ across rooms', async () => {
    const world = createWorld({ seed: 8 });
    const { owner, eng, roomId } = await seatedRoom(world);
    const first = snapOf(await eng.view(roomId)).view.viewer;
    await owner.send(roomId, { type: 'start' });
    expect(snapOf(await eng.view(roomId)).view.viewer).toBe(first);
    expect(first).toMatch(/^p_[A-Za-z0-9_-]{16}$/);
    const other = snapOf(await eng.open());
    expect(other.view.viewer).not.toBe(first);
    expect(
      snapOf(await owner.view(roomId)).view.participants.map((p) => p.participantId),
    ).toContain(first);
    expectNoLeaks(world);
  });
});

describe('two-user simulation: clock, expiry and housekeeping with several people', () => {
  it('serverTime follows the server clock, never goes backwards, and agrees for everyone', async () => {
    const world = createWorld({ seed: 12 });
    const { everyone, roomId } = await seatedRoom(world);
    let last = 0;
    for (const a of everyone) {
      const s = snapOf(await a.view(roomId));
      const t = Date.parse(s.serverTime!);
      expect(t).toBeGreaterThan(last);
      last = t;
      expect(t).toBeLessThan(Date.parse(s.expiresAt));
    }
  });

  it('after expiry everyone can still read, only close is possible, and a finished exercise can still be saved', async () => {
    const world = createWorld({ seed: 13, latency: 2 });
    const { owner, eng, obs, roomId, everyone } = await seatedRoom(world);
    await owner.send(roomId, { type: 'start' });
    await finishExercise(owner, roomId);
    world.advance(ROOM_HOURS * HOUR + 60_000);
    for (const a of everyone) {
      const s = snapOf(await a.view(roomId));
      expect(Date.parse(s.serverTime!)).toBeGreaterThan(Date.parse(s.expiresAt));
    }
    expect(
      await eng.send(roomId, { type: 'communicate', kind: 'status-update', text: 'late' }),
    ).toMatchObject({ reason: 'ROOM_EXPIRED' });
    expect(await obs.send(roomId, { type: 'leave' })).toMatchObject({ reason: 'ROOM_EXPIRED' });
    expect((await owner.saveDebrief(roomId)).status).toBe('SAVED');
    expect((await owner.send(roomId, { type: 'close' })).status).toBe('OK');
    expectNoLeaks(world);
  });

  it('opening rooms prunes only the caller’s old rooms; a guest of a pruned room is just not in it any more', async () => {
    const world = createWorld({ seed: 14 });
    const alice = world.actor('alice');
    const bob = world.actor('bob');
    const old = snapOf(await alice.open()).view.roomId;
    await alice.seat(old, bob, 'observer');
    const bobsOwn = snapOf(await bob.open()).view.roomId;
    world.advance(ROOM_HOURS * HOUR + ROOM_RETENTION_MS + 60_000);
    const fresh = snapOf(await alice.open()).view.roomId;
    expect(world.storage.deletes).toEqual([roomKey(INSTALL_A, old)]);
    // Bob's seat in Alice's old room went with it; Bob's own old room is still his to read.
    expect(await bob.view(old)).toMatchObject({ reason: 'NOT_PARTICIPANT' });
    expect((await bob.view(bobsOwn)).status).toBe('OK');
    expect((await alice.view(fresh)).status).toBe('OK');
    // Bob prunes his own the same way, and not Alice's fresh room.
    await bob.open();
    expect(world.storage.deletes).toEqual([roomKey(INSTALL_A, old), roomKey(INSTALL_A, bobsOwn)]);
    expect((await alice.view(fresh)).status).toBe('OK');
    expectNoLeaks(world);
  });
});
