import type { ApiResult } from '../../shared/api';
import type { IntelSectionResult } from '../../shared/graph/twgIntel';
import type { TeamworkGraphIntelView } from '../../shared/graph/twgIntelView';
import { composeIntelView } from '../../shared/graph/twgIntelView';
import { engineeringFindings } from '../../shared/graph/twgEngineering';
import { peopleFindings } from '../../shared/graph/twgPeople';
import { resolveEngineering } from '../twg/engineering';
import { resolvePeople } from '../twg/people';
import { budgetedGateway } from '../twg/budget';
import { createLimiter, TWG_CONCURRENCY, type Limiter } from '../twg/limit';
import { teamworkGraphPagesView } from '../../shared/graph/twgView';
import type { JiraIssueGateway } from '../jira/client';
import { CONFLUENCE_PAGE_ID, MAX_TWG_PAGES, resolvePageEnrichment } from '../twg/curated';
import type { TeamworkGraphGateway, TwgConfig } from '../twg/gateway';
import { resolveTwgEnrichment } from '../twg/gateway';
import { parseGetReadinessGraphRequest } from '../validation';

/**
 * The Teamwork Graph view for one change (resolver `getTeamworkGraph`).
 *
 * Called only when the user opens the Teamwork Graph view, never when a
 * readiness check opens. Reads as the signed-in user (`asUser`), so Teamwork
 * Graph filters every row by that user's permissions. Off unless
 * `SF_TWG=enabled`. `echo` runs first as a connectivity diagnostic, then the
 * curated page queries for the runbook pages the readiness check found
 * (`pageIds`, plain numeric ids, at most MAX_TWG_PAGES). The Compass queries
 * run only when both persisted query keys are configured. Never throws.
 */
export const VIEW_BUDGET_MS = 20_000;
export const CALL_TIMEOUT_MS = 5_000;

export async function getTeamworkGraph(
  deps: {
    twg: TeamworkGraphGateway;
    jira: JiraIssueGateway;
    now?: () => Date;
    timeoutMs?: number;
    limiter?: Limiter;
  },
  config: TwgConfig,
  payload: unknown,
): Promise<ApiResult<TeamworkGraphIntelView>> {
  const parsed = parseGetReadinessGraphRequest(payload);
  if (!parsed.ok) {
    return { ok: false, error: { code: 'INVALID_REQUEST', message: parsed.message } };
  }
  const raw = (payload as { pageIds?: unknown } | null)?.pageIds ?? [];
  if (
    !Array.isArray(raw) ||
    raw.length > MAX_TWG_PAGES ||
    !raw.every((id) => typeof id === 'string' && CONFLUENCE_PAGE_ID.test(id))
  ) {
    return {
      ok: false,
      error: {
        code: 'INVALID_REQUEST',
        message: `pageIds must be up to ${MAX_TWG_PAGES} Confluence page ids.`,
      },
    };
  }
  const pageIds = [...new Set(raw as string[])];
  const issueKey = parsed.value.issueKey;
  // One budget for the whole view: 20 s overall, 5 s per call, one shared rate-limit stop.
  const clock = Date.now;
  const twg = budgetedGateway(deps.twg, { deadlineAt: clock() + VIEW_BUDGET_MS, clock });
  // At most TWG_CONCURRENCY calls in flight across every section of the view.
  const limiter = createLimiter(TWG_CONCURRENCY);
  deps = { ...deps, twg, timeoutMs: CALL_TIMEOUT_MS, limiter } as typeof deps;
  const extended = config.extended === 'enabled';
  const pages = await resolvePageEnrichment(deps, config, pageIds);
  const compassConfigured = Boolean(config.impactsKey && config.ownersKey);
  const compass =
    pages.kind === 'read' && compassConfigured
      ? await resolveTwgEnrichment(deps, config, issueKey)
      : null;
  // One opaque id per person across every section (person ARIs never leave the server).
  const opaque = new Map<string, string>();
  const base = teamworkGraphPagesView(issueKey, pages, compass, opaque);
  // Echo failed, not configured or bad input: report that, query nothing else.
  if (pages.kind !== 'read') {
    const why = 'Not queried: the Teamwork Graph connection check did not pass.';
    return {
      ok: true,
      data: composeIntelView(base, [], [], {
        notQueried: { documentation: why, engineering: why, people: why },
      }),
    };
  }

  const prefetched = Object.fromEntries(
    pages.pages.map((p) => [
      p.pageId,
      {
        confluencePageOwners: p.calls.confluencePageOwners,
        confluencePageContributors: p.calls.confluencePageContributors,
      },
    ]),
  );
  // Engineering does not depend on people: both run together under the shared limiter.
  const [people, engineering] = await Promise.all([
    resolvePeople(deps, config, { pageIds, prefetched, includeTeams: extended }, opaque),
    extended
      ? resolveEngineering(deps, config, issueKey)
      : Promise.resolve({
          kind: 'not-connected',
          detail: 'Not enabled for this environment.',
        } as const),
  ]);
  const sections = [people, engineering].filter((s): s is IntelSectionResult => !('kind' in s));
  const findings = [
    ...(isSection(people) ? peopleFindings(people) : []),
    ...(isSection(engineering) ? engineeringFindings(engineering) : []),
  ];
  return {
    ok: true,
    data: composeIntelView(base, sections, findings, {
      baseCalls: {
        documentation: pages.pages.map((p) => p.calls.confluencePageLinkedConfluencePages),
      },
      notQueried: extended
        ? {}
        : {
            engineering:
              'Not queried: linked pull requests, deployments and designs need Teamwork Graph scopes this environment has not been granted.',
          },
      failed: {
        ...(isFailure(people) ? { people: people.detail } : {}),
        ...(extended && isFailure(engineering) ? { engineering: engineering.detail } : {}),
      },
      notes: extended ? {} : { people: 'Team membership was not queried (scope not granted).' },
    }),
  };
}

const isSection = (x: unknown): x is IntelSectionResult =>
  typeof x === 'object' && x !== null && !('kind' in x);

const isFailure = (x: unknown): x is { kind: 'error' | 'not-connected'; detail: string } =>
  typeof x === 'object' && x !== null && 'kind' in x;
