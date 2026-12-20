import type { DataOrigin } from '../../shared/domain/types';
import type { TwgCall, TwgCause, TwgEnrichment, TwgRow } from '../../shared/graph/twg';
import { TWG_NOT_CONNECTED } from '../../shared/graph/twg';
import { MAX_GRAPH_SERVICES, MAX_GRAPH_TEAMS } from '../../shared/graph/types';
import type { JiraIssueGateway } from '../jira/client';

/**
 * Teamwork Graph resolver (M9, behind `SF_TWG=enabled`, off by default).
 *
 * Runs the persisted Cypher queries from docs/M4_PERMISSIONS.md §1 as the
 * signed-in user and classifies every response per §4.2. Errors are returned,
 * never thrown. Nothing here needs a manifest change to compile or test; on a
 * live install it needs the `read:graph:*` scopes in docs/M9_TWG_RUNBOOK.md.
 *
 * Behaviour pinned by test/twg.test.ts and test/twgHardening.test.ts:
 * - Unset or any value other than `enabled`: no call at all (Teamwork Graph or Jira).
 * - HTTP 200 with `errors[]` is a failure, never an empty success.
 * - A rate limit (HTTP 429 or a rate-limit error in a 200) is never retried
 *   here and stops every further Teamwork Graph call in the same request.
 * - Every call has a timeout, the whole enrichment has a call and time budget,
 *   pagination is bounded, and rows are sorted by ARI so caps are deterministic.
 * - Returned ARIs must be valid ARIs of the expected type or they are dropped
 *   and counted; "rows came back but none were usable" is an error, not empty.
 */

/** Fetch-style response, as `api.asUser().requestTeamworkGraph` returns. */
export interface TwgResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  /** Fetch `Headers`-like; only `retry-after` is read. Optional so fakes stay small. */
  headers?: { get(name: string): string | null };
}

export interface TeamworkGraphGateway {
  request(
    query: string,
    variables: Record<string, unknown>,
    operationName: string,
  ): Promise<TwgResponse>;
  /**
   * Where the answers come from. Omitted means `live` (the real
   * `requestTeamworkGraph`). A fixture or replay gateway MUST say `demo`, so
   * its nodes, edges and evidence are labelled synthetic.
   */
  origin?: DataOrigin;
}

/** Pseudo status the request budget returns instead of making a call (src/twg/budget.ts). */
export const BUDGET_STATUS = 599;

export interface TwgConfig {
  /** `SF_TWG` environment variable; only the exact value `enabled` turns this on. */
  flag: string | undefined;
  /** Persisted query key of `scenarioforge_changeImpacts`. */
  impactsKey: string | undefined;
  /** Persisted query key of `scenarioforge_componentOwners`. */
  ownersKey: string | undefined;
  /** `context.cloudId` of the invocation (the ARI siteId; documented as the same value). */
  cloudId: string | undefined;
  /**
   * `SF_TWG_EXTENDED`: only `enabled` runs the queries that need scopes beyond the page
   * and user scopes (team membership, Jira work item → pull request / deployment / design).
   */
  extended?: string | undefined;
}

export function twgEnabled(flag: string | undefined): boolean {
  return flag === 'enabled';
}

/** Persisted query execution caps `first` at 25 (persisted-cypher-queries page). */
export const TWG_PAGE_SIZE = 25;
/** Pages followed per query. A short page can still have more pages (docs). */
export const TWG_MAX_PAGES = 3;
/** Edges read from one page, whatever the server sends. */
export const TWG_MAX_EDGES_PER_PAGE = 50;
/** One call gives up after this long. `requestTeamworkGraph` takes no abort signal. */
export const TWG_CALL_TIMEOUT_MS = 8_000;
/** Time budget for all calls of one enrichment (Forge functions time out at 25 s by default). */
export const TWG_TOTAL_BUDGET_MS = 18_000;
/** Upper bound on Teamwork Graph calls for one change; also bounds the request rate. */
export const TWG_MAX_CALLS = 30;

