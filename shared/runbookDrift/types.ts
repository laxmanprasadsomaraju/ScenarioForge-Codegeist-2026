/**
 * Runbook Drift Detection: contract.
 *
 * Given a Jira change's subjects (from the deterministic analysis engine) and
 * the runbook pages the Confluence reader returned, list where the runbooks no
 * longer match the change. Pure and deterministic: no AI, no I/O.
 *
 * - Every finding quotes the runbook text verbatim and the Jira sentence that
 *   names the subject.
 * - `proposedCorrection` is a suggestion only. Nothing is written to Confluence.
 * - A page that was not read or could not be parsed is reported under
 *   `notAssessed`; it is never counted as clean.
 */
import type { ChangeAction, ChangeSubject, RunbookEvidence } from '../analysis/types';

export type RunbookDriftKind =
  /** A step names a component the change retires, replaces, migrates, renames or disables. */
  | 'outdated-dependency'
  /** Two steps (same page or across pages) give contradicting instructions, e.g. failover targets. */
  | 'conflicting-instruction'
  /** A step depends on a retired component and the page offers no fallback or replacement step. */
  | 'missing-fallback'
  /** Page text outside the numbered steps (links, notes, contacts) still mentions a retired item. */
  | 'stale-reference';

export type RunbookDriftSeverity = 'high' | 'medium' | 'low';

/** Where a quote came from. `stepOrder` is null for text outside the numbered steps. */
export interface RunbookSourceRef {
  pageId: string;
  pageTitle: string;
  /** Path relative to `<site>/wiki`, for the source link. */
  pageWebuiPath: string | null;
  stepOrder: number | null;
  /** Verbatim runbook text. */
  quote: string;
}

/**
 * Where a proposed correction's text comes from.
 * - `verified-from-source`: the replacement command/target text appears verbatim
 *   (case and backticks ignored) in evidence that was actually read: another
 *   runbook step or page line, or the Jira change text. `evidence` quotes it.
 * - `substitution-unverified`: made by mechanically swapping the retired name for
 *   the replacement name. No source shows that the result works. Never a fix.
 * - `guidance-only`: the correction is an instruction to a person (the change
 *   names no replacement), so it proposes no command text at all.
 */
export type CorrectionProvenanceStatus =
  'verified-from-source' | 'substitution-unverified' | 'guidance-only';

export type CorrectionEvidence =
  { origin: 'runbook'; source: RunbookSourceRef } | { origin: 'jira'; key: string; quote: string };

export interface CorrectionProvenance {
  status: CorrectionProvenanceStatus;
  /** The command/target text that was looked for in the sources. */
  checkedText?: string;
  /** Verbatim evidence (verified-from-source only). */
  evidence?: CorrectionEvidence;
  /** Shown and copied with the correction (substitution-unverified only). */
  warning?: string;
}

export interface RunbookDriftFinding {
  id: string;
  kind: RunbookDriftKind;
  severity: RunbookDriftSeverity;
  /** Deterministic template text. */
  explanation: string;
  source: RunbookSourceRef;
  /** The second, contradicting quote (conflicting-instruction only). */
  conflictsWith?: RunbookSourceRef;
  jira: { key: string; quote: string };
  subject: { term: string; display: string; action: ChangeAction; replacement?: string };
  /** Suggested correction text. Never applied automatically. */
  proposedCorrection: string;
  /** Whether the correction's text is backed by a source. Deterministic. */
  correctionProvenance: CorrectionProvenance;
  aiAssisted: false;
}

export interface RunbookNotAssessed {
  pageId: string;
  title: string;
  reason: string;
}

export type RunbookDriftStatus = 'findings' | 'no-findings' | 'not-assessed';

export interface RunbookDriftReport {
  changeKey: string;
  checkedAt: string;
  status: RunbookDriftStatus;
  notAssessedReason?: string;
  findings: RunbookDriftFinding[];
  /** Pages read and step-checked. */
  pagesChecked: { pageId: string; title: string }[];
  /** Pages found but not read, or read without numbered steps. Never "clean". */
  notAssessed: RunbookNotAssessed[];
}

export interface RunbookDriftInput {
  /** Summary and description, when given, are searched to verify corrections. */
  change: { key: string; summary?: string; descriptionText?: string | null };
  subjects: readonly ChangeSubject[];
  runbooks: readonly RunbookEvidence[];
  /** Pages the search found that could not be read. */
  unreadPages?: readonly RunbookNotAssessed[];
  checkedAt: string;
}

/* Resolver contract: `getRunbookDrift` */
export interface GetRunbookDriftRequest {
  issueKey: string;
}
export type GetRunbookDriftResponse = RunbookDriftReport;
