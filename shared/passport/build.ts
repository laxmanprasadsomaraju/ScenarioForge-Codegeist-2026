import type { ChangeAnalysis } from '../analysis/types';
import type { DataOrigin, SimulationScenario } from '../domain/types';
import type { RunProvenance } from '../history/types';
import { sha256Hex } from '../remediation/sha256';
import { canonicalJson } from '../simulation/replay';
import type { SessionAuditRecord } from '../simulation/types';
import type {
  EvidencePassport,
  PassportFinding,
  PassportOmittedRun,
  PassportReadiness,
  PassportRehearsal,
  PassportRunbook,
  PassportSectionState,
  PassportSummary,
  PassportTeamworkGraph,
  ReadinessVerdictInput,
} from './types';
import { PASSPORT_SCHEMA_VERSION } from './types';

/** Most rehearsal runs one passport may reference. */
export const MAX_PASSPORT_RUNS = 5;
const MAX_REASONS = 10;
const MAX_REASON_CHARS = 300;
const VERDICTS: ReadonlySet<string> = new Set(['READY', 'NEEDS REVIEW', 'BLOCKED', 'UNKNOWN']);
const SECTION_STATES: ReadonlySet<string> = new Set([
  'results',
  'partial',
  'no-results',
  'not-queried',
  'permission-required',
  'unavailable',
]);

/** Person ARIs (identity/user) and email addresses: never stored in a passport. */
const PERSON_REF = /ari:cloud:identity::[^\s"',)]*|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export function scrubPersonRefs(text: string): string {
  return text.replace(PERSON_REF, '[person removed]');
}

/** True when the canonical record mentions a person ARI or an email address. */
export function containsPersonRef(value: unknown): boolean {
  return new RegExp(PERSON_REF.source).test(canonicalJson(value));
}

function cleanReasons(reasons: unknown): string[] {
  if (!Array.isArray(reasons)) return [];
  return reasons
    .filter((r): r is string => typeof r === 'string' && r.trim() !== '')
    .slice(0, MAX_REASONS)
    .map((r) => scrubPersonRefs(r).slice(0, MAX_REASON_CHARS));
}

/** An absent or malformed verdict is "not assessed", never a pass. */
export function passportReadiness(
  input: ReadinessVerdictInput | null | undefined,
): PassportReadiness {
  if (!input || typeof input !== 'object' || !VERDICTS.has(input.verdict)) {
    return {
      status: 'not-assessed',
      verdict: 'NOT ASSESSED',
      reasons: ['No readiness verdict was available when this passport was created.'],
    };
  }
  return { status: 'assessed', verdict: input.verdict, reasons: cleanReasons(input.reasons) };
}

/** Section states only (no nodes, no people). Unknown states are dropped. */
export function passportTeamworkGraph(
  sections: Record<string, { state: string; reason: string }> | null | undefined,
): PassportTeamworkGraph {
  const out: Record<string, PassportSectionState> = {};
  if (sections && typeof sections === 'object') {
    for (const [name, value] of Object.entries(sections)) {
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(name)) continue;
      if (!value || !SECTION_STATES.has(value.state)) continue;
      out[name] = {
        state: value.state as PassportSectionState['state'],
        reason: scrubPersonRefs(String(value.reason ?? '')).slice(0, MAX_REASON_CHARS),
      };
    }
  }
  if (Object.keys(out).length === 0) {
    return {
      status: 'not-assessed',
      reason: 'Teamwork Graph coverage was not read for this passport.',
      sections: {},
    };
  }
  return { status: 'assessed', sections: out };
}

/** A run as the caller's verified history returns it. */
export interface PassportRunInput {
  runId: string;
  scenario: SimulationScenario;
  provenance: RunProvenance | null;
  audit: SessionAuditRecord;
  completedAt: string;
}

/** SHA-256 over the canonical audit record a replay produces. */
export function replayHashOf(audit: SessionAuditRecord): string {
  return sha256Hex(canonicalJson(audit));
}

export function rehearsalOf(run: PassportRunInput, keepReplayInputs = true): PassportRehearsal {
  const evaluation = run.audit.evaluation;
  const decisionIds = run.audit.decisions.map((d) => d.decisionId);
  return {
    runId: run.runId,
    scenarioId: run.scenario.id,
    scenarioVersion: run.scenario.version,
    scenarioFingerprint: run.audit.scenarioFingerprint,
    origin: run.scenario.origin,
    synthetic: run.scenario.origin !== 'live',
    completedAt: run.completedAt,
    decisionIds,
    outcome: {
      status: run.audit.status,
      metCount: evaluation?.metCount ?? 0,
      totalCount: evaluation?.totalCount ?? 0,
      elapsedMinutes: run.audit.elapsedMinutes,
    },
    replayHash: replayHashOf(run.audit),
    ...(keepReplayInputs
      ? {
          replay: {
            scenario: structuredClone(run.scenario),
            sessionId: run.audit.sessionId,
            startedAt: run.audit.startedAt,
            decisionIds,
          },
        }
      : {}),
  };
}

