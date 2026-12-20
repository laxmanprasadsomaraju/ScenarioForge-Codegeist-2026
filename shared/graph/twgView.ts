import type { DataOrigin, EvidenceReference } from '../domain/types';
import { changeNodeId } from './build';
import type { CuratedField, PageEnrichment, TwgCall, TwgEnrichment, TwgRow } from './twg';
import { CURATED_FIELDS, TWG_EMPTY_NOTE, twgServiceNodeId, twgTeamNodeId } from './twg';
import type { GraphCore, GraphEdge, GraphNode, UnassessedLink } from './types';

/**
 * The Teamwork Graph view of one change: only what Teamwork Graph returned,
 * as a graph the Impact Graph renderer can draw, plus a plain status.
 *
 * Pure and deterministic. Nothing from ScenarioForge's own analysis is mixed
 * in (that is the Recovery Impact view), so the two views can later be laid
 * over each other without double counting. Every node except the change
 * itself is a row Teamwork Graph returned; every edge cites the query that
 * returned it. A call that did not answer is a "Not assessed" link with its
 * reason, never an edge and never "no owner".
 */

export type TwgViewStatus =
  /** Real rows came back for the change. */
  | 'connected'
  /** Teamwork Graph answered and returned no component for the change. */
  | 'connected-empty'
  /** A scope, an installation permission or the user's access was missing. */
  | 'permission-required'
  /** The flag is off or the persisted queries are not configured here. */
  | 'not-connected'
  /** The read failed: an error, a timeout, a rate limit or an unreadable answer. */
  | 'unavailable';

export interface TeamworkGraphView {
  status: TwgViewStatus;
  /** One plain sentence for the user. */
  detail: string;
  changeKey: string;
  /**
   * `demo` only for the local preview fixture. A demo view is never shown as
   * a live connection.
   */
  origin: DataOrigin;
  retrievedAt?: string;
  /** Present for `connected` (and for owner gaps under it); null otherwise. */
  graph: GraphCore | null;
  /** Counts for the text alternative and the status line. */
  components: number;
  teams: number;
}

export interface GetTeamworkGraphRequest {
  issueKey: string;
  /** Runbook page ids from the readiness check (numeric, at most 3). */
  pageIds?: string[];
}

export const TWG_VIEW_TEXT: Record<TwgViewStatus, string> = {
  connected: 'Connected: Teamwork Graph returned relationships for this change.',
  'connected-empty': 'Connected: Teamwork Graph returned no component this change impacts.',
  'permission-required':
    'Permission required: this app or your account is not allowed to read these Teamwork Graph relationships.',
  'not-connected': 'Not connected: Teamwork Graph is not set up for ScenarioForge on this site.',
  unavailable: 'Temporarily unavailable: Teamwork Graph could not be read just now.',
};

/**
 * A site-relative link for a node, only for a Compass component page on an
 * Atlassian site (opened inside the current site). Any other host (for
 * example a team profile on another Atlassian host) gets no link rather than
 * a wrong one.
 */
export function compassPath(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !u.hostname.endsWith('.atlassian.net')) return undefined;
    return u.pathname.startsWith('/compass/') ? `${u.pathname}${u.search}` : undefined;
  } catch {
    return undefined;
  }
}

const SHORT = (ari: string) => ari.slice(ari.lastIndexOf('/') + 1).slice(0, 12);

function evidence(
  call: Extract<TwgCall, { status: 'ok' }>,
  row: TwgRow,
  origin: DataOrigin,
): EvidenceReference {
  return {
    id: `twg:${call.query}:${call.input ?? ''}>${row.ari}`,
    origin,
    kind: 'teamwork-graph',
    title: `Teamwork Graph ${call.query}${call.input ? ` (from ${call.input})` : ''}`,
    excerpt: row.ari,
    ...(compassPath(row.url) ? { url: compassPath(row.url)! } : {}),
    retrievedAt: call.retrievedAt,
  };
}

function gapReason(call: Exclude<TwgCall, { status: 'ok' }>): string {
  if (call.status === 'empty') {
    return `Teamwork Graph returned no owning team. ${TWG_EMPTY_NOTE}`;
  }
  return `Owning team not read: ${call.reason}`;
}