/** Codes that mean "this app or user may not run this", per the persisted-queries page. */
const NOT_PERMITTED_CODES = new Set([
  'NOT_OWNER',
  'FEATURE_UNAVAILABLE',
  'QUERY_NOT_ACTIVE',
  'NOT_FOUND',
  'INSTALLATION_NOT_FOUND',
]);

const QUERY_KEY = /^[0-9a-f-]{36}$/i;
/** Site ids from the invocation context are interpolated into an ARI: restrict them. */
const CLOUD_ID = /^[A-Za-z0-9-]{1,64}$/;
/** Error codes are echoed into the UI only when they look like a code. */
const ERROR_CODE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const RATE_LIMIT_TEXT = /rate[_ -]?limit|throttl|too[_ -]?many[_ -]?requests/i;
const CURSOR = /^[\x21-\x7e]{1,500}$/;
/**
 * An ARI the app is willing to show or reuse as a query parameter. Anything
 * else (spaces, markup, control characters, newlines, over-long text) is
 * dropped as "not a real relationship" rather than rendered.
 */
export const SAFE_ARI = /^ari:[A-Za-z0-9:_./-]{1,300}$/;
/** Component rows must be Compass ARIs. The full id layout is not documented, so only the type is pinned. */
export const COMPONENT_ARI =
  /^ari:cloud:compass:[A-Za-z0-9-]{1,64}:component\/[A-Za-z0-9:_./-]{1,200}$/;
/** Team ARIs are `ari:cloud:identity::team/<id>` (understanding-aris page). */
export const TEAM_ARI = /^ari:cloud:(?:identity|teams)::team\/[A-Za-z0-9_-]{1,64}$/;

/** Display names are shown as text only: one line, no control characters, bounded. */
const NAME_MAX = 120;
export function safeName(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return undefined;
  return text.length > NAME_MAX ? `${text.slice(0, NAME_MAX - 1)}…` : text;
}

/** Only an https URL is kept as a source link; anything else is dropped. */
export function safeUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 500) return undefined;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

const DISPLAY_FIELDS =
  ' data { __typename ... on CompassComponent { name url } ... on AtlassianTeam { displayName profileUrl } }';

/**
 * `withNames` asks for the documented display fields too. If the live schema
 * rejects them, the caller retries once without them (ids only), so a schema
 * difference can never turn every read into an error.
 */
export function customQueryText(operationName: string, withNames = true): string {
  return `query ${operationName}($queryKey: String!, $queryParams: CypherRequestParams, $after: String) {
  customQuery(queryKey: $queryKey, queryParams: $queryParams, first: ${TWG_PAGE_SIZE}, after: $after) {
    edges { node { columns { key value { __typename ... on CypherQueryResultNode { id${withNames ? DISPLAY_FIELDS : ''} } } } } }
    pageInfo { hasNextPage endCursor }
  }
}`;
}

/** Shared call counter for one enrichment. */
export interface CallBudget {
  remaining: number;
}

export interface QueryOptions {
  /** Extra check applied to every returned id, on top of `SAFE_ARI`. */
  ariPattern?: RegExp;
  /** Most rows kept (after sorting by ARI). Default `TWG_PAGE_SIZE * TWG_MAX_PAGES`. */
  maxRows?: number;
  maxPages?: number;
  timeoutMs?: number;
  budget?: CallBudget;
  /** Millisecond clock and absolute deadline (on that clock) shared by all calls of one enrichment. */
  clock?: () => number;
  deadlineAt?: number;
}

interface Body {
  data?: Record<string, unknown> | null;
  errors?: unknown;
}

interface GqlError {
  message?: unknown;
  extensions?: { code?: unknown; classification?: unknown };
}

interface Connection {
  edges?: unknown;
  pageInfo?: { hasNextPage?: unknown; endCursor?: unknown } | null;
}

