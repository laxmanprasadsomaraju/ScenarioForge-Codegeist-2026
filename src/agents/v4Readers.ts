/**
 * Read-only readers behind the v4 Rovo actions / MCP tools (src/agents/v4Actions.ts).
 *
 * Each reader calls an existing deterministic resolver as the invoking user and
 * maps its output to the V4 shape. Rules (CLAUDE.md hard rules):
 * - Verdicts, findings, confidences and comparison changes are copied, never
 *   created, upgraded or overruled. A drift finding carries no confidence of
 *   its own, so it is reported as `suspected` (never `confirmed`).
 * - "You cannot see this" (NOT_FOUND / FORBIDDEN) answers `null` (not-found);
 *   any other failure throws, which the action reports as `reader-failed`.
 * - The user and installation come from V4ReaderContext, which the action
 *   builds from the trusted second argument only. Nothing is logged.
 */
import type { ChangeAnalysis } from '../../shared/analysis/types';
import type { ApiResult, GetRehearsalRunResponse } from '../../shared/api';
import { createCompareResolver } from '../history/compare';
import type { ResolverRequest } from '../history/resolvers';
import type { CompareRehearsalsResponse, ComparisonCell } from '../../shared/comparison';
import type { DataOrigin, EvidenceReference } from '../../shared/domain/types';
import type {
  EvidencePassport as StoredPassport,
  GetPassportResponse,
  ListPassportsResponse,
  VerifyPassportResponse,
} from '../../shared/passport';
import type { GetReadinessGateResponse } from '../../shared/readiness/types';
import type { RunbookDriftReport, RunbookSourceRef } from '../../shared/runbookDrift';
import { PASSPORT_NOT_ENABLED } from '../../shared/passport';
import { HISTORY_NOT_ENABLED } from '../../shared/api';
import { StorageNotEnabledError } from './v4Actions';
import type {
  AnalysisFindingsResult,
  EvidencePassport,
  PassportSummary,
  PassportVerify,
  ReadinessGate,
  RehearsalComparison,
  RunbookDriftResult,
  V4ReaderContext,
  V4Readers,
} from './v4Actions';

/** A resolver request built from the trusted reader context; never from tool inputs. */
export interface TrustedRequest {
  payload: Record<string, unknown>;
  context: { accountId: string; installContext?: unknown; installation?: unknown };
}

export interface V4ReaderDeps {
  /** createReadinessGate(...).getReadinessGate over analyzeChange + the caller's history. */
  readinessGate: (request: ResolverRequest) => Promise<ApiResult<GetReadinessGateResponse>>;
  runbookDrift: (issueKey: string) => Promise<ApiResult<RunbookDriftReport>>;
  analyze: (issueKey: string) => Promise<ApiResult<ChangeAnalysis>>;
  /** The History getRehearsalRun resolver (same gate, ownership and verification checks). */
  getRehearsalRun: (request: ResolverRequest) => Promise<ApiResult<GetRehearsalRunResponse>>;
  getPassport: (request: ResolverRequest) => Promise<ApiResult<GetPassportResponse>>;
  verifyPassport: (request: ResolverRequest) => Promise<ApiResult<VerifyPassportResponse>>;
  listPassports: (request: ResolverRequest) => Promise<ApiResult<ListPassportsResponse>>;
}

const HIDDEN = new Set(['NOT_FOUND', 'FORBIDDEN']);

class ReaderFailed extends Error {}

const NOT_ENABLED: ReadonlySet<string> = new Set([PASSPORT_NOT_ENABLED, HISTORY_NOT_ENABLED]);

/** A storage gate that says storage is off throws StorageNotEnabledError (not reader-failed). */
function checkGate(res: { status: string; detail?: unknown }): void {
  if (
    res.status === 'UNAVAILABLE' &&
    typeof res.detail === 'string' &&
    NOT_ENABLED.has(res.detail)
  ) {
    throw new StorageNotEnabledError();
  }
}

/** ok data, `null` for not-found/forbidden, throws otherwise. */
function unwrap<T>(result: ApiResult<T>): T | null {
  if (result.ok) return result.data;
  if (HIDDEN.has(result.error.code)) return null;
  throw new ReaderFailed();
}

export function trustedRequest(
  ctx: V4ReaderContext,
  payload: Record<string, unknown>,
): TrustedRequest {
  const context: TrustedRequest['context'] = { accountId: ctx.accountId };
  if (ctx.installContext !== undefined) context.installContext = ctx.installContext;
  if (ctx.installation !== undefined) context.installation = ctx.installation;
  return { payload, context };
}

// Mappers (pure, exported for tests) --------------------------------------------