export function teamworkGraphView(changeKey: string, enrichment: TwgEnrichment): TeamworkGraphView {
  const empty = { changeKey, graph: null, components: 0, teams: 0 } as const;
  if (enrichment.kind === 'not-connected') {
    return {
      ...empty,
      status: 'not-connected',
      detail: enrichment.detail,
      origin: enrichment.origin ?? 'live',
    };
  }
  if (enrichment.kind === 'error') {
    return {
      ...empty,
      status: 'unavailable',
      detail: enrichment.detail,
      origin: enrichment.origin ?? 'live',
    };
  }
  const origin: DataOrigin = enrichment.origin ?? 'live';
  const impacts = enrichment.impacts;
  const at = impacts.retrievedAt;
  if (impacts.status === 'not-permitted') {
    return {
      ...empty,
      status: 'permission-required',
      detail: impacts.reason,
      origin,
      retrievedAt: at,
    };
  }
  if (impacts.status === 'error') {
    return { ...empty, status: 'unavailable', detail: impacts.reason, origin, retrievedAt: at };
  }
  if (impacts.status === 'empty') {
    return {
      ...empty,
      status: 'connected-empty',
      detail: `Teamwork Graph returned no Compass component for ${changeKey}. ${TWG_EMPTY_NOTE}`,
      origin,
      retrievedAt: at,
    };
  }

  const ok = impacts as Extract<TwgCall, { status: 'ok' }>;
  const changeId = changeNodeId(changeKey);
  const nodes: GraphNode[] = [
    {
      id: changeId,
      kind: 'change',
      label: changeKey,
      origin,
      source: 'jira',
      path: `/browse/${changeKey}`,
    },
  ];
  const edges: GraphEdge[] = [];
  const unassessed: UnassessedLink[] = [];
  const seenTeams = new Set<string>();
  for (const row of ok.rows) {
    const serviceId = twgServiceNodeId(row.ari);
    nodes.push({
      id: serviceId,
      kind: 'service',
      label: row.name ?? `Compass component ${SHORT(row.ari)}`,
      origin,
      source: 'teamwork-graph',
      ...(compassPath(row.url) ? { path: compassPath(row.url)! } : {}),
    });
    edges.push({
      id: `twg-impacts:${row.ari}`,
      kind: 'change-impacts-service',
      from: changeId,
      to: serviceId,
      confidence: 'confirmed',
      basis: `Teamwork Graph: ${changeKey} impacts this Compass component.`,
      source: 'teamwork-graph',
      evidence: [evidence(ok, row, origin)],
    });
    const owner = enrichment.owners.find((o) => o.serviceAri === row.ari);
    const ownerCall = owner?.call;
    if (!ownerCall || ownerCall.status !== 'ok') {
      unassessed.push({
        from: serviceId,
        expected: 'team',
        source: 'teamwork-graph',
        reason: ownerCall
          ? gapReason(ownerCall as Exclude<TwgCall, { status: 'ok' }>)
          : 'Owning team not read for this component.',
      });
      continue;
    }
    const owned = ownerCall as Extract<TwgCall, { status: 'ok' }>;
    for (const team of owned.rows) {
      const teamId = twgTeamNodeId(team.ari);
      if (!seenTeams.has(teamId)) {
        seenTeams.add(teamId);
        nodes.push({
          id: teamId,
          kind: 'team',
          label: team.name ?? `Team ${SHORT(team.ari)}`,
          origin,
          source: 'teamwork-graph',
        });
      }
      edges.push({
        id: `twg-owns:${team.ari}>${row.ari}`,
        kind: 'team-owns-service',
        from: teamId,
        to: serviceId,
        confidence: 'confirmed',
        basis: 'Teamwork Graph: this Atlassian team owns the Compass component.',
        source: 'teamwork-graph',
        evidence: [evidence(owned, team, origin)],
      });
    }
  }
  const ownersCut = enrichment.owners.some(
    (o) => o.call.status === 'ok' && (o.call.truncated || o.call.partial),
  );
  const incomplete =
    ok.truncated || ok.partial || ownersCut
      ? ' Some results may be missing (the read was cut short).'
      : '';
  return {
    status: 'connected',
    detail: `${TWG_VIEW_TEXT.connected}${incomplete}`,
    changeKey,
    origin,
    retrievedAt: at,
    components: ok.rows.length,
    teams: seenTeams.size,
    graph: {
      changeKey,
      builtAt: at,
      nodes,
      edges,
      unassessed,
      sources: [{ source: 'teamwork-graph', status: 'used', detail: TWG_VIEW_TEXT.connected }],
    },
  };
}

/* ------------------------------------------------------------------ */
/* Runbook pages (curated queries, no Compass)                         */
/* ------------------------------------------------------------------ */

/** Same-site Confluence link only (`/wiki/...` on an Atlassian site). */
export function wikiPath(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !u.hostname.endsWith('.atlassian.net')) return undefined;
    return u.pathname.startsWith('/wiki/') ? `${u.pathname}${u.search}` : undefined;
  } catch {
    return undefined;
  }
}

export const RELATION_TEXT: Record<
  CuratedField,
  { basis: string; expected: UnassessedLink['expected']; what: string }
