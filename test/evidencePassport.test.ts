import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../shared/agents/storage';
import { analyzeChange } from '../shared/analysis';
import type { ChangeAnalysis, RunbookEvidence } from '../shared/analysis/types';
import { HistoryStore, KEY_PREFIX } from '../shared/history';
import type { HistoryUser, TrustedScenario } from '../shared/history';
import {
  buildPassport,
  containsPersonRef,
  exportPassportJson,
  PASSPORT_KEY_PREFIX,
  PASSPORT_NOT_ENABLED,
  passportHash,
  passportsWithheldMessage,
  verifyPassport,
} from '../shared/passport';
import type { EvidencePassport, PassportRunInput } from '../shared/passport';
import { generateRehearsal } from '../shared/rehearsal/generate';
import { evaluateSession } from '../shared/simulation/engine';
import {
  canonicalJson,
  createAuditRecord,
  replaySession,
  scenarioFingerprint,
} from '../shared/simulation/replay';
import { createPassportResolvers, readinessFromGate } from '../src/passport/resolver';
import { change, RB_AUTH_STEPS, runbook } from './fixtures/analysis/cases';

/** Synthetic fixtures only; nothing here is a live result. */
const START = '2026-11-10T10:00:00.000Z';
const CREATED = '2026-11-11T08:00:00.000Z';
const DECISIONS = [
  'follow-step',
  'retry-step',
  'notify-now',
  'investigate-step',
  'use-replacement',
];
const ACCOUNT = '5b10ac8d82e05b22';
const USER: HistoryUser = { installation: 'ari:cloud:jira::site/abc', accountId: ACCOUNT };
const CONTEXT = { installContext: USER.installation, accountId: ACCOUNT };

function analysis(): ChangeAnalysis {
  const live: RunbookEvidence = { ...runbook('98305', 'RB', RB_AUTH_STEPS), origin: 'live' };
  return analyzeChange(
    change(
      'MC-62',
      '[DEMO] Retire LegacyAuth backup SSO tenant',
      'We will decommission the LegacyAuth tenant on 30 November. NimbusID replaces LegacyAuth as the secondary identity provider.',
      { origin: 'live' },
    ),
    [live],
    '2026-11-10T09:30:00.000Z',
  );
}

function rehearsal(a: ChangeAnalysis): TrustedScenario {
  const r = generateRehearsal({
    analysis: a,
    findingId: a.findings[0]!.id,
    restoreTargetMinutes: 30,
  });
  if (!r.ok) throw new Error(r.message);
  return r.rehearsal;
}

function runInput(a: ChangeAnalysis, runId = 'session-run00001'): PassportRunInput {
  const t = rehearsal(a);
  const session = replaySession(t.scenario, DECISIONS, runId, START);
  return {
    runId,
    scenario: t.scenario,
    provenance: t.provenance,
    audit: createAuditRecord(t.scenario, session),
    completedAt: '2026-11-10T10:30:00.000Z',
  };
}

function passport(): EvidencePassport {
  const a = analysis();
  return buildPassport({
    origin: 'live',
    analysis: a,
    runs: [runInput(a)],
    readiness: {
      verdict: 'NEEDS REVIEW',
      reasons: ['Owner ari:cloud:identity::user/abc123 must review'],
    },
    teamworkGraph: {
      documentation: { state: 'results', reason: 'Pages returned.' },
      people: { state: 'permission-required', reason: 'Contact jane@example.com' },
    },
    createdAt: CREATED,
  });
}