export interface CallBase {
  query: string;
  retrievedAt: string;
  input: string;
  origin: DataOrigin;
}

export type PageFailure = Extract<TwgCall, { status: 'error' | 'not-permitted' }>;

export interface Page {
  edges: unknown[];
  hasNextPage: boolean;
  endCursor: string | undefined;
}

function retryAfter(response: TwgResponse): string {
  try {
    const raw = response.headers?.get('retry-after');
    if (raw && /^[0-9]{1,4}$/.test(raw.trim())) return `; retry after ${raw.trim()} s`;
  } catch {
    // A broken header reader is not worth failing for.
  }
  return '';
}

/**
 * A GraphQL validation message, safe to show: one line, at most 160
 * characters, with anything shaped like an ARI, UUID, account id or e-mail
 * replaced. Validation messages name schema fields and types, never data.
 */
export function safeGraphqlMessage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value
    .replace(/ari:[^\s'"]+/g, '<ari>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<id>')
    .replace(/[0-9]{6}:[A-Za-z0-9-]+/g, '<id>')
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '<email>')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return undefined;
  return text.length > 160 ? `${text.slice(0, 159)}…` : text;
}

export function classifyErrors(errors: unknown[]): {
  status: 'not-permitted' | 'error';
  reason: string;
  cause?: TwgCause;
} {
  const codes: string[] = [];
  let rateLimited = false;
  let operationName = false;
  let schema = false;
  let detail: string | undefined;
  for (const entry of errors) {
    const e = (entry ?? {}) as GqlError;
    const raw = e.extensions?.code ?? e.extensions?.classification;
    if (typeof raw === 'string' && ERROR_CODE.test(raw)) {
      codes.push(raw);
      if (RATE_LIMIT_TEXT.test(raw)) rateLimited = true;
    }
    if (typeof e.message === 'string') {
      if (RATE_LIMIT_TEXT.test(e.message)) rateLimited = true;
      if (/operation name/i.test(e.message)) operationName = true;
      if (/cannot query field|unknown type|validation|cannot be spread|fragment/i.test(e.message)) {
        schema = true;
        detail ??= safeGraphqlMessage(e.message);
      }
    }
  }
  const code = codes[0] ?? 'UNKNOWN';
  if (rateLimited) {
    return {
      status: 'error',
      reason: `GraphQL error ${code} (rate limited, not retried).`,
      cause: 'rate-limited',
    };
  }
  if (schema || codes.some((c) => /VALIDATION/i.test(c))) {
    return {
      status: 'error',
      reason: `GraphQL error ${code} (query rejected by the schema${detail ? `: ${detail}` : ''}).`,
      cause: 'schema',
    };
  }
  const permitted = codes.find((c) => NOT_PERMITTED_CODES.has(c));
  if (permitted) return { status: 'not-permitted', reason: `GraphQL error ${permitted}.` };
  const hint = codes.includes('QUERY_NOT_FOUND')
    ? ' (new queries take about a minute to propagate)'
    : operationName
      ? ' (operation names must look like company_operation)'
      : '';
  return { status: 'error', reason: `GraphQL error ${code}${hint}.` };
}

export const TIMED_OUT = Symbol('timed-out');

