import type { DataOrigin } from '../../shared/domain/types';
import type { CuratedField, PageEnrichment, TwgCall, TwgRow } from '../../shared/graph/twg';
import { CURATED_FIELDS } from '../../shared/graph/twg';
import type { TeamworkGraphGateway, TwgConfig } from './gateway';
import { createLimiter, mapLimit, type Limiter } from './limit';
import {
  classifyErrors,
  readPage,
  safeName,
  safeUrl,
  SAFE_ARI,
  TIMED_OUT,
  TWG_CALL_TIMEOUT_MS,
  TWG_MAX_EDGES_PER_PAGE,
  twgEnabled,
  withTimeout,
  type CallBase,
} from './gateway';

/**
 * Curated Teamwork Graph queries about the runbook pages a change reaches
 * (no Compass, no registration, no query keys). Documented fields:
 * https://developer.atlassian.com/platform/teamwork-graph/curated-queries/
 *
 * - `echo` first: a diagnostic only (is the API reachable as this user?).
 * - Then, per runbook page: `confluencePageContributors`,
 *   `confluencePageOwners`, `confluencePageLinkedConfluencePages`.
 *
 * Every call runs as the signed-in user, has a timeout, is never retried
 * (apart from one ids-only retry when the schema rejects the display fields),
 * and is classified, never thrown. Results are filtered by Teamwork Graph to
 * what the user may see.
 */

export { CURATED_FIELDS } from '../../shared/graph/twg';
export type { CuratedField, PageEnrichment } from '../../shared/graph/twg';

/** Curated queries cap `first` at 25 (curated-queries page); one page each, bounded. */
export const CURATED_FIRST = 10;
/** Runbook pages queried per change (three calls each). */
export const MAX_TWG_PAGES = 3;
/** Calls for one view: echo + 3 per page (each may add one ids-only retry on a schema rejection). */
export const MAX_CURATED_CALLS = 1 + 3 * MAX_TWG_PAGES;

/** Confluence content ids are numeric. */
export const CONFLUENCE_PAGE_ID = /^[0-9]{1,20}$/;
const CLOUD_ID = /^[A-Za-z0-9-]{1,64}$/;
export const PAGE_ARI = /^ari:cloud:confluence:[A-Za-z0-9-]{1,64}:page\/[0-9]{1,20}$/;
export const USER_ARI = /^ari:cloud:identity::user\/[A-Za-z0-9:_-]{1,128}$/;

/**
 * The page ARI per the "Understanding ARIs" pattern
 * `ari:cloud:confluence:{siteId}:page/{pageId}`; `null` when either part is
 * not a plain id (nothing is interpolated otherwise).
 */
export function confluencePageAri(cloudId: unknown, pageId: unknown): string | null {
  if (typeof cloudId !== 'string' || !CLOUD_ID.test(cloudId)) return null;
  if (typeof pageId !== 'string' || !CONFLUENCE_PAGE_ID.test(pageId)) return null;
  return `ari:cloud:confluence:${cloudId}:page/${pageId}`;
}

export const ECHO_TEXT = 'scenarioforge';
export const ECHO_QUERY = `query scenarioforge_echo { echo(myString: "${ECHO_TEXT}") }`;

const RETURNS: Record<CuratedField, RegExp> = {
  confluencePageContributors: USER_ARI,
  confluencePageOwners: USER_ARI,
  confluencePageLinkedConfluencePages: PAGE_ARI,
};

/**
 * `node` is a union, so every field sits in an inline fragment. `withNames`
 * adds the display fields (ConfluencePage `title`/`webUrl` are documented;
 * AtlassianUser `name` is not, so a schema rejection falls back to ids only).
 */
export function curatedQueryText(field: CuratedField, withNames = true): string {
  // One fragment, on the only type this field returns. A fragment on a type the
  // node can never be (for example ConfluencePage under a user field) is a
  // GraphQL validation error, so the two types are never mixed in one query.
  const fragment =
    field === 'confluencePageLinkedConfluencePages'
      ? withNames
        ? '... on ConfluencePage { id title webUrl }'
        : '... on ConfluencePage { id }'
      : withNames
        ? '... on AtlassianUser { id name }'
        : '... on AtlassianUser { id }';
  return `query scenarioforge_${field}($id: ID!) {
  ${field}(id: $id, first: ${CURATED_FIRST}) {
    edges { node { __typename ${fragment} } }
    pageInfo { hasNextPage endCursor }
  }
}`;
}

export type EchoResult = { status: 'ok' } | { status: 'not-permitted' | 'error'; reason: string };

/** Connectivity diagnostic. `ok` only when the API echoes the exact string back. */
export async function runEcho(
  gateway: TeamworkGraphGateway,
  timeoutMs = TWG_CALL_TIMEOUT_MS,
): Promise<EchoResult> {
  try {
    const response = await withTimeout(
      gateway.request(ECHO_QUERY, {}, 'scenarioforge_echo'),
      timeoutMs,
    );
    if (response === TIMED_OUT)
      return { status: 'error', reason: 'Teamwork Graph did not answer in time.' };
    if (response.status === 401 || response.status === 403) {
      return { status: 'not-permitted', reason: `HTTP ${response.status}` };
    }
    if (!response.ok) return { status: 'error', reason: `HTTP ${response.status}` };
    const body = (await response.json()) as { data?: { echo?: unknown } | null; errors?: unknown };
    if (Array.isArray(body?.errors) && body.errors.length > 0) {
      const c = classifyErrors(body.errors);
      return { status: c.status, reason: c.reason };
    }
    return body?.data?.echo === ECHO_TEXT
      ? { status: 'ok' }
      : { status: 'error', reason: 'Unexpected response shape.' };
  } catch {
    return { status: 'error', reason: 'Teamwork Graph call failed.' };
  }
}