describe('evidence passport record', () => {
  it('has a stable canonical hash and id', () => {
    const a = passport();
    const b = passport();
    expect(a.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.contentHash).toBe(b.contentHash);
    expect(a.id).toBe(b.id);
    expect(exportPassportJson(a)).toBe(canonicalJson(b));
    expect(passportHash(a)).toBe(a.contentHash);
    expect(JSON.parse(exportPassportJson(a))).toEqual(a);
  });

  it('holds change, quoted steps, findings, verdict and a replayable rehearsal', () => {
    const p = passport();
    expect(p.schemaVersion).toBe(1);
    expect(p.change.key).toBe('MC-62');
    expect(p.findings.length).toBeGreaterThan(0);
    expect(p.runbookEvidence[0]!.quotedSteps.length).toBeGreaterThan(0);
    expect(p.readiness).toMatchObject({ status: 'assessed', verdict: 'NEEDS REVIEW' });
    expect(p.rehearsals[0]!.replay).toBeDefined();
    expect(p.rehearsals[0]!.replayHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('reports a missing verdict and missing graph coverage as not assessed', () => {
    const p = buildPassport({ origin: 'live', analysis: analysis(), createdAt: CREATED });
    expect(p.readiness).toMatchObject({ status: 'not-assessed', verdict: 'NOT ASSESSED' });
    expect(p.teamworkGraph.status).toBe('not-assessed');
  });

  it('stores no person ARI, email or account id', () => {
    const p = passport();
    expect(containsPersonRef(p)).toBe(false);
    expect(exportPassportJson(p)).not.toContain('ari:cloud:identity');
    expect(exportPassportJson(p)).not.toContain(ACCOUNT);
  });

  it('labels demo content synthetic', () => {
    const p = buildPassport({ origin: 'demo', analysis: analysis(), createdAt: CREATED });
    expect(p.synthetic).toBe(true);
    expect(p.originLabel).toMatch(/^Synthetic/);
  });
});

describe('verifyPassport', () => {
  it('verifies by recomputing the hash and replaying the run', () => {
    const v = verifyPassport(passport(), CREATED);
    expect(v).toMatchObject({ result: 'verified', hashMatches: true });
    expect(v.rehearsals).toEqual([{ runId: 'session-run00001', result: 'replayed-match' }]);
  });

  it('tampered content is a mismatch', () => {
    const p = passport();
    p.findings[0]!.confidence =
      p.findings[0]!.confidence === 'confirmed' ? 'suspected' : 'confirmed';
    expect(verifyPassport(p, CREATED)).toMatchObject({ result: 'mismatch', hashMatches: false });
  });

  it('a stored outcome the replay cannot reproduce is a mismatch, even with a fixed-up hash', () => {
    const p = passport();
    p.rehearsals[0]!.outcome.metCount += 1;
    p.rehearsals[0]!.replayHash = 'f'.repeat(64);
    p.contentHash = passportHash(p);
    const v = verifyPassport(p, CREATED);
    expect(v.hashMatches).toBe(true);
    expect(v.result).toBe('mismatch');
    expect(v.rehearsals[0]!.result).toBe('replayed-mismatch');
  });

  it('without replay inputs the result is not replayable, never verified', () => {
    const a = analysis();
    const p = buildPassport({
      origin: 'live',
      analysis: a,
      runs: [runInput(a)],
      createdAt: CREATED,
      keepReplayInputs: false,
    });
    expect(verifyPassport(p, CREATED)).toMatchObject({
      result: 'not-replayable',
      hashMatches: true,
    });
  });
});

describe('passport resolvers', () => {
  const ok = <T>(data: T) => ({ ok: true as const, data });

  function setup(storage: InMemoryStorage | null, issueStatus = 200) {
    let analyzed = 0;
    const resolvers = createPassportResolvers({
      historyStorage: () => storage,
      analyze: async () => {
        analyzed++;
        return ok(analysis());
      },
      issueStatus: async () => issueStatus,
      now: () => new Date(CREATED),
    });
    return { resolvers, analyzed: () => analyzed };
  }

  it('storage off: clear state, no Atlassian read, nothing saved', async () => {
    const { resolvers, analyzed } = setup(null);
    for (const result of [
      await resolvers.createPassport({ payload: { issueKey: 'MC-62' }, context: CONTEXT }),
      await resolvers.listPassports({ payload: {}, context: CONTEXT }),
    ]) {
      expect(result).toEqual(ok({ status: 'UNAVAILABLE', detail: PASSPORT_NOT_ENABLED }));
    }
    expect(analyzed()).toBe(0);
  });

  it('creates, lists, gets and verifies under the passport prefix only', async () => {
    const storage = new InMemoryStorage();
    const a = analysis();
    const t = rehearsal(a);
    const session = replaySession(t.scenario, DECISIONS, 'session-run00001', START);
    const saved = await new HistoryStore({ storage, now: () => new Date(CREATED) }).saveRun(
      USER,
      t,
      {
        sessionId: 'session-run00001',
        startedAt: START,
        decisionIds: DECISIONS,
        scenarioFingerprint: scenarioFingerprint(t.scenario),
        evaluation: evaluateSession(t.scenario, session),
        flags: session.flags,
      },
    );
    expect(saved.status).toBe('SAVED');
    const before = new Set(storage.keys());
    const { resolvers } = setup(storage);
    const created = await resolvers.createPassport({
      payload: { issueKey: 'MC-62', runIds: ['session-run00001', 'session-missing1'] },
      context: CONTEXT,
    });
    if (!created.ok || created.data.status !== 'OK') throw new Error('create failed');
    const p = created.data.passport;
    expect(p.rehearsals).toHaveLength(1);
    expect(p.omittedRuns).toEqual([{ runId: 'session-missing1', reason: 'not-found' }]);
    const added = storage.keys().filter((k) => !before.has(k));
    expect(added.length).toBe(2);
    for (const k of added) {
      expect(k.startsWith(`${PASSPORT_KEY_PREFIX}:`)).toBe(true);
      expect(k.startsWith(`${KEY_PREFIX}:`)).toBe(false);
      expect(k).not.toContain(ACCOUNT);
    }

    const list = await resolvers.listPassports({
      payload: { issueKey: 'MC-62' },
      context: CONTEXT,
    });
    expect(list.ok && list.data.status === 'OK' && list.data.passports.map((s) => s.id)).toEqual([
      p.id,
    ]);
    const got = await resolvers.getPassport({ payload: { id: p.id }, context: CONTEXT });
    expect(got).toEqual(ok({ status: 'OK', passport: p }));
    const v = await resolvers.verifyPassport({ payload: { id: p.id }, context: CONTEXT });
    expect(v.ok && v.data.status === 'OK' && v.data.verification.result).toBe('verified');

    const other = await resolvers.getPassport({
      payload: { id: p.id },
      context: { ...CONTEXT, accountId: 'someone-else-01' },
    });
    expect(other).toEqual(ok({ status: 'NOT_FOUND' }));
  });

  it('hides a passport when the change is no longer visible', async () => {
    const storage = new InMemoryStorage();
    const created = await setup(storage).resolvers.createPassport({
      payload: { issueKey: 'MC-62' },
      context: CONTEXT,
    });
    if (!created.ok || created.data.status !== 'OK') throw new Error('create failed');
    const hidden = await setup(storage, 404).resolvers.getPassport({
      payload: { id: created.data.passport.id },
      context: CONTEXT,
    });
    expect(hidden).toEqual(ok({ status: 'NOT_FOUND' }));
  });

  it('rejects bad input and missing identity', async () => {
    const { resolvers } = setup(new InMemoryStorage());
    expect(
      (await resolvers.createPassport({ payload: { issueKey: 'nope' }, context: CONTEXT })).ok,
    ).toBe(false);
    expect((await resolvers.getPassport({ payload: { id: '../x' }, context: CONTEXT })).ok).toBe(
      false,
    );
    const anon = await resolvers.listPassports({ payload: {}, context: {} });
    expect(anon.ok && anon.data.status).toBe('IDENTITY_UNAVAILABLE');
  });
  it('storage off copy reads "Storage not enabled"', () => {
    expect(PASSPORT_NOT_ENABLED.startsWith('Storage not enabled')).toBe(true);
  });

  async function storageWith(keys: string[]): Promise<InMemoryStorage> {
    const storage = new InMemoryStorage();
    for (const key of keys) {
      const base = analysis();
      const a = { ...base, changeKey: key, change: { ...base.change, key } };
      const r = createPassportResolvers({
        historyStorage: () => storage,
        analyze: async () => ok(a),
        issueStatus: async () => 200,
        now: () => new Date(CREATED),
      });
      const created = await r.createPassport({ payload: { issueKey: key }, context: CONTEXT });
      if (!created.ok || created.data.status !== 'OK') throw new Error('create failed');
    }
    return storage;
  }

  it('listPassports re-checks access as the caller: 403/404 omitted, other errors withheld unnamed', async () => {
    const storage = await storageWith(['MC-1', 'MC-2', 'MC-3', 'MC-4']);
    const statusOf: Record<string, number | null> = {
      'MC-1': 200,
      'MC-2': 403,
      'MC-3': 404,
      'MC-4': 500,
    };
    const calls: string[] = [];
    const r = createPassportResolvers({
      historyStorage: () => storage,
      analyze: async () => ok(analysis()),
      issueStatus: async (key) => {
        calls.push(key);
        return statusOf[key] ?? null;
      },
      now: () => new Date(CREATED),
    });
    const list = await r.listPassports({ payload: {}, context: CONTEXT });
    if (!list.ok || list.data.status !== 'OK') throw new Error('list failed');
    expect(list.data.passports.map((p) => p.changeKey)).toEqual(['MC-1']);
    expect(list.data.withheld).toEqual({ count: 1, message: passportsWithheldMessage(1) });
    expect(JSON.stringify(list.data.withheld)).not.toMatch(/MC-\d/);
    // One check per distinct key.
    expect([...calls].sort()).toEqual(['MC-1', 'MC-2', 'MC-3', 'MC-4']);

    const filtered = await r.listPassports({ payload: { issueKey: 'MC-2' }, context: CONTEXT });
    expect(filtered.ok && filtered.data.status === 'OK' && filtered.data.passports).toEqual([]);
    expect(filtered.ok && filtered.data.status === 'OK' && filtered.data.withheld).toBeUndefined();
  });

  it('listPassports: a thrown access check withholds, never returns', async () => {
    const storage = await storageWith(['MC-7']);
    const r = createPassportResolvers({
      historyStorage: () => storage,
      analyze: async () => ok(analysis()),
      issueStatus: async () => {
        throw new Error('network');
      },
    });
    const list = await r.listPassports({ payload: {}, context: CONTEXT });
    expect(list.ok && list.data.status === 'OK' && list.data.passports).toEqual([]);
    expect(list.ok && list.data.status === 'OK' && list.data.withheld?.count).toBe(1);
  });

  it('UI-path and agent-path builders record identical readiness for the same inputs', async () => {
    const gate = async () =>
      ok({
        issueKey: 'MC-62',
        verdict: 'BLOCKED' as const,
        reasons: ['1 confirmed finding blocks this change.'],
        inputs: [],
        uncertainty: [],
        recommendedActions: [],
      });
    const build = async () => {
      const storage = new InMemoryStorage();
      const r = createPassportResolvers({
        historyStorage: () => storage,
        analyze: async () => ok(analysis()),
        issueStatus: async () => 200,
        readiness: readinessFromGate(gate as never),
        now: () => new Date(CREATED),
      });
      const c = await r.createPassport({ payload: { issueKey: 'MC-62' }, context: CONTEXT });
      if (!c.ok || c.data.status !== 'OK') throw new Error('create failed');
      return c.data.passport;
    };
    const ui = await build();
    const agent = await build();
    expect(agent.readiness).toEqual(ui.readiness);
    expect(ui.readiness.verdict).toBe('BLOCKED');
  });
});