export function mapReadinessGate(g: GetReadinessGateResponse): ReadinessGate {
  const evidence: EvidenceReference[] = [];
  for (const input of g.inputs) {
    input.evidence.forEach((e, i) => {
      evidence.push({
        id: `gate:${input.id}:${i}`,
        origin: 'live',
        kind: e.path?.startsWith('/browse/') ? 'jira-issue' : 'confluence-page',
        title: e.label,
        ...(e.excerpt !== undefined ? { excerpt: e.excerpt } : {}),
      });
    });
  }
  return {
    origin: 'live',
    verdict: g.verdict,
    reasons: [...g.reasons],
    evidence,
    uncertainty: g.uncertainty.map((u) => `${u.title}: ${u.reason}`),
    actions: [...g.recommendedActions],
  };
}

function driftRef(id: string, ref: RunbookSourceRef): EvidenceReference {
  return {
    id,
    origin: 'live',
    kind: 'runbook-step',
    title: ref.stepOrder === null ? ref.pageTitle : `${ref.pageTitle}, step ${ref.stepOrder}`,
    excerpt: ref.quote,
  };
}

export function mapRunbookDrift(r: RunbookDriftReport): RunbookDriftResult {
  const unknowns: string[] = [];
  if (r.status === 'not-assessed') {
    unknowns.push(r.notAssessedReason ?? 'Runbook drift was not assessed.');
  }
  for (const page of r.notAssessed) unknowns.push(`${page.title}: ${page.reason}`);
  return {
    origin: 'live',
    findings: r.findings.map((f) => ({
      id: f.id,
      title: `${f.kind} (${f.severity}): ${f.subject.display}`,
      // The detector has no confidence level; never reported as confirmed.
      confidence: 'suspected',
      summary: f.explanation,
      evidence: [
        driftRef(`drift:${f.id}:source`, f.source),
        ...(f.conflictsWith ? [driftRef(`drift:${f.id}:conflict`, f.conflictsWith)] : []),
        {
          id: `drift:${f.id}:jira`,
          origin: 'live',
          kind: 'jira-issue',
          title: f.jira.key,
          excerpt: f.jira.quote,
        },
      ],
    })),
    unknowns,
  };
}

const CONFIDENCE: Record<string, 'confirmed' | 'suspected'> = {
  confirmed: 'confirmed',
  suspected: 'suspected',
};

export function mapAnalysisFindings(a: ChangeAnalysis): AnalysisFindingsResult {
  const unknowns: string[] = [];
  if (a.status === 'not-assessed') {
    unknowns.push(a.notAssessedReason ?? 'The change analysis was not assessed.');
  }
  if (a.coverage.pagesSkipped > 0) {
    unknowns.push(
      `${a.coverage.pagesSkipped} recovery page(s) were found but not read, so they were not assessed.`,
    );
  }
  const findings = a.findings.map((f) => ({
    id: f.id,
    title: `${f.pageTitle}, step ${f.stepOrder}: ${f.subject.display}`,
    // Confirmed -> confirmed, Suspected -> suspected; anything else -> unknown.
    confidence: CONFIDENCE[f.confidence] ?? ('unknown' as const),
    evidence: f.evidence.map((e) => ({ ...e })),
  }));
  const origin: DataOrigin = findings.some((f) => f.evidence.some((e) => e.origin === 'demo'))
    ? 'demo'
    : 'live';
  return { origin, status: a.status, findings, unknowns };
}

const cellText = (c: ComparisonCell): string | null => (c.recorded ? c.text : null);

export const SIMULATED_NOTE =
  'Rehearsal outcomes are modelled on a simulated clock, not observed in production.';

export function mapComparison(
  res: CompareRehearsalsResponse,
  origins: readonly DataOrigin[],
): RehearsalComparison | null {
  if (res.status === 'SAME_RUN') return null;
  if (res.status === 'RUN_UNAVAILABLE') {
    if (res.reason === 'NOT_FOUND') return null;
    throw new ReaderFailed();
  }
  const c = res.comparison;
  const unknowns = [SIMULATED_NOTE];
  for (const d of c.dimensions) {
    if (d.change === 'not-recorded') unknowns.push(`${d.label}: not recorded on either run.`);
    if (d.change === 'not-comparable') unknowns.push(`${d.label}: not comparable (${d.note})`);
  }
  if (c.comparability?.status === 'not-comparable') {
    unknowns.push('The runs are not like for like: ' + c.comparability.reasons.join(' '));
  }
  if (c.comparability?.status === 'runbook-fix') {
    unknowns.push(
      'The second run used the corrected runbook. This is modelled only; it does not prove the fix works in production.',
    );
  }
  return {
    // Unless both runs are known live, the comparison is labelled demo.
    origin: origins.length === 2 && origins.every((o) => o === 'live') ? 'live' : 'demo',
    leftRunId: c.left.runId,
    rightRunId: c.right.runId,
    rows: c.dimensions.map((d) => ({
      label: d.label,
      left: cellText(d.left),
      right: cellText(d.right),
      // Copied from the engine's change: only better/worse/changed count as changed.
      changed: d.change === 'better' || d.change === 'worse' || d.change === 'changed',
    })),
    evidence: [],
    unknowns,
  };
}

