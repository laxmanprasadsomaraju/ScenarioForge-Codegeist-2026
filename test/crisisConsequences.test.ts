import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../shared/agents/storage';
import type {
  CrisisClientCommand,
  CrisisInviteResponse,
  CrisisRoomResponse,
  CrisisRoomSnapshot,
  CrisisViewResponse,
} from '../shared/crisis';
import { applyDecision, objectiveProgress, startSession } from '../shared/simulation/engine';
import { authBackupRetiredScenario as SCENARIO } from '../shared/simulation/scenarios/authBackupRetired';
import { authBackupRetiredRemediation } from '../shared/simulation/scenarios/authBackupRetiredRemediation';
import { createCrisisResolvers } from '../src/crisis/resolvers';

/**
 * The running room's modelled consequences and decision trail: built by the
 * engine on the server, persisted only through the event log, the same for
 * every participant, survive a reload and a stale-version conflict.
 */
const INSTALL = 'ari:cloud:ecosystem::installation/test-1';
const OWNER = 'acc-owner-123';
const ENG = 'acc-eng-456';
const OBS = 'acc-obs-789';
const DEMO = { kind: 'demo', scenarioId: SCENARIO.id } as const;
const ctx = (accountId: string) => ({ accountId, installContext: INSTALL });

function resolversOver(storage: InMemoryStorage) {
  let clock = Date.parse('2026-11-11T10:00:00.000Z');
  let n = 0;
  return createCrisisResolvers({
    crisisStorage: () => storage,
    historyStorage: () => null,
    trustedScenario: async () => ({
      ok: true,
      trusted: { scenario: SCENARIO, remediation: authBackupRetiredRemediation, provenance: null },
    }),
    now: () => new Date((clock += 1000)),
    random: (bytes) => `c${String(++n).padStart(4, '0')}`.padEnd(Math.ceil((bytes * 4) / 3), 'x'),
  });
}

function snap(
  r: { ok: true; data: CrisisRoomResponse | CrisisViewResponse | CrisisInviteResponse } | object,
): CrisisRoomSnapshot {
  const res = r as { ok: boolean; data: { status: string; room: CrisisRoomSnapshot } };
  if (!res.ok || res.data.status !== 'OK') throw new Error(JSON.stringify(r));
  return res.data.room;
}

async function runningRoom() {
  const storage = new InMemoryStorage();
  const resolvers = resolversOver(storage);
  let room = snap(
    await resolvers.crisisOpenRoom({ payload: { source: DEMO }, context: ctx(OWNER) }),
  );
  const roomId = room.view.roomId;
  const cmd = async (who: string, command: CrisisClientCommand, version = room.view.version) =>
    resolvers.crisisCommand({
      payload: { roomId, expectedVersion: version, command },
      context: ctx(who),
    });
  for (const [who, role] of [
    [ENG, 'engineering-responder'],
    [OBS, 'observer'],
  ] as const) {
    const inv = (await resolvers.crisisInviteToken({
      payload: { roomId, expectedVersion: room.view.version, role },
      context: ctx(OWNER),
    })) as {
      ok: true;
      data: { status: 'OK'; invite: { token: string }; room: CrisisRoomSnapshot };
    };
    room = inv.data.room;
    snap(await cmd(who, { type: 'join', token: inv.data.invite.token }, 0));
    room = snap(await resolvers.crisisView({ payload: { roomId }, context: ctx(OWNER) }));
  }
  room = snap(await cmd(OWNER, { type: 'start' }));
  const view = (who: string, r = resolvers) =>
    r.crisisView({ payload: { roomId }, context: ctx(who) }).then(snap);
  return {
    storage,
    resolvers,
    roomId,
    cmd,
    view,
    get room() {
      return room;
    },
    set room(r) {
      room = r;
    },
  };
}