/** One curated query, first page only. Never throws. */
export async function runCuratedQuery(
  gateway: TeamworkGraphGateway,
  field: CuratedField,
  id: string,
  now: () => Date,
  timeoutMs = TWG_CALL_TIMEOUT_MS,
): Promise<TwgCall> {
  const origin: DataOrigin = gateway.origin ?? 'live';
  const base: CallBase = { query: field, retrievedAt: now().toISOString(), input: id, origin };
  for (const withNames of [true, false]) {
    let page: Awaited<ReturnType<typeof readPage>>;
    try {
      const response = await withTimeout(
        gateway.request(curatedQueryText(field, withNames), { id }, `scenarioforge_${field}`),
        timeoutMs,
      );
      page =
        response === TIMED_OUT
          ? {
              ...base,
              status: 'error',
              reason: 'Teamwork Graph did not answer in time.',
              cause: 'timeout',
            }
          : await readPage(response, base, field);
    } catch {
      page = { ...base, status: 'error', reason: 'Teamwork Graph call failed.' };
    }
    if ('status' in page) {
      if (page.cause === 'schema' && withNames) continue; // ask again for ids only
      return page;
    }
    const pattern = RETURNS[field];
    const found = new Map<string, TwgRow>();
    let ignored = 0;
    for (const edge of page.edges.slice(0, TWG_MAX_EDGES_PER_PAGE)) {
      const node = (edge as { node?: Record<string, unknown> | null } | null)?.node;
      const ari = node?.id;
      if (typeof ari !== 'string' || !SAFE_ARI.test(ari) || !pattern.test(ari)) {
        ignored += 1;
        continue;
      }
      const name = safeName(node?.name ?? node?.title);
      const url = safeUrl(node?.webUrl);
      if (!found.has(ari))
        found.set(ari, { ari, ...(name ? { name } : {}), ...(url ? { url } : {}) });
    }
    const rows = [...found.values()].sort((a, b) => (a.ari < b.ari ? -1 : 1));
    if (rows.length === 0) {
      if (ignored > 0) {
        return {
          ...base,
          status: 'error',
          reason: `Teamwork Graph returned ${ignored} row(s) but none had a valid id of the expected type.`,
        };
      }
      return { ...base, status: 'empty' };
    }
    return {
      ...base,
      status: 'ok',
      rows,
      truncated: page.hasNextPage,
      ...(ignored > 0 ? { ignored } : {}),
    };
  }
  return {
    ...base,
    status: 'error',
    reason: 'GraphQL error (query rejected by the schema).',
    cause: 'schema',
  };
}

/**
 * Echo, then the three curated queries for each runbook page (at most
 * MAX_TWG_PAGES, in the order given). A rate limit stops every later call,
 * which is then marked "not queried".
 */
export async function resolvePageEnrichment(
  deps: { twg: TeamworkGraphGateway; now?: () => Date; timeoutMs?: number; limiter?: Limiter },
  config: Pick<TwgConfig, 'flag' | 'cloudId'>,
  pageIds: readonly string[],
): Promise<PageEnrichment> {
  if (!twgEnabled(config.flag)) {
    return { kind: 'not-connected', detail: 'Teamwork Graph is not connected yet.' };
  }
  const pages = pageIds
    .slice(0, MAX_TWG_PAGES)
    .map((pageId) => ({ pageId, pageAri: confluencePageAri(config.cloudId, pageId) }));
  if (pages.some((p) => p.pageAri === null)) {
    return { kind: 'error', detail: 'No usable site or page id for Teamwork Graph.' };
  }
  const now = deps.now ?? (() => new Date());
  const echo = await runEcho(deps.twg, deps.timeoutMs);
  if (echo.status !== 'ok')
    return { kind: 'echo-failed', status: echo.status, reason: echo.reason };
  // Every page x field read runs with bounded concurrency (shared limiter when
  // given); results keep page and field order. A rate limit stops every call
  // that has not started yet: calls already in flight may finish.
  let stopped: string | undefined;
  const run = deps.limiter ?? createLimiter();
  const tasks = pages.flatMap(({ pageAri }) =>
    CURATED_FIELDS.map((field) => ({ field, pageAri: pageAri! })),
  );
  const results = await mapLimit(tasks, run, async ({ field, pageAri }): Promise<TwgCall> => {
    if (stopped) {
      return {
        query: field,
        retrievedAt: now().toISOString(),
        input: pageAri,
        origin: deps.twg.origin ?? 'live',
        status: 'error',
        reason: stopped,
        cause: 'skipped',
      };
    }
    const call = await runCuratedQuery(deps.twg, field, pageAri, now, deps.timeoutMs);
    if (call.status === 'error' && call.cause === 'rate-limited') {
      stopped = 'Not queried: the Teamwork Graph rate limit was hit earlier in this request.';
    }
    return call;
  });
  const out: Extract<PageEnrichment, { kind: 'read' }>['pages'] = pages.map(
    ({ pageId, pageAri }, i) => {
      const calls = {} as Record<CuratedField, TwgCall>;
      CURATED_FIELDS.forEach((field, j) => {
        calls[field] = results[i * CURATED_FIELDS.length + j]!;
      });
      return { pageId, pageAri: pageAri!, calls };
    },
  );
  return { kind: 'read', origin: deps.twg.origin ?? 'live', pages: out };
}
