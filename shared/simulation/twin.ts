import type { Decision, ExerciseSession, SimulationScenario } from '../domain/types';
import { sha256Hex } from '../remediation/sha256';
import { SimulationError } from './engine';
import { applyRemediations } from './remediation';
import { canonicalJson, replaySession, scenarioFingerprint } from './replay';
import { scoreSession } from './scoring';
import { authBackupRetiredScenario } from './scenarios/authBackupRetired';
import { authBackupRetiredRemediation } from './scenarios/authBackupRetiredRemediation';
import { TWIN_PRESETS } from './scenarios/mc62Twin';
import type { FailureMode, ScenarioPreset, SessionScore } from './types';

export { TWIN_PRESETS };
export type { FailureMode, ScenarioPreset };

/**
 * Recovery digital twin: the synthetic MC-62 rehearsal (LegacyAuth retired,
 * NimbusID secondary) compiled with injected failure modes, then played
 * through the same deterministic engine as every other rehearsal.
 *
 * Every outcome is modelled by fixed rules on a simulated clock, never
 * observed. The only variable input besides the configuration and decisions
 * is an integer seed, which picks injected delays from fixed ranges with a
 * seeded PRNG. Same config + seed + decisions => identical outcome and hash.
 */

export const FAILURE_MODES = [
  'idp-failure',
  'unavailable-responder',
  'failed-fallback',
  'delayed-notification',
  'dependency-failure',
  'security-conflict',
] as const satisfies readonly FailureMode[];

export const FAILURE_MODE_LABELS: Record<FailureMode, { label: string; detail: string }> = {
  'idp-failure': {
    label: 'Identity provider failure',
    detail: 'The primary IdP outage runs longer, so waiting for it costs more time.',
  },
  'unavailable-responder': {
    label: 'Unavailable responder',
    detail: 'The on-call responder does not acknowledge the first page.',
  },
  'failed-fallback': {
    label: 'Failed fallback',
    detail: 'The first NimbusID promotion attempt fails and has to be repeated.',
  },
  'delayed-notification': {
    label: 'Delayed notification',
    detail: 'The status page tool is slow, so stakeholder updates land late.',
  },
  'dependency-failure': {
    label: 'Dependency failure',
    detail: 'The session store is degraded, slowing every path that restores sign-in.',
  },
  'security-conflict': {
    label: 'Security conflict',
    detail: 'The NimbusID fallback asks for MFA to be disabled before it will accept sign-ins.',
  },
};

/** Inclusive [min, max] minutes for each injected delay; the seed picks within it. */
const DELAY_RANGES: Record<FailureMode, [number, number]> = {
  'idp-failure': [15, 25],
  'unavailable-responder': [8, 12],
  'failed-fallback': [10, 14],
  'delayed-notification': [10, 15],
  'dependency-failure': [4, 7],
  // The conflict is a decision point, not a delay; the range is unused but keeps the draw order fixed.
  'security-conflict': [0, 0],
};

export interface TwinConfig {
  presetId: string;
  /** Overrides the preset's injections when given. Order and duplicates do not matter. */
  injections?: readonly FailureMode[];
}

export const TWIN_SEED_MAX = 0xffffffff;

export function findPreset(presetId: string): ScenarioPreset {
  const preset = TWIN_PRESETS.find((p) => p.id === presetId);
  if (!preset) throw new SimulationError(`Unknown twin preset ${presetId}.`);
  return preset;
}

export function isFailureMode(value: unknown): value is FailureMode {
  return typeof value === 'string' && (FAILURE_MODES as readonly string[]).includes(value);
}

/** Injections in canonical order, without duplicates. */
export function resolveInjections(config: TwinConfig): FailureMode[] {
  const chosen = new Set(config.injections ?? findPreset(config.presetId).injections);
  for (const mode of chosen) {
    if (!isFailureMode(mode)) throw new SimulationError(`Unknown failure mode ${String(mode)}.`);
  }
  return FAILURE_MODES.filter((m) => chosen.has(m));
}

function checkSeed(seed: number): void {
  if (!Number.isInteger(seed) || seed < 0 || seed > TWIN_SEED_MAX) {
    throw new SimulationError('Twin seed must be a whole number from 0 to 4294967295.');
  }
}

/** mulberry32: small, fast, deterministic 32-bit PRNG. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Injected delay per failure mode for a seed. Every mode draws in a fixed
 * order whether or not it is enabled, so toggling one injection never moves
 * another's delay.
 */
export function twinDelays(seed: number): Record<FailureMode, number> {
  checkSeed(seed);
  const next = prng(seed);
  const out = {} as Record<FailureMode, number>;
  for (const mode of FAILURE_MODES) {
    const [min, max] = DELAY_RANGES[mode];
    out[mode] = min + Math.floor(next() * (max - min + 1));
  }
  return out;
}

