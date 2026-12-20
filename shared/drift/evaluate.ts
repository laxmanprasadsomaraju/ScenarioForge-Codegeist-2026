import { analyzeChange, NOT_ASSESSED_NO_STEPS } from '../analysis/engine';
import { mentionsTerm, normaliseTerm } from '../analysis/text';
import type {
  ChangeAction,
  ChangeAnalysis,
  ChangeEvidence,
  ChangeSubject,
  RunbookEvidence,
} from '../analysis/types';
import type {
  DriftAction,
  DriftClass,
  DriftInputs,
  DriftItem,
  DriftQuote,
  DriftReport,
  DriftSource,
  SourceFailure,
  SourceRead,
} from './types';

/**
 * Deterministic drift evaluation (see ./types.ts for the classes).
 *
 * Pure: no clock, I/O or AI. The current analysis is the M3 engine run on the
 * re-read change and the one runbook page the rehearsal used, so a finding
 * that no longer holds is decided by the same rules that created it.
 *
 * Incomplete evidence: a failed or cut-short read can only produce `unknown`,
 * or `no-drift` when the recorded text is still found verbatim in what was
 * read. Drift is claimed only from a complete read.
 */

/** Longest quote shown per side. Quotes are evidence, not a page mirror. */
export const MAX_QUOTE_CHARS = 280;

const VERB: Record<ChangeAction, string> = {
  retire: 'retires',
  replace: 'replaces',
  migrate: 'migrates',
  rename: 'renames',
  disable: 'disables',
  upgrade: 'upgrades',
};

const RANK: Record<DriftClass, number> = {
  'no-drift': 0,
  unknown: 1,
  'potential-drift': 2,
  'verified-drift': 3,
};

export function quote(text: string): DriftQuote {
  const clean = text.trim();
  if (clean.length <= MAX_QUOTE_CHARS) return { text: clean, shortened: false };
  return { text: `${clean.slice(0, MAX_QUOTE_CHARS - 1).trimEnd()}…`, shortened: true };
}

function same(a: string, b: string): boolean {
  return a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
}

function contains(haystack: string, needle: string): boolean {
  return haystack.replace(/\s+/g, ' ').includes(needle.replace(/\s+/g, ' ').trim());
}

const FAILURE_TEXT: Record<SourceFailure, string> = {
  forbidden: 'you do not have permission to read it',
  'not-found': 'it was not found',
  unreadable: 'the response could not be read',
  error: 'the read failed',
};

function unreadable(product: 'Jira' | 'Confluence', read: SourceRead<unknown>): string {
  const why = read.status === 'failed' ? FAILURE_TEXT[read.reason] : 'it could not be read';
  return `Not checked: the ${product} source could not be re-read (${why}). This is not a pass.`;
}

const CUT_SHORT = (product: 'Jira' | 'Confluence') =>
  `Not checked: the ${product} text was cut short at its size limit, so the recorded text may be in the part that was not read. This is not a pass.`;

function changeText(change: ChangeEvidence): string {
  return [change.summary, change.descriptionText ?? ''].join('\n');
}

function laterThan(after: string | null, before: string | null): boolean | null {
  if (!after || !before) return null;
  const a = Date.parse(after);
  const b = Date.parse(before);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return a > b;
}

