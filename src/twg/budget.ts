import type { TeamworkGraphGateway, TwgResponse } from './gateway';
import { BUDGET_STATUS, classifyErrors } from './gateway';

/**
 * One request-wide budget for every Teamwork Graph call of a view: an overall
 * deadline (the resolver must answer well inside Forge's limit) and a shared
 * rate-limit stop. Past the deadline, or after any rate limit (HTTP 429, or an
 * HTTP 200 whose GraphQL `errors[]` the gateway classifies as rate limited), a
 * call is not made: it answers BUDGET_STATUS, which the gateway reports as
 * "Not queried".
 */
export function budgetedGateway(
  inner: TeamworkGraphGateway,
  opts: { deadlineAt: number; clock?: () => number },
): TeamworkGraphGateway & { stopped: () => boolean } {
  const clock = opts.clock ?? Date.now;
  let stopped = false;
  const skip: TwgResponse = { ok: false, status: BUDGET_STATUS, json: async () => ({}) };
  return {
    ...(inner.origin ? { origin: inner.origin } : {}),
    stopped: () => stopped,
    async request(query, variables, operationName) {
      if (stopped || clock() >= opts.deadlineAt) return skip;
      const response = await inner.request(query, variables, operationName);
      if (response.status === 429) {
        stopped = true;
        return response;
      }
      if (!response.ok) return response;
      // Read the body once so a rate limit reported inside a 200 also stops later
      // calls of every section; the caller gets the same body (or the same failure).
      let body: unknown;
      let failure: unknown;
      let failed = false;
      try {
        body = await response.json();
      } catch (err) {
        failed = true;
        failure = err;
      }
      const errors = (body as { errors?: unknown } | null)?.errors;
      if (!failed && Array.isArray(errors) && errors.length > 0) {
        if (classifyErrors(errors).cause === 'rate-limited') stopped = true;
      }
      return {
        ok: response.ok,
        status: response.status,
        ...(response.headers ? { headers: response.headers } : {}),
        json: async () => {
          if (failed) throw failure;
          return body;
        },
      };
    },
  };
}
