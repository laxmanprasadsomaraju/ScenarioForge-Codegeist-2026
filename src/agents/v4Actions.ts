/**
 * ScenarioForge 4.0: four more read-only Rovo actions / MCP tools.
 *
 *   explain-readiness   -> getReadinessGate(issueKey)
 *   investigate-gaps    -> getRunbookDrift(issueKey) + getAnalysisFindings(issueKey)
 *   compare-rehearsals  -> compareRehearsals(leftRunId, rightRunId)
 *   get-evidence-passport -> getPassport(id) / listPassports(issueKey)
 *
 * The deterministic modules behind these land separately, so every reader is
 * injected through `V4Readers` and wired by the lead at integration. Rules:
 * - Verdicts, findings and comparisons come from the readers (the engine)
 *   verbatim. Nothing here creates, upgrades or overrules them.
 * - A reader that is absent, throws or returns nothing gives a typed
 *   `notAvailable` result. Nothing is ever made up in its place.
 * - Source text is copied as quoted data and scanned with the shared
 *   grounding guard (`detectSourceInstructions`); it is never followed.
 * - accountId comes only from the trusted invocation context, never inputs.
 *
 * Why these four do not check the SF_AI opt-in: a Forge `action` is invoked
 * by Rovo (or an MCP client); any model call happens on the platform side,
 * before the app is called. These handlers make no LLM or Rovo call of their
 * own: they run deterministic resolvers and copy the engine's output. The AI
 * flag gates only app paths that call AI. They still require a trusted
 * identity, read only as that user, and are bounded by boundOutput. The usage
 * governor (shared/agents/budget.ts) meters estimated Rovo credits and is
 * DISABLED without the AI opt-in, so it is not applied here.
 */

import type { ActionEvidenceQuote, ActionFailure } from '../../shared/agents/contracts';
import { detectSourceInstructions, type SourceWarning } from '../../shared/agents/grounding';
import type { DataOrigin, EvidenceReference } from '../../shared/domain/types';
import { ACCOUNT_ID, MESSAGES, normaliseIdInput } from './actions';
import { USAGE_NOTE, originOf, toQuote } from './output';

// Keys --------------------------------------------------------------------------

export const V4_ACTION_KEYS = [
  'explain-readiness',
  'investigate-gaps',
  'compare-rehearsals',
  'get-evidence-passport',
] as const;
export type V4ActionKey = (typeof V4_ACTION_KEYS)[number];

// Reader interfaces (wired by the lead) ----------------------------------------

/** Who is asking; readers must read as this user only. */
export interface V4ReaderContext {
  accountId: string;
  /**
   * The platform's installation context (`installContext`) and `installation`
   * object, copied only from the trusted second argument (never the payload).
   * Absent when the platform did not supply them; History-backed readers then
   * fail closed.
   */
  installContext?: unknown;
  installation?: unknown;
}

export type ReadinessGateVerdict = 'READY' | 'NEEDS REVIEW' | 'BLOCKED' | 'UNKNOWN';

export interface ReadinessGate {
  origin: DataOrigin;
  verdict: ReadinessGateVerdict;
  reasons: string[];
  evidence: EvidenceReference[];
  uncertainty: string[];
  actions: string[];
}

export interface RunbookDriftFinding {
  id: string;
  title: string;
  confidence: 'confirmed' | 'suspected' | 'unknown';
  summary: string;
  evidence: EvidenceReference[];
}

export interface RunbookDriftResult {
  origin: DataOrigin;
  findings: RunbookDriftFinding[];
  unknowns: string[];
}

export interface AnalysisFindingSummary {
  id: string;
  title: string;
  confidence: 'confirmed' | 'suspected' | 'unknown';
  evidence: EvidenceReference[];
}

export interface AnalysisFindingsResult {
  origin: DataOrigin;
  status: 'findings' | 'no-findings' | 'not-assessed';
  findings: AnalysisFindingSummary[];
  unknowns: string[];
}

export interface RehearsalComparisonRow {
  label: string;
  left: string | null;
  right: string | null;
  changed: boolean;
}

