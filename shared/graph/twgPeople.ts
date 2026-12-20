import type { DataOrigin, EvidenceReference } from '../domain/types';
import type { TwgCall, TwgRow } from './twg';
import { TWG_EMPTY_NOTE } from './twg';
import type { CuratedQuerySpec, IntelFinding, IntelSectionResult } from './twgIntel';
import type { GraphEdge, GraphNode, UnassessedLink } from './types';

/**
 * People around the runbook pages a change reaches (Teamwork Graph curated
 * queries, https://developer.atlassian.com/platform/teamwork-graph/curated-queries/).
 *
 * Roles stay distinct per edge kind: creator / owner / contributor / team
 * member / assignee. None of them is a recovery owner, and no source that
 * could establish one is connected. Person ARIs hold account ids: they are
 * replaced by opaque per-view ids (`person:N`) before anything leaves here.
 */

const USER_ARI = /^ari:cloud:identity::user\/[A-Za-z0-9:_-]{1,128}$/;
const TEAM_ARI = /^ari:cloud:(?:identity|teams)::team\/[A-Za-z0-9_-]{1,64}$/;
const WORK_ITEM_ARI = /^ari:cloud:jira:[A-Za-z0-9-]{1,64}:issue\/[0-9]{1,20}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,19}-[0-9]{1,9}$/;

/** People whose teams (and, when asked, assigned work) are read; deduped by ARI. */
export const MAX_PEOPLE = 5;
/** Rows read per person-started query (curated queries cap `first` at 25). */
export const PEOPLE_FIRST = 5;

export type PeopleSpecKey = 'creator' | 'teams' | 'assignedWork';

export const PEOPLE_SPECS: Record<PeopleSpecKey, CuratedQuerySpec> = {
  creator: {
    field: 'confluencePageCreator',
    start: 'page',
    arg: 'id',
    fragment: '... on AtlassianUser { id name }',
    fragmentIdsOnly: '... on AtlassianUser { id }',
    returnsAri: USER_ARI,
    nodeKind: 'person',
    edgeKind: 'page-has-creator',
    section: 'people',
    basis: 'Teamwork Graph: created this page. The page creator, not a verified recovery owner.',
    scopes: ['read:graph:page:confluence', 'read:graph:user:atlassian'],
  },
  teams: {
    field: 'atlassianUserInTeams',
    start: 'user',
    arg: 'userId',
    // Same selection as the catalog (CATALOG.atlassianUserInTeams): documented fields only.
    fragment: '... on AtlassianTeam { id displayName }',
    fragmentIdsOnly: '... on AtlassianTeam { id }',
    returnsAri: TEAM_ARI,
    nodeKind: 'team',
    edgeKind: 'person-in-team',
    section: 'people',
    basis:
      'Teamwork Graph: member of this team. Membership is not ownership of any service or recovery.',
    scopes: ['read:graph:user:atlassian', 'read:graph:team:atlassian'],
  },
  assignedWork: {
    field: 'atlassianUserAssignedJiraWorkItems',
    start: 'user',
    arg: 'userId',
    fragment: '... on JiraWorkItem { id key summary webUrl }',
    fragmentIdsOnly: '... on JiraWorkItem { id }',
    returnsAri: WORK_ITEM_ARI,
    nodeKind: 'work-item',
    edgeKind: 'person-assigned-work',
    section: 'people',
    basis: 'Teamwork Graph: assigned to this person. Context only; says nothing about recovery.',
    scopes: ['read:graph:user:atlassian', 'read:graph:issue:jira'],
  },
};

/** Page-started people fields; owners/contributors reuse the live-verified curated runner. */
export const PAGE_PEOPLE_FIELDS = [
  'confluencePageCreator',
  'confluencePageOwners',
  'confluencePageContributors',
] as const;
export type PagePeopleField = (typeof PAGE_PEOPLE_FIELDS)[number];

const PAGE_ROLE: Record<
  PagePeopleField,
  { edge: GraphEdge['kind']; basis: string; expected: UnassessedLink['expected']; what: string }
> = {
  confluencePageCreator: {
    edge: 'page-has-creator',
    basis: PEOPLE_SPECS.creator.basis,
    expected: 'creator',
    what: 'page creator',
  },
  confluencePageOwners: {
    edge: 'page-has-owner',
    basis:
      'Teamwork Graph: Confluence page owner. Owns the document, not a verified recovery owner.',
    expected: 'owner',
    what: 'page owners',
  },
  confluencePageContributors: {
    edge: 'page-has-contributor',
    basis:
      'Teamwork Graph: contributed to this page. A document contributor, not a verified recovery owner.',
    expected: 'contributor',
    what: 'contributors',
  },
};

