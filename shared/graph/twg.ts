import type { ChangeAnalysis } from '../analysis/types';
import type { DataOrigin, EvidenceReference } from '../domain/types';
import type { GraphExtras } from './build';
import { changeNodeId } from './build';
import type { GraphEdge, GraphNode, SourceStatus, UnassessedLink } from './types';
import { MAX_GRAPH_SERVICES, MAX_GRAPH_TEAMS } from './types';

/**
 * Teamwork Graph persisted-query results → readiness graph extras (M9, behind
 * `SF_TWG=enabled`). Mapping per docs/M4_PERMISSIONS.md §4.1 and §4.2.
 *
 * Service and team nodes exist only for rows Teamwork Graph returned. An empty
 * result is never "no service": a disabled scope also returns empty.
 */

/** One row from a persisted query: the ARI of the returned object. */
export interface TwgRow {
  ari: string;
  /** Display name Teamwork Graph returned (component `name`, team `displayName`), sanitised. */
  name?: string;
  /** https link Teamwork Graph returned (component `url`, team `profileUrl`). */
  url?: string;
}

/**
 * Why a call produced no answer, when the reason matters to the caller:
 * `rate-limited` stops further calls in the same request, `timeout` is a call
 * that did not answer in time, `skipped` is a call that was not made.
 */
export type TwgCause = 'rate-limited' | 'timeout' | 'skipped' | 'schema';

/** Fields every call outcome carries. */
interface TwgCallBase {
  query: string;
  retrievedAt: string;
  /** The ARI the query started from, for evidence. */
  input?: string;
  /**
   * `live` for a real `requestTeamworkGraph` answer. A fixture gateway must
   * say `demo`, which flows to nodes, edges and evidence (labelled synthetic).
   */
  origin?: DataOrigin;
  /** Rows returned but dropped because their ARI was not a valid ARI of the expected type. */
  ignored?: number;
}

/** Outcome of one Teamwork Graph call, classified per M4_PERMISSIONS §4.2. */
export type TwgCall =
  | (TwgCallBase & {
      status: 'ok';
      rows: TwgRow[];
      truncated: boolean;
      /** A later page failed or was not read: the rows are real but the list may be incomplete. */
      partial?: { reason: string; cause?: TwgCause };
    })
  | (TwgCallBase & { status: 'empty' })
  | (TwgCallBase & { status: 'not-permitted' | 'error'; reason: string; cause?: TwgCause });

/** What the gateway learned for one change. */
export type TwgEnrichment =
  /** Flag off, or no persisted query keys configured. */
  | { kind: 'not-connected'; detail: string; origin?: DataOrigin }
  /** The change's work item ARI could not be built (issue read failed). */
  | { kind: 'error'; detail: string; origin?: DataOrigin }
  | {
      kind: 'read';
      /** `demo` only for a fixture gateway; real reads are `live` (the default). */
      origin?: DataOrigin;
      issueKey: string;
      issueAri: string;
      impacts: TwgCall;
      /** One owners call per returned component, in row order. */
      owners: Array<{ serviceAri: string; call: TwgCall }>;
    };

/** Curated page queries (no Compass, no registration). */
export const CURATED_FIELDS = [
  'confluencePageContributors',
  'confluencePageOwners',
  'confluencePageLinkedConfluencePages',
] as const;
export type CuratedField = (typeof CURATED_FIELDS)[number];

/** What the curated page queries learned for the runbook pages of one change. */
export type PageEnrichment =
  | { kind: 'not-connected'; detail: string }
  | { kind: 'error'; detail: string }
  /** The `echo` connectivity check failed; no relationship was queried. */
  | { kind: 'echo-failed'; status: 'not-permitted' | 'error'; reason: string }
  | {
      kind: 'read';
      origin: DataOrigin;
      pages: Array<{ pageId: string; pageAri: string; calls: Record<CuratedField, TwgCall> }>;
    };

export const TWG_NOT_CONNECTED = 'Teamwork Graph is not connected yet.';
export const TWG_EMPTY_NOTE =
  'A disabled scope also returns empty, so this is not evidence that none exists.';

export function twgServiceNodeId(componentAri: string): string {
  return `service:${componentAri}`;
}

export function twgTeamNodeId(teamAri: string): string {
  return `team:${teamAri}`;
}

/**
 * Evidence for one returned ARI: which query, which ARI it started from, the
 * returned ARI verbatim, and when it was read.
 */
function evidence(
  call: Extract<TwgCall, { status: 'ok' }>,
  ari: string,
  origin: DataOrigin,
): EvidenceReference {
  return {
    id: `twg:${call.query}:${call.input ?? ''}>${ari}`,
    origin,
    kind: 'teamwork-graph',
    title: call.input
      ? `Teamwork Graph ${call.query} (started from ${call.input})`
      : `Teamwork Graph ${call.query}`,
    excerpt: ari,
    retrievedAt: call.retrievedAt,
  };
}

