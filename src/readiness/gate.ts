/**
 * `getReadinessGate` resolver: composes the existing read-only paths
 * (analyzeChange and the rehearsal history list) and hands them to the pure
 * gate in shared/readiness. Nothing is written; no AI is called.
 *
 * Ownership and security controls (proposed D28): parsed from explicit
 * declarations in the runbook text analyzeChange already read (observed via
 * `observeRunbooks`, so no extra API call). Without that text both inputs are
 * "not assessed". Owners are never derived from page creator, contributors,
 * Teamwork Graph roles or team membership.
 */
import type { ApiResult, ListRehearsalHistoryResponse } from '../../shared/api';
import type { ChangeAnalysis, RunbookEvidence } from '../../shared/analysis/types';
import { parseRunbookDeclarations } from '../../shared/readiness/declarations';
import type { RunbookDeclarations } from '../../shared/readiness/declarations';
import type { HistoryListItem } from '../../shared/history/types';
import { evaluateReadinessGate } from '../../shared/readiness/gate';
import type {
  AnalysisInput,
  GetReadinessGateResponse,
  OwnershipInput,
  RehearsalInput,
  SecurityInput,
} from '../../shared/readiness/types';
import type { AnalysisEngine } from '../analysis/analyzeChange';
import { parseAnalyzeChangeRequest } from '../validation';

export interface ReadinessGateDeps {
  /**
   * analyzeChange for the issue. Callers wrap their engine with `observeRunbooks(engine, onRunbooks)`
   * so the runbooks it read are handed back without another read.
   */
  analyze: (
    request: { issueKey: string },
    onRunbooks: (runbooks: RunbookEvidence[]) => void,
  ) => Promise<ApiResult<ChangeAnalysis>>;
  /** The existing history list resolver; the user comes from the request context. */
  listHistory: (request: {
    payload?: unknown;
    context?: unknown;
  }) => Promise<ApiResult<ListRehearsalHistoryResponse>>;
  now?: () => Date;
}

/** Wraps an analysis engine so the runbooks passed to it are reported to `onRunbooks`. */
export function observeRunbooks(
  engine: AnalysisEngine,
  onRunbooks: (runbooks: RunbookEvidence[]) => void,
): AnalysisEngine {
  return {
    extractChangeSubjects: (change) => engine.extractChangeSubjects(change),
    searchTermsForSubjects: (subjects) => engine.searchTermsForSubjects(subjects),
    analyzeChange: (change, runbooks, analyzedAt) => {
      onRunbooks(runbooks);
      return engine.analyzeChange(change, runbooks, analyzedAt);
    },
  };
}

/** Ownership and security inputs from the runbook declarations, or not assessed without text. */
export function declarationInputs(runbooks: RunbookEvidence[] | null): {
  ownership: OwnershipInput;
  security: SecurityInput;
} {
  if (!runbooks || runbooks.length === 0) {
    const reason = 'No runbook text was read, so no declaration could be checked.';
    return {
      ownership: { status: 'not-assessed', reason },
      security: { status: 'not-assessed', reason },
    };
  }
  const declarations: RunbookDeclarations[] = runbooks.map((r) =>
    parseRunbookDeclarations({
      pageId: r.pageId,
      title: r.title,
      webuiPath: r.webuiPath,
      text: r.text,
    }),
  );
  return {
    ownership: { status: 'read', candidates: [], runbooks: declarations },
    security: { status: 'runbooks', runbooks: declarations },
  };
}

/** Errors that mean "you cannot see this change": returned as-is, not turned into a verdict. */
const PASS_THROUGH = new Set(['INVALID_REQUEST', 'NOT_FOUND', 'FORBIDDEN', 'UNAUTHENTICATED']);

/** Latest saved rehearsal for `issueKey`: its latest retest if any, else the run. */
export function latestRehearsal(items: HistoryListItem[], issueKey: string): RehearsalInput {
  const runs = items
    .filter((i) => i.run.changeKey === issueKey)
    .sort((a, b) => b.run.completedAt.localeCompare(a.run.completedAt));
  const latest = runs[0];
  if (!latest) return { status: 'none' };
  const retest = [...latest.retests]
    .sort((a, b) => b.completedAt.localeCompare(a.completedAt))
    .find((r) => r.outcome !== undefined);
  if (retest && retest.outcome) {
    return {
      status: 'retest',
      retestId: retest.id,
      completedAt: retest.completedAt,
      outcome: retest.outcome,
    };
  }
  return {
    status: 'run-only',
    runId: latest.run.id,
    completedAt: latest.run.completedAt,
    metCount: latest.run.metCount,
    totalCount: latest.run.totalCount,
  };
}

async function readRehearsal(
  deps: ReadinessGateDeps,
  request: { context?: unknown },
  issueKey: string,
): Promise<RehearsalInput> {
  try {
    const result = await deps.listHistory({ payload: {}, context: request.context });
    if (!result.ok)
      return { status: 'not-assessed', reason: 'Rehearsal history could not be read.' };
    if (result.data.status !== 'OK') {
      return {
        status: 'not-assessed',
        reason:
          result.data.status === 'CONFLICT'
            ? 'Rehearsal history was busy; try again.'
            : result.data.detail,
      };
    }
    return latestRehearsal(result.data.items, issueKey);
  } catch {
    return { status: 'not-assessed', reason: 'Rehearsal history could not be read.' };
  }
}

export function createReadinessGate(deps: ReadinessGateDeps) {
  const now = deps.now ?? (() => new Date());

  async function getReadinessGate(request: {
    payload?: unknown;
    context?: unknown;
  }): Promise<ApiResult<GetReadinessGateResponse>> {
    const parsed = parseAnalyzeChangeRequest(request.payload);
    if (!parsed.ok) {
      return { ok: false, error: { code: 'INVALID_REQUEST', message: parsed.message } };
    }
    const { issueKey } = parsed.value;

    let analysis: AnalysisInput;
    let runbooks: RunbookEvidence[] | null = null;
    try {
      const result = await deps.analyze({ issueKey }, (read) => {
        runbooks = read;
      });
      if (!result.ok && PASS_THROUGH.has(result.error.code)) return result;
      analysis = result.ok
        ? { status: 'ok', analysis: result.data }
        : { status: 'failed', reason: result.error.message };
    } catch {
      analysis = { status: 'failed', reason: 'The change analysis could not run.' };
    }

    const rehearsal = await readRehearsal(deps, request, issueKey);
    // A failed analysis gives no trustworthy runbook read: declarations are not assessed.
    const declared = declarationInputs(analysis.status === 'ok' ? runbooks : null);
    return {
      ok: true,
      data: evaluateReadinessGate(
        {
          issueKey,
          analysis,
          rehearsal,
          ownership: declared.ownership,
          security: declared.security,
        },
        now().toISOString(),
      ),
    };
  }

  return { getReadinessGate };
}