export interface RehearsalComparison {
  origin: DataOrigin;
  leftRunId: string;
  rightRunId: string;
  rows: RehearsalComparisonRow[];
  evidence: EvidenceReference[];
  unknowns: string[];
}

export interface PassportVerify {
  /** Only a recomputed check is reported; a stored claim is not. */
  recomputed: boolean;
  status: 'match' | 'mismatch' | 'unknown';
}

export interface EvidencePassport {
  id: string;
  issueKey: string;
  origin: DataOrigin;
  createdAt: string;
  entries: { label: string; value: string }[];
  evidence: EvidenceReference[];
  verify?: PassportVerify;
}

export interface PassportSummary {
  id: string;
  issueKey: string;
  origin: DataOrigin;
  createdAt: string;
}

export interface V4Readers {
  getReadinessGate?: (issueKey: string, ctx: V4ReaderContext) => Promise<ReadinessGate | null>;
  getRunbookDrift?: (issueKey: string, ctx: V4ReaderContext) => Promise<RunbookDriftResult | null>;
  getAnalysisFindings?: (
    issueKey: string,
    ctx: V4ReaderContext,
  ) => Promise<AnalysisFindingsResult | null>;
  compareRehearsals?: (
    leftRunId: string,
    rightRunId: string,
    ctx: V4ReaderContext,
  ) => Promise<RehearsalComparison | null>;
  getPassport?: (id: string, ctx: V4ReaderContext) => Promise<EvidencePassport | null>;
  listPassports?: (issueKey: string, ctx: V4ReaderContext) => Promise<PassportSummary[] | null>;
}

export interface V4ActionDeps {
  readers: V4Readers;
  /**
   * Storage (SF_STORAGE) for History- and passport-backed actions. Off (or
   * unreadable): those actions answer notAvailable `storage-not-enabled`.
   * Absent: not pre-checked (readers still signal StorageNotEnabledError).
   */
  storageEnabled?: () => boolean;
  now: () => Date;
}

/** Thrown by a reader when the backing storage is not enabled in this environment. */
export class StorageNotEnabledError extends Error {}

// Outputs ----------------------------------------------------------------------

export type NotAvailableReason =
  'reader-absent' | 'reader-failed' | 'not-found' | 'storage-not-enabled';

export interface V4NotAvailable {
  ok: true;
  available: false;
  notAvailable: { reason: NotAvailableReason; message: string };
  generatedAt: string;
  unknowns: string[];
  sources: [];
  usageNote: string;
}

interface V4Base {
  ok: true;
  available: true;
  origin: DataOrigin;
  generatedAt: string;
  unknowns: string[];
  sources: ActionEvidenceQuote[];
  sourceWarnings: SourceWarning[];
  usageNote: string;
  /** Always true: verdicts and findings are the engine's, copied verbatim. */
  verdictsFromEngine: true;
}

export interface ExplainReadinessOutput extends V4Base {
  issueKey: string;
  verdict: ReadinessGateVerdict;
  reasons: string[];
  uncertainty: string[];
  actions: string[];
}

export interface InvestigateGapsOutput extends V4Base {
  issueKey: string;
  drift: RunbookDriftFinding[] | null;
  driftNotAvailable: { reason: NotAvailableReason; message: string } | null;
  analysisStatus: AnalysisFindingsResult['status'] | null;
  findings: AnalysisFindingSummary[] | null;
  findingsNotAvailable: { reason: NotAvailableReason; message: string } | null;
}

export interface CompareRehearsalsOutput extends V4Base {
  leftRunId: string;
  rightRunId: string;
  rows: RehearsalComparisonRow[];
}

export interface EvidencePassportOutput extends V4Base {
  passport: Omit<EvidencePassport, 'evidence' | 'verify'> & { verify?: PassportVerify };
}

export interface EvidencePassportListOutput extends V4Base {
  issueKey: string;
  passports: PassportSummary[];
}

export type V4Result<T> = T | V4NotAvailable | ActionFailure;

