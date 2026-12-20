import type { IntelFinding, IntelSection, IntelSectionResult } from './twgIntel';
import type { TwgCall } from './twg';
import type { TeamworkGraphPagesView } from './twgView';
import { TWG_VIEW_TEXT } from './twgView';
import { changeNodeId } from './build';
import { edgeProvenance } from './impact';
import type { GraphCore, GraphEdge, GraphNode, UnassessedLink } from './types';

/**
 * Recovery intelligence view (integration owner): the live-verified page view
 * plus the people and engineering sections, merged into one bounded graph.
 *
 * - Nodes deduplicate by id; edges by canonical identity (kind, from, to), so a
 *   relationship found by two paths is drawn once (first evidence kept).
 * - Nothing is added that a section did not return.
 * - Status is recomputed over every call: rows anywhere → connected.
 * - Findings are only those the sections and the documentation path support.
 */

/** What happened to one evidence section; the tab says this instead of guessing from counts. */
export type SectionStateKind =
  'results' | 'partial' | 'no-results' | 'not-queried' | 'permission-required' | 'unavailable';

export interface SectionState {
  state: SectionStateKind;
  reason: string;
  /**
   * Latest time a read in this section answered (optional; older builds do
   * not send it, and the UI falls back to the view's `retrievedAt`).
   */
  retrievedAt?: string;
}

export interface TeamworkGraphIntelView extends TeamworkGraphPagesView {
  sectionStates: Record<IntelSection, SectionState>;
  findings: IntelFinding[];
  /** Section call outcomes, for "queried / returned nothing / restricted" reporting. */
  sectionStatus: Array<{ section: string; query: string; status: string }>;
}

const ENGINEERING_GAP: Record<string, UnassessedLink['expected']> = {
  jiraWorkItemLinkedExternalPullRequests: 'pull-request',
  jiraWorkItemLinkedExternalDeployments: 'deployment',
  jiraWorkItemLinkedExternalDesigns: 'design',
};

const edgeKey = (e: GraphEdge) => `${e.kind}|${e.from}|${e.to}`;
const gapKey = (u: UnassessedLink) => `${u.from}|${u.expected}|${u.source}`;

function documentationFindings(view: TeamworkGraphPagesView): IntelFinding[] {
  const g = view.graph;
  if (!g) return [];
  const out: IntelFinding[] = [];
  const pages = g.nodes.filter((n) => n.kind === 'runbook-page');
  if (pages.length > 0) {
    out.push({
      kind: 'documentation-dependency',
      text: `${view.changeKey} reaches ${pages.length} runbook page${pages.length === 1 ? '' : 's'} in ScenarioForge's readiness check.`,
      basedOn: ['scenarioforge readiness check'],
      observed: false,
    });
  }
  const linked = g.edges.filter((e) => e.kind === 'page-links-page').length;
  if (linked > 0) {
    out.push({
      kind: 'documentation-dependency',
      text: `${linked} related Confluence page${linked === 1 ? ' is' : 's are'} linked from the runbook.`,
      basedOn: ['confluencePageLinkedConfluencePages'],
      observed: view.origin === 'live',
    });
  }
  return out;
}

