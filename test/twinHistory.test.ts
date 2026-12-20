import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../shared/agents/storage';
import { compareRehearsalRuns } from '../shared/comparison';
import type { SimulationScenario } from '../shared/domain/types';
import { HistoryStore, indexKey, runKey } from '../shared/history';
import type { HistoryIndex, HistoryUser, RunRecord, RunSubmission } from '../shared/history';
import { contentDigest } from '../shared/history/keys';
import { evaluateSession } from '../shared/simulation/engine';
import { replaySession, scenarioFingerprint } from '../shared/simulation/replay';
import { authBackupRetiredScenario } from '../shared/simulation/scenarios/authBackupRetired';
import {
  compileTwinScenario,
  findPreset,
  runTwin,
  TWIN_PRESETS,
  twinDescriptor,
} from '../shared/simulation/twin';
import { toComparableRun } from '../src/history/compare';

const START = '2026-11-10T10:00:00.000Z';
const USER: HistoryUser = { installation: 'ari:cloud:jira::site/test', accountId: 'acc-1' };
const BASE = 'mc62-baseline-gap';
const SAME = 'mc62-fixed-runbook-same-failures';
const FIXED = 'mc62-fixed-runbook';

function submit(
  scenario: SimulationScenario,
  decisions: string[],
  sessionId: string,
): RunSubmission {
  const session = replaySession(scenario, decisions, sessionId, START);
  return {
    sessionId,
    startedAt: START,
    decisionIds: decisions,
    scenarioFingerprint: scenarioFingerprint(scenario),
    evaluation: evaluateSession(scenario, session),
    flags: session.flags,
  };
}

async function saveTwin(store: HistoryStore, presetId: string, id: string, withTwin = true) {
  const preset = findPreset(presetId);
  const scenario = compileTwinScenario({ presetId }, 62);
  const trusted = {
    scenario,
    remediation: null,
    provenance: null,
    ...(withTwin ? { twin: twinDescriptor({ presetId }, 62) } : {}),
  };
  const saved = await store.saveRun(USER, trusted, submit(scenario, [...preset.presetPath], id));
  expect(saved.status).toBe('SAVED');
  const got = await store.getRun(USER, id);
  if (got.status !== 'OK') throw new Error(`run ${id} not OK: ${JSON.stringify(got)}`);
  return got.run;
}

describe('twin presets', () => {
  it('the same-failures preset mirrors the baseline injections and meets objectives', () => {
    const p = findPreset(SAME);
    expect(p.runbookFixed).toBe(true);
    expect(p.injections).toEqual(findPreset(BASE).injections);
    const out = runTwin({ presetId: SAME }, p.presetPath, p.defaultSeed);
    expect(out.session.status).toBe('completed');
    expect(out.score!.session.objectives.every((o) => o.status === 'met')).toBe(true);
    expect(TWIN_PRESETS.map((t) => t.id)).toEqual([
      BASE,
      'mc62-idp-outage-unavailable-responder',
      FIXED,
      SAME,
    ]);
  });

  it('the descriptor is derived from the preset, with sorted injections', () => {
    expect(
      twinDescriptor({ presetId: FIXED, injections: ['security-conflict', 'idp-failure'] }, 7),
    ).toEqual({
      presetId: FIXED,
      baseScenarioId: authBackupRetiredScenario.id,
      runbookFixed: true,
      injections: ['idp-failure', 'security-conflict'],
      seed: 7,
    });
  });
});

describe('twin identity in history', () => {
  it('a saved twin run carries its descriptor on the verified run', async () => {
    const store = new HistoryStore({ storage: new InMemoryStorage() });
    const run = await saveTwin(store, BASE, 'session-a');
    expect(run.twin).toEqual(twinDescriptor({ presetId: BASE }, 62));
  });

  it('an older record without a twin descriptor still reads and verifies', async () => {
    const store = new HistoryStore({ storage: new InMemoryStorage() });
    const run = await saveTwin(store, BASE, 'session-old', false);
    expect(run.twin).toBeUndefined();
    expect(run.evaluation.totalCount).toBeGreaterThan(0);
  });

  it('a twin descriptor edited in storage (digest fixed up) is TAMPERED', async () => {
    const storage = new InMemoryStorage();
    const store = new HistoryStore({ storage });
    await saveTwin(store, BASE, 'session-t');
    const key = runKey(USER, 'session-t');
    const rec = (await storage.get<RunRecord>(key))!;
    rec.value.twin = { ...rec.value.twin!, runbookFixed: true };
    await storage.set(key, rec.value, rec.version);
    const idx = (await storage.get<HistoryIndex>(indexKey(USER)))!;
    idx.value.entries.find((e) => e.id === 'session-t')!.digest = contentDigest(rec.value);
    await storage.set(indexKey(USER), idx.value, idx.version);
    expect((await store.getRun(USER, 'session-t')).status).toBe('TAMPERED');
  });
});

describe('twin comparability', () => {
  it('baseline vs corrected runbook with the same failures is a runbook-fix pair', async () => {
    const store = new HistoryStore({ storage: new InMemoryStorage() });
    const left = await saveTwin(store, BASE, 'session-l');
    const right = await saveTwin(store, SAME, 'session-r');
    const c = compareRehearsalRuns(toComparableRun(left), toComparableRun(right));
    expect(c.comparability?.status).toBe('runbook-fix');
  });

  it('baseline vs mc62-fixed-runbook (different injections) is not comparable', async () => {
    const store = new HistoryStore({ storage: new InMemoryStorage() });
    const left = await saveTwin(store, BASE, 'session-l');
    const right = await saveTwin(store, FIXED, 'session-r');
    const c = compareRehearsalRuns(toComparableRun(left), toComparableRun(right));
    expect(c.comparability?.status).toBe('not-comparable');
    expect(c.comparability?.reasons).toContain('The injected failures differ.');
  });

  it('runs without a descriptor get no twin fields', async () => {
    const store = new HistoryStore({ storage: new InMemoryStorage() });
    const run = await saveTwin(store, BASE, 'session-n', false);
    const mapped = toComparableRun(run);
    expect(mapped.baseScenarioId).toBeUndefined();
    expect(mapped.injectedFailures).toBeUndefined();
    expect(mapped.assumptions).toBeUndefined();
  });
});