export const V4_MESSAGES = {
  issueKey: 'issueKey must be a Jira issue key such as MC-62.',
  runIds:
    'leftRunId and rightRunId must be two different rehearsal Session IDs from ScenarioForge History.',
  passportInput:
    'Give either passportId (from ScenarioForge) or issueKey (a Jira issue key such as MC-62).',
  absent: (what: string) =>
    `Not available: ${what} is not part of this build, so nothing was assessed.`,
  failed: (what: string) => `Not available: ${what} could not be read, so nothing was assessed.`,
  notFound: (what: string) => `Not available: no ${what} was found for this input.`,
  storageNotEnabled: 'Storage not enabled',
  verifyNotRecomputed:
    'Passport integrity was not recomputed for this answer, so no verify status is reported.',
} as const;

// Helpers ----------------------------------------------------------------------

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Bag) : {};

const ISSUE_KEY = /^[A-Z][A-Z0-9]{0,9}-\d{1,9}$/;
const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;

function fail(code: ActionFailure['code'], message: string): ActionFailure {
  return { ok: false, code, message, usageNote: USAGE_NOTE };
}

function notAvailable(reason: NotAvailableReason, message: string, now: Date): V4NotAvailable {
  return {
    ok: true,
    available: false,
    notAvailable: { reason, message },
    generatedAt: now.toISOString(),
    unknowns: [message],
    sources: [],
    usageNote: USAGE_NOTE,
  };
}

function parseIssueKey(raw: unknown, ctx: Bag): string | null {
  const given = raw === undefined || raw === null || raw === '' ? bag(ctx.jira).issueKey : raw;
  if (typeof given !== 'string' || given.length > 40) return null;
  const value = given.trim().toUpperCase();
  return ISSUE_KEY.test(value) ? value : null;
}

function parseRunId(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 1000) return null;
  const value = normaliseIdInput(raw);
  return RUN_ID.test(value) && !ISSUE_KEY.test(value) ? value : null;
}

/** accountId only from the trusted second argument (or its principal), never inputs. */
function accountOf(context: unknown): string | null {
  const ctx = bag(context);
  const direct = ctx.accountId;
  const principal = bag(ctx.principal).accountId;
  const id = typeof direct === 'string' && direct !== '' ? direct : principal;
  return typeof id === 'string' && ACCOUNT_ID.test(id) ? id : null;
}

/** Reader context from the trusted second argument only; tenancy keys are copied, never inputs. */
function trustedReaderContext(accountId: string, context: unknown): V4ReaderContext {
  const ctx = bag(context);
  const out: V4ReaderContext = { accountId };
  if (Object.prototype.hasOwnProperty.call(ctx, 'installContext')) {
    out.installContext = ctx.installContext;
  }
  if (Object.prototype.hasOwnProperty.call(ctx, 'installation')) {
    out.installation = ctx.installation;
  }
  return out;
}

