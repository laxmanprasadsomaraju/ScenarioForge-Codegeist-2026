import type { ChangeAction, ChangeEvidence, RunbookEvidence } from '../analysis/types';
import type { HistoryGate, HistoryVerificationFailure } from '../api';

/**
 * Recovery Drift Watch: after a rehearsal is saved, re-read the change and the
 * runbook as the caller and compare them with what the rehearsal assumed.
 *
 * Classes (deterministic; no AI):
 * - verified-drift: the source was read in full and it now contradicts an
 *   assumption the rehearsal relied on. Before and after are quoted.
 * - potential-drift: the source changed, but whether that invalidates the
 *   rehearsal is not clear from the text alone.
 * - no-drift: the source was read and the assumption still holds.
 * - unknown: the source could not be read, was cut short, or the assumption
 *   was not recorded. Unknown is never reported as no drift, and drift is
 *   never claimed from incomplete evidence.
 */
export type DriftClass = 'verified-drift' | 'potential-drift' | 'no-drift' | 'unknown';

/** A verbatim excerpt, bounded for display. */
export interface DriftQuote {
  text: string;
  /** True when `text` was shortened to MAX_QUOTE_CHARS. */
  shortened: boolean;
}

export interface DriftSource {
  product: 'jira' | 'confluence';
  /** Title as recorded or as read now. */
  title: string;
  /** Link as recorded in the rehearsal evidence (relative or absolute). */
  url?: string;
}

export type DriftItemId =
  | 'change-statement'
  | 'replacement'
  | 'runbook-step'
  | 'finding'
  | 'change-edited'
  | 'runbook-edited';

export interface DriftItem {
  id: DriftItemId;
  /** Fixed label for the assumption, e.g. "What the change says". */
  label: string;
  classification: DriftClass;
  /** Deterministic template text. */
  explanation: string;
  /** What the rehearsal recorded. */
  before?: DriftQuote;
  /** What the source says now. */
  after?: DriftQuote;
  source: DriftSource;
}

export type DriftAction =
  | { kind: 'rerun-analysis'; changeKey: string }
  | { kind: 'open-runbook'; pageId: string; url?: string }
  | { kind: 'open-change'; changeKey: string; url?: string }
  | { kind: 'prepare-retest'; runId: string };

export interface DriftReport {
  runId: string;
  changeKey: string;
  findingId: string;
  /** When the rehearsal was saved. */
  rehearsedAt: string;
  /** When the sources were re-read. */
  checkedAt: string;
  /** Worst class across items: verified > potential > unknown > no-drift. */
  overall: DriftClass;
  items: DriftItem[];
  /** Suggested next steps; none of them writes to Jira or Confluence. */
  actions: DriftAction[];
}

/** What a saved rehearsal assumed, recovered from the stored run. */
export interface DriftBaseline {
  runId: string;
  rehearsedAt: string;
  changeKey: string;
  findingId: string;
  pageId: string;
  stepOrder: number;
  /** Normalised subject term from the finding id. */
  term: string;
  changeTitle: string;
  changeUrl?: string;
  /** The change sentence the finding quoted, verbatim. */
  changeExcerpt: string;
  changeRetrievedAt: string | null;
  pageTitle: string;
  pageUrl?: string;
  /** The runbook step as rehearsed, verbatim. */
  stepText: string;
  stepRetrievedAt: string | null;
  /** Subject as written in the recorded sentence; the term when it cannot be recovered. */
  display: string;
  /** Action recovered from the recorded change sentence, or null. */
  action: ChangeAction | null;
  /** Replacement named at rehearsal time; `known: false` when it cannot be recovered. */
  replacement: { known: true; value: string | null } | { known: false };
  confidence: 'confirmed' | 'suspected';
}

/** Why a source has no usable current text. */
export type SourceFailure = 'forbidden' | 'not-found' | 'unreadable' | 'error';

export type SourceRead<T> =
  | {
      status: 'ok';
      value: T;
      /** The read hit a size limit, so text past the limit is missing. */
      truncated: boolean;
    }
  | { status: 'failed'; reason: SourceFailure };

export interface DriftInputs {
  baseline: DriftBaseline;
  change: SourceRead<ChangeEvidence>;
  runbook: SourceRead<RunbookEvidence>;
  checkedAt: string;
}

/** Resolver response for `checkRehearsalDrift`. */
export type CheckRehearsalDriftResponse =
  | { status: 'OK'; report: DriftReport }
  /** Not in the caller's history, or the caller can no longer view the change. */
  | { status: 'NOT_FOUND' }
  /** A synthetic demo run: there is no live source to compare against. */
  | { status: 'NOT_APPLICABLE' }
  | HistoryVerificationFailure
  | HistoryGate;