const EVIDENCE_KINDS: ReadonlySet<string> = new Set([
  'jira-issue',
  'confluence-page',
  'jsm-service',
  'teamwork-graph',
  'runbook-step',
  'scenario-rule',
]);

const passportOrigin = (p: { origin: DataOrigin; synthetic: boolean }): DataOrigin =>
  p.synthetic || p.origin === 'demo' ? 'demo' : 'live';

export function mapPassport(p: StoredPassport, verify: PassportVerify | null): EvidencePassport {
  const origin = passportOrigin(p);
  const evidence: EvidenceReference[] = [];
  for (const f of p.findings) {
    f.evidence.forEach((e, i) => {
      evidence.push({
        id: `pp:${f.id}:${i}`,
        origin,
        kind: (EVIDENCE_KINDS.has(e.kind) ? e.kind : 'runbook-step') as EvidenceReference['kind'],
        title: e.title,
        ...(e.excerpt !== null ? { excerpt: e.excerpt } : {}),
      });
    });
  }
  return {
    id: p.id,
    issueKey: p.change.key,
    origin,
    createdAt: p.timestamps.createdAt,
    entries: [
      { label: 'Origin', value: p.originLabel },
      { label: 'Readiness verdict', value: p.readiness.verdict },
      { label: 'Analysis status', value: p.analysis.status },
      { label: 'Findings', value: String(p.findings.length) },
      { label: 'Rehearsals', value: String(p.rehearsals.length) },
      { label: 'Omitted rehearsals', value: String(p.omittedRuns.length) },
      { label: 'Content hash', value: p.contentHash },
    ],
    evidence,
    ...(verify ? { verify } : {}),
  };
}

/** Only an OK, recomputed verification gives a status; anything else gives none. */
export function mapVerify(res: ApiResult<VerifyPassportResponse> | null): PassportVerify | null {
  if (!res || !res.ok || res.data.status !== 'OK') return null;
  const result = res.data.verification.result;
  return {
    recomputed: true,
    status: result === 'verified' ? 'match' : result === 'mismatch' ? 'mismatch' : 'unknown',
  };
}

export function mapPassportList(res: ListPassportsResponse): PassportSummary[] {
  if (res.status !== 'OK') throw new ReaderFailed();
  return res.passports.map((p) => ({
    id: p.id,
    issueKey: p.changeKey,
    origin: passportOrigin(p),
    createdAt: p.createdAt,
  }));
}

// Readers ----------------------------------------------------------------------

export function createV4Readers(deps: V4ReaderDeps): Required<V4Readers> {
  return {
    async getReadinessGate(issueKey, ctx) {
      const g = unwrap(await deps.readinessGate(trustedRequest(ctx, { issueKey })));
      return g ? mapReadinessGate(g) : null;
    },
    async getRunbookDrift(issueKey) {
      const r = unwrap(await deps.runbookDrift(issueKey));
      return r ? mapRunbookDrift(r) : null;
    },
    async getAnalysisFindings(issueKey) {
      const a = unwrap(await deps.analyze(issueKey));
      return a ? mapAnalysisFindings(a) : null;
    },
    async compareRehearsals(leftRunId, rightRunId, ctx) {
      // Origins of the runs actually read, so the answer is demo unless both are live.
      const origins: DataOrigin[] = [];
      const compare = createCompareResolver({
        getRehearsalRun: async (request) => {
          const result = await deps.getRehearsalRun(request);
          if (result.ok && result.data.status === 'OK') {
            origins.push(result.data.run.scenario.origin);
          }
          return result;
        },
      });
      const res = unwrap(await compare(trustedRequest(ctx, { leftRunId, rightRunId })));
      return res ? mapComparison(res, origins) : null;
    },
    async getPassport(id, ctx) {
      const req = trustedRequest(ctx, { id });
      const got = unwrap(await deps.getPassport(req));
      if (got) checkGate(got);
      if (!got || got.status === 'NOT_FOUND') return null;
      if (got.status !== 'OK') throw new ReaderFailed();
      let verified: ApiResult<VerifyPassportResponse> | null;
      try {
        verified = await deps.verifyPassport(req);
      } catch {
        verified = null; // not recomputed: no verify status is reported
      }
      return mapPassport(got.passport, mapVerify(verified));
    },
    async listPassports(issueKey, ctx) {
      const res = unwrap(await deps.listPassports(trustedRequest(ctx, { issueKey })));
      if (res) checkGate(res);
      return res ? mapPassportList(res) : null;
    },
  };
}
