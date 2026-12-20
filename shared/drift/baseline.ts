import { readChange } from '../analysis/subjects';
import type { ChangeAction } from '../analysis/types';
import type { VerifiedRun } from '../history/types';
import type { DriftBaseline } from './types';

/**
 * Recovers what a saved generated rehearsal assumed, from the stored, verified
 * run only (scenario snapshot and provenance). Nothing is read from Jira or
 * Confluence here. Pure and deterministic.
 *
 * Sources inside the run:
 * - finding id `{changeKey}:{pageId}:{stepOrder}:{term}` (shared/analysis/engine.ts)
 * - evidence `{findingId}:change` and `{findingId}:step`: verbatim quotes with
 *   their links and retrieval times
 * - the scenario summary sentence written by shared/rehearsal/generate.ts that
 *   says whether the change named a replacement
 */

const FINDING_ID = /^([A-Z][A-Z0-9_]*-\d+):(\d{1,19}):(\d{1,4}):([a-z0-9]{1,40})$/;
const NAMES_REPLACEMENT = /The change names (.{1,200}?) as the replacement\./;
const NO_REPLACEMENT = 'The change does not name a replacement.';

export type BaselineResult =
  | { ok: true; baseline: DriftBaseline }
  /** `demo`: a synthetic run with no live source. `incomplete`: the run lacks recorded evidence. */
  | { ok: false; reason: 'demo' | 'incomplete' };

function recordedSubject(
  changeKey: string,
  excerpt: string,
  term: string,
): { action: ChangeAction; display: string } | null {
  try {
    const reading = readChange({
      origin: 'live',
      key: changeKey,
      summary: excerpt,
      descriptionText: null,
      status: '',
      issueType: '',
      updated: null,
      browsePath: '',
      remoteLinks: [],
      retrievedAt: '',
    });
    const subject = reading.subjects.find((s) => s.term === term);
    return subject ? { action: subject.action, display: subject.display } : null;
  } catch {
    return null;
  }
}

export function baselineFromRun(run: VerifiedRun): BaselineResult {
  const provenance = run.provenance;
  if (!provenance) return { ok: false, reason: 'demo' };
  const match = FINDING_ID.exec(provenance.findingId);
  if (!match || match[1] !== provenance.changeKey) return { ok: false, reason: 'incomplete' };
  const [, changeKey, pageId, order, term] = match as unknown as [
    string,
    string,
    string,
    string,
    string,
  ];
  const evidence = run.scenario.evidence ?? [];
  const changeEv = evidence.find((e) => e.id === `${provenance.findingId}:change`);
  const stepEv = evidence.find((e) => e.id === `${provenance.findingId}:step`);
  if (!changeEv?.excerpt || !stepEv?.excerpt) return { ok: false, reason: 'incomplete' };

  const subject = recordedSubject(changeKey, changeEv.excerpt, term);
  const summary = run.scenario.summary ?? '';
  const named = NAMES_REPLACEMENT.exec(summary);
  const replacement: DriftBaseline['replacement'] = named
    ? { known: true, value: named[1]! }
    : summary.includes(NO_REPLACEMENT)
      ? { known: true, value: null }
      : { known: false };

  return {
    ok: true,
    baseline: {
      runId: run.runId,
      rehearsedAt: run.completedAt,
      changeKey,
      findingId: provenance.findingId,
      pageId,
      stepOrder: Number(order),
      term,
      changeTitle: changeEv.title,
      ...(changeEv.url ? { changeUrl: changeEv.url } : {}),
      changeExcerpt: changeEv.excerpt,
      changeRetrievedAt: changeEv.retrievedAt ?? null,
      pageTitle: run.scenario.procedure?.title ?? stepEv.title,
      ...(stepEv.url ? { pageUrl: stepEv.url } : {}),
      stepText: stepEv.excerpt,
      stepRetrievedAt: stepEv.retrievedAt ?? null,
      action: subject?.action ?? null,
      display: subject?.display ?? term,
      replacement,
      confidence: provenance.confidence,
    },
  };
}