describe('crisis room: modelled consequences in the running view', () => {
  it('is empty before the first commit', async () => {
    const t = await runningRoom();
    expect(t.room.view.consequences).toEqual([]);
  });

  it('matches the engine exactly: times, narrative, assessment and objective changes', async () => {
    const t = await runningRoom();
    const first = SCENARIO.steps[SCENARIO.startStepId]!.decisions[0]!;
    t.room = snap(await t.cmd(OWNER, { type: 'commit-decision', decisionId: first.id }));
    const [c] = t.room.view.consequences;

    let session = startSession(SCENARIO, 's', '2026-11-11T10:00:00.000Z');
    const before = session;
    session = applyDecision(SCENARIO, session, first.id);
    const changed = SCENARIO.objectives
      .filter((o) => objectiveProgress(o, before) !== objectiveProgress(o, session))
      .map((o) => ({ objectiveId: o.id, label: o.label, progress: objectiveProgress(o, session) }));

    expect(c).toMatchObject({
      stepId: SCENARIO.startStepId,
      decisionId: first.id,
      label: first.label,
      atMinute: 0,
      endMinute: first.consequence.minutes,
      narrative: first.consequence.narrative,
      assessment: first.consequence.assessment,
      adopted: false,
      actor: t.room.view.viewer,
      objectiveChanges: changed,
    });
    expect(t.room.view.elapsedMinutes).toBe(c!.endMinute);
  });

  it('every participant sees the same trail, after a reload from storage alone', async () => {
    const t = await runningRoom();
    const step = SCENARIO.steps[SCENARIO.startStepId]!;
    const proposed = snap(
      await t.cmd(ENG, { type: 'propose', decisionId: step.decisions[1]!.id, rationale: 'r' }),
    );
    t.room = snap(
      await t.cmd(
        OWNER,
        {
          type: 'commit-decision',
          decisionId: step.decisions[1]!.id,
          proposalId: proposed.view.openProposals[0]!.proposalId,
        },
        proposed.view.version,
      ),
    );
    const next = t.room.view.options[0];
    if (next) t.room = snap(await t.cmd(OWNER, { type: 'commit-decision', decisionId: next.id }));

    // A brand-new resolver set over the same storage: nothing held in memory.
    const fresh = resolversOver(t.storage);
    const strip = (r: CrisisRoomSnapshot) =>
      r.view.consequences.map(({ evidenceIds: _e, actor: _a, ...rest }) => rest);
    const owner = await t.view(OWNER, fresh);
    const eng = await t.view(ENG, fresh);
    const obs = await t.view(OBS, fresh);
    expect(owner.view.consequences.length).toBe(next ? 2 : 1);
    expect(owner.view.consequences[0]!.adopted).toBe(true);
    expect(strip(eng)).toEqual(strip(owner));
    expect(strip(obs)).toEqual(strip(owner));
    // Monotonic simulated clock along the trail.
    const mins = owner.view.consequences.flatMap((c) => [c.atMinute, c.endMinute]);
    expect([...mins].sort((a, b) => a - b)).toEqual(mins);
  });

  it('narrows evidence ids to what each role is shown; observers get none', async () => {
    const t = await runningRoom();
    const d = SCENARIO.steps[SCENARIO.startStepId]!.decisions.find(
      (x) => x.consequence.evidenceIds.length,
    )!;
    t.room = snap(await t.cmd(OWNER, { type: 'commit-decision', decisionId: d.id }));
    for (const who of [OWNER, ENG, OBS]) {
      const r = await t.view(who);
      const shown = new Set(r.view.evidence.map((e) => e.id));
      for (const id of r.view.consequences[0]!.evidenceIds) expect(shown.has(id)).toBe(true);
    }
    expect((await t.view(OBS)).view.consequences[0]!.evidenceIds).toEqual([]);
    expect((await t.view(OWNER)).view.consequences[0]!.evidenceIds.length).toBeGreaterThan(0);
  });

  it('a stale commit is refused, the trail is unchanged, and the retry lands once', async () => {
    const t = await runningRoom();
    const [a, b] = SCENARIO.steps[SCENARIO.startStepId]!.decisions;
    const v = t.room.view.version;
    snap(await t.cmd(ENG, { type: 'communicate', kind: 'status-update', text: 'hi' }, v));
    const stale = (await t.cmd(OWNER, { type: 'commit-decision', decisionId: a!.id }, v)) as {
      ok: true;
      data: { status: string; reason: string };
    };
    expect(stale.data).toMatchObject({ status: 'REJECTED', reason: 'STALE_VERSION' });
    const reloaded = await t.view(OWNER);
    expect(reloaded.view.consequences).toEqual([]);
    const done = snap(
      await t.cmd(OWNER, { type: 'commit-decision', decisionId: b!.id }, reloaded.view.version),
    );
    expect(done.view.consequences.map((c) => c.decisionId)).toEqual([b!.id]);
  });

  it('never carries an account id', async () => {
    const t = await runningRoom();
    const first = SCENARIO.steps[SCENARIO.startStepId]!.decisions[0]!;
    snap(await t.cmd(OWNER, { type: 'commit-decision', decisionId: first.id }));
    for (const who of [OWNER, ENG, OBS]) {
      const json = JSON.stringify((await t.view(who)).view.consequences);
      for (const id of [OWNER, ENG, OBS]) expect(json).not.toContain(id);
    }
  });
});