> = {
  confluencePageContributors: {
    basis:
      'Teamwork Graph: contributed to this page. A document contributor, not a verified recovery owner.',
    expected: 'contributor',
    what: 'contributors',
  },
  confluencePageOwners: {
    basis:
      'Teamwork Graph: Confluence page owner. Owns the document, not a verified recovery owner.',
    expected: 'owner',
    what: 'page owners',
  },
  confluencePageLinkedConfluencePages: {
    basis: 'Teamwork Graph: linked from this runbook page. Related documentation.',
    expected: 'linked-page',
    what: 'linked pages',
  },
};

const EDGE_KIND: Record<CuratedField, GraphEdge['kind']> = {
  confluencePageContributors: 'page-has-contributor',
  confluencePageOwners: 'page-has-owner',
  confluencePageLinkedConfluencePages: 'page-links-page',
};

/** Connectivity diagnostic shown beside the status, never as a graph node. */
export type TwgConnectivity = 'ok' | 'failed' | 'not-run';

export interface TeamworkGraphPagesView extends TeamworkGraphView {
  connectivity: TwgConnectivity;
  people: number;
  documents: number;
  /** Calls that did not answer (any page or Compass); the view says some relationships are missing. */
  incomplete: boolean;
}

function pageEvidence(
  call: Extract<TwgCall, { status: 'ok' }>,
  row: TwgRow,
  origin: DataOrigin,
  nodeId: string,
): EvidenceReference {
  const link = wikiPath(row.url);
  return {
    id: `twg:${call.query}:${call.input ?? ''}>${nodeId}`,
    origin,
    kind: 'teamwork-graph',
    title: `Teamwork Graph ${call.query}`,
    // A person's ARI holds their account id: never shown. A page shows its title.
    ...(row.ari.startsWith('ari:cloud:confluence:') && row.name ? { excerpt: row.name } : {}),
    ...(link ? { url: link } : {}),
    retrievedAt: call.retrievedAt,
  };
}

/**
 * The Teamwork Graph view from the curated page queries, plus the Compass
 * view when it was read. Only relationships Teamwork Graph returned are drawn;
 * the one bridge (change → runbook page) is ScenarioForge's own finding and is
 * labelled so. Echo is a diagnostic: it decides the status when it fails and
 * is never drawn.
 */
