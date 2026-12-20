import { mentionsTerm, normaliseTerm, termParts } from '../analysis/text';
import type { ChangeSubject, RunbookEvidence } from '../analysis/types';
import type { RecoveryStep } from '../domain/types';
import type {
  CorrectionEvidence,
  CorrectionProvenance,
  RunbookDriftFinding,
  RunbookDriftInput,
  RunbookDriftReport,
  RunbookNotAssessed,
  RunbookSourceRef,
} from './types';

export const NOT_ASSESSED_NO_SUBJECTS =
  'The change names nothing it retires, replaces, migrates, renames or disables.';
export const NOT_ASSESSED_NO_PAGES = 'No runbook page could be read and step-checked.';
export const NOT_ASSESSED_NO_STEPS = 'Read, but no numbered steps were found to check.';
export const NOT_ASSESSED_PARTIAL =
  'No drift was found in the pages checked, but some pages were not assessed.';

const MAX_QUOTE = 400;
const FALLBACK_WORDS =
  /\b(fallback|fall back|if (?:this|that|it|the [a-z ]+) (?:fails|is unavailable)|otherwise|alternatively|as a backup)\b/i;
/** "failover --target X", "fail over to X", "failover target X", "promote X". */
const TARGET_PATTERN =
  /\b(?:fail\s*-?over|switch(?:\s+over)?|promote)\b[^.\n]*?(?:--target[=\s]+|\bto\s+|\btarget\s+)([A-Za-z][A-Za-z0-9_.-]*[A-Za-z0-9])/i;

const DISRUPTIVE = new Set(['retire', 'replace', 'disable']);

