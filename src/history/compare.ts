import type { ApiResult } from '../../shared/api';
import { compareRehearsalRuns } from '../../shared/comparison';
import type { ComparableRun, CompareRehearsalsResponse } from '../../shared/comparison';
import type { VerifiedRun } from '../../shared/history';

export type { CompareRehearsalsResponse };
import type { HistoryResolvers, ResolverRequest } from './resolvers';

/**
 * compareRehearsals({ leftRunId, rightRunId }): reads both runs through the
 * existing getRehearsalRun reader (same gate, ownership, verification and
 * visibility checks) and returns the deterministic side-by-side comparison.
 * Read-only; nothing is written.
 */
/**
 * Twin identity comes from the server-derived descriptor. Non-twin runs (and
 * older records) carry none, so shared/comparison falls back to its
 * same-scenario rules.
 */
export function toComparableRun(run: VerifiedRun): ComparableRun {
  if (!run.twin) return run;
  return {
    ...run,
    baseScenarioId: run.twin.baseScenarioId,
    runbookFixed: run.twin.runbookFixed,
    injectedFailures: [...run.twin.injections],
    assumptions: [],
  };
}

type Reader = Pick<HistoryResolvers, 'getRehearsalRun'>;

export function createCompareResolver(history: Reader) {
  return async function compareRehearsals(
    request: ResolverRequest,
  ): Promise<ApiResult<CompareRehearsalsResponse>> {
    const payload = request.payload as { leftRunId?: unknown; rightRunId?: unknown } | undefined;
    const leftRunId = payload?.leftRunId;
    const rightRunId = payload?.rightRunId;
    if (typeof leftRunId !== 'string' || typeof rightRunId !== 'string') {
      return {
        ok: false,
        error: { code: 'INVALID_REQUEST', message: 'leftRunId and rightRunId are required.' },
      };
    }
    if (leftRunId === rightRunId) return { ok: true, data: { status: 'SAME_RUN' } };
    const [l, r] = await Promise.all([
      history.getRehearsalRun({ ...request, payload: { runId: leftRunId } }),
      history.getRehearsalRun({ ...request, payload: { runId: rightRunId } }),
    ]);
    if (!l.ok) return l;
    if (!r.ok) return r;
    if (l.data.status !== 'OK') {
      return { ok: true, data: { status: 'RUN_UNAVAILABLE', side: 'left', reason: l.data.status } };
    }
    if (r.data.status !== 'OK') {
      return {
        ok: true,
        data: { status: 'RUN_UNAVAILABLE', side: 'right', reason: r.data.status },
      };
    }
    return {
      ok: true,
      data: {
        status: 'OK',
        comparison: compareRehearsalRuns(toComparableRun(l.data.run), toComparableRun(r.data.run)),
      },
    };
  };
}