/** Raw server-side read. Holds person ARIs: never send it to the client. */
export interface PeopleRaw {
  origin: DataOrigin;
  pages: Array<{ pageId: string; pageAri: string; calls: Record<PagePeopleField, TwgCall> }>;
  people: Array<{ ari: string; teams: TwgCall; work?: TwgCall }>;
  /** Distinct people found beyond MAX_PEOPLE (not followed). */
  notFollowed: number;
}

/** The documented query text for a spec (one inline fragment, on the one returned type). */
export function peopleQueryText(spec: CuratedQuerySpec, first: number, withNames = true): string {
  const varName = spec.arg;
  return `query scenarioforge_${spec.field}($${varName}: ID!) {
  ${spec.field}(${varName}: $${varName}, first: ${first}) {
    edges { node { __typename ${withNames ? spec.fragment : spec.fragmentIdsOnly} } }
    pageInfo { hasNextPage endCursor }
  }
}`;
}

/** Display label for a returned row; neutral fallback when no name came back. */
function workLabel(row: TwgRow): string {
  return row.name ?? 'Jira work item (summary not returned)';
}

function isOk(call: TwgCall): call is Extract<TwgCall, { status: 'ok' }> {
  return call.status === 'ok';
}

function failureText(call: TwgCall, what: string): string {
  if (call.status === 'empty') return `Teamwork Graph returned no ${what}. ${TWG_EMPTY_NOTE}`;
  const reason = (call as { reason?: string }).reason ?? 'unknown';
  return `${what[0]!.toUpperCase()}${what.slice(1)} not read: ${reason}`;
}

/**
 * Pure mapping of a raw read to graph nodes and edges, with person ARIs
 * replaced by opaque ids from `opaque` (shared with the page view so the same
 * person gets the same id). Calls are returned redacted: person inputs and
 * person rows carry the opaque id, never the ARI.
 */