/** State of one section from the calls it made (or why it made none). */
export function sectionState(calls: TwgCall[], notQueried?: string): SectionState {
  if (notQueried) return { state: 'not-queried', reason: notQueried };
  if (calls.length === 0)
    return { state: 'not-queried', reason: 'Nothing to ask for this change.' };
  const ok = calls.some((c) => c.status === 'ok');
  const failed = calls.filter((c) => c.status === 'error' || c.status === 'not-permitted');
  const answered = calls.filter((c) => c.status === 'ok' || c.status === 'empty');
  const cut = calls.some((c) => c.status === 'ok' && (c.truncated || c.partial));
  if (ok) {
    if (failed.length > 0)
      return {
        state: 'partial',
        reason: `${failed.length} of ${calls.length} reads did not answer.`,
      };
    if (cut) {
      const cutCalls = calls.filter(
        (c): c is Extract<TwgCall, { status: 'ok' }> =>
          c.status === 'ok' && Boolean(c.truncated || c.partial),
      );
      const shown = cutCalls.reduce((n, c) => n + c.rows.length, 0);
      return {
        state: 'partial',
        reason: `Showing the first ${shown} result${shown === 1 ? '' : 's'} from ${cutCalls.length} read${cutCalls.length === 1 ? '' : 's'} that had more; ScenarioForge reads one bounded page and does not fetch the rest.`,
      };
    }
    return { state: 'results', reason: 'Teamwork Graph returned relationships.' };
  }
  // Some reads answered (with nothing) while others did not: say both, claim neither.
  if (answered.length > 0 && failed.length > 0) {
    return {
      state: 'partial',
      reason: `${answered.length} read${answered.length === 1 ? '' : 's'} answered with no relationships; ${failed.length} did not answer.`,
    };
  }
  const skipped = failed.filter((c) => c.status === 'error' && c.cause === 'skipped');
  const refused = failed.filter((c) => c.status === 'not-permitted');
  const tail = skipped.length
    ? ` ${skipped.length} other read${skipped.length === 1 ? ' was' : 's were'} not queried (time budget or rate limit).`
    : '';
  // A refusal is the strongest fact: never hide it behind "not queried".
  if (refused.length > 0 && refused.length + skipped.length === failed.length) {
    return {
      state: 'permission-required',
      reason: `Teamwork Graph did not permit ${refused.length === failed.length ? 'these reads' : `${refused.length} of these reads`}.${tail}`,
    };
  }
  if (failed.length > 0 && skipped.length === failed.length) {
    return {
      state: 'not-queried',
      reason: 'Not queried: the time budget or a rate limit stopped these reads.',
    };
  }
  const refusedNote = refused.length
    ? ` Teamwork Graph did not permit ${refused.length} read${refused.length === 1 ? '' : 's'}.`
    : '';
  if (failed.length > 0 && (skipped.length > 0 || refused.length > 0))
    return { state: 'unavailable', reason: `Some reads failed just now.${refusedNote}${tail}` };
  if (failed.length > 0) return { state: 'unavailable', reason: 'These reads failed just now.' };
  return {
    state: 'no-results',
    reason:
      'Teamwork Graph answered with no relationships. A scope that is not granted also returns nothing.',
  };
}

export function composeIntelView(
  base: TeamworkGraphPagesView,
  sections: IntelSectionResult[],
  sectionFindings: IntelFinding[],
  extra: {
    /** Calls the base page view made, by section (documentation: linked pages). */
    baseCalls?: Partial<Record<IntelSection, TwgCall[]>>;
    /** Sections deliberately not run, with the reason shown to the user. */
    notQueried?: Partial<Record<IntelSection, string>>;
    /** Sections that failed before any call (shown as unavailable, never as "not queried"). */
    failed?: Partial<Record<IntelSection, string>>;
    /** Appended to a section's reason (e.g. which of its reads were not run). */
    notes?: Partial<Record<IntelSection, string>>;
  } = {},
): TeamworkGraphIntelView {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const gaps = new Map<string, UnassessedLink>();
  const changeId = changeNodeId(base.changeKey);
  const add = (g: Pick<GraphCore, 'nodes' | 'edges'> & { unassessed?: UnassessedLink[] }) => {
    for (const n of g.nodes) if (!nodes.has(n.id)) nodes.set(n.id, n);
    for (const e of g.edges) if (!edges.has(edgeKey(e))) edges.set(edgeKey(e), e);
    for (const u of g.unassessed ?? []) if (!gaps.has(gapKey(u))) gaps.set(gapKey(u), u);
  };
  if (base.graph) add(base.graph);
  for (const s of sections) add(s);
  // Engineering calls that did not answer become Not assessed links on the change.
  for (const s of sections.filter((x) => x.section === 'engineering')) {
    for (const { call } of s.calls) {
      if (call.status !== 'error' && call.status !== 'not-permitted') continue;
      const expected = ENGINEERING_GAP[call.query];
      if (!expected) continue;
      const u: UnassessedLink = {
        from: changeId,
        expected,
        source: 'teamwork-graph',
        reason: `${call.query}: ${call.reason}`,
      };
      if (!gaps.has(gapKey(u))) gaps.set(gapKey(u), u);
    }
  }
  // An edge whose end is missing (a section drew from a page the base never had) gets that page node.
  for (const e of edges.values()) {
    for (const id of [e.from, e.to]) {
      if (!nodes.has(id) && id.startsWith('page:')) {
        nodes.set(id, {
          id,
          kind: 'runbook-page',
          label: `Runbook page ${id.slice('page:'.length)}`,
          origin: base.origin,
          source: 'confluence',
        });
      }
    }
  }
  if (!nodes.has(changeId) && nodes.size > 0) {
    nodes.set(changeId, {
      id: changeId,
      kind: 'change',
      label: base.changeKey,
      origin: base.origin,
      source: 'jira',
      path: `/browse/${base.changeKey}`,
    });
  }
  // Drop edges whose ends are still unknown (never draw a dangling relationship).
  for (const [k, e] of edges) if (!nodes.has(e.from) || !nodes.has(e.to)) edges.delete(k);

  const callsOf = (section: IntelSection) =>
    sections.filter((s) => s.section === section).flatMap((s) => s.calls.map((c) => c.call));
  const stateFor = (section: IntelSection, calls: TwgCall[]): SectionState => {
    const failedWhy = extra.failed?.[section];
    const st: SectionState = failedWhy
      ? { state: 'unavailable', reason: failedWhy }
      : sectionState(calls, extra.notQueried?.[section]);
    const note = extra.notes?.[section];
    const at = latest(calls);
    const out = note ? { ...st, reason: `${st.reason} ${note}` } : st;
    return at ? { ...out, retrievedAt: at } : out;
  };
  const sectionCalls = sections.flatMap((s) => s.calls.map((c) => ({ section: s.section, ...c })));
  const sectionRows = sectionCalls.some((c) => c.call.status === 'ok');
  const twgEdges = [...edges.values()].filter((e) => e.source === 'teamwork-graph').length;
  const connected = base.status === 'connected' || (sectionRows && twgEdges > 0);
  const findings = dedupeFindings([...documentationFindings(base), ...sectionFindings]);
  const all = [...nodes.values()];
  const incomplete =
    base.incomplete ||
    sectionCalls.some((c) => c.call.status === 'error' || c.call.status === 'not-permitted');

  return {
    ...base,
    status: connected ? 'connected' : base.status,
    detail: connected
      ? `${TWG_VIEW_TEXT.connected}${incomplete ? ' Some relationships could not be read; they are shown as Not assessed.' : ''}`
      : base.detail,
    incomplete,
    people: all.filter((n) => n.kind === 'person').length,
    documents: all.filter((n) => n.kind === 'document').length,
    teams: all.filter((n) => n.kind === 'team').length,
    graph:
      connected && all.length > 0
        ? {
            changeKey: base.changeKey,
            builtAt: base.retrievedAt ?? base.graph?.builtAt ?? '',
            nodes: all,
            edges: [...edges.values()],
            unassessed: [...gaps.values()],
            sources: [
              { source: 'teamwork-graph', status: 'used', detail: TWG_VIEW_TEXT.connected },
            ],
          }
        : base.graph,
    findings,
    sectionStates: {
      documentation: stateFor('documentation', extra.baseCalls?.documentation ?? []),
      engineering: stateFor('engineering', callsOf('engineering')),
      people: stateFor('people', callsOf('people')),
    },
    sectionStatus: sectionCalls.map((c) => ({
      section: c.section,
      query: c.call.query,
      status: c.call.status,
    })),
  };
}