export function teamworkGraphPagesView(
  changeKey: string,
  pages: PageEnrichment,
  compass: TwgEnrichment | null = null,
  /** Shared person ARI → opaque id map, so one person keeps one id across sections. */
  opaqueIds: Map<string, string> = new Map(),
): TeamworkGraphPagesView {
  const extra = {
    connectivity: 'not-run' as TwgConnectivity,
    people: 0,
    documents: 0,
    incomplete: false,
  };
  const bare = (
    status: TwgViewStatus,
    detail: string,
    connectivity: TwgConnectivity,
  ): TeamworkGraphPagesView => ({
    status,
    detail,
    changeKey,
    origin: 'live',
    graph: null,
    components: 0,
    teams: 0,
    ...extra,
    connectivity,
  });
  if (pages.kind === 'not-connected') return bare('not-connected', pages.detail, 'not-run');
  if (pages.kind === 'error') return bare('unavailable', pages.detail, 'not-run');
  if (pages.kind === 'echo-failed') {
    return bare(
      pages.status === 'not-permitted' ? 'permission-required' : 'unavailable',
      `The Teamwork Graph connectivity check failed: ${pages.reason}`,
      'failed',
    );
  }

  const origin = pages.origin;
  const changeId = changeNodeId(changeKey);
  const nodes = new Map<string, GraphNode>([
    [
      changeId,
      {
        id: changeId,
        kind: 'change',
        label: changeKey,
        origin,
        source: 'jira',
        path: `/browse/${changeKey}`,
      },
    ],
  ]);
  const edges: GraphEdge[] = [];
  const unassessed: UnassessedLink[] = [];
  const calls: TwgCall[] = [];
  let retrievedAt: string | undefined;
  // A person's ARI holds their account id: it never leaves this function.
  // People get an opaque per-view id instead (same ARI, same id).
  const opaque = opaqueIds;
  const personId = (ari: string) => {
    if (!opaque.has(ari)) opaque.set(ari, `person:${opaque.size + 1}`);
    return opaque.get(ari)!;
  };
  for (const page of pages.pages) {
    const pageNodeId = `page:${page.pageId}`;
    nodes.set(pageNodeId, {
      id: pageNodeId,
      kind: 'runbook-page',
      label: `Runbook page ${page.pageId}`,
      origin,
      source: 'confluence',
    });
    edges.push({
      id: `bridge:${changeId}>${pageNodeId}`,
      kind: 'finding-reaches-page',
      from: changeId,
      to: pageNodeId,
      confidence: 'confirmed',
      basis: `ScenarioForge Recovery Impact: a finding on ${changeKey} reaches this runbook.`,
      source: 'm3-analysis',
      evidence: [
        {
          id: `sf:${changeKey}>${page.pageId}`,
          origin,
          kind: 'confluence-page',
          title: 'ScenarioForge readiness check',
        },
      ],
    });
    for (const field of CURATED_FIELDS) {
      const call = page.calls[field];
      calls.push(call);
      retrievedAt ??= call.retrievedAt;
      const text = RELATION_TEXT[field];
      if (call.status !== 'ok') {
        unassessed.push({
          from: pageNodeId,
          expected: text.expected,
          source: 'teamwork-graph',
          reason:
            call.status === 'empty'
              ? `Teamwork Graph returned no ${text.what}. ${TWG_EMPTY_NOTE}`
              : `${text.what[0]!.toUpperCase()}${text.what.slice(1)} not read: ${(call as { reason: string }).reason}`,
        });
        continue;
      }
      const okCall = call as Extract<TwgCall, { status: 'ok' }>;
      for (const row of okCall.rows) {
        const isPage = field === 'confluencePageLinkedConfluencePages';
        const id = isPage ? `document:${row.ari}` : personId(row.ari);
        if (!nodes.has(id)) {
          const link = isPage ? wikiPath(row.url) : undefined;
          nodes.set(id, {
            id,
            kind: isPage ? 'document' : 'person',
            label:
              row.name ??
              (isPage ? 'Linked page (title not returned)' : 'Person (name not returned)'),
            origin,
            source: 'teamwork-graph',
            ...(link ? { path: link } : {}),
          });
        }
        edges.push({
          id: `twg:${field}:${page.pageId}>${id}`,
          kind: EDGE_KIND[field],
          from: pageNodeId,
          to: id,
          confidence: 'confirmed',
          basis: text.basis,
          source: 'teamwork-graph',
          evidence: [pageEvidence(okCall, row, origin, id)],
        });
      }
    }
  }

  // Compass (persisted queries) only when it was configured and read.
  let components = 0;
  let teams = 0;
  if (compass && compass.kind === 'read') {
    const c = teamworkGraphView(changeKey, compass);
    calls.push(compass.impacts, ...compass.owners.map((o) => o.call));
    if (c.graph) {
      for (const n of c.graph.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n);
      edges.push(...c.graph.edges);
      unassessed.push(...c.graph.unassessed);
      components = c.components;
      teams = c.teams;
    }
  }

  const all = [...nodes.values()];
  const people = all.filter((n) => n.kind === 'person').length;
  const documents = all.filter((n) => n.kind === 'document').length;
  const anyRows = calls.some((c) => c.status === 'ok');
  const failed = calls.filter((c) => c.status === 'error' || c.status === 'not-permitted');
  const incomplete =
    failed.length > 0 || calls.some((c) => c.status === 'ok' && (c.truncated || c.partial));
  const base = {
    changeKey,
    origin,
    retrievedAt,
    components,
    teams,
    people,
    documents,
    incomplete,
    connectivity: 'ok' as const,
  };
  if (pages.pages.length === 0 && !(compass && compass.kind === 'read')) {
    return {
      ...base,
      status: 'connected-empty',
      detail:
        'Teamwork Graph is reachable, but the readiness check found no runbook page to ask about, so nothing was queried.',
      graph: null,
    };
  }
  const emptyCount = calls.filter((c) => c.status === 'empty').length;
  const emptyNote =
    emptyCount > 0
      ? ` ${emptyCount} other quer${emptyCount === 1 ? 'y' : 'ies'} returned nothing.`
      : '';
  const firstReason = () => (failed[0] as { reason: string }).reason;
  if (!anyRows) {
    if (failed.length > 0 && failed.every((c) => c.status === 'not-permitted')) {
      return {
        ...base,
        status: 'permission-required',
        detail: `${failed.length} quer${failed.length === 1 ? 'y was' : 'ies were'} not permitted (${firstReason()}).${emptyNote}`,
        graph: null,
      };
    }
    if (failed.length > 0) {
      return {
        ...base,
        status: 'unavailable',
        detail: `${failed.length} quer${failed.length === 1 ? 'y' : 'ies'} failed (${firstReason()}).${emptyNote}`,
        graph: null,
      };
    }
    return {
      ...base,
      status: 'connected-empty',
      detail: `Teamwork Graph answered and returned no contributors, owners or linked pages for these runbooks. ${TWG_EMPTY_NOTE}`,
      graph: null,
    };
  }
  return {
    ...base,
    status: 'connected',
    detail: `${TWG_VIEW_TEXT.connected}${incomplete ? ' Some relationships could not be read; they are shown as Not assessed.' : ''}`,
    graph: {
      changeKey,
      builtAt: retrievedAt ?? '',
      nodes: all,
      edges,
      unassessed,
      sources: [{ source: 'teamwork-graph', status: 'used', detail: TWG_VIEW_TEXT.connected }],
    },
  };
}
