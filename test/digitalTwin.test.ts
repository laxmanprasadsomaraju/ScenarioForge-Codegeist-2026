import { describe, expect, it } from 'vitest';
import { canonicalJson, replaySession, scenarioFingerprint } from '../shared/simulation/replay';
import { evaluateSession, validateScenario } from '../shared/simulation/engine';
import { authBackupRetiredScenario as DEMO } from '../shared/simulation/scenarios/authBackupRetired';
import {
  compileTwinScenario,
  FAILURE_MODES,
  resolveInjections,
  runTwin,
  TWIN_PRESETS,
  twinDelays,
  type FailureMode,
} from '../shared/simulation/twin';
import { parseSource } from '../src/history/resolvers';

const BASE = 'mc62-baseline-gap';
const FIXED = 'mc62-fixed-runbook';
const OPTIMAL = ['check-changes', 'notify-now', 'activate-nimbus'];

function minutesOf(presetId: string, injections: FailureMode[], decisionId: string, seed = 7) {
  const scenario = compileTwinScenario({ presetId, injections }, seed);
  for (const step of Object.values(scenario.steps)) {
    const d = step.decisions.find((x) => x.id === decisionId);
    if (d) return d.consequence.minutes;
  }
  throw new Error(`no decision ${decisionId}`);
}

describe('digital twin presets', () => {
  it('exports at least three valid MC-62 presets', () => {
    expect(TWIN_PRESETS.length).toBeGreaterThanOrEqual(3);
    for (const p of TWIN_PRESETS) {
      expect(p.changeKey).toBe('MC-62');
      expect(p.origin).toBe('demo');
      const scenario = compileTwinScenario({ presetId: p.id }, p.defaultSeed);
      expect(validateScenario(scenario)).toEqual([]);
      expect(scenario.origin).toBe('demo');
      expect(JSON.stringify(scenario)).not.toContain('DEMO-CHG-101');
    }
  });

  it('each preset path reaches its authored outcome', () => {
    for (const p of TWIN_PRESETS) {
      const out = runTwin({ presetId: p.id }, p.presetPath, p.defaultSeed);
      expect(out.session.status).toBe('completed');
      expect(out.score!.passed).toBe(p.expected === 'meets-objectives');
    }
  });

  it('the baseline gap fails objectives and the fixed runbook passes them', () => {
    const fail = TWIN_PRESETS.find((p) => p.id === BASE)!;
    const pass = TWIN_PRESETS.find((p) => p.id === FIXED)!;
    const a = runTwin({ presetId: fail.id }, fail.presetPath, 62);
    const b = runTwin({ presetId: pass.id }, pass.presetPath, 62);
    expect(a.score!.restoreOnTime).toBe(false);
    expect(b.score).toMatchObject({
      restoreOnTime: true,
      notifiedOnTime: true,
      securityPreserved: true,
      passed: true,
    });
    expect(a.replayHash).not.toBe(b.replayHash);
  });
});

describe('failure modes', () => {
  const seed = 7;
  const delays = twinDelays(seed);

  it('draws each delay from its fixed range, independent of other injections', () => {
    expect(delays['idp-failure']).toBeGreaterThanOrEqual(15);
    expect(delays['idp-failure']).toBeLessThanOrEqual(25);
    expect(delays['unavailable-responder']).toBeGreaterThanOrEqual(8);
    expect(twinDelays(seed)).toEqual(delays);
  });

  it('identity-provider failure lengthens waiting for the primary IdP', () => {
    expect(minutesOf(BASE, ['idp-failure'], 'wait-primary')).toBe(35 + delays['idp-failure']);
    expect(minutesOf(BASE, [], 'wait-primary')).toBe(35);
  });

  it('unavailable responder delays every first action', () => {
    for (const id of ['follow-runbook', 'check-changes', 'bypass-sso']) {
      expect(minutesOf(BASE, ['unavailable-responder'], id)).toBe(
        minutesOf(BASE, [], id) + delays['unavailable-responder'],
      );
    }
  });

  it('failed fallback slows the NimbusID promotion', () => {
    expect(minutesOf(BASE, ['failed-fallback'], 'activate-nimbus')).toBe(
      8 + delays['failed-fallback'],
    );
    const out = runTwin({ presetId: BASE, injections: ['failed-fallback'] }, OPTIMAL, seed);
    expect(out.score!.restoreMinute).toBe(16 + delays['failed-fallback']);
  });

  it('delayed notification makes stakeholder updates late', () => {
    const on = runTwin({ presetId: BASE, injections: ['delayed-notification'] }, OPTIMAL, seed);
    const off = runTwin({ presetId: BASE, injections: [] }, OPTIMAL, seed);
    expect(off.score!.notifiedOnTime).toBe(true);
    expect(on.score!.notifyMinute).toBe(off.score!.notifyMinute! + delays['delayed-notification']);
    expect(on.score!.notifiedOnTime).toBe(false);
  });

  it('dependency failure slows every non-bypass restore path', () => {
    const d = delays['dependency-failure'];
    expect(minutesOf(BASE, ['dependency-failure'], 'activate-nimbus')).toBe(8 + d);
    expect(minutesOf(BASE, ['dependency-failure'], 'wait-primary')).toBe(35 + d);
    expect(minutesOf(BASE, ['dependency-failure'], 'emergency-bypass')).toBe(4);
  });

  it('security conflict adds an MFA decision point whose options branch the outcome', () => {
    const scenario = compileTwinScenario(
      { presetId: BASE, injections: ['security-conflict'] },
      seed,
    );
    const conflict = scenario.steps['mfa-conflict-activate-nimbus']!;
    expect(conflict.decisions.map((d) => d.id)).toEqual(['disable-mfa', 'break-glass-mfa']);
    const cfg = { presetId: BASE, injections: ['security-conflict'] as FailureMode[] };
    const fast = runTwin(cfg, [...OPTIMAL, 'disable-mfa'], seed);
    const safe = runTwin(cfg, [...OPTIMAL, 'break-glass-mfa'], seed);
    expect(fast.score!.securityPreserved).toBe(false);
    expect(safe.score!.securityPreserved).toBe(true);
    expect(fast.score!.restoreMinute).toBeLessThan(safe.score!.restoreMinute!);
  });

  it('rejects unknown failure modes and bad seeds', () => {
    expect(() =>
      resolveInjections({ presetId: BASE, injections: ['nope' as FailureMode] }),
    ).toThrow();
    expect(() => twinDelays(-1)).toThrow();
    expect(() => twinDelays(1.5)).toThrow();
    expect(() => compileTwinScenario({ presetId: 'missing' }, 1)).toThrow();
  });
});

