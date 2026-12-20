import type { DataOrigin } from '../../shared/domain/types';
import type { TwgCall, TwgRow } from '../../shared/graph/twg';
import type { CuratedQuerySpec, IntelSectionResult } from '../../shared/graph/twgIntel';
import {
  MAX_PEOPLE,
  PEOPLE_FIRST,
  PEOPLE_SPECS,
  peopleGraph,
  peopleQueryText,
  type PagePeopleField,
  type PeopleRaw,
} from '../../shared/graph/twgPeople';
import { CURATED_FIRST, MAX_TWG_PAGES, confluencePageAri, runCuratedQuery } from './curated';
import type { TeamworkGraphGateway, TwgConfig } from './gateway';
import { createLimiter, type Limiter } from './limit';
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

/**
 * People path: per runbook page `confluencePageCreator` (local runner) plus
 * `confluencePageOwners` / `confluencePageContributors` (the live-verified
 * curated runner, unchanged); then, for up to MAX_PEOPLE distinct people,
 * `atlassianUserInTeams` and optionally `atlassianUserAssignedJiraWorkItems`.
 * Bounded, never retried (apart from one ids-only retry on a schema
 * rejection), a rate limit stops every later call, never throws.
 */

const RATE_STOP = 'Not queried: the Teamwork Graph rate limit was hit earlier in this request.';

function rowName(spec: CuratedQuerySpec, node: Record<string, unknown>): string | undefined {
  if (spec.nodeKind === 'work-item') {
    const key = safeName(node.key);
    const summary = safeName(node.summary);
    return key && summary ? `${key}: ${summary}` : (summary ?? key);
  }
  return safeName(node.name ?? node.displayName);
}

