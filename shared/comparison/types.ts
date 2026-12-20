import type { ExerciseEvaluation, SimulationScenario } from '../domain/types';
import type { SessionAuditRecord } from '../simulation/types';

/**
 * A saved rehearsal run as the comparison reads it: the existing history
 * shape (VerifiedRun) plus optional fields a newer run may carry. Anything
 * absent is shown as "not recorded"; nothing is inferred.
 */
export interface ComparableRun {
  runId: string;
  completedAt: string;
  scenario?: Pick<SimulationScenario, 'id' | 'title' | 'steps' | 'objectives' | 'origin'>;
  audit?: Pick<SessionAuditRecord, 'decisions'> &
    Partial<Pick<SessionAuditRecord, 'scenarioFingerprint'>>;
  evaluation?: ExerciseEvaluation | null;
  /** Optional digital-twin fields. */
  decisions?: { label: string; atMinute?: number }[];
  injectedFailures?: string[];
  objectives?: { label: string; status: 'met' | 'missed'; id?: string; target?: string }[];
  /**
   * Digital-twin identity. `baseScenarioId` names the scenario family a twin
   * was compiled from; `scenarioFingerprint` is the compiled scenario's
   * fingerprint (falls back to audit.scenarioFingerprint). `runbookFixed`
   * marks a twin compiled with the corrected runbook.
   */
  baseScenarioId?: string;
  scenarioFingerprint?: string;
  runbookFixed?: boolean;
  replayHash?: string;
  notifications?: string[];
  securityControls?: string[];
  assumptions?: string[];
}

export type ComparisonCell =
  { recorded: true; text: string; items?: string[] } | { recorded: false };

/**
 * better/worse only where the dimension has a direction (modelled time,
 * objectives met, outcome). `changed` is a neutral difference.
 * `not-comparable`: the runs are not like for like on this dimension, so no
 * direction is given (the factual values are still shown).
 */
export type DimensionChange =
  'better' | 'worse' | 'unchanged' | 'changed' | 'not-recorded' | 'not-comparable';

/**
 * Whether directional verdicts are allowed between two runs.
 * - `like-for-like`: same scenario (id and fingerprint), same objectives,
 *   same injected failures and assumptions.
 * - `runbook-fix`: the one explicit before/after case. Same base scenario,
 *   identical injected failures and assumptions, objectives with the same
 *   ids and targets; the first run used the stale runbook and the second
 *   the corrected one. Directions read as "after the runbook fix" in the
 *   model; they do not prove causation outside the model.
 * - `not-comparable`: anything else, including when identity is not recorded.
 */
export interface Comparability {
  status: 'like-for-like' | 'runbook-fix' | 'not-comparable';
  /** Plain reasons the runs are not like for like (empty when comparable). */
  reasons: string[];
}

export type DimensionId =
  | 'decisions'
  | 'restorationTime'
  | 'notifications'
  | 'securityControls'
  | 'objectives'
  | 'assumptions'
  | 'injectedFailures'
  | 'outcome';

export interface ComparisonDimension {
  id: DimensionId;
  label: string;
  left: ComparisonCell;
  right: ComparisonCell;
  change: DimensionChange;
  /** Plain-language note on what changed; never invents data. */
  note: string;
}

export interface RehearsalComparison {
  left: { runId: string; completedAt: string; title: string | null; replayHash: string | null };
  right: { runId: string; completedAt: string; title: string | null; replayHash: string | null };
  sameScenario: boolean | null;
  /** Optional for records produced before comparability existed. */
  comparability?: Comparability;
  dimensions: ComparisonDimension[];
  /** `not-comparable` is optional so records made before it existed still type-check. */
  summary: Record<Exclude<DimensionChange, 'not-comparable'>, DimensionId[]> &
    Partial<Record<'not-comparable', DimensionId[]>>;
}

export const NOT_RECORDED = 'Not recorded';

/** compareRehearsals resolver payload. */
export type CompareRehearsalsResponse =
  | { status: 'OK'; comparison: RehearsalComparison }
  | { status: 'SAME_RUN' }
  | { status: 'RUN_UNAVAILABLE'; side: 'left' | 'right'; reason: string };