const FIXTURE_PREFIX = 'Synthetic fixture, not a live Teamwork Graph read. ';

function ignoredNote(ignored: number | undefined): string {
  return ignored
    ? ` ${ignored} returned row(s) were ignored because their id was not a valid ARI of the expected type.`
    : '';
}

function failureReason(call: Exclude<TwgCall, { status: 'ok' }>, subject: string): string {
  if (call.status === 'empty') {
    return `Teamwork Graph returned no ${subject} (${call.query}). ${TWG_EMPTY_NOTE}`;
  }
  return `Teamwork Graph ${call.query}: ${call.reason}`;
}

/**
 * Pure and deterministic.
 *
 * - `not-connected` / `error`: only the source status; the builder lists the
 *   missing service per runbook page.
 * - `read`: the source is `used` when the impacts call answered (ok or empty);
 *   `not-permitted` / `error` otherwise. Rows become `service` nodes with a
 *   confirmed `change-impacts-service` edge; owner rows become `team` nodes
 *   with a confirmed `team-owns-service` edge. Every non-ok call becomes an
 *   `UnassessedLink`, never an edge and never healthy.
 */
export function twgGraphExtras(
  analysis: ChangeAnalysis,
  enrichment: TwgEnrichment,
): Pick<GraphExtras, 'nodes' | 'edges' | 'unassessed' | 'sources'> {
  if (enrichment.kind !== 'read') {
    return {
      sources: [{ source: 'teamwork-graph', status: enrichment.kind, detail: enrichment.detail }],
    };
  }
  const origin: DataOrigin = enrichment.origin ?? 'live';
  const prefix = origin === 'demo' ? FIXTURE_PREFIX : '';
  const changeId = changeNodeId(analysis.change.key);
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const unassessed: UnassessedLink[] = [];
  const { impacts } = enrichment;

  if (impacts.status !== 'ok') {
    unassessed.push({
      from: changeId,
      expected: 'service',
      source: 'teamwork-graph',
      reason: failureReason(impacts, 'impacted service'),
    });
    const status: SourceStatus =
      impacts.status === 'empty'
        ? {
            source: 'teamwork-graph',
            status: 'used',
            detail: `${prefix}Teamwork Graph returned 0 services for ${enrichment.issueKey}. ${TWG_EMPTY_NOTE}`,
          }
        : {
            source: 'teamwork-graph',
            status: impacts.status,
            detail: `${prefix}${impacts.reason}`,
          };
    return { unassessed, sources: [status] };
  }

  const components = impacts.rows.slice(0, MAX_GRAPH_SERVICES);
  for (const row of components) {
    const serviceId = twgServiceNodeId(row.ari);
    nodes.push({
      id: serviceId,
      kind: 'service',
      label: row.ari,
      origin,
      source: 'teamwork-graph',
    });
    edges.push({
      id: `edge:impacts:twg:${enrichment.issueKey}:${row.ari}`,
      kind: 'change-impacts-service',
      from: changeId,
      to: serviceId,
      confidence: 'confirmed',
      basis: `Teamwork Graph relates ${enrichment.issueKey} to this component (jira_work_item_impacts_compass_component).`,
      source: 'teamwork-graph',
      evidence: [evidence(impacts, row.ari, origin)],
    });
  }

  let teamCount = 0;
  let teamsDropped = 0;
  for (const row of components) {
    const serviceId = twgServiceNodeId(row.ari);
    const owner = enrichment.owners.find((o) => o.serviceAri === row.ari);
    const call = owner?.call;
    if (!call || call.status !== 'ok') {
      unassessed.push({
        from: serviceId,
        expected: 'team',
        source: 'teamwork-graph',
        reason: call
          ? failureReason(call, 'owning team')
          : 'Teamwork Graph owning team was not queried for this service.',
      });
      continue;
    }
    let droppedHere = 0;
    for (const team of call.rows) {
      const teamId = twgTeamNodeId(team.ari);
      const known = nodes.some((n) => n.id === teamId);
      if (!known && teamCount >= MAX_GRAPH_TEAMS) {
        droppedHere += 1;
        continue;
      }
      if (!known) {
        teamCount += 1;
        nodes.push({
          id: teamId,
          kind: 'team',
          label: team.ari,
          origin,
          source: 'teamwork-graph',
        });
      }
      edges.push({
        id: `edge:owns:twg:${team.ari}:${row.ari}`,
        kind: 'team-owns-service',
        from: teamId,
        to: serviceId,
        confidence: 'confirmed',
        basis:
          'Teamwork Graph says this team owns the component (atlassian_team_owns_compass_component).',
        source: 'teamwork-graph',
        evidence: [evidence(call, team.ari, origin)],
      });
    }
    if (droppedHere > 0) {
      teamsDropped += droppedHere;
      unassessed.push({
        from: serviceId,
        expected: 'team',
        source: 'teamwork-graph',
        reason: `${droppedHere} more owning team(s) were not shown: the graph shows at most ${MAX_GRAPH_TEAMS} teams.`,
      });
    }
  }

  const parts = [
    `${prefix}Teamwork Graph returned ${impacts.rows.length} service(s) for ${enrichment.issueKey}.`,
  ];
  if (impacts.rows.length > components.length || impacts.truncated) {
    parts.push(`Showing the first ${components.length}; more were available.`);
  }
  if (impacts.partial) {
    parts.push(`The list may be incomplete: ${impacts.partial.reason}`);
  }
  const incompleteOwners = components.filter((c) => {
    const call = enrichment.owners.find((o) => o.serviceAri === c.ari)?.call;
    return call?.status === 'ok' && (call.truncated || call.partial);
  }).length;
  if (incompleteOwners > 0) {
    parts.push(
      `The owning-team list may be incomplete for ${incompleteOwners} service(s): more teams were available than were read.`,
    );
  }
  if (teamsDropped > 0) {
    parts.push(
      `${teamsDropped} owning team(s) were not shown: the graph shows at most ${MAX_GRAPH_TEAMS} teams.`,
    );
  }
  const ignoredTotal =
    (impacts.ignored ?? 0) + enrichment.owners.reduce((n, o) => n + (o.call.ignored ?? 0), 0);
  if (ignoredTotal > 0) parts.push(ignoredNote(ignoredTotal).trim());
  return {
    nodes,
    edges,
    unassessed,
    sources: [{ source: 'teamwork-graph', status: 'used', detail: parts.join(' ') }],
  };
}