export function peopleGraph(raw: PeopleRaw, opaque: Map<string, string>): IntelSectionResult {
  const origin = raw.origin;
  const personId = (ari: string) => {
    if (!opaque.has(ari)) opaque.set(ari, `person:${opaque.size + 1}`);
    return opaque.get(ari)!;
  };
  const redact = (call: TwgCall, personInput: boolean): TwgCall => {
    const input = personInput && call.input ? personId(call.input) : call.input;
    if (!isOk(call)) return { ...call, input };
    const rows = call.rows.map((r) => (USER_ARI.test(r.ari) ? { ...r, ari: personId(r.ari) } : r));
    return { ...call, input, rows };
  };
  const ev = (
    call: Extract<TwgCall, { status: 'ok' }>,
    from: string,
    to: string,
    excerpt?: string,
  ): EvidenceReference => ({
    id: `twg:${call.query}:${from}>${to}`,
    origin,
    kind: 'teamwork-graph',
    title: `Teamwork Graph ${call.query}`,
    ...(excerpt ? { excerpt } : {}),
    retrievedAt: call.retrievedAt,
  });

  const nodes = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const unassessed: UnassessedLink[] = [];
  const calls: IntelSectionResult['calls'] = [];

  const addPerson = (ari: string, name: string | undefined) => {
    const id = personId(ari);
    const existing = nodes.get(id);
    if (!existing) {
      nodes.set(id, {
        id,
        kind: 'person',
        label: name ?? 'Person (name not returned)',
        origin,
        source: 'teamwork-graph',
      });
    } else if (name && existing.label === 'Person (name not returned)') {
      existing.label = name;
    }
    return id;
  };

  for (const page of raw.pages) {
    const pageNode = `page:${page.pageId}`;
    for (const field of PAGE_PEOPLE_FIELDS) {
      const call = page.calls[field];
      const role = PAGE_ROLE[field];
      calls.push({ spec: field, input: 'page', call: redact(call, false) });
      if (!isOk(call)) {
        unassessed.push({
          from: pageNode,
          expected: role.expected,
          source: 'teamwork-graph',
          reason: failureText(call, role.what),
        });
        continue;
      }
      for (const row of call.rows) {
        if (!USER_ARI.test(row.ari)) continue;
        const id = addPerson(row.ari, row.name);
        edges.push({
          id: `twg:${field}:${page.pageId}>${id}`,
          kind: role.edge,
          from: pageNode,
          to: id,
          confidence: 'confirmed',
          basis: role.basis,
          source: 'teamwork-graph',
          evidence: [ev(call, pageNode, id)],
        });
      }
    }
  }

  for (const person of raw.people) {
    const id = personId(person.ari);
    calls.push({
      spec: PEOPLE_SPECS.teams.field,
      input: 'person',
      call: redact(person.teams, true),
    });
    if (isOk(person.teams)) {
      for (const row of person.teams.rows) {
        if (!TEAM_ARI.test(row.ari)) continue;
        const teamId = `team:${row.ari}`;
        if (!nodes.has(teamId)) {
          nodes.set(teamId, {
            id: teamId,
            kind: 'team',
            label: row.name ?? 'Team (name not returned)',
            origin,
            source: 'teamwork-graph',
          });
        }
        edges.push({
          id: `twg:${PEOPLE_SPECS.teams.field}:${id}>${teamId}`,
          kind: 'person-in-team',
          from: id,
          to: teamId,
          confidence: 'confirmed',
          basis: PEOPLE_SPECS.teams.basis,
          source: 'teamwork-graph',
          evidence: [ev(person.teams, id, teamId, row.ari)],
        });
      }
    } else {
      unassessed.push({
        from: id,
        expected: 'team',
        source: 'teamwork-graph',
        reason: failureText(person.teams, 'teams'),
      });
    }
    if (person.work) {
      calls.push({
        spec: PEOPLE_SPECS.assignedWork.field,
        input: 'person',
        call: redact(person.work, true),
      });
      if (isOk(person.work)) {
        for (const row of person.work.rows.slice(0, PEOPLE_FIRST)) {
          if (!WORK_ITEM_ARI.test(row.ari)) continue;
          const workId = `work-item:${row.ari}`;
          if (!nodes.has(workId)) {
            const key = row.name?.split(':')[0];
            nodes.set(workId, {
              id: workId,
              kind: 'work-item',
              label: workLabel(row),
              origin,
              source: 'teamwork-graph',
              ...(key && ISSUE_KEY.test(key) ? { path: `/browse/${key}` } : {}),
            });
          }
          edges.push({
            id: `twg:${PEOPLE_SPECS.assignedWork.field}:${id}>${workId}`,
            kind: 'person-assigned-work',
            from: id,
            to: workId,
            confidence: 'confirmed',
            basis: PEOPLE_SPECS.assignedWork.basis,
            source: 'teamwork-graph',
            evidence: [ev(person.work, id, workId, row.ari)],
          });
        }
      }
    }
  }

  return { section: 'people', origin, calls, nodes: [...nodes.values()], edges, unassessed };
}

/**
 * Evidence-backed sentences for the people section. Ownership is never
 * established: no authoritative recovery-owner source is connected.
 */
export function peopleFindings(result: IntelSectionResult): IntelFinding[] {
  const observed = result.origin === 'live';
  const out: IntelFinding[] = [];
  const people = result.nodes.filter((n) => n.kind === 'person').length;
  const pageEdges = result.edges.filter((e) =>
    ['page-has-creator', 'page-has-owner', 'page-has-contributor'].includes(e.kind),
  );
  if (people > 0) {
    const basedOn = [
      ...new Set(pageEdges.map((e) => e.evidence[0]!.title.replace('Teamwork Graph ', ''))),
    ];
    out.push({
      kind: 'contributors-available',
      text: `${people} ${people === 1 ? 'person is' : 'people are'} linked to the runbook documentation (as creator, page owner or contributor). These are document roles, not recovery owners.`,
      basedOn: basedOn.length ? basedOn.sort() : ['scenarioforge'],
      observed,
    });
  }
  out.push({
    kind: 'ownership-not-established',
    text: 'Recovery ownership is not established: no authoritative recovery-owner source is connected. Page roles and team membership from Teamwork Graph do not say who recovers this service.',
    basedOn: ['scenarioforge'],
    observed: false,
  });
  const failed = result.calls.filter(
    (c) => c.call.status === 'error' || c.call.status === 'not-permitted',
  );
  if (failed.length > 0) {
    out.push({
      kind: 'not-assessed',
      text: `${failed.length} people ${failed.length === 1 ? 'query was' : 'queries were'} not read (failed, not permitted or not queried). Not assessed, not a pass.`,
      basedOn: [...new Set(failed.map((c) => c.spec))].sort(),
      observed,
    });
  }
  return out;
}