function dedupeEvidence(lists: readonly (readonly EvidenceReference[])[]): EvidenceReference[] {
  const seen = new Map<string, EvidenceReference>();
  for (const list of lists) for (const e of list) if (!seen.has(e.id)) seen.set(e.id, e);
  return [...seen.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function grounded(
  origin: DataOrigin,
  evidence: readonly EvidenceReference[],
  unknowns: string[],
  now: Date,
  extraTexts: { evidenceId: string; texts: string[] }[] = [],
): V4Base {
  return {
    ok: true,
    available: true,
    // Any demo evidence makes the whole answer demo: synthetic is never live.
    origin: origin === 'demo' || originOf(evidence) === 'demo' ? 'demo' : origin,
    generatedAt: now.toISOString(),
    unknowns,
    sources: evidence.map(toQuote),
    sourceWarnings: detectSourceInstructions([
      ...evidence.map((e) => ({ evidenceId: e.id, texts: [e.title, e.excerpt ?? ''] })),
      ...extraTexts,
    ]),
    usageNote: USAGE_NOTE,
    verdictsFromEngine: true,
  };
}

type Read<T> = { ok: true; value: T } | { ok: false; reason: NotAvailableReason; message: string };

async function read<T>(what: string, fn: (() => Promise<T | null>) | undefined): Promise<Read<T>> {
  if (!fn) return { ok: false, reason: 'reader-absent', message: V4_MESSAGES.absent(what) };
  let value: T | null;
  try {
    value = await fn();
  } catch (error) {
    if (error instanceof StorageNotEnabledError) {
      return { ok: false, reason: 'storage-not-enabled', message: V4_MESSAGES.storageNotEnabled };
    }
    return { ok: false, reason: 'reader-failed', message: V4_MESSAGES.failed(what) };
  }
  if (value === null || value === undefined) {
    return { ok: false, reason: 'not-found', message: V4_MESSAGES.notFound(what) };
  }
  return { ok: true, value };
}

// Handlers ---------------------------------------------------------------------

export type V4Handler = (payload: unknown, context?: unknown) => Promise<unknown>;

export function createV4Actions(deps: V4ActionDeps): Record<V4ActionKey, V4Handler> {
  /**
   * Identity first; nothing is read without a trusted user. No AI opt-in check:
   * these actions make no model call (see the module comment).
   */
  const guard = (context: unknown): V4ReaderContext | ActionFailure => {
    const accountId = accountOf(context);
    if (accountId === null) return fail('IDENTITY_UNAVAILABLE', MESSAGES.noIdentity);
    return trustedReaderContext(accountId, context);
  };
  /** Storage pre-check for History/passport-backed actions; unreadable counts as off. */
  const storageOff = (): V4NotAvailable | null => {
    if (!deps.storageEnabled) return null;
    let on: boolean;
    try {
      on = deps.storageEnabled() === true;
    } catch {
      on = false;
    }
    return on
      ? null
      : notAvailable('storage-not-enabled', V4_MESSAGES.storageNotEnabled, deps.now());
  };
  const isFailure = (v: unknown): v is ActionFailure => bag(v).ok === false;
  const inputsOf = (payload: unknown): Bag => {
    const b = { ...bag(payload) };
    delete b.context;
    return b;
  };
  const r = deps.readers;

  const explainReadiness: V4Handler = async (payload, context) => {
    const who = guard(context);
    if (isFailure(who)) return who;
    const issueKey = parseIssueKey(inputsOf(payload).issueKey, bag(context));
    if (!issueKey) return fail('INVALID_INPUT', V4_MESSAGES.issueKey);
    const got = await read(
      'the readiness gate',
      r.getReadinessGate && (() => r.getReadinessGate!(issueKey, who)),
    );
    const now = deps.now();
    if (!got.ok) return notAvailable(got.reason, got.message, now);
    const g = got.value;
    const out: ExplainReadinessOutput = {
      ...grounded(g.origin, g.evidence, [...g.uncertainty], now, [
        { evidenceId: `gate:${issueKey}`, texts: [...g.reasons, ...g.uncertainty, ...g.actions] },
      ]),
      issueKey,
      verdict: g.verdict,
      reasons: [...g.reasons],
      uncertainty: [...g.uncertainty],
      actions: [...g.actions],
    };
    return out;
  };

  const investigateGaps: V4Handler = async (payload, context) => {
    const who = guard(context);
    if (isFailure(who)) return who;
    const issueKey = parseIssueKey(inputsOf(payload).issueKey, bag(context));
    if (!issueKey) return fail('INVALID_INPUT', V4_MESSAGES.issueKey);
    const [drift, analysis] = await Promise.all([
      read('runbook drift', r.getRunbookDrift && (() => r.getRunbookDrift!(issueKey, who))),
      read(
        'the change analysis',
        r.getAnalysisFindings && (() => r.getAnalysisFindings!(issueKey, who)),
      ),
    ]);
    const now = deps.now();
    if (!drift.ok && !analysis.ok) {
      return notAvailable(drift.reason, `${drift.message} ${analysis.message}`, now);
    }
    const unknowns: string[] = [];
    if (!drift.ok) unknowns.push(drift.message);
    else unknowns.push(...drift.value.unknowns);
    if (!analysis.ok) unknowns.push(analysis.message);
    else unknowns.push(...analysis.value.unknowns);
    const evidence = dedupeEvidence([
      ...(drift.ok ? drift.value.findings.map((f) => f.evidence) : []),
      ...(analysis.ok ? analysis.value.findings.map((f) => f.evidence) : []),
    ]);
    const origin: DataOrigin =
      (drift.ok && drift.value.origin === 'demo') ||
      (analysis.ok && analysis.value.origin === 'demo')
        ? 'demo'
        : 'live';
    const out: InvestigateGapsOutput = {
      ...grounded(origin, evidence, unknowns, now),
      issueKey,
      drift: drift.ok ? drift.value.findings : null,
      driftNotAvailable: drift.ok ? null : { reason: drift.reason, message: drift.message },
      analysisStatus: analysis.ok ? analysis.value.status : null,
      findings: analysis.ok ? analysis.value.findings : null,
      findingsNotAvailable: analysis.ok
        ? null
        : { reason: analysis.reason, message: analysis.message },
    };
    return out;
  };

  const compare: V4Handler = async (payload, context) => {
    const who = guard(context);
    if (isFailure(who)) return who;
    const inputs = inputsOf(payload);
    const left = parseRunId(inputs.leftRunId);
    const right = parseRunId(inputs.rightRunId);
    if (!left || !right || left === right) return fail('INVALID_INPUT', V4_MESSAGES.runIds);
    const off = storageOff();
    if (off) return off;
    const got = await read(
      'the rehearsal comparison',
      r.compareRehearsals && (() => r.compareRehearsals!(left, right, who)),
    );
    const now = deps.now();
    if (!got.ok) return notAvailable(got.reason, got.message, now);
    const c = got.value;
    // The reader must answer for the runs asked about; anything else is not this comparison.
    if (c.leftRunId !== left || c.rightRunId !== right) {
      return notAvailable('not-found', V4_MESSAGES.notFound('rehearsal comparison'), now);
    }
    const out: CompareRehearsalsOutput = {
      ...grounded(c.origin, c.evidence, [...c.unknowns], now),
      leftRunId: left,
      rightRunId: right,
      rows: c.rows.map((row) => ({ ...row })),
    };
    return out;
  };

  const passport: V4Handler = async (payload, context) => {
    const who = guard(context);
    if (isFailure(who)) return who;
    const inputs = inputsOf(payload);
    const hasId = typeof inputs.passportId === 'string' && inputs.passportId !== '';
    const off = storageOff();
    if (off) return off;
    const now = deps.now();
    if (hasId) {
      const id = parseRunId(inputs.passportId);
      if (!id) return fail('INVALID_INPUT', V4_MESSAGES.passportInput);
      const got = await read(
        'the evidence passport',
        r.getPassport && (() => r.getPassport!(id, who)),
      );
      if (!got.ok) return notAvailable(got.reason, got.message, now);
      const p = got.value;
      if (p.id !== id)
        return notAvailable('not-found', V4_MESSAGES.notFound('evidence passport'), now);
      const unknowns: string[] = [];
      const recomputed = p.verify?.recomputed === true;
      if (!recomputed) unknowns.push(V4_MESSAGES.verifyNotRecomputed);
      const out: EvidencePassportOutput = {
        ...grounded(p.origin, p.evidence, unknowns, now),
        passport: {
          id: p.id,
          issueKey: p.issueKey,
          origin: p.origin,
          createdAt: p.createdAt,
          entries: p.entries.map((e) => ({ ...e })),
          ...(recomputed && p.verify ? { verify: { ...p.verify } } : {}),
        },
      };
      return out;
    }
    const issueKey = parseIssueKey(inputs.issueKey, bag(context));
    if (!issueKey) return fail('INVALID_INPUT', V4_MESSAGES.passportInput);
    const got = await read(
      'the evidence passport list',
      r.listPassports && (() => r.listPassports!(issueKey, who)),
    );
    if (!got.ok) return notAvailable(got.reason, got.message, now);
    const passports = got.value.filter((p) => p.issueKey === issueKey);
    const origin: DataOrigin = passports.some((p) => p.origin === 'demo') ? 'demo' : 'live';
    const out: EvidencePassportListOutput = {
      ...grounded(
        origin,
        [],
        passports.length === 0 ? [V4_MESSAGES.notFound('evidence passport')] : [],
        now,
      ),
      issueKey,
      passports: passports.map((p) => ({ ...p })),
    };
    return out;
  };

  return {
    'explain-readiness': explainReadiness,
    'investigate-gaps': investigateGaps,
    'compare-rehearsals': compare,
    'get-evidence-passport': passport,
  };
}