/** One documented curated query from a spec, first page only. Never throws. */
export async function runPeopleSpec(
  gateway: TeamworkGraphGateway,
  spec: CuratedQuerySpec,
  ari: string,
  first: number,
  now: () => Date,
  timeoutMs = TWG_CALL_TIMEOUT_MS,
): Promise<TwgCall> {
  const origin: DataOrigin = gateway.origin ?? 'live';
  const base: CallBase = {
    query: spec.field,
    retrievedAt: now().toISOString(),
    input: ari,
    origin,
  };
  for (const withNames of [true, false]) {
    let page: Awaited<ReturnType<typeof readPage>>;
    try {
      const response = await withTimeout(
        gateway.request(
          peopleQueryText(spec, first, withNames),
          { [spec.arg]: ari },
          `scenarioforge_${spec.field}`,
        ),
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
      const id = node?.id;
      if (!node || typeof id !== 'string' || !SAFE_ARI.test(id) || !spec.returnsAri.test(id)) {
        ignored += 1;
        continue;
      }
      const name = rowName(spec, node);
      const url = safeUrl(node.webUrl ?? node.profileUrl);
      if (!found.has(id))
        found.set(id, { ari: id, ...(name ? { name } : {}), ...(url ? { url } : {}) });
    }
    const rows = [...found.values()].sort((a, b) => (a.ari < b.ari ? -1 : 1)).slice(0, first);
    if (rows.length === 0) {
      return ignored > 0
        ? {
            ...base,
            status: 'error',
            reason: `Teamwork Graph returned ${ignored} row(s) but none had a valid id of the expected type.`,
          }
        : { ...base, status: 'empty' };
    }
    return {
      ...base,
      status: 'ok',
      rows,
      truncated: page.hasNextPage,
      ...(ignored ? { ignored } : {}),
    };
  }
  return {
    ...base,
    status: 'error',
    reason: 'GraphQL error (query rejected by the schema).',
    cause: 'schema',
  };
}

export interface PeopleDeps {
  twg: TeamworkGraphGateway;
  now?: () => Date;
  timeoutMs?: number;
  /** Shared view-wide limiter; a private one (TWG_CONCURRENCY) otherwise. */
  limiter?: Limiter;
}

export interface PeopleInput {
  pageIds: string[];
  /**
   * Also read up to PEOPLE_FIRST assigned work items per person, as context
   * only. Off by default: a person's other work is not about this change.
   */
  includeAssignedWork?: boolean;
  /** Read team membership for the people found (needs read:graph:team:atlassian). Default on. */
  includeTeams?: boolean;
  /**
   * Owner and contributor reads the page queries already made for the same
   * pages (integration): reused, never asked again.
   */
  prefetched?: Record<
    string,
    Partial<Record<'confluencePageOwners' | 'confluencePageContributors', TwgCall>>
  >;
}

export type PeopleOutcome =
  IntelSectionResult | { kind: 'not-connected' | 'error'; detail: string };

/** Server-side read; the result holds person ARIs and must be mapped with `peopleGraph`. */
export async function readPeople(
  deps: PeopleDeps,
  config: Pick<TwgConfig, 'flag' | 'cloudId'>,
  input: PeopleInput,
): Promise<PeopleRaw | { kind: 'not-connected' | 'error'; detail: string }> {
  if (!twgEnabled(config.flag)) {
    return { kind: 'not-connected', detail: 'Teamwork Graph is not connected yet.' };
  }
  const pages = input.pageIds
    .slice(0, MAX_TWG_PAGES)
    .map((pageId) => ({ pageId, pageAri: confluencePageAri(config.cloudId, pageId) }));
  if (pages.some((p) => p.pageAri === null)) {
    return { kind: 'error', detail: 'No usable site or page id for Teamwork Graph.' };
  }
  const now = deps.now ?? (() => new Date());
  const origin = deps.twg.origin ?? 'live';
  let stopped = false;
  const skipped = (query: string, ari: string): TwgCall => ({
    query,
    retrievedAt: now().toISOString(),
    input: ari,
    origin,
    status: 'error',
    reason: RATE_STOP,
    cause: 'skipped',
  });
  const limit = deps.limiter ?? createLimiter();
  // The stop check runs when a call gets its slot, so a rate limit hit by a call
  // in flight stops every call that has not started yet.
  const run = (query: string, ari: string, work: () => Promise<TwgCall>) =>
    limit(async () => {
      if (stopped) return skipped(query, ari);
      const call = await work();
      if (call.status === 'error' && call.cause === 'rate-limited') stopped = true;
      return call;
    });

  const raw: PeopleRaw = { origin, pages: [], people: [], notFollowed: 0 };
  // Page reads for all pages at once (bounded); prefetched reads are reused.
  // Results are assembled in page order, so the person order is unchanged.
  const pageCalls = await Promise.all(
    pages.map(async ({ pageAri }, i) => {
      const ari = pageAri!;
      const pageId = pages[i]!.pageId;
      const read = (field: 'confluencePageOwners' | 'confluencePageContributors') =>
        input.prefetched?.[pageId]?.[field] ??
        run(field, ari, () => runCuratedQuery(deps.twg, field, ari, now, deps.timeoutMs));
      const [creator, owners, contributors] = await Promise.all([
        run('confluencePageCreator', ari, () =>
          runPeopleSpec(deps.twg, PEOPLE_SPECS.creator, ari, CURATED_FIRST, now, deps.timeoutMs),
        ),
        read('confluencePageOwners'),
        read('confluencePageContributors'),
      ]);
      const calls: Record<PagePeopleField, TwgCall> = {
        confluencePageCreator: creator,
        confluencePageOwners: owners,
        confluencePageContributors: contributors,
      };
      return calls;
    }),
  );
  const seen: string[] = [];
  pages.forEach(({ pageId, pageAri }, i) => {
    const calls = pageCalls[i]!;
    for (const call of Object.values(calls)) {
      if (call.status !== 'ok') continue;
      for (const row of call.rows) if (!seen.includes(row.ari)) seen.push(row.ari);
    }
    raw.pages.push({ pageId, pageAri: pageAri!, calls });
  });
  raw.notFollowed = Math.max(0, seen.length - MAX_PEOPLE);
  const followed = seen.slice(0, input.includeTeams === false ? 0 : MAX_PEOPLE);
  raw.people = await Promise.all(
    followed.map(async (ari) => {
      const [teams, work] = await Promise.all([
        run(PEOPLE_SPECS.teams.field, ari, () =>
          runPeopleSpec(deps.twg, PEOPLE_SPECS.teams, ari, PEOPLE_FIRST, now, deps.timeoutMs),
        ),
        input.includeAssignedWork
          ? run(PEOPLE_SPECS.assignedWork.field, ari, () =>
              runPeopleSpec(
                deps.twg,
                PEOPLE_SPECS.assignedWork,
                ari,
                PEOPLE_FIRST,
                now,
                deps.timeoutMs,
              ),
            )
          : Promise.resolve(undefined),
      ]);
      return { ari, teams, ...(work ? { work } : {}) };
    }),
  );
  return raw;
}

/** People section for a change. Person ARIs never leave this function. Never throws. */
export async function resolvePeople(
  deps: PeopleDeps,
  config: Pick<TwgConfig, 'flag' | 'cloudId'>,
  input: PeopleInput,
  opaque: Map<string, string> = new Map(),
): Promise<PeopleOutcome> {
  try {
    const raw = await readPeople(deps, config, input);
    if ('kind' in raw) return raw;
    return peopleGraph(raw, opaque);
  } catch {
    return { kind: 'error', detail: 'Teamwork Graph people read failed.' };
  }
}