function quote(text: string): string {
  return text.length > MAX_QUOTE ? `${text.slice(0, MAX_QUOTE - 1)}…` : text;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Replaces each whole-word mention of the subject with `replacement`, keeping the rest verbatim. */
function replaceTerm(text: string, subject: ChangeSubject, replacement: string): string {
  const parts = termParts(subject.display);
  if (parts.length === 0) return text;
  const pattern = new RegExp(
    `(?<![A-Za-z0-9])${parts.map(escapeRegExp).join('[\\s._-]*')}(?![A-Za-z0-9])`,
    'gi',
  );
  return text.replace(pattern, (match) =>
    match === match.toLowerCase() ? replacement.toLowerCase() : replacement,
  );
}

/* ---------- Correction provenance ---------- */

/** One piece of text that was actually read, with where it came from. */
interface CorpusEntry {
  norm: string;
  evidence: CorrectionEvidence;
}

function normaliseForMatch(text: string): string {
  return text.replace(/`/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function unverifiedWarning(replacement: string, what: 'command' | 'text'): string {
  return `Suggested edit, not verified: no source shows this ${what} for ${replacement}. Confirm with the service owner.`;
}

export const GUIDANCE_ONLY: CorrectionProvenance = { status: 'guidance-only' };

/** Every runbook step, runbook page line and Jira sentence that was read. */
function buildCorpus(input: RunbookDriftInput, pages: readonly RunbookEvidence[]): CorpusEntry[] {
  const corpus: CorpusEntry[] = [];
  for (const page of pages) {
    for (const step of page.steps) {
      corpus.push({
        norm: normaliseForMatch(step.instruction),
        evidence: { origin: 'runbook', source: stepRef(page, step) },
      });
    }
    const stepTexts = page.steps.map((step) => step.instruction);
    for (const raw of page.text.split('\n')) {
      const line = raw.trim();
      if (line.length === 0 || stepTexts.some((t) => t.includes(line) || line.includes(t)))
        continue;
      corpus.push({
        norm: normaliseForMatch(line),
        evidence: {
          origin: 'runbook',
          source: {
            pageId: page.pageId,
            pageTitle: page.title,
            pageWebuiPath: page.webuiPath,
            stepOrder: null,
            quote: quote(line),
          },
        },
      });
    }
  }
  const jiraText = [
    input.change.summary ?? '',
    input.change.descriptionText ?? '',
    ...input.subjects.map((s) => s.excerpt),
  ].join('\n');
  const seen = new Set<string>();
  for (const sentence of jiraText.split(/(?<=[.!?])\s+|\n+/)) {
    const text = sentence.trim();
    if (text.length === 0 || seen.has(text)) continue;
    seen.add(text);
    corpus.push({
      norm: normaliseForMatch(text),
      evidence: { origin: 'jira', key: input.change.key, quote: quote(text) },
    });
  }
  return corpus;
}

const EDGE_PUNCT = /^[^A-Za-z0-9-]+|[^A-Za-z0-9]+$/g;

/**
 * The command/target phrase around the replacement in the substituted text:
 * the backticked span that contains it, else the replacement plus up to three
 * preceding words. The bare replacement name alone is never enough to verify.
 */
function checkedPhrase(substituted: string, replacement: string): string | null {
  const lowered = replacement.toLowerCase();
  for (const match of substituted.matchAll(/`([^`]+)`/g)) {
    if (match[1]!.toLowerCase().includes(lowered)) return match[1]!.trim();
  }
  const tokens = substituted.split(/\s+/);
  const at = tokens.findIndex((t) => t.toLowerCase().includes(lowered));
  if (at <= 0) return null;
  return tokens
    .slice(Math.max(0, at - 3), at + 1)
    .map((t) => t.replace(EDGE_PUNCT, ''))
    .filter((t) => t.length > 0)
    .join(' ');
}

/** Classifies a mechanically substituted correction against what was read. */
function provenanceFor(
  corpus: readonly CorpusEntry[],
  substituted: string,
  replacement: string,
  what: 'command' | 'text',
  excludeQuote: string,
): CorrectionProvenance {
  const phrase = checkedPhrase(substituted, replacement);
  const unverified: CorrectionProvenance = {
    status: 'substitution-unverified',
    ...(phrase ? { checkedText: phrase } : {}),
    warning: unverifiedWarning(replacement, what),
  };
  if (!phrase || phrase.split(' ').length < 2) return unverified;
  const needle = normaliseForMatch(phrase);
  const hit = corpus.find(
    (entry) =>
      entry.norm.includes(needle) &&
      !(entry.evidence.origin === 'runbook' && entry.evidence.source.quote === excludeQuote),
  );
  if (!hit) return unverified;
  return { status: 'verified-from-source', checkedText: phrase, evidence: hit.evidence };
}

function stepRef(page: RunbookEvidence, step: RecoveryStep): RunbookSourceRef {
  return {
    pageId: page.pageId,
    pageTitle: page.title,
    pageWebuiPath: page.webuiPath,
    stepOrder: step.order,
    quote: quote(step.instruction),
  };
}

function subjectOf(s: ChangeSubject): RunbookDriftFinding['subject'] {
  return {
    term: s.term,
    display: s.display,
    action: s.action,
    ...(s.replacement ? { replacement: s.replacement } : {}),
  };
}

function base(
  input: RunbookDriftInput,
  s: ChangeSubject,
): Pick<RunbookDriftFinding, 'jira' | 'subject' | 'aiAssisted'> {
  return {
    jira: { key: input.change.key, quote: s.excerpt },
    subject: subjectOf(s),
    aiAssisted: false,
  };
}

function outdatedCorrection(
  corpus: readonly CorpusEntry[],
  step: RecoveryStep,
  s: ChangeSubject,
  changeKey: string,
): Pick<RunbookDriftFinding, 'proposedCorrection' | 'correctionProvenance'> {
  if (s.replacement) {
    const text = replaceTerm(step.instruction, s, s.replacement);
    return {
      proposedCorrection: text,
      correctionProvenance: provenanceFor(
        corpus,
        text,
        s.replacement,
        'command',
        quote(step.instruction),
      ),
    };
  }
  return {
    proposedCorrection: `Rewrite step ${step.order} so it no longer depends on ${s.display} (${s.action}d by ${changeKey}); the change names no replacement, so confirm the new procedure with the change owner.`,
    correctionProvenance: GUIDANCE_ONLY,
  };
}

function detectPage(
  input: RunbookDriftInput,
  page: RunbookEvidence,
  findings: RunbookDriftFinding[],
  corpus: readonly CorpusEntry[],
): void {
  const key = input.change.key;
  for (const s of input.subjects) {
    const hits = page.steps.filter((step) => mentionsTerm(step.instruction, s.term, s.display));
    for (const step of hits) {
      findings.push({
        id: `${key}:${page.pageId}:${step.order}:${s.term}:outdated-dependency`,
        kind: 'outdated-dependency',
        severity: DISRUPTIVE.has(s.action) ? 'high' : 'medium',
        explanation: `Step ${step.order} names ${s.display}, which ${key} will ${s.action}.`,
        source: stepRef(page, step),
        ...base(input, s),
        ...outdatedCorrection(corpus, step, s, key),
      });
    }

    if (hits.length > 0 && DISRUPTIVE.has(s.action)) {
      const replacementCovered =
        s.replacement !== undefined &&
        page.steps.some((step) =>
          mentionsTerm(step.instruction, normaliseTerm(s.replacement!), s.replacement!),
        );
      // The flagged step's own condition ("if the IdP is unavailable") is not a fallback.
      const hasFallback = page.steps.some(
        (step) => !hits.includes(step) && FALLBACK_WORDS.test(step.instruction),
      );
      if (!replacementCovered && !hasFallback) {
        const step = hits[0]!;
        const fallbackText = s.replacement ? replaceTerm(step.instruction, s, s.replacement) : null;
        findings.push({
          id: `${key}:${page.pageId}:${step.order}:${s.term}:missing-fallback`,
          kind: 'missing-fallback',
          severity: 'high',
          explanation: `Step ${step.order} depends on ${s.display}, and no step on this page gives a fallback once it is gone.`,
          source: stepRef(page, step),
          ...base(input, s),
          proposedCorrection: fallbackText
            ? `Add after step ${step.order}: "If ${s.display} is unavailable, ${fallbackText}"`
            : `Add after step ${step.order}: a fallback procedure for when ${s.display} is unavailable (the change names no replacement).`,
          correctionProvenance:
            fallbackText && s.replacement
              ? provenanceFor(
                  corpus,
                  fallbackText,
                  s.replacement,
                  'command',
                  quote(step.instruction),
                )
              : GUIDANCE_ONLY,
        });
      }
    }

    // Stale references: lines of page text outside the numbered steps.
    const stepTexts = page.steps.map((step) => step.instruction);
    const seen = new Set<string>();
    for (const raw of page.text.split('\n')) {
      const line = raw.trim();
      if (line.length === 0 || seen.has(line)) continue;
      if (stepTexts.some((t) => t.includes(line) || line.includes(t))) continue;
      if (!mentionsTerm(line, s.term, s.display)) continue;
      seen.add(line);
      findings.push({
        id: `${key}:${page.pageId}:text:${findings.length}:${s.term}:stale-reference`,
        kind: 'stale-reference',
        severity: 'low',
        explanation: `The page still mentions ${s.display} outside its numbered steps.`,
        source: {
          pageId: page.pageId,
          pageTitle: page.title,
          pageWebuiPath: page.webuiPath,
          stepOrder: null,
          quote: quote(line),
        },
        ...base(input, s),
        ...(s.replacement
          ? (() => {
              const text = replaceTerm(line, s, s.replacement!);
              return {
                proposedCorrection: text,
                correctionProvenance: provenanceFor(
                  corpus,
                  text,
                  s.replacement!,
                  'text',
                  quote(line),
                ),
              };
            })()
          : {
              proposedCorrection: `Remove or update this reference to ${s.display} (${s.action}d by ${key}).`,
              correctionProvenance: GUIDANCE_ONLY,
            }),
      });
    }
  }
}

interface TargetHit {
  page: RunbookEvidence;
  step: RecoveryStep;
  target: string;
}

function detectConflicts(
  input: RunbookDriftInput,
  pages: readonly RunbookEvidence[],
  findings: RunbookDriftFinding[],
  corpus: readonly CorpusEntry[],
): void {
  const hits: TargetHit[] = [];
  for (const page of pages) {
    for (const step of page.steps) {
      const match = TARGET_PATTERN.exec(step.instruction);
      if (match?.[1]) hits.push({ page, step, target: match[1] });
    }
  }
  const relevant = (target: string) =>
    input.subjects.find(
      (s) =>
        normaliseTerm(target) === s.term ||
        (s.replacement !== undefined && normaliseTerm(target) === normaliseTerm(s.replacement)),
    );
  for (let i = 0; i < hits.length; i++) {
    for (let j = i + 1; j < hits.length; j++) {
      const a = hits[i]!;
      const b = hits[j]!;
      if (normaliseTerm(a.target) === normaliseTerm(b.target)) continue;
      const s = relevant(a.target) ?? relevant(b.target);
      if (!s) continue;
      const stale = normaliseTerm(a.target) === s.term ? a : b;
      const other = stale === a ? b : a;
      const target = s.replacement ?? other.target;
      const suggested = replaceTerm(stale.step.instruction, s, target);
      findings.push({
        id: `${input.change.key}:${a.page.pageId}:${a.step.order}:${b.page.pageId}:${b.step.order}:conflicting-instruction`,
        kind: 'conflicting-instruction',
        severity: 'high',
        explanation: `Two steps name different failover targets (${a.target} and ${b.target}).`,
        source: stepRef(stale.page, stale.step),
        conflictsWith: stepRef(other.page, other.step),
        ...base(input, s),
        proposedCorrection: `Use one failover target in both places: ${target}. Suggested text for ${stale.page.title} step ${stale.step.order}: ${suggested}`,
        correctionProvenance: provenanceFor(
          corpus,
          suggested,
          target,
          'command',
          quote(stale.step.instruction),
        ),
      });
    }
  }
}

/** Deterministic runbook drift detection. Pure: same input, same output. */
export function detectRunbookDrift(input: RunbookDriftInput): RunbookDriftReport {
  const notAssessed: RunbookNotAssessed[] = [...(input.unreadPages ?? [])];
  const checked = input.runbooks.filter((page) => {
    if (page.stepSource === 'ordered-list' && page.steps.length > 0) return true;
    notAssessed.push({ pageId: page.pageId, title: page.title, reason: NOT_ASSESSED_NO_STEPS });
    return false;
  });
  const driftResult = (
    status: RunbookDriftReport['status'],
    findings: RunbookDriftFinding[],
    reason?: string,
  ): RunbookDriftReport => ({
    changeKey: input.change.key,
    checkedAt: input.checkedAt,
    status,
    ...(reason ? { notAssessedReason: reason } : {}),
    findings,
    pagesChecked: checked.map((p) => ({ pageId: p.pageId, title: p.title })),
    notAssessed,
  });

  if (input.subjects.length === 0) return driftResult('not-assessed', [], NOT_ASSESSED_NO_SUBJECTS);
  if (checked.length === 0) return driftResult('not-assessed', [], NOT_ASSESSED_NO_PAGES);

  const findings: RunbookDriftFinding[] = [];
  const corpus = buildCorpus(input, checked);
  for (const page of checked) detectPage(input, page, findings, corpus);
  detectConflicts(input, checked, findings, corpus);

  if (findings.length > 0) return driftResult('findings', findings);
  if (notAssessed.length > 0) return driftResult('not-assessed', [], NOT_ASSESSED_PARTIAL);
  return driftResult('no-findings', []);
}

/**
 * The text Copy puts on the clipboard. An unverified correction always carries
 * its warning, so it cannot be pasted as if it were a verified fix.
 */
export function correctionCopyText(finding: RunbookDriftFinding): string {
  const p = finding.correctionProvenance;
  if (p.status === 'substitution-unverified' && p.warning) {
    return `${p.warning}\n${finding.proposedCorrection}`;
  }
  if (p.status === 'verified-from-source' && p.evidence) {
    const where =
      p.evidence.origin === 'jira'
        ? `Jira ${p.evidence.key}`
        : p.evidence.source.stepOrder === null
          ? `${p.evidence.source.pageTitle}, page text`
          : `${p.evidence.source.pageTitle}, step ${p.evidence.source.stepOrder}`;
    const said = p.evidence.origin === 'jira' ? p.evidence.quote : p.evidence.source.quote;
    return `${finding.proposedCorrection}\nVerified from source (${where}): "${said}"`;
  }
  return finding.proposedCorrection;
}