const MODELLED = 'Modelled: ';
/** Decisions that promote NimbusID: the fallback path. */
const FALLBACK_DECISIONS = new Set(['activate-nimbus', 'follow-runbook']);
const WAIT_DECISIONS = new Set(['wait-primary', 'wait-primary-uninformed']);

function sets(decision: Decision, flag: string): boolean {
  return (decision.consequence.setFlags ?? []).includes(flag);
}

function isFallback(decision: Decision): boolean {
  return FALLBACK_DECISIONS.has(decision.id) && sets(decision, 'loginRestored');
}

function delay(decision: Decision, minutes: number, note: string): void {
  decision.consequence.minutes += minutes;
  decision.consequence.narrative = `${decision.consequence.narrative} ${MODELLED}${note}`;
  if (decision.consequence.assessment === 'effective' && minutes >= 10) {
    decision.consequence.assessment = 'neutral';
  }
}

/**
 * Identity of a saved twin run, derived on the server from the validated
 * twin config. Lets comparison judge like-for-like without trusting the
 * browser. Not part of the scenario, so fingerprints are unchanged.
 */
export interface TwinDescriptor {
  presetId: string;
  /** The base demo scenario the twin was compiled from. */
  baseScenarioId: string;
  runbookFixed: boolean;
  /** Resolved injections, sorted. */
  injections: FailureMode[];
  seed: number;
}

export function twinDescriptor(config: TwinConfig, seed: number): TwinDescriptor {
  checkSeed(seed);
  const preset = findPreset(config.presetId);
  return {
    presetId: preset.id,
    baseScenarioId: authBackupRetiredScenario.id,
    runbookFixed: preset.runbookFixed,
    injections: [...resolveInjections(config)].sort(),
    seed,
  };
}

/** Twin scenario id for a preset; the base demo id is never reused. */
export function twinScenarioId(presetId: string): string {
  return `twin-${presetId}`;
}

/**
 * Builds the scenario a twin run plays. Pure: the same config and seed always
 * give the same scenario (and so the same fingerprint).
 */
export function compileTwinScenario(config: TwinConfig, seed: number): SimulationScenario {
  const preset = findPreset(config.presetId);
  const injections = resolveInjections(config);
  const delays = twinDelays(seed);
  const base = preset.runbookFixed
    ? applyRemediations(authBackupRetiredScenario, authBackupRetiredRemediation, ['rem-runbook'])
    : structuredClone(authBackupRetiredScenario);

  // Retarget the synthetic change at MC-62; still demo data, labelled as such.
  const scenario = JSON.parse(
    JSON.stringify(base).split('DEMO-CHG-101').join('MC-62'),
  ) as SimulationScenario;
  scenario.id = twinScenarioId(preset.id);
  scenario.title = `Digital twin: ${preset.title}`;
  scenario.summary = `${preset.summary} Synthetic twin; outcomes are modelled, not observed.`;
  scenario.remediation = [];

  const on = new Set(injections);
  const allDecisions = () => Object.values(scenario.steps).flatMap((s) => s.decisions);

  if (on.has('unavailable-responder')) {
    const d = delays['unavailable-responder'];
    for (const decision of scenario.steps[scenario.startStepId]!.decisions) {
      delay(decision, d, `the on-call responder acknowledged the page ${d} min late.`);
    }
  }
  if (on.has('idp-failure')) {
    const d = delays['idp-failure'];
    for (const decision of allDecisions()) {
      if (WAIT_DECISIONS.has(decision.id)) {
        delay(decision, d, `the primary IdP outage ran ${d} min longer.`);
      }
    }
  }
  if (on.has('failed-fallback')) {
    const d = delays['failed-fallback'];
    for (const decision of allDecisions()) {
      if (isFallback(decision)) {
        delay(decision, d, `the first NimbusID promotion failed; the retry took ${d} min.`);
      }
    }
  }
  if (on.has('delayed-notification')) {
    const d = delays['delayed-notification'];
    for (const decision of allDecisions()) {
      if (sets(decision, 'stakeholdersNotified')) {
        delay(decision, d, `the status page tool was slow; the update went out ${d} min later.`);
      }
    }
  }
  if (on.has('dependency-failure')) {
    const d = delays['dependency-failure'];
    for (const decision of allDecisions()) {
      if (sets(decision, 'loginRestored') && !sets(decision, 'securityBypassed')) {
        delay(decision, d, `the degraded session store added ${d} min before sign-in held.`);
      }
    }
  }
  if (on.has('security-conflict')) {
    for (const step of Object.values(scenario.steps)) {
      for (const decision of step.decisions) {
        if (!isFallback(decision)) continue;
        const conflictId = `mfa-conflict-${decision.id}`;
        const continueTo = decision.next;
        decision.consequence.setFlags = (decision.consequence.setFlags ?? []).filter(
          (f) => f !== 'loginRestored',
        );
        decision.consequence.narrative = `${decision.consequence.narrative} ${MODELLED}NimbusID refuses sign-ins until MFA enrolment is resolved.`;
        decision.next = conflictId;
        delete decision.nextIfFlag;
        scenario.steps[conflictId] = {
          id: conflictId,
          title: 'Security conflict: MFA',
          situation:
            'NimbusID will only accept sign-ins if MFA enforcement is disabled for the tenant. ' +
            'The break-glass MFA path keeps the control but takes longer. What do you do?',
          decisions: [
            {
              id: 'disable-mfa',
              label: 'Disable MFA enforcement to restore sign-in now',
              consequence: {
                minutes: 1,
                setFlags: ['securityBypassed', 'loginRestored'],
                narrative: `${MODELLED}sign-in returns, but customer accounts are exposed without MFA.`,
                evidenceIds: [],
                assessment: 'harmful',
              },
              next: continueTo,
            },
            {
              id: 'break-glass-mfa',
              label: 'Use the break-glass MFA enrolment path',
              consequence: {
                minutes: 3,
                setFlags: ['loginRestored'],
                narrative: `${MODELLED}MFA stays enforced; NimbusID accepts sign-ins after the break-glass enrolment.`,
                evidenceIds: [],
                assessment: 'effective',
              },
              next: continueTo,
            },
          ],
        };
      }
    }
  }
  return scenario;
}

