import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../shared/agents/storage';
import { analyzeChange } from '../shared/analysis';
import type { ChangeAnalysis, RunbookEvidence } from '../shared/analysis/types';
import type { SimulationScenario } from '../shared/domain/types';
import { HistoryStore, indexKey, runKey } from '../shared/history';
import type {
  HistoryIndex,
  HistoryUser,
  RunRecord,
  RunSubmission,
  TrustedScenario,
} from '../shared/history';
import { contentDigest } from '../shared/history/keys';
import { generateRehearsal } from '../shared/rehearsal/generate';
import { evaluateSession } from '../shared/simulation/engine';
import {
  canonicalJson,
  createAuditRecord,
  replaySession,
  scenarioFingerprint,
  verifyAuditRecord,
} from '../shared/simulation/replay';
import { change, RB_AUTH_STEPS, runbook } from './fixtures/analysis/cases';

/**
 * 4.0 replay and backward-compatibility guard (Agent I). Written against the
 * EXISTING replay and history modules so it passes before the 4.0 modules
 * (twin, comparison, passport) land, and fails if any of them breaks replay
 * determinism or stops pre-4.0 history records from reading back verified.
 * All data is synthetic (MC-62 demo texts); identifiers are fake.
 */

const AT = '2026-11-10T09:30:00.000Z';
const START = '2026-11-10T10:00:00.000Z';
const T0 = Date.parse('2026-11-10T12:00:00.000Z');
const COSTLY = ['follow-step', 'retry-step', 'notify-now', 'investigate-step', 'use-replacement'];
const QUICK = ['check-change', 'notify-now', 'use-replacement'];
const USER: HistoryUser = {
  installation: 'ari:cloud:jira::site/00000000-0000-4000-8000-000000000000',
  accountId: 'synthetic-user-1',
};

function mc62(): TrustedScenario {
  const rb: RunbookEvidence = {
    ...runbook('98305', '[DEMO] RB-AUTH-01 Customer sign-in recovery', RB_AUTH_STEPS),
    origin: 'live',
  };
  const analysis: ChangeAnalysis = analyzeChange(
    change(
      'MC-62',
      '[DEMO] Retire LegacyAuth backup SSO tenant',
      'Synthetic change for ScenarioForge testing.\n\nWe will decommission the LegacyAuth tenant on 30 November. NimbusID replaces LegacyAuth as the secondary identity provider.',
      { origin: 'live' },
    ),
    [rb],
    AT,
  );
  const r = generateRehearsal({
    analysis,
    findingId: analysis.findings[0]!.id,
    restoreTargetMinutes: 30,
  });
  if (!r.ok) throw new Error(r.message);
  return r.rehearsal;
}

function submit(scenario: SimulationScenario, decisions: string[], id: string): RunSubmission {
  const session = replaySession(scenario, decisions, id, START);
  return {
    sessionId: id,
    startedAt: START,
    decisionIds: decisions,
    scenarioFingerprint: scenarioFingerprint(scenario),
    evaluation: evaluateSession(scenario, session),
    flags: session.flags,
  };
}

describe('v4 replay determinism', () => {
  const { scenario } = mc62();

  it('same inputs replay to byte-identical sessions and fingerprints', () => {
    for (const path of [COSTLY, QUICK]) {
      const a = replaySession(scenario, path, 's', START);
      const b = replaySession(structuredClone(scenario), path, 's', START);
      expect(canonicalJson(a)).toBe(canonicalJson(b));
    }
    expect(scenarioFingerprint(scenario)).toBe(scenarioFingerprint(structuredClone(scenario)));
  });

  it('two different decision paths give different, individually verifiable outcomes', () => {
    const costly = createAuditRecord(scenario, replaySession(scenario, COSTLY, 'a', START));
    const fixed = createAuditRecord(scenario, replaySession(scenario, QUICK, 'b', START));
    expect(canonicalJson(costly.evaluation)).not.toBe(canonicalJson(fixed.evaluation));
    expect(verifyAuditRecord(costly, scenario)).toMatchObject({ ok: true });
    expect(verifyAuditRecord(fixed, scenario)).toMatchObject({ ok: true });
  });

  it('a schemaVersion 1 audit record survives a JSON round trip and still verifies', () => {
    const rec = createAuditRecord(scenario, replaySession(scenario, COSTLY, 'r', START));
    const old = JSON.parse(JSON.stringify(rec)) as typeof rec;
    expect(old.schemaVersion).toBe(1);
    expect(verifyAuditRecord(old, scenario).ok).toBe(true);
  });

  it('tampering is never verified (never a silent pass)', () => {
    const rec = createAuditRecord(scenario, replaySession(scenario, COSTLY, 'r', START));
    expect(verifyAuditRecord({ ...rec, elapsedMinutes: rec.elapsedMinutes + 1 }, scenario).ok).toBe(
      false,
    );
    expect(verifyAuditRecord(rec, { ...scenario, title: `${scenario.title} (edited)` }).ok).toBe(
      false,
    );
    expect(verifyAuditRecord({ ...rec, schemaVersion: 2 as unknown as 1 }, scenario).ok).toBe(
      false,
    );
  });
});

describe('v4 history backward compatibility', () => {
  async function saved() {
    const storage = new InMemoryStorage();
    const store = new HistoryStore({ storage, now: () => new Date(T0) });
    const rehearsal = mc62();
    const res = await store.saveRun(USER, rehearsal, submit(rehearsal.scenario, COSTLY, 's1'));
    expect(res.status).toBe('SAVED');
    return { storage, store };
  }

  it('a pre-4.0 run record (no 4.0 fields) reads back verified', async () => {
    const { store } = await saved();
    const got = await store.getRun(USER, 's1');
    expect(got.status).toBe('OK');
  });

  it('a stored run round-tripped through JSON (as Forge storage does) still reads back', async () => {
    const { storage, store } = await saved();
    for (const key of [runKey(USER, 's1'), indexKey(USER)]) {
      const cur = (await storage.get<unknown>(key))!;
      const copy = JSON.parse(JSON.stringify(cur.value)) as unknown;
      expect((await storage.set(key, copy, cur.version)).ok).toBe(true);
    }
    expect((await store.getRun(USER, 's1')).status).toBe('OK');
    const list = await store.listRuns(USER);
    expect(list.status).toBe('OK');
  });

  it('an edited run record is not reported as verified, even with a consistent digest', async () => {
    const { storage, store } = await saved();
    const key = runKey(USER, 's1');
    const cur = (await storage.get<RunRecord>(key))!;
    const value = structuredClone(cur.value);
    value.audit.elapsedMinutes += 1;
    await storage.set(key, value, cur.version);
    const idx = (await storage.get<HistoryIndex>(indexKey(USER)))!;
    idx.value.entries.find((e) => e.id === 's1')!.digest = contentDigest(value);
    await storage.set(indexKey(USER), idx.value, idx.version);
    expect((await store.getRun(USER, 's1')).status).toBe('TAMPERED');
  });
});