export function evaluateDrift(inputs: DriftInputs, options: { canRetest: boolean }): DriftReport {
  const { baseline: b, change, runbook, checkedAt } = inputs;
  const changeSource: DriftSource = {
    product: 'jira',
    title: b.changeTitle,
    ...(b.changeUrl ? { url: b.changeUrl } : {}),
  };
  const pageSource: DriftSource = {
    product: 'confluence',
    title: `${b.pageTitle}, step ${b.stepOrder}`,
    ...(b.pageUrl ? { url: b.pageUrl } : {}),
  };

  const analysis: ChangeAnalysis | null =
    change.status === 'ok' && runbook.status === 'ok'
      ? analyzeChange(change.value, [runbook.value], checkedAt)
      : null;
  const currentSubject: ChangeSubject | undefined =
    change.status === 'ok'
      ? (analysis?.subjects ?? subjectsOf(change.value)).find((s) => s.term === b.term)
      : undefined;

  const items: DriftItem[] = [
    changeStatement(),
    replacement(),
    runbookStep(),
    finding(),
    edited('change-edited'),
    edited('runbook-edited'),
  ];

  const overall = items.reduce<DriftClass>(
    (worst, item) => (RANK[item.classification] > RANK[worst] ? item.classification : worst),
    'no-drift',
  );

  const actions: DriftAction[] = [
    { kind: 'rerun-analysis', changeKey: b.changeKey },
    { kind: 'open-change', changeKey: b.changeKey, ...(b.changeUrl ? { url: b.changeUrl } : {}) },
    { kind: 'open-runbook', pageId: b.pageId, ...(b.pageUrl ? { url: b.pageUrl } : {}) },
  ];
  if (options.canRetest && (overall === 'verified-drift' || overall === 'potential-drift')) {
    actions.push({ kind: 'prepare-retest', runId: b.runId });
  }

  return {
    runId: b.runId,
    changeKey: b.changeKey,
    findingId: b.findingId,
    rehearsedAt: b.rehearsedAt,
    checkedAt,
    overall,
    items,
    actions,
  };

  function changeStatement(): DriftItem {
    const base = {
      id: 'change-statement' as const,
      label: 'What the change says',
      source: changeSource,
      before: quote(b.changeExcerpt),
    };
    if (change.status !== 'ok') {
      return { ...base, classification: 'unknown', explanation: unreadable('Jira', change) };
    }
    if (contains(changeText(change.value), b.changeExcerpt)) {
      return {
        ...base,
        classification: 'no-drift',
        after: quote(b.changeExcerpt),
        explanation: `${b.changeKey} still contains the sentence the rehearsal was built from.`,
      };
    }
    if (currentSubject && (b.action === null || currentSubject.action === b.action)) {
      return {
        ...base,
        classification: 'potential-drift',
        after: quote(currentSubject.excerpt),
        explanation: `The sentence was reworded. ${b.changeKey} still says it ${VERB[currentSubject.action]} ${currentSubject.display}; check whether the new wording changes the scope.`,
      };
    }
    if (change.truncated) {
      return { ...base, classification: 'unknown', explanation: CUT_SHORT('Jira') };
    }
    if (currentSubject) {
      return {
        ...base,
        classification: 'verified-drift',
        after: quote(currentSubject.excerpt),
        explanation: `The rehearsal assumed ${b.changeKey} would ${b.action} ${b.display}; it now says it will ${currentSubject.action} it.`,
      };
    }
    return {
      ...base,
      classification: 'verified-drift',
      explanation: `${b.changeKey} no longer contains the sentence, and no sentence in it now says ${b.display} is retired, replaced, migrated, renamed, disabled or upgraded. The rehearsal's premise no longer holds as written.`,
    };
  }

  function replacement(): DriftItem {
    const recorded = b.replacement;
    const base = {
      id: 'replacement' as const,
      label: 'Named replacement',
      source: changeSource,
      ...(recorded.known && recorded.value ? { before: quote(recorded.value) } : {}),
    };
    if (!recorded.known) {
      return {
        ...base,
        classification: 'unknown',
        explanation:
          'Not checked: the saved rehearsal does not record whether the change named a replacement.',
      };
    }
    if (change.status !== 'ok') {
      return { ...base, classification: 'unknown', explanation: unreadable('Jira', change) };
    }
    if (!currentSubject) {
      return {
        ...base,
        classification: 'unknown',
        explanation: `Not checked: ${b.changeKey} no longer names ${b.display} as a subject, so there is no replacement to compare.`,
      };
    }
    const now = currentSubject.replacement ?? null;
    if (normaliseTerm(now ?? '') === normaliseTerm(recorded.value ?? '')) {
      return {
        ...base,
        classification: 'no-drift',
        ...(now ? { after: quote(now) } : {}),
        explanation: now
          ? `${b.changeKey} still names ${now} as the replacement.`
          : `${b.changeKey} still does not name a replacement.`,
      };
    }
    if (recorded.value === null) {
      return {
        ...base,
        classification: 'potential-drift',
        after: quote(now!),
        explanation: `${b.changeKey} now names ${now} as the replacement, which the rehearsal did not have. The proposed fix and a retest could now use it.`,
      };
    }
    if (now) {
      return {
        ...base,
        classification: 'verified-drift',
        after: quote(now),
        explanation: `The rehearsal's recovery path used ${recorded.value}; ${b.changeKey} now names ${now} instead.`,
      };
    }
    if (change.truncated) {
      return { ...base, classification: 'unknown', explanation: CUT_SHORT('Jira') };
    }
    return {
      ...base,
      classification: 'verified-drift',
      explanation: `The rehearsal's recovery path used ${recorded.value}; ${b.changeKey} no longer names a replacement.`,
    };
  }

  function runbookStep(): DriftItem {
    const base = {
      id: 'runbook-step' as const,
      label: `Runbook step ${b.stepOrder}`,
      source: pageSource,
      before: quote(b.stepText),
    };
    if (runbook.status !== 'ok') {
      return { ...base, classification: 'unknown', explanation: unreadable('Confluence', runbook) };
    }
    const page: RunbookEvidence = runbook.value;
    const step = page.steps.find((s) => s.order === b.stepOrder);
    if (step && same(step.instruction, b.stepText)) {
      return {
        ...base,
        classification: 'no-drift',
        after: quote(step.instruction),
        explanation: `Step ${b.stepOrder} of ${page.title} reads as it did when rehearsed.`,
      };
    }
    if (runbook.truncated) {
      return { ...base, classification: 'unknown', explanation: CUT_SHORT('Confluence') };
    }
    if (page.stepSource === 'none' || page.steps.length === 0) {
      return {
        ...base,
        classification: 'potential-drift',
        explanation: `${page.title} no longer has a numbered list, so step ${b.stepOrder} cannot be located. Open the page to see how the procedure is now written.`,
      };
    }
    const moved = page.steps.find((s) => same(s.instruction, b.stepText));
    if (moved) {
      return {
        ...base,
        classification: 'potential-drift',
        after: quote(moved.instruction),
        explanation: `The rehearsed text is now step ${moved.order}, not step ${b.stepOrder}. The procedure order changed.`,
      };
    }
    if (!step) {
      return {
        ...base,
        classification: 'verified-drift',
        explanation: `${page.title} now has ${page.steps.length} numbered steps and the rehearsed step text is not among them.`,
      };
    }
    if (mentionsTerm(step.instruction, b.term, b.display)) {
      return {
        ...base,
        classification: 'potential-drift',
        after: quote(step.instruction),
        explanation: `Step ${b.stepOrder} was edited and still refers to ${b.display}. Check whether the edit addresses ${b.changeKey}.`,
      };
    }
    return {
      ...base,
      classification: 'verified-drift',
      after: quote(step.instruction),
      explanation: `Step ${b.stepOrder} no longer refers to ${b.display}, which the rehearsal assumed it did. The gap may be fixed; a retest would confirm it.`,
    };
  }

  function finding(): DriftItem {
    const base = {
      id: 'finding' as const,
      label: 'Finding',
      source: pageSource,
    };
    if (change.status !== 'ok' || runbook.status !== 'ok' || !analysis) {
      const parts: string[] = [];
      if (change.status !== 'ok') parts.push(unreadable('Jira', change));
      if (runbook.status !== 'ok') parts.push(unreadable('Confluence', runbook));
      return { ...base, classification: 'unknown', explanation: parts.join(' ') };
    }
    const current = analysis.findings.find((f) => f.id === b.findingId);
    if (current) {
      if (current.confidence === b.confidence) {
        return {
          ...base,
          classification: 'no-drift',
          explanation: `Re-running the analysis on the current text gives the same ${current.confidence} finding.`,
        };
      }
      return {
        ...base,
        classification: 'potential-drift',
        explanation: `The finding still holds but is now ${current.confidence} (it was ${b.confidence} when rehearsed).`,
      };
    }
    if (change.truncated || runbook.truncated) {
      return {
        ...base,
        classification: 'unknown',
        explanation: CUT_SHORT(change.truncated ? 'Jira' : 'Confluence'),
      };
    }
    if (
      analysis.status === 'not-assessed' &&
      analysis.notAssessedReason === NOT_ASSESSED_NO_STEPS
    ) {
      return {
        ...base,
        classification: 'unknown',
        explanation: `Not checked: ${analysis.notAssessedReason} This is not a pass.`,
      };
    }
    const why =
      analysis.status === 'not-assessed' && analysis.notAssessedReason
        ? ` ${analysis.notAssessedReason}`
        : '';
    return {
      ...base,
      classification: 'verified-drift',
      explanation: `Re-running the analysis on the current change and runbook no longer produces the finding this rehearsal was built from.${why}`,
    };
  }

  function edited(id: 'change-edited' | 'runbook-edited'): DriftItem {
    const isChange = id === 'change-edited';
    const read: SourceRead<{ updated: string | null }> = isChange
      ? change.status === 'ok'
        ? { status: 'ok', value: { updated: change.value.updated }, truncated: change.truncated }
        : change
      : runbook.status === 'ok'
        ? {
            status: 'ok',
            value: { updated: runbook.value.lastUpdated },
            truncated: runbook.truncated,
          }
        : runbook;
    const base = {
      id,
      label: isChange ? 'Change edited since rehearsal' : 'Runbook edited since rehearsal',
      source: isChange ? changeSource : pageSource,
    };
    if (read.status !== 'ok') {
      return {
        ...base,
        classification: 'unknown',
        explanation: unreadable(isChange ? 'Jira' : 'Confluence', read),
      };
    }
    const recordedAt = isChange ? b.changeRetrievedAt : b.stepRetrievedAt;
    const later = laterThan(read.value.updated, recordedAt);
    const status =
      isChange && change.status === 'ok' ? ` Current status: ${change.value.status}.` : '';
    if (later === null) {
      return {
        ...base,
        classification: 'unknown',
        explanation: `Not checked: the last-edited time or the rehearsal's read time is missing.${status}`,
      };
    }
    if (later) {
      return {
        ...base,
        classification: 'potential-drift',
        explanation: `Edited at ${read.value.updated}, after the rehearsal read it at ${recordedAt}. The items above show what changed in the quoted text.${status}`,
      };
    }
    return {
      ...base,
      classification: 'no-drift',
      explanation: `Not edited since the rehearsal read it at ${recordedAt}.${status}`,
    };
  }
}

function subjectsOf(change: ChangeEvidence): ChangeSubject[] {
  return analyzeChange(change, [], '').subjects;
}