/** Objective scoring for a completed twin run. */
export interface TwinScore {
  /** Simulated minute sign-in was restored, or null if never. */
  restoreMinute: number | null;
  restoreTarget: number | null;
  restoreOnTime: boolean;
  notifyMinute: number | null;
  notifyTarget: number | null;
  notifiedOnTime: boolean;
  securityPreserved: boolean;
  /** Every scenario objective met. */
  passed: boolean;
  session: SessionScore;
}

export function scoreTwin(scenario: SimulationScenario, session: ExerciseSession): TwinScore {
  const detail = scoreSession(scenario, session);
  const byId = (id: string) => detail.objectives.find((o) => o.objectiveId === id);
  const restore = byId('obj-restore');
  const notify = byId('obj-notify');
  const security = byId('obj-security');
  return {
    restoreMinute: restore?.flagSetAt ?? null,
    restoreTarget: restore?.targetMinutes ?? null,
    restoreOnTime: restore?.status === 'met',
    notifyMinute: notify?.flagSetAt ?? null,
    notifyTarget: notify?.targetMinutes ?? null,
    notifiedOnTime: notify?.status === 'met',
    securityPreserved: security?.status === 'met',
    passed: detail.metCount === detail.totalCount,
    session: detail,
  };
}

export interface TwinOutcome {
  presetId: string;
  injections: FailureMode[];
  seed: number;
  delays: Record<FailureMode, number>;
  scenario: SimulationScenario;
  session: ExerciseSession;
  /** Null until the run reaches its end. */
  score: TwinScore | null;
  /**
   * SHA-256 over the canonical config, seed, scenario fingerprint, decision
   * trail, flags and objective statuses. Session id and start time are left
   * out, so a reproduced run gives the same hash.
   */
  replayHash: string;
}

export interface RunTwinOptions {
  sessionId?: string;
  startedAt?: string;
}

/** Fixed defaults keep `runTwin` pure when no session identity is supplied. */
const DEFAULT_SESSION_ID = 'twin-session';
const DEFAULT_STARTED_AT = '2026-01-01T00:00:00.000Z';

export function twinReplayHash(
  presetId: string,
  injections: readonly FailureMode[],
  seed: number,
  scenario: SimulationScenario,
  session: ExerciseSession,
  score: TwinScore | null,
): string {
  return sha256Hex(
    canonicalJson({
      presetId,
      injections,
      seed,
      scenario: scenarioFingerprint(scenario),
      decisions: session.decisions,
      flags: session.flags,
      elapsedMinutes: session.elapsedMinutes,
      status: session.status,
      objectives: score?.session.objectives.map((o) => [o.objectiveId, o.status]) ?? null,
    }),
  );
}

/** Compiles the twin and replays `decisions` through the deterministic engine. */
export function runTwin(
  config: TwinConfig,
  decisions: readonly string[],
  seed: number,
  options: RunTwinOptions = {},
): TwinOutcome {
  const injections = resolveInjections(config);
  const scenario = compileTwinScenario(config, seed);
  const session = replaySession(
    scenario,
    decisions,
    options.sessionId ?? DEFAULT_SESSION_ID,
    options.startedAt ?? DEFAULT_STARTED_AT,
  );
  const score = session.status === 'completed' ? scoreTwin(scenario, session) : null;
  return {
    presetId: config.presetId,
    injections,
    seed,
    delays: twinDelays(seed),
    scenario,
    session,
    score,
    replayHash: twinReplayHash(config.presetId, injections, seed, scenario, session, score),
  };
}