describe('reproducibility', () => {
  const preset = TWIN_PRESETS.find((p) => p.id === 'mc62-idp-outage-unavailable-responder')!;

  it('same config, seed and decisions give an identical outcome and hash', () => {
    const a = runTwin({ presetId: preset.id }, preset.presetPath, 1234);
    const b = runTwin({ presetId: preset.id }, preset.presetPath, 1234, {
      sessionId: 'session-other',
      startedAt: '2026-11-18T00:00:00.000Z',
    });
    expect(a.replayHash).toMatch(/^[0-9a-f]{64}$/);
    expect(b.replayHash).toBe(a.replayHash);
    expect(canonicalJson(b.score!.session.objectives)).toBe(
      canonicalJson(a.score!.session.objectives),
    );
    expect(scenarioFingerprint(a.scenario)).toBe(scenarioFingerprint(b.scenario));
  });

  it('injection order does not change the outcome', () => {
    const modes = [...FAILURE_MODES];
    const a = runTwin({ presetId: BASE, injections: modes }, OPTIMAL.concat('break-glass-mfa'), 3);
    const b = runTwin(
      { presetId: BASE, injections: [...modes].reverse() },
      OPTIMAL.concat('break-glass-mfa'),
      3,
    );
    expect(b.replayHash).toBe(a.replayHash);
  });

  it('different decisions give a different outcome', () => {
    const a = runTwin({ presetId: BASE }, OPTIMAL, 62);
    const b = runTwin({ presetId: BASE }, TWIN_PRESETS[0]!.presetPath, 62);
    expect(a.score!.passed).not.toBe(b.score!.passed);
    expect(a.replayHash).not.toBe(b.replayHash);
  });

  it('a different seed changes injected delays and the hash', () => {
    const seeds = [1, 2, 3, 4, 5].map((s) => twinDelays(s)['idp-failure']);
    expect(new Set(seeds).size).toBeGreaterThan(1);
    const a = runTwin({ presetId: BASE }, TWIN_PRESETS[0]!.presetPath, 1);
    const b = runTwin({ presetId: BASE }, TWIN_PRESETS[0]!.presetPath, 2);
    expect(a.replayHash).not.toBe(b.replayHash);
  });

  it('incomplete runs have no score but still hash deterministically', () => {
    const a = runTwin({ presetId: BASE }, ['check-changes'], 9);
    expect(a.score).toBeNull();
    expect(runTwin({ presetId: BASE }, ['check-changes'], 9).replayHash).toBe(a.replayHash);
  });
});

describe('existing rehearsals are unchanged', () => {
  it('the base demo scenario is not mutated by compiling twins', () => {
    const before = scenarioFingerprint(DEMO);
    for (const p of TWIN_PRESETS)
      compileTwinScenario({ presetId: p.id, injections: [...FAILURE_MODES] }, 5);
    expect(scenarioFingerprint(DEMO)).toBe(before);
  });

  it('the demo optimal path still meets 4/4 at T+16', () => {
    const session = replaySession(DEMO, OPTIMAL, 'session-demo', '2026-01-01T00:00:00.000Z');
    const evaluation = evaluateSession(DEMO, session);
    expect(evaluation.metCount).toBe(4);
    expect(session.elapsedMinutes).toBe(16);
  });
});

describe('history source parsing', () => {
  it('accepts a twin ref on the demo source and rejects bad ones', () => {
    const ok = parseSource({
      kind: 'demo',
      scenarioId: DEMO.id,
      twin: { presetId: BASE, injections: ['idp-failure'], seed: 62 },
    });
    expect(ok).toEqual({
      ok: true,
      value: {
        kind: 'demo',
        scenarioId: DEMO.id,
        twin: { presetId: BASE, injections: ['idp-failure'], seed: 62 },
      },
    });
    expect(parseSource({ kind: 'demo', scenarioId: DEMO.id })).toEqual({
      ok: true,
      value: { kind: 'demo', scenarioId: DEMO.id },
    });
    for (const twin of [
      { presetId: 'x', injections: [], seed: 1 },
      { presetId: BASE, injections: ['bad'], seed: 1 },
      { presetId: BASE, injections: ['idp-failure', 'idp-failure'], seed: 1 },
      { presetId: BASE, injections: [], seed: -1 },
      'nope',
    ]) {
      expect(parseSource({ kind: 'demo', scenarioId: DEMO.id, twin }).ok).toBe(false);
    }
  });
});
