import type { ApiResult } from '../../shared/api';

/**
 * Said when a crisis resolver throws something it did not handle. The general
 * `guarded` in src/index.ts blames Jira or Confluence, which is wrong here: a
 * team room only talks to app storage and the rehearsal builder.
 */
export const CRISIS_FAILURE_TEXT =
  'The team room could not complete that just now. If you were changing something, it may or may not have gone through: check the room before trying again.';

/** Crisis resolvers' last-resort wrapper. Logs the error name only. */
export async function guardedCrisis<T>(work: () => Promise<ApiResult<T>>): Promise<ApiResult<T>> {
  try {
    return await work();
  } catch (error) {
    console.error('Resolver failed', error instanceof Error ? error.name : 'unknown error');
    return { ok: false, error: { code: 'UPSTREAM_ERROR', message: CRISIS_FAILURE_TEXT } };
  }
}
