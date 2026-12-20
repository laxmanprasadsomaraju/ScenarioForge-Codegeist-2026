import type { DataOrigin } from '../../shared/domain/types';
import type { TwgCall, TwgRow } from '../../shared/graph/twg';
import type { CuratedQuerySpec, IntelSectionResult } from '../../shared/graph/twgIntel';
import { ENGINEERING_SPECS, engineeringGraph } from '../../shared/graph/twgEngineering';
import type { JiraIssueGateway } from '../jira/client';
import type { TeamworkGraphGateway, TwgConfig } from './gateway';
import {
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
import { createLimiter, mapLimit, type Limiter } from './limit';

/**
 * Engineering section: the selected Jira change → linked pull requests,
 * deployments and designs (curated `jiraWorkItemLinkedExternal*` queries).
 * Runs as the signed-in user, one page each, timeout per call, one ids-only
 * retry on a schema rejection, a rate limit stops every later call. Never throws.
 */

/** Curated queries cap `first` at 25; one bounded page each. */
export const ENGINEERING_FIRST = 10;

const CLOUD_ID = /^[A-Za-z0-9-]{1,64}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,19}-[0-9]{1,10}$/;
const ISSUE_ID = /^[0-9]{1,20}$/;
export const ISSUE_ARI = /^ari:cloud:jira:[A-Za-z0-9-]{1,64}:issue\/[0-9]{1,20}$/;

/** `ari:cloud:jira:{siteId}:issue/{issueId}`, or null when either part is not a plain id. */
export function jiraIssueAri(cloudId: unknown, issueId: unknown): string | null {
  if (typeof cloudId !== 'string' || !CLOUD_ID.test(cloudId)) return null;
  if (typeof issueId !== 'string' || !ISSUE_ID.test(issueId)) return null;
  const ari = `ari:cloud:jira:${cloudId}:issue/${issueId}`;
  return ISSUE_ARI.test(ari) ? ari : null;
}

/** One inline fragment, on the one type the field returns. */
export function specQueryText(spec: CuratedQuerySpec, withNames = true): string {
  const extra = spec.extraArgs ? `, ${spec.extraArgs}` : '';
  return `query scenarioforge_${spec.field}($id: ID!) {
  ${spec.field}(${spec.arg}: $id, first: ${ENGINEERING_FIRST}${extra}) {
    edges { node { __typename ${withNames ? spec.fragment : spec.fragmentIdsOnly} } }
    pageInfo { hasNextPage endCursor }
  }
}`;
}

/** One curated query for one spec, first page only. Never throws. */
export async function runSpecQuery(
  gateway: TeamworkGraphGateway,
  spec: CuratedQuerySpec,
  id: string,
  now: () => Date,
  timeoutMs = TWG_CALL_TIMEOUT_MS,
): Promise<TwgCall> {
  const origin: DataOrigin = gateway.origin ?? 'live';
  const base: CallBase = { query: spec.field, retrievedAt: now().toISOString(), input: id, origin };
  for (const withNames of [true, false]) {
    let page: Awaited<ReturnType<typeof readPage>>;
    try {
      const response = await withTimeout(
        gateway.request(specQueryText(spec, withNames), { id }, `scenarioforge_${spec.field}`),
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
          : await readPage(response, base, spec.field);
    } catch {
      page = { ...base, status: 'error', reason: 'Teamwork Graph call failed.' };
    }
    if ('status' in page) {
      if (page.cause === 'schema' && withNames) continue;
      return page;
    }
    const found = new Map<string, TwgRow>();
    let ignored = 0;
    for (const edge of page.edges.slice(0, TWG_MAX_EDGES_PER_PAGE)) {
      const node = (edge as { node?: Record<string, unknown> | null } | null)?.node;
      const ari = node?.id;
      if (typeof ari !== 'string' || !SAFE_ARI.test(ari) || !spec.returnsAri.test(ari)) {
        ignored += 1;
        continue;
      }
      const name = safeName(node?.displayName ?? node?.title);
      const url = safeUrl(node?.url);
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

export type EngineeringResult =
  IntelSectionResult | { kind: 'not-connected' | 'error'; detail: string };

export async function resolveEngineering(
  deps: {
    twg: TeamworkGraphGateway;
    jira: JiraIssueGateway;
    now?: () => Date;
    timeoutMs?: number;
    limiter?: Limiter;
  },
  config: Pick<TwgConfig, 'flag' | 'cloudId'>,
  issueKey: string,
): Promise<EngineeringResult> {
  if (!twgEnabled(config.flag)) {
    return { kind: 'not-connected', detail: 'Teamwork Graph is not connected yet.' };
  }
  if (typeof config.cloudId !== 'string' || !CLOUD_ID.test(config.cloudId)) {
    return { kind: 'error', detail: 'No usable site id in the invocation context.' };
  }
  if (typeof issueKey !== 'string' || !ISSUE_KEY.test(issueKey)) {
    return { kind: 'error', detail: 'Not a valid work item key.' };
  }
  try {
    const now = deps.now ?? (() => new Date());
    let issueId: unknown;
    try {
      const r = await deps.jira.getIssue(issueKey, new URLSearchParams({ fields: 'none' }));
      if (r.ok) issueId = ((await r.json()) as { id?: unknown } | null)?.id;
    } catch {
      issueId = undefined;
    }
    const issueAri = jiraIssueAri(config.cloudId, issueId);
    if (!issueAri) {
      return { kind: 'error', detail: 'Could not read the work item id for Teamwork Graph.' };
    }
    const origin: DataOrigin = deps.twg.origin ?? 'live';
    // Bounded and in spec order; a rate limit stops every call not yet started.
    let stopped: string | undefined;
    const calls: IntelSectionResult['calls'] = await mapLimit(
      ENGINEERING_SPECS,
      deps.limiter ?? createLimiter(),
      async (spec) => {
        if (stopped) {
          return {
            spec: spec.field,
            input: 'issue' as const,
            call: {
              query: spec.field,
              retrievedAt: now().toISOString(),
              input: issueAri,
              origin,
              status: 'error' as const,
              reason: stopped,
              cause: 'skipped' as const,
            },
          };
        }
        const call = await runSpecQuery(deps.twg, spec, issueAri, now, deps.timeoutMs);
        if (call.status === 'error' && call.cause === 'rate-limited') {
          stopped = 'Not queried: the Teamwork Graph rate limit was hit earlier in this request.';
        }
        return { spec: spec.field, input: 'issue' as const, call };
      },
    );
    const { nodes, edges } = engineeringGraph(issueKey, { calls, origin });
    return { section: 'engineering', origin, calls, nodes, edges, unassessed: [] };
  } catch {
    return { kind: 'error', detail: 'Teamwork Graph engineering read failed.' };
  }
}