/** Awaits a gateway call, giving up after `ms`. The lost promise is swallowed. */
export async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  work.catch(() => undefined);
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Reads one HTTP response into a page of `field`, or classifies why it is not one. */
export async function readPage(
  response: TwgResponse,
  base: CallBase,
  field = 'customQuery',
): Promise<Page | PageFailure> {
  if (response.status === BUDGET_STATUS) {
    return {
      ...base,
      status: 'error',
      reason:
        'Not queried: the time budget or a rate limit stopped further Teamwork Graph reads for this view.',
      cause: 'skipped',
    };
  }
  if (response.status === 401 || response.status === 403) {
    return { ...base, status: 'not-permitted', reason: `HTTP ${response.status}` };
  }
  if (response.status === 429) {
    return {
      ...base,
      status: 'error',
      reason: `HTTP 429 (rate limited${retryAfter(response)}; not retried)`,
      cause: 'rate-limited',
    };
  }
  if (!response.ok) {
    return { ...base, status: 'error', reason: `HTTP ${response.status}` };
  }
  let body: Body;
  try {
    body = (await response.json()) as Body;
  } catch {
    return { ...base, status: 'error', reason: 'Unexpected response shape.' };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ...base, status: 'error', reason: 'Unexpected response shape.' };
  }
  if (Array.isArray(body.errors) && body.errors.length > 0) {
    // HTTP 200 with GraphQL errors is a failure, never an empty success.
    return { ...base, ...classifyErrors(body.errors) };
  }
  if (body.errors !== undefined && body.errors !== null && !Array.isArray(body.errors)) {
    return { ...base, status: 'error', reason: 'Unexpected response shape.' };
  }
  const conn = body.data?.[field] as Connection | null | undefined;
  if (!conn || typeof conn !== 'object' || !Array.isArray(conn.edges)) {
    return { ...base, status: 'error', reason: 'Unexpected response shape.' };
  }
  const info = conn.pageInfo && typeof conn.pageInfo === 'object' ? conn.pageInfo : {};
  return {
    edges: conn.edges.slice(0, TWG_MAX_EDGES_PER_PAGE),
    hasNextPage: info.hasNextPage === true,
    endCursor:
      typeof info.endCursor === 'string' && CURSOR.test(info.endCursor)
        ? info.endCursor
        : undefined,
  };
}

function skippedCall(base: CallBase, reason: string): TwgCall {
  return { ...base, status: 'error', reason, cause: 'skipped' };
}

