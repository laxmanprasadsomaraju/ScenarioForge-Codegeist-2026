import type { ChangeAction, ChangeAnalysis, ChangeRecoveryFinding } from '../analysis/types';
import type { RetestResult } from '../domain/types';
import { canonicalJson } from '../simulation/replay';
import { sha256Hex } from './sha256';
import {
  FIXED_ISSUE_TYPES,
  MAX_DESCRIPTION_LENGTH,
  MAX_SUMMARY_LENGTH,
  REMEDIATION_LABEL,
  type BuildDraftOptions,
  type BuildDraftResult,
  type DraftProblem,
  type DraftRehearsalResult,
  type WorkItemDraft,
} from './types';

/**
 * Deterministic work item drafts. Same inputs give the same draft, character
 * for character: no clock, no randomness, no AI.
 */

/** Jira's default project key rule: a capital letter, then capitals, digits or underscores. */
export const PROJECT_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,9}$/;
const ISSUE_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,9}-[1-9][0-9]*$/;
/** Shape of the idempotency label; the JQL builder accepts nothing else. */
export const IDEMPOTENCY_LABEL_PATTERN = /^sf-rem-[0-9a-f]{16}$/;
/**
 * Characters that change how a line looks or flows without being visible:
 * C0/C1 controls (tab, line breaks, NUL, escape), soft hyphen, zero-width space
 * and non-joiner, direction marks, embeddings, overrides and isolates, line and
 * paragraph separators, word joiner and invisible operators, byte order mark,
 * interlinear and object replacement marks, Hangul fillers, the Unicode tag
 * block, and unpaired surrogates. Text a person types or a page title carries
 * these invisibly, so the preview would not show what is sent. A zero-width
 * joiner (U+200D) and variation selectors stay allowed so emoji sequences work.
 */
const HIDDEN_RANGES: readonly (readonly [number, number])[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x00ad, 0x00ad],
  [0x034f, 0x034f],
  [0x061c, 0x061c],
  [0x115f, 0x1160],
  [0x180e, 0x180e],
  [0x200b, 0x200c],
  [0x200e, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x3164, 0x3164],
  [0xd800, 0xdfff], // a surrogate on its own (a valid pair is one code point)
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff9, 0xfffc],
  [0xe0000, 0xe007f], // Unicode tag block
];

function isHiddenCodePoint(cp: number): boolean {
  return HIDDEN_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi);
}

/** True when  holds a character from the list above. */
export function hasHiddenText(text: string): boolean {
  for (const ch of text) if (isHiddenCodePoint(ch.codePointAt(0)!)) return true;
  return false;
}

/** Like `stripHiddenText`, but keeps the line structure (each line is cleaned on its own). */
export function stripHiddenLines(text: string): string {
  return text
    .split(/\r\n|\r|\n/)
    .map(stripHiddenText)
    .join('\n');
}

const JOIN_OR_SELECT_RANGES: readonly (readonly [number, number])[] = [
  [0x17b4, 0x17b5],
  [0x180b, 0x180d],
  [0x200d, 0x200d],
  [0xfe00, 0xfe0f],
  [0xe0100, 0xe01ef],
];

/**
 * True when the text has at least one character a person can see. Spaces and the
 * characters that are allowed only to join or select (ZWJ, variation selectors,
 * Khmer inherent vowels, Mongolian free variation selectors) do not count, so a
 * summary made only of them is not accepted as "not empty".
 */
export function hasVisibleText(text: string): boolean {
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (/\s/.test(ch) || JOIN_OR_SELECT_RANGES.some(([lo, hi]) => cp >= lo && cp <= hi)) continue;
    return true;
  }
  return false;
}

const LINE_BREAKS = new Set([0x09, 0x0a, 0x0d, 0x85, 0x2028, 0x2029]);

/** One visible line: line breaks and tabs become spaces, every other hidden character is removed. */
export function stripHiddenText(text: string): string {
  let out = '';
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (LINE_BREAKS.has(cp)) out += ' ';
    else if (!isHiddenCodePoint(cp)) out += ch;
  }
  return out.replace(/ {2,}/g, ' ').trim();
}