type ExtrasPart = Pick<GraphExtras, 'nodes' | 'edges' | 'unassessed' | 'sources'>;

/**
 * Merges extras from several sources (JSM, Teamwork Graph) for one build.
 *
 * Each source caps itself at `MAX_GRAPH_SERVICES`, but together they can
 * exceed it, which would fail `validateGraph` and lose the whole graph. The
 * combined service nodes are therefore capped deterministically: the first
 * `MAX_GRAPH_SERVICES` in part order (JSM before Teamwork Graph) are kept;
 * the rest are dropped with their edges, teams left without an edge, and
 * their unassessed links. Each source that lost services gets one
 * unassessed note on the change, so nothing dropped reads as "no service".
 */
export function mergeGraphExtras(...parts: ExtrasPart[]): ExtrasPart {
  const nodes = parts.flatMap((p) => p.nodes ?? []);
  const edges = parts.flatMap((p) => p.edges ?? []);
  const unassessed = parts.flatMap((p) => p.unassessed ?? []);
  const sources = parts.flatMap((p) => p.sources ?? []);

  const services = nodes.filter((n) => n.kind === 'service');
  if (services.length <= MAX_GRAPH_SERVICES) return { nodes, edges, unassessed, sources };

  const dropped = new Set(services.slice(MAX_GRAPH_SERVICES).map((n) => n.id));
  const keptEdges = edges.filter((e) => !dropped.has(e.from) && !dropped.has(e.to));
  const keptNodes = nodes.filter(
    (n) =>
      !dropped.has(n.id) &&
      (n.kind !== 'team' || keptEdges.some((e) => e.from === n.id || e.to === n.id)),
  );
  const kept = new Set(keptNodes.map((n) => n.id));
  const removed = new Set(nodes.filter((n) => !kept.has(n.id)).map((n) => n.id));
  const keptUnassessed = unassessed.filter((u) => !removed.has(u.from));

  const droppedBySource = new Map<GraphNode['source'], number>();
  for (const node of services) {
    if (dropped.has(node.id)) {
      droppedBySource.set(node.source, (droppedBySource.get(node.source) ?? 0) + 1);
    }
  }
  const changeId = edges.find(
    (e) => e.kind === 'change-impacts-service' && dropped.has(e.to),
  )?.from;
  if (changeId) {
    for (const [source, count] of droppedBySource) {
      keptUnassessed.push({
        from: changeId,
        expected: 'service',
        source: source as UnassessedLink['source'],
        reason: `${count} more service(s) from this source were not assessed: the graph shows at most ${MAX_GRAPH_SERVICES} services across all sources.`,
      });
    }
  }
  return { nodes: keptNodes, edges: keptEdges, unassessed: keptUnassessed, sources };
}