function findingsOf(analysis: ChangeAnalysis): PassportFinding[] {
  return analysis.findings.map((f) => ({
    id: f.id,
    confidence: f.confidence,
    pageId: f.pageId,
    pageTitle: f.pageTitle,
    stepOrder: f.stepOrder,
    subject: f.subject.display,
    explanation: f.explanation,
    evidence: f.evidence.map((e) => ({
      kind: e.kind,
      title: e.title,
      excerpt: e.excerpt ?? null,
    })),
  }));
}

/** Runbook pages read, with the steps findings quote verbatim. */
function runbooksOf(analysis: ChangeAnalysis): PassportRunbook[] {
  const pages = new Map<string, PassportRunbook>();
  for (const page of analysis.coverage.pagesChecked) {
    pages.set(page.pageId, {
      pageId: page.pageId,
      title: page.title,
      webuiPath: page.webuiPath,
      stepSource: page.stepSource,
      quotedSteps: [],
    });
  }
  for (const f of analysis.findings) {
    let page = pages.get(f.pageId);
    if (!page) {
      page = {
        pageId: f.pageId,
        title: f.pageTitle,
        webuiPath: f.pageWebuiPath,
        stepSource: 'ordered-list',
        quotedSteps: [],
      };
      pages.set(f.pageId, page);
    }
    const quote = f.evidence.find(
      (e) => e.kind === 'runbook-step' || e.kind === 'confluence-page',
    )?.excerpt;
    if (quote && !page.quotedSteps.some((s) => s.order === f.stepOrder)) {
      page.quotedSteps.push({ order: f.stepOrder, quote });
    }
  }
  const out = [...pages.values()];
  for (const p of out) p.quotedSteps.sort((a, b) => a.order - b.order);
  return out;
}

export interface BuildPassportInput {
  origin: DataOrigin;
  analysis: ChangeAnalysis;
  /** When the change was read; defaults to the analysis time. */
  changeReadAt?: string;
  runs?: PassportRunInput[];
  omittedRuns?: PassportOmittedRun[];
  readiness?: ReadinessVerdictInput | null;
  teamworkGraph?: Record<string, { state: string; reason: string }> | null;
  createdAt: string;
  /** False drops the replay inputs (size limit): the runs are then not replayable. */
  keepReplayInputs?: boolean;
}

/** Hash input: the record without `contentHash`. */
export function passportHash(
  record: Omit<EvidencePassport, 'contentHash'> | EvidencePassport,
): string {
  return sha256Hex(canonicalJson({ ...record, contentHash: undefined }));
}

/** Pure and deterministic: equal input gives an equal record and hash. */
export function buildPassport(input: BuildPassportInput): EvidencePassport {
  const a = input.analysis;
  const rehearsals = (input.runs ?? [])
    .slice(0, MAX_PASSPORT_RUNS)
    .map((r) => rehearsalOf(r, input.keepReplayInputs !== false));
  const synthetic = input.origin !== 'live' || rehearsals.some((r) => r.synthetic);
  const changeReadAt = input.changeReadAt ?? a.analyzedAt;
  const body: Omit<EvidencePassport, 'contentHash' | 'id'> = {
    kind: 'evidence-passport',
    schemaVersion: PASSPORT_SCHEMA_VERSION,
    origin: input.origin,
    synthetic,
    originLabel: synthetic
      ? 'Synthetic: includes demo content. Rehearsal outcomes are modelled, not observed.'
      : 'Live: read from Jira and Confluence as the signed-in user. Rehearsal outcomes are modelled on a simulated clock.',
    change: {
      key: a.change.key,
      summary: a.change.summary,
      browsePath: a.change.browsePath,
      updated: a.change.updated ?? null,
      readAt: changeReadAt,
    },
    analysis: {
      status: a.status,
      notAssessedReason: a.notAssessedReason ?? null,
      analyzedAt: a.analyzedAt,
      pagesFound: a.coverage.pagesFound,
      pagesRead: a.coverage.pagesRead,
      pagesSkipped: a.coverage.pagesSkipped,
    },
    runbookEvidence: runbooksOf(a),
    findings: findingsOf(a),
    teamworkGraph: passportTeamworkGraph(input.teamworkGraph),
    readiness: passportReadiness(input.readiness),
    rehearsals,
    omittedRuns: [...(input.omittedRuns ?? [])],
    timestamps: { createdAt: input.createdAt, changeReadAt, analyzedAt: a.analyzedAt },
  };
  const id = 'pp-' + sha256Hex(canonicalJson(body)).slice(0, 24);
  const withId = { ...body, id };
  return { ...withId, contentHash: passportHash(withId) };
}

export function summarizePassport(p: EvidencePassport): PassportSummary {
  return {
    id: p.id,
    changeKey: p.change.key,
    createdAt: p.timestamps.createdAt,
    origin: p.origin,
    synthetic: p.synthetic,
    findingCount: p.findings.length,
    rehearsalCount: p.rehearsals.length,
    readiness: p.readiness.verdict,
    contentHash: p.contentHash,
  };
}

/** The JSON export: exactly the canonical record. */
export function exportPassportJson(p: EvidencePassport): string {
  return canonicalJson(p);
}