const SITE_URL_PATTERN = /^https:\/\/[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;

/** Used as the fix id when the work item asks to review the step without a named fix. */
export const REVIEW_STEP_FIX_ID = 'review-step';

export const CREATED_BY_FOOTER = 'Created by ScenarioForge after human approval.';
export const MODELLED_NOTE = 'Consequences in the rehearsal were modelled, not observed.';

const PAST: Record<ChangeAction, string> = {
  retire: 'retired',
  replace: 'replaced',
  migrate: 'migrated',
  rename: 'renamed',
  disable: 'disabled',
  upgrade: 'upgraded',
};

const OUTCOME: Record<RetestResult['outcome'], string> = {
  resolved: 'Gap resolved',
  'still-failing': 'Gap still failing',
  inconclusive: 'Inconclusive',
};

const OBJECTIVE_STATUS: Record<string, string> = {
  met: 'Met',
  missed: 'Missed',
  absent: 'Not measured',
};

/**
 * Label that identifies "the work item for this fix of this finding". It does
 * not depend on the draft text, so editing the summary or retrying after a
 * timeout still finds the same work item.
 */
export function idempotencyLabel(changeKey: string, findingId: string, fixId: string): string {
  return `sf-rem-${sha256Hex(canonicalJson({ changeKey, findingId, fixId })).slice(0, 16)}`;
}

/** The deterministic summary before any user edit, cut to Jira's limit. */
export function templateSummary(finding: ChangeRecoveryFinding): string {
  const text = `Update ${stripHiddenText(finding.pageTitle)} step ${finding.stepOrder}: ${stripHiddenText(finding.subject.display)} ${PAST[finding.subject.action]} by ${finding.changeKey}`;
  if (text.length <= MAX_SUMMARY_LENGTH) return text;
  let cut = text.slice(0, MAX_SUMMARY_LENGTH - 1);
  // Never leave half of a surrogate pair: validateDraft refuses a lone surrogate.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut}…`;
}

export function buildWorkItemDraft(
  finding: ChangeRecoveryFinding,
  analysis: ChangeAnalysis,
  rehearsalResult: DraftRehearsalResult | undefined,
  options: BuildDraftOptions,
): BuildDraftResult {
  if (!analysis.findings.some((f) => f.id === finding.id)) {
    return {
      ok: false,
      error: 'FINDING_NOT_FOUND',
      message: `Analysis of ${analysis.changeKey} has no finding ${finding.id}.`,
    };
  }
  const changeQuote = finding.evidence.find((e) => e.kind === 'jira-issue' && e.excerpt?.trim());
  const stepQuote = finding.evidence.find(
    (e) => (e.kind === 'confluence-page' || e.kind === 'runbook-step') && e.excerpt?.trim(),
  );
  const browsePath = analysis.change.browsePath;
  if (
    finding.changeKey !== analysis.changeKey ||
    !changeQuote?.excerpt ||
    !stepQuote?.excerpt ||
    !browsePath.startsWith('/browse/')
  ) {
    return {
      ok: false,
      error: 'ANALYSIS_NOT_USABLE',
      message: `Finding ${finding.id} lacks the verbatim change and runbook step quotes a work item needs.`,
    };
  }
  const site = (options.siteUrl ?? '').replace(/\/+$/, '');
  if (site !== '' && !SITE_URL_PATTERN.test(site)) {
    return {
      ok: false,
      error: 'ANALYSIS_NOT_USABLE',
      message: 'The site address is not a plain https address, so links cannot be built.',
    };
  }

  const changeKey = analysis.change.key;
  const fixId = options.fix?.id ?? REVIEW_STEP_FIX_ID;
  const changeUrl = `${site}${browsePath}`;
  const pagePath =
    finding.pageWebuiPath &&
    finding.pageWebuiPath.startsWith('/') &&
    !finding.pageWebuiPath.startsWith('//')
      ? `/wiki${finding.pageWebuiPath}`
      : null;
  const pageUrl = pagePath ? `${site}${pagePath}` : null;
  const n = finding.stepOrder;
  // Titles and summaries come from other people's pages: no invisible characters in the
  // labels around the quotes. The quoted excerpts themselves stay verbatim.
  const pageTitle = stripHiddenText(finding.pageTitle);
  const changeSummary = stripHiddenText(analysis.change.summary);

  const blocks: string[] = [
    'ScenarioForge found a recovery runbook step that depends on something a change affects.',
    `Change: ${changeKey} ${changeSummary}\nLink: ${changeUrl}`,
    `Runbook: ${pageTitle}, step ${n}\nLink: ${pageUrl ?? 'not available (the page path was not returned)'}`,
    // The explanation repeats the page title and the term from the change.
    `Finding (${finding.confidence}): ${stripHiddenLines(finding.explanation)}`,
    `Quoted exactly from ${changeKey}:\n${changeQuote.excerpt}`,
    `Quoted exactly from ${pageTitle}, step ${n}:\n${stepQuote.excerpt}`,
    options.fix
      ? `Requested fix: ${stripHiddenText(options.fix.title)}\n${stripHiddenLines(options.fix.description)}`
      : `Requested fix: review step ${n} against ${changeKey} and correct it.`,
    rehearsalBlock(finding.id, rehearsalResult),
    CREATED_BY_FOOTER,
  ];

  const draft: WorkItemDraft = {
    schemaVersion: 1,
    projectKey: options.projectKey.trim(),
    issueType: options.issueType,
    summary: (options.summary ?? templateSummary(finding)).trim(),
    description: blocks.join('\n\n'),
    labels: [REMEDIATION_LABEL, idempotencyLabel(changeKey, finding.id, fixId)],
    links: {
      issueLink: { type: 'Relates', issueKey: changeKey, url: changeUrl },
      remoteLink: pageUrl
        ? {
            globalId: `scenarioforge:finding:${finding.id}`,
            url: pageUrl,
            title: `${pageTitle}, step ${n}`,
          }
        : null,
    },
    source: { changeKey, findingId: finding.id, fixId, pageId: finding.pageId, stepOrder: n },
  };
  return { ok: true, draft };
}

function rehearsalBlock(findingId: string, result: DraftRehearsalResult | undefined): string {
  const gaps = result?.comparison.gaps.filter((g) => g.findingId === findingId) ?? [];
  if (!result || gaps.length === 0) {
    return 'Rehearsal: no retest result for this finding is attached.';
  }
  const lines = ['Rehearsal before and after the fix:'];
  for (const gap of gaps) {
    lines.push(`Retest verdict: ${OUTCOME[gap.outcome]}. ${gap.reason}`);
    for (const o of gap.objectives) {
      const label = result.objectiveLabels[o.objectiveId] ?? o.objectiveId;
      lines.push(
        `- ${label}: first run ${OBJECTIVE_STATUS[o.original]}, retest ${OBJECTIVE_STATUS[o.retest]}`,
      );
    }
  }
  lines.push(MODELLED_NOTE);
  return lines.join('\n');
}

/** Every reason the draft cannot be approved or sent. Empty means valid. */
export function validateDraft(
  draft: WorkItemDraft,
  issueTypes: readonly string[] = FIXED_ISSUE_TYPES,
): DraftProblem[] {
  const problems: DraftProblem[] = [];
  if (!PROJECT_KEY_PATTERN.test(draft.projectKey)) {
    problems.push({
      field: 'projectKey',
      message:
        draft.projectKey === ''
          ? 'Enter the key of the project to create the work item in.'
          : 'A project key is 2 to 10 capital letters, digits or underscores, starting with a letter.',
    });
  }
  if (!issueTypes.includes(draft.issueType)) {
    problems.push({ field: 'issueType', message: 'Choose an issue type from the list.' });
  }
  if (draft.summary.trim() === '' || !hasVisibleText(draft.summary)) {
    problems.push({ field: 'summary', message: 'The summary cannot be empty.' });
  } else if (draft.summary.length > MAX_SUMMARY_LENGTH) {
    problems.push({
      field: 'summary',
      message: `The summary is ${draft.summary.length} characters; Jira allows ${MAX_SUMMARY_LENGTH}.`,
    });
  } else if (/[\r\n]/.test(draft.summary)) {
    problems.push({ field: 'summary', message: 'The summary must be a single line.' });
  } else if (hasHiddenText(draft.summary)) {
    problems.push({
      field: 'summary',
      message:
        'The summary contains control, invisible or direction-changing characters. Remove them.',
    });
  }
  if (draft.description.trim() === '') {
    problems.push({ field: 'description', message: 'The description cannot be empty.' });
  } else if (draft.description.length > MAX_DESCRIPTION_LENGTH) {
    problems.push({
      field: 'description',
      message: `The description is ${draft.description.length} characters; the limit is ${MAX_DESCRIPTION_LENGTH}.`,
    });
  }
  const expectedLabel = idempotencyLabel(
    draft.source.changeKey,
    draft.source.findingId,
    draft.source.fixId,
  );
  if (
    draft.labels.length !== 2 ||
    draft.labels[0] !== REMEDIATION_LABEL ||
    draft.labels[1] !== expectedLabel
  ) {
    problems.push({
      field: 'labels',
      message: `Labels must be ${REMEDIATION_LABEL} and ${expectedLabel}.`,
    });
  }
  const { issueLink, remoteLink } = draft.links;
  if (
    issueLink.type !== 'Relates' ||
    issueLink.issueKey !== draft.source.changeKey ||
    !ISSUE_KEY_PATTERN.test(issueLink.issueKey) ||
    !isLinkUrl(issueLink.url)
  ) {
    problems.push({ field: 'links', message: 'The link to the change is not valid.' });
  }
  if (
    remoteLink &&
    (!isLinkUrl(remoteLink.url) ||
      remoteLink.globalId !== `scenarioforge:finding:${draft.source.findingId}`)
  ) {
    problems.push({ field: 'links', message: 'The link to the runbook page is not valid.' });
  }
  return problems;
}

function isLinkUrl(url: string): boolean {
  if (url.startsWith('/') && !url.startsWith('//')) return true;
  const origin = url.match(/^https:\/\/[^/]+/)?.[0];
  return origin !== undefined && SITE_URL_PATTERN.test(origin);
}