function dedupeFindings(list: IntelFinding[]): IntelFinding[] {
  const seen = new Set<string>();
  return list.filter((f) => {
    const k = `${f.kind}|${f.text}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Latest retrievedAt across calls (ISO strings compare in time order). */
function latest(calls: TwgCall[]): string | undefined {
  let at: string | undefined;
  for (const c of calls) if (c.retrievedAt && (!at || c.retrievedAt > at)) at = c.retrievedAt;
  return at;
}

/* ------------------------------------------------------------------------ */
/* View-model helpers for the Teamwork Graph panel. Pure and deterministic:  */
/* every result is a subset of its input; nothing here fetches.             */
/* ------------------------------------------------------------------------ */

/** Relationship kinds the filter chips offer. Teams are split from people. */
export type IntelRelKind = 'documentation' | 'people' | 'teams' | 'engineering';
/** Provenance classes the filter chips offer. */
export type IntelProvenance = 'observed' | 'inferred' | 'not-assessed';

export const INTEL_REL_KINDS: readonly IntelRelKind[] = [
  'documentation',
  'people',
  'teams',
  'engineering',
];
export const INTEL_PROVENANCE: readonly IntelProvenance[] = [
  'observed',
  'inferred',
  'not-assessed',
];

export interface IntelFilters {
  kinds: ReadonlySet<IntelRelKind>;
  provenance: ReadonlySet<IntelProvenance>;
}

export const ALL_INTEL_FILTERS: IntelFilters = {
  kinds: new Set(INTEL_REL_KINDS),
  provenance: new Set(INTEL_PROVENANCE),
};

const REL_KIND: Partial<Record<GraphEdge['kind'], IntelRelKind>> = {
  'page-links-page': 'documentation',
  'page-has-contributor': 'people',
  'page-has-owner': 'people',
  'page-has-creator': 'people',
  'person-assigned-work': 'people',
  'person-in-team': 'teams',
  'team-owns-service': 'teams',
  'change-links-pull-request': 'engineering',
  'change-links-deployment': 'engineering',
  'change-links-design': 'engineering',
  'change-impacts-service': 'engineering',
};
const GAP_KIND: Record<UnassessedLink['expected'], IntelRelKind> = {
  'linked-page': 'documentation',
  contributor: 'people',
  owner: 'people',
  creator: 'people',
  'work-item': 'people',
  team: 'teams',
  service: 'engineering',
  'pull-request': 'engineering',
  deployment: 'engineering',
  design: 'engineering',
};
/** The change → runbook bridge is ScenarioForge's own anchor; it stays under every filter. */
const ANCHOR = 'finding-reaches-page';

export function relKindOfEdge(kind: GraphEdge['kind']): IntelRelKind | undefined {
  return REL_KIND[kind];
}
export function relKindOfGap(expected: UnassessedLink['expected']): IntelRelKind {
  return GAP_KIND[expected];
}
export function provenanceOf(edge: GraphEdge): Exclude<IntelProvenance, 'not-assessed'> {
  return (edge.provenance ?? edgeProvenance(edge)).confidence;
}

/** Relationship counts per chip, over the whole graph (so a chip says what it would show). */
export function intelFilterCounts(
  graph: GraphCore,
): Record<IntelRelKind, number> & Record<IntelProvenance, number> {
  const out = {
    documentation: 0,
    people: 0,
    teams: 0,
    engineering: 0,
    observed: 0,
    inferred: 0,
    'not-assessed': graph.unassessed.length,
  };
  for (const e of graph.edges) {
    const k = REL_KIND[e.kind];
    if (!k) continue;
    out[k] += 1;
    out[provenanceOf(e)] += 1;
  }
  for (const u of graph.unassessed) out[GAP_KIND[u.expected]] += 1;
  return out;
}

/**
 * Apply the chips. Keeps the change, the runbook pages and the anchor edge.
 * A kept team edge also keeps the page → person edge that reaches its person,
 * so a membership is never drawn without the path that led to it.
 */
export function applyIntelFilters(graph: GraphCore, f: IntelFilters): GraphCore {
  const present = new Set(graph.nodes.map((n) => n.id));
  const wanted = (e: GraphEdge) => {
    const k = REL_KIND[e.kind];
    return k !== undefined && f.kinds.has(k) && f.provenance.has(provenanceOf(e));
  };
  const kept = new Set<string>();
  for (const e of graph.edges) if (e.kind === ANCHOR || wanted(e)) kept.add(e.id);
  const teamPeople = new Set(
    graph.edges.filter((e) => kept.has(e.id) && REL_KIND[e.kind] === 'teams').map((e) => e.from),
  );
  for (const e of graph.edges) {
    if (REL_KIND[e.kind] === 'people' && e.kind !== 'person-assigned-work' && teamPeople.has(e.to))
      kept.add(e.id);
  }
  const edges = graph.edges.filter(
    (e) => kept.has(e.id) && present.has(e.from) && present.has(e.to),
  );
  const keep = new Set<string>();
  for (const n of graph.nodes) if (n.kind === 'change' || n.kind === 'runbook-page') keep.add(n.id);
  for (const e of edges) {
    keep.add(e.from);
    keep.add(e.to);
  }
  return {
    ...graph,
    nodes: graph.nodes.filter((n) => keep.has(n.id)),
    edges,
    unassessed: f.provenance.has('not-assessed')
      ? graph.unassessed.filter((u) => keep.has(u.from) && f.kinds.has(GAP_KIND[u.expected]))
      : [],
  };
}

/** Teams shown per person before "Show all"; the live-verified 5 fit without collapsing. */
export const TEAMS_SHOWN_FIRST = 5;

export interface PersonTeams {
  personId: string;
  label: string;
  /** Teams Teamwork Graph returned for this person (one bounded page). */
  returned: number;
  shown: number;
}

/**
 * Collapse each person's memberships to the first `first` teams (in returned
 * order) unless that person is expanded. Never fetches; only hides rows the
 * view already holds. A team still reached another way stays.
 */
export function boundTeams(
  graph: GraphCore,
  expanded: ReadonlySet<string>,
  first: number = TEAMS_SHOWN_FIRST,
): { graph: GraphCore; people: PersonTeams[] } {
  const byPerson = new Map<string, GraphEdge[]>();
  for (const e of graph.edges) {
    if (e.kind !== 'person-in-team') continue;
    byPerson.set(e.from, [...(byPerson.get(e.from) ?? []), e]);
  }
  const hidden = new Set<string>();
  const people: PersonTeams[] = [];
  for (const [personId, list] of byPerson) {
    const open = expanded.has(personId);
    if (!open) for (const e of list.slice(first)) hidden.add(e.id);
    people.push({
      personId,
      label: graph.nodes.find((n) => n.id === personId)?.label ?? 'Person',
      returned: list.length,
      shown: open ? list.length : Math.min(first, list.length),
    });
  }
  if (hidden.size === 0) return { graph, people };
  const edges = graph.edges.filter((e) => !hidden.has(e.id));
  const used = new Set(edges.flatMap((e) => [e.from, e.to]));
  const dropped = new Set(
    graph.edges.filter((e) => hidden.has(e.id) && !used.has(e.to)).map((e) => e.to),
  );
  return {
    graph: {
      ...graph,
      nodes: graph.nodes.filter((n) => !dropped.has(n.id)),
      edges,
      unassessed: graph.unassessed.filter((u) => !dropped.has(u.from)),
    },
    people,
  };
}

export const MEMBERSHIP_NOT_OWNERSHIP = 'Membership is not ownership of any service or recovery.';
export const DOCUMENT_ROLE_NOT_OWNERSHIP = 'A document role, not a verified recovery owner.';

export interface EvidenceDetail {
  /** The curated query that returned the relationship, or ScenarioForge's own check. */
  query: string;
  /** Label of the node the query started from (never an ARI or account id). */
  inputLabel: string;
  retrievedAt?: string;
  provenance: Exclude<IntelProvenance, 'not-assessed'>;
  synthetic: boolean;
  /** Present when the relationship could be misread as ownership. */
  notOwnership?: string;
  /** The returned object's own https link, when Teamwork Graph gave one (never credentials). */
  url?: string;
}

const QUERY_NAME = /^[A-Za-z][A-Za-z0-9]{0,79}$/;

/** What the details panel lists for one relationship. */
export function evidenceDetail(edge: GraphEdge, graph: GraphCore): EvidenceDetail {
  const fromTitle = edge.evidence
    .map((e) => /^Teamwork Graph ([A-Za-z0-9]+)/.exec(e.title)?.[1])
    .find((q): q is string => Boolean(q));
  const fromId = /^twg:([A-Za-z0-9]+):/.exec(edge.id)?.[1];
  const q = fromTitle ?? fromId;
  const query =
    edge.kind === ANCHOR
      ? 'ScenarioForge readiness check'
      : q && QUERY_NAME.test(q)
        ? q
        : 'Not recorded';
  const at = edge.evidence
    .map((e) => e.retrievedAt)
    .filter((x): x is string => Boolean(x))
    .sort()
    .pop();
  const notOwnership =
    edge.kind === 'person-in-team'
      ? MEMBERSHIP_NOT_OWNERSHIP
      : edge.kind === 'page-has-contributor' ||
          edge.kind === 'page-has-owner' ||
          edge.kind === 'page-has-creator'
        ? DOCUMENT_ROLE_NOT_OWNERSHIP
        : undefined;
  const url = edge.evidence.map((e) => e.url).find((u): u is string => isPlainHttps(u));
  return {
    query,
    inputLabel: graph.nodes.find((n) => n.id === edge.from)?.label ?? 'Unnamed',
    ...(at ? { retrievedAt: at } : {}),
    provenance: provenanceOf(edge),
    synthetic: edge.evidence.some((e) => e.origin === 'demo'),
    ...(notOwnership ? { notOwnership } : {}),
    ...(url ? { url } : {}),
  };
}

function isPlainHttps(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password;
  } catch {
    return false;
  }
}

/** Minutes after which a read is called stale (a prompt to refresh, not an error). */
export const STALE_AFTER_MINUTES = 30;

/** Plain age of a read: "just now", "12 min ago", "3 h ago"; unknown when the time is missing or bad. */
export function freshness(
  retrievedAt: string | undefined,
  now: number,
): { label: string; stale: boolean } {
  const t = retrievedAt ? Date.parse(retrievedAt) : NaN;
  if (!Number.isFinite(t)) return { label: 'time not recorded', stale: false };
  const min = Math.max(0, Math.floor((now - t) / 60000));
  const label =
    min < 1
      ? 'just now'
      : min < 60
        ? `${min} min ago`
        : min < 48 * 60
          ? `${Math.floor(min / 60)} h ago`
          : `${Math.floor(min / 1440)} days ago`;
  return { label, stale: min >= STALE_AFTER_MINUTES };
}