/** Runs one persisted query and classifies it. Never throws, never retries. */
export async function runPersistedQuery(
  gateway: TeamworkGraphGateway,
  operationName: string,
  queryKey: string,
  column: string,
  id: string,
  now: () => Date,
  options: QueryOptions = {},
): Promise<TwgCall> {
  const origin: DataOrigin = gateway.origin ?? 'live';
  const base: CallBase = {
    query: operationName,
    retrievedAt: now().toISOString(),
    input: id,
    origin,
  };
  const maxPages = Math.max(1, options.maxPages ?? TWG_MAX_PAGES);
  const maxRows = Math.max(1, options.maxRows ?? TWG_PAGE_SIZE * TWG_MAX_PAGES);
  const timeoutMs = options.timeoutMs ?? TWG_CALL_TIMEOUT_MS;
  const clock = options.clock ?? Date.now;
  const found = new Map<string, { name?: string; url?: string }>();
  let ignored = 0;
  let cursor: string | undefined;
  let more = false;
  let pages = 0;
  let pagesRead = 0;
  let partial: { reason: string; cause?: TwgCause } | undefined;
  let withNames = true;

  for (; pages < maxPages; pages += 1) {
    let pageTimeoutMs = timeoutMs;
    if (options.deadlineAt !== undefined) {
      const left = options.deadlineAt - clock();
      if (left <= 0) {
        const reason = 'Not queried: the time budget for Teamwork Graph reads was used up.';
        if (pages === 0) return skippedCall(base, reason);
        more = true;
        partial = { reason, cause: 'skipped' };
        break;
      }
      pageTimeoutMs = Math.min(timeoutMs, Math.max(1, left));
    }
    if (options.budget) {
      if (options.budget.remaining <= 0) {
        const reason = 'Not queried: the Teamwork Graph call budget for this request was used up.';
        if (pages === 0) return skippedCall(base, reason);
        more = true;
        partial = { reason, cause: 'skipped' };
        break;
      }
      options.budget.remaining -= 1;
    }
    const variables: Record<string, unknown> = { queryKey, queryParams: { id } };
    if (cursor) variables.after = cursor;
    let page: Page | PageFailure;
    try {
      const response = await withTimeout(
        gateway.request(customQueryText(operationName, withNames), variables, operationName),
        pageTimeoutMs,
      );
      page =
        response === TIMED_OUT
          ? {
              ...base,
              status: 'error',
              reason: `Teamwork Graph did not answer within ${Math.max(1, Math.round(pageTimeoutMs / 1000))} s.`,
              cause: 'timeout',
            }
          : await readPage(response, base);
    } catch {
      page = { ...base, status: 'error', reason: 'Teamwork Graph call failed.' };
    }
    if ('status' in page && page.cause === 'schema' && withNames && pages === 0) {
      // The display fields were rejected: ask again for ids only (one extra call).
      withNames = false;
      pages -= 1;
      continue;
    }
    if ('status' in page) {
      // A later page failing keeps the rows already read, flagged as incomplete.
      if (pages === 0) return page;
      more = true;
      partial = { reason: page.reason, ...(page.cause ? { cause: page.cause } : {}) };
      break;
    }
    for (const edge of page.edges) {
      const columns = (edge as { node?: { columns?: unknown } } | null)?.node?.columns;
      const match = Array.isArray(columns)
        ? (columns as Array<{ key?: unknown; value?: { id?: unknown } | null } | null>).find(
            (c) => c?.key === column,
          )
        : undefined;
      const value = match?.value?.id;
      if (
        typeof value === 'string' &&
        SAFE_ARI.test(value) &&
        (options.ariPattern ? options.ariPattern.test(value) : true)
      ) {
        // Display fields are optional: a row without them is still a real relationship.
        const data = (match?.value as { data?: Record<string, unknown> | null } | undefined)?.data;
        const name = safeName(data?.name ?? data?.displayName);
        const url = safeUrl(data?.url ?? data?.profileUrl);
        if (!found.has(value)) {
          found.set(value, { ...(name ? { name } : {}), ...(url ? { url } : {}) });
        }
      } else {
        ignored += 1;
      }
    }
    pagesRead += 1;
    more = page.hasNextPage;
    cursor = page.endCursor;
    if (!more || !cursor || found.size >= maxRows) break;
  }

  const sorted = [...found.keys()].sort();
  const kept = sorted.slice(0, maxRows);
  const truncated = more || sorted.length > kept.length;

  if (kept.length === 0) {
    if (ignored > 0) {
      return {
        ...base,
        status: 'error',
        reason: `Teamwork Graph returned ${ignored} row(s) but none had a valid ARI of the expected type.`,
      };
    }
    if (more) {
      return {
        ...base,
        status: 'error',
        reason: `Teamwork Graph returned no rows in the first ${pagesRead} page(s) but reported more pages.`,
      };
    }
    return { ...base, status: 'empty' };
  }
  const rows: TwgRow[] = kept.map((ari) => ({ ari, ...found.get(ari) }));
  return {
    ...base,
    ...(ignored > 0 ? { ignored } : {}),
    ...(partial ? { partial } : {}),
    status: 'ok',
    rows,
    truncated,
  };
}

/**
 * Builds the enrichment for one change: resolve the work item ARI with a
 * `fields=none` issue read (existing `read:jira-work`), run
 * `scenarioforge_changeImpacts`, then `scenarioforge_componentOwners` once per
 * returned component (bounded by MAX_GRAPH_SERVICES, sequential for rate limits).
 * Never throws; a rate limit or an exhausted time or call budget stops further
 * calls and leaves the remaining owners "not assessed" with the reason.
 */
