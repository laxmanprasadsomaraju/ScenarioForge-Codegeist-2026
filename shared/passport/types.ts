import type { AnalysisStatus } from '../analysis/types';
import type { DataOrigin, SimulationScenario } from '../domain/types';
import type { SectionStateKind } from '../graph/twgIntelView';

/**
 * Recovery Evidence Passport: one versioned, hashable record of what
 * ScenarioForge read, found and rehearsed for one Jira change.
 *
 * - Findings and verdicts come from the deterministic engine only.
 * - No person ARIs, account ids, emails or names are stored; Teamwork Graph
 *   coverage is section states only.
 * - Demo content is labelled synthetic; it is never presented as observed.
 * - `contentHash` is SHA-256 over the canonical JSON of the record without
 *   `contentHash`. It detects edits; it is not a signature.
 */

export const PASSPORT_SCHEMA_VERSION = 1 as const;

/** Verdict produced by the readiness gate, typed loosely on purpose. */
export interface ReadinessVerdictInput {
  verdict: 'READY' | 'NEEDS REVIEW' | 'BLOCKED' | 'UNKNOWN';
  reasons: string[];
}

export type PassportReadiness =
  | { status: 'assessed'; verdict: ReadinessVerdictInput['verdict']; reasons: string[] }
  | { status: 'not-assessed'; verdict: 'NOT ASSESSED'; reasons: string[] };

export interface PassportSectionState {
  state: SectionStateKind;
  reason: string;
}

export type PassportTeamworkGraph =
  | { status: 'assessed'; sections: Record<string, PassportSectionState> }
  | { status: 'not-assessed'; reason: string; sections: Record<string, never> };

export interface PassportChange {
  key: string;
  summary: string;
  browsePath: string;
  updated: string | null;
  /** When ScenarioForge read the change for this passport. */
  readAt: string;
}

export interface PassportQuotedStep {
  order: number;
  /** Verbatim step text from the runbook. */
  quote: string;
}

export interface PassportRunbook {
  pageId: string;
  title: string;
  webuiPath: string | null;
  stepSource: 'ordered-list' | 'none';
  quotedSteps: PassportQuotedStep[];
}

export interface PassportFindingEvidence {
  kind: string;
  title: string;
  excerpt: string | null;
}

export interface PassportFinding {
  id: string;
  confidence: 'confirmed' | 'suspected';
  pageId: string;
  pageTitle: string;
  stepOrder: number;
  subject: string;
  explanation: string;
  evidence: PassportFindingEvidence[];
}

export interface PassportAnalysis {
  status: AnalysisStatus;
  notAssessedReason: string | null;
  analyzedAt: string;
  pagesFound: number;
  pagesRead: number;
  pagesSkipped: number;
}

/** Everything needed to re-run the deterministic replay. */
export interface PassportReplayInputs {
  scenario: SimulationScenario;
  sessionId: string;
  startedAt: string;
  decisionIds: string[];
}

export interface PassportRehearsal {
  runId: string;
  scenarioId: string;
  scenarioVersion: number;
  scenarioFingerprint: string;
  origin: DataOrigin;
  /** Synthetic outcomes are modelled, never observed. */
  synthetic: boolean;
  completedAt: string;
  decisionIds: string[];
  outcome: { status: string; metCount: number; totalCount: number; elapsedMinutes: number };
  /** SHA-256 of the canonical replayed audit record. */
  replayHash: string;
  /** Absent when the inputs were too large to keep: the run is then not replayable. */
  replay?: PassportReplayInputs;
}

export interface PassportOmittedRun {
  runId: string;
  reason: 'not-found' | 'unverifiable' | 'different-change' | 'unavailable';
}

export interface EvidencePassport {
  kind: 'evidence-passport';
  schemaVersion: typeof PASSPORT_SCHEMA_VERSION;
  id: string;
  origin: DataOrigin;
  /** True when anything in the passport is demo content. */
  synthetic: boolean;
  originLabel: string;
  change: PassportChange;
  analysis: PassportAnalysis;
  runbookEvidence: PassportRunbook[];
  findings: PassportFinding[];
  teamworkGraph: PassportTeamworkGraph;
  readiness: PassportReadiness;
  rehearsals: PassportRehearsal[];
  omittedRuns: PassportOmittedRun[];
  timestamps: { createdAt: string; changeReadAt: string; analyzedAt: string };
  contentHash: string;
}

export type PassportVerificationResult = 'verified' | 'mismatch' | 'not-replayable';

export interface PassportVerification {
  result: PassportVerificationResult;
  hashMatches: boolean;
  /** Per rehearsal: what the replay showed. */
  rehearsals: {
    runId: string;
    result: 'replayed-match' | 'replayed-mismatch' | 'not-replayable';
  }[];
  problems: string[];
  checkedAt: string;
}

export interface PassportSummary {
  id: string;
  changeKey: string;
  createdAt: string;
  origin: DataOrigin;
  synthetic: boolean;
  findingCount: number;
  rehearsalCount: number;
  readiness: PassportReadiness['verdict'];
  contentHash: string;
}

/* Resolver contract */

export const PASSPORT_NOT_ENABLED =
  'Storage not enabled. Evidence passports need storage in this environment, so nothing was saved.';

/** Most distinct changes whose access is re-checked in one list call. */
export const MAX_PASSPORT_LIST_CHECKS = 25;

/** Shown when some passports were withheld because access could not be confirmed. Never names a key. */
export const passportsWithheldMessage = (count: number): string =>
  `${count} passport${count === 1 ? ' was' : 's were'} withheld because ScenarioForge could not confirm you can still view the change.`;

export type PassportGate =
  { status: 'UNAVAILABLE'; detail: string } | { status: 'IDENTITY_UNAVAILABLE'; detail: string };

export interface CreatePassportRequest {
  issueKey: string;
  runIds?: string[];
}
export type CreatePassportResponse = { status: 'OK'; passport: EvidencePassport } | PassportGate;

export interface ListPassportsRequest {
  issueKey?: string;
}
export type ListPassportsResponse =
  | {
      status: 'OK';
      passports: PassportSummary[];
      /** Passports withheld because access could not be confirmed (not 403/404). */
      withheld?: { count: number; message: string };
    }
  | PassportGate;

export interface GetPassportRequest {
  id: string;
}
export type GetPassportResponse =
  { status: 'OK'; passport: EvidencePassport } | { status: 'NOT_FOUND' } | PassportGate;

export type VerifyPassportResponse =
  { status: 'OK'; verification: PassportVerification } | { status: 'NOT_FOUND' } | PassportGate;