export async function resolveTwgEnrichment(
  deps: {
    twg: TeamworkGraphGateway;
    jira: JiraIssueGateway;
    now?: () => Date;
    /** Millisecond clock for the time budget; tests inject one. */
    clock?: () => number;
    callTimeoutMs?: number;
    totalBudgetMs?: number;
  },
  config: TwgConfig,
  issueKey: string,
): Promise<TwgEnrichment> {
  if (!twgEnabled(config.flag)) {
    return { kind: 'not-connected', detail: TWG_NOT_CONNECTED };
  }
  if (
    !config.impactsKey ||
    !QUERY_KEY.test(config.impactsKey) ||
    !config.ownersKey ||
    !QUERY_KEY.test(config.ownersKey)
  ) {
    return { kind: 'not-connected', detail: 'Teamwork Graph query keys are not configured.' };
  }
  if (!config.cloudId || !CLOUD_ID.test(config.cloudId)) {
    return { kind: 'error', detail: 'No usable site id in the invocation context.' };
  }
  try {
    return await enrich(deps, config.cloudId, config.impactsKey, config.ownersKey, issueKey);
  } catch {
    return { kind: 'error', detail: 'Teamwork Graph enrichment failed.' };
  }
}

async function enrich(
  deps: Parameters<typeof resolveTwgEnrichment>[0],
  cloudId: string,
  impactsKey: string,
  ownersKey: string,
  issueKey: string,
): Promise<TwgEnrichment> {
  const now = deps.now ?? (() => new Date());
  const clock = deps.clock ?? Date.now;
  const started = clock();
  const origin: DataOrigin = deps.twg.origin ?? 'live';
  let issueId: string | undefined;
  try {
    const r = await deps.jira.getIssue(issueKey, new URLSearchParams({ fields: 'none' }));
    if (r.ok) issueId = ((await r.json()) as { id?: unknown })?.id as string | undefined;
  } catch {
    issueId = undefined;
  }
  if (typeof issueId !== 'string' || !/^[0-9]{1,20}$/.test(issueId)) {
    return { kind: 'error', detail: 'Could not read the work item id for Teamwork Graph.' };
  }
  const issueAri = `ari:cloud:jira:${cloudId}:issue/${issueId}`;
  const budget: CallBudget = { remaining: TWG_MAX_CALLS };
  const timeoutMs = deps.callTimeoutMs ?? TWG_CALL_TIMEOUT_MS;
  const totalBudgetMs = deps.totalBudgetMs ?? TWG_TOTAL_BUDGET_MS;
  const deadlineAt = started + totalBudgetMs;
  const impacts = await runPersistedQuery(
    deps.twg,
    'scenarioforge_changeImpacts',
    impactsKey,
    'component',
    issueAri,
    now,
    {
      ariPattern: COMPONENT_ARI,
      maxRows: MAX_GRAPH_SERVICES,
      timeoutMs,
      budget,
      clock,
      deadlineAt,
    },
  );
  const owners: Array<{ serviceAri: string; call: TwgCall }> = [];
  if (impacts.status === 'ok') {
    let stop: string | undefined;
    for (const row of impacts.rows.slice(0, MAX_GRAPH_SERVICES)) {
      if (!stop && clock() - started > totalBudgetMs) {
        stop = 'Not queried: the time budget for Teamwork Graph reads was used up.';
      }
      if (stop) {
        owners.push({
          serviceAri: row.ari,
          call: skippedCall(
            {
              query: 'scenarioforge_componentOwners',
              retrievedAt: now().toISOString(),
              input: row.ari,
              origin,
            },
            stop,
          ),
        });
        continue;
      }
      const call = await runPersistedQuery(
        deps.twg,
        'scenarioforge_componentOwners',
        ownersKey,
        'team',
        row.ari,
        now,
        {
          ariPattern: TEAM_ARI,
          maxRows: MAX_GRAPH_TEAMS,
          maxPages: 2,
          timeoutMs,
          budget,
          clock,
          deadlineAt,
        },
      );
      owners.push({ serviceAri: row.ari, call });
      const limited =
        (call.status === 'error' && call.cause === 'rate-limited') ||
        (call.status === 'ok' && call.partial?.cause === 'rate-limited');
      if (limited) {
        stop = 'Not queried: the Teamwork Graph rate limit was hit earlier in this request.';
      }
    }
  }
  return { kind: 'read', origin, issueKey, issueAri, impacts, owners };
}
