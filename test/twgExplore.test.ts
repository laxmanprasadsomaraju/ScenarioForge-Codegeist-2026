import { describe, expect, it } from 'vitest';
import type { PageEnrichment, TwgCall } from '../shared/graph/twg';
import {
  ALL_INTEL_FILTERS,
  MEMBERSHIP_NOT_OWNERSHIP,
  TEAMS_SHOWN_FIRST,
  applyIntelFilters,
  boundTeams,
  composeIntelView,
  evidenceDetail,
  freshness,
  intelFilterCounts,
  type IntelFilters,
} from '../shared/graph/twgIntelView';
import { teamworkGraphPagesView } from '../shared/graph/twgView';
import { peopleFindings, peopleGraph } from '../shared/graph/twgPeople';

/** View-model helpers for filtering, bounded exploration, evidence details and freshness. */

const AT = '2026-11-18T10:00:00.000Z';
const PAGE = 'ari:cloud:confluence:c1:page/98305';
const AL = 'ari:cloud:identity::user/712020:al';
const team = (i: number) => ({ ari: `ari:cloud:identity::team/t-${i}`, name: `Team ${i}` });
const ok = (
  query: string,
  input: string,
  rows: Array<{ ari: string; name?: string }>,
  truncated = false,
): TwgCall => ({ status: 'ok', query, retrievedAt: AT, input, origin: 'live', truncated, rows });
const empty = (query: string, input: string): TwgCall => ({
  status: 'empty',
  query,
  retrievedAt: AT,
  input,
  origin: 'live',
});

/** The live-verified shape: runbook → 1 person → N teams (first bounded page, more exist). */
function liveShape(teams = 5) {
  const opaque = new Map<string, string>();
  const person = ok('confluencePageContributors', PAGE, [{ ari: AL, name: 'Al' }]);
  const pages: PageEnrichment = {
    kind: 'read',
    origin: 'live',
    pages: [
      {
        pageId: '98305',
        pageAri: PAGE,
        calls: {
          confluencePageContributors: person,
          confluencePageOwners: empty('confluencePageOwners', PAGE),
          confluencePageLinkedConfluencePages: empty('confluencePageLinkedConfluencePages', PAGE),
        },
      },
    ],
  };
  const base = teamworkGraphPagesView('MC-62', pages, null, opaque);
  const people = peopleGraph(
    {
      origin: 'live',
      pages: [
        {
          pageId: '98305',
          pageAri: PAGE,
          calls: {
            confluencePageCreator: empty('confluencePageCreator', PAGE),
            confluencePageOwners: empty('confluencePageOwners', PAGE),
            confluencePageContributors: person,
          },
        },
      ],
      people: [
        {
          ari: AL,
          teams: ok(
            'atlassianUserInTeams',
            AL,
            Array.from({ length: teams }, (_, i) => team(i + 1)),
            true,
          ),
        },
      ],
      notFollowed: 0,
    },
    opaque,
  );
  return composeIntelView(base, [people], peopleFindings(people), {
    baseCalls: { documentation: [empty('confluencePageLinkedConfluencePages', PAGE)] },
  });
}

const only = (
  kinds: IntelFilters['kinds'],
  provenance: IntelFilters['provenance'] = ALL_INTEL_FILTERS.provenance,
): IntelFilters => ({ kinds, provenance });

describe('live-verified shape', () => {
  it('1 person, 5 team memberships, people section partial with a retrievedAt', () => {
    const v = liveShape();
    const g = v.graph!;
    expect(g.nodes.filter((n) => n.kind === 'person')).toHaveLength(1);
    expect(g.edges.filter((e) => e.kind === 'person-in-team')).toHaveLength(5);
    expect(g.edges.some((e) => e.kind === 'team-owns-service')).toBe(false);
    expect(v.sectionStates.people.state).toBe('partial');
    expect(v.sectionStates.people.reason).toMatch(/does not fetch the rest/);
    expect(v.sectionStates.people.retrievedAt).toBe(AT);
    expect(v.sectionStates.documentation.state).toBe('no-results');
    expect(JSON.stringify(v)).not.toContain('712020');
  });
});

describe('applyIntelFilters', () => {
  it('all filters on is the identity on edges, nodes and gaps', () => {
    const g = liveShape().graph!;
    const f = applyIntelFilters(g, ALL_INTEL_FILTERS);
    expect(f.edges.map((e) => e.id)).toEqual(g.edges.map((e) => e.id));
    expect(f.nodes.map((n) => n.id)).toEqual(g.nodes.map((n) => n.id));
    expect(f.unassessed).toEqual(g.unassessed);
  });

  it('teams only keeps the memberships and the path to the person, never adds anything', () => {
    const g = liveShape().graph!;
    const f = applyIntelFilters(g, only(new Set(['teams'])));
    const ids = new Set(g.edges.map((e) => e.id));
    for (const e of f.edges) expect(ids.has(e.id)).toBe(true);
    expect(f.edges.filter((e) => e.kind === 'person-in-team')).toHaveLength(5);
    expect(f.edges.some((e) => e.kind === 'page-has-contributor')).toBe(true);
    expect(f.nodes.some((n) => n.kind === 'change')).toBe(true);
  });

  it('documentation only drops people and teams but keeps the anchor', () => {
    const g = liveShape().graph!;
    const f = applyIntelFilters(g, only(new Set(['documentation'])));
    expect(f.nodes.some((n) => n.kind === 'team' || n.kind === 'person')).toBe(false);
    expect(f.edges.every((e) => e.kind === 'finding-reaches-page')).toBe(true);
    expect(f.unassessed.every((u) => u.expected === 'linked-page')).toBe(true);
  });

  it('Not assessed off hides gaps from the graph; Observed off hides observed edges', () => {
    const g = liveShape().graph!;
    expect(g.unassessed.length).toBeGreaterThan(0);
    const noGaps = applyIntelFilters(
      g,
      only(ALL_INTEL_FILTERS.kinds, new Set(['observed', 'inferred'])),
    );
    expect(noGaps.unassessed).toEqual([]);
    const inferredOnly = applyIntelFilters(g, only(ALL_INTEL_FILTERS.kinds, new Set(['inferred'])));
    expect(inferredOnly.edges.every((e) => e.kind === 'finding-reaches-page')).toBe(true);
  });

  it('counts chips over the whole graph', () => {
    const g = liveShape().graph!;
    const c = intelFilterCounts(g);
    expect(c.teams).toBe(5);
    expect(c.observed).toBe(g.edges.filter((e) => e.kind !== 'finding-reaches-page').length);
    expect(c.inferred).toBe(0);
    expect(c['not-assessed']).toBe(g.unassessed.length);
  });
});

describe('boundTeams', () => {
  it('the live 5 teams fit without collapsing', () => {
    const g = liveShape().graph!;
    const r = boundTeams(g, new Set());
    expect(r.graph).toBe(g);
    expect(r.people).toEqual([{ personId: 'person:1', label: 'Al', returned: 5, shown: 5 }]);
  });

  it('more than the first N collapses, expands without new rows, and never invents nodes', () => {
    const g = liveShape(8).graph!;
    const r = boundTeams(g, new Set());
    expect(r.people[0]).toMatchObject({ returned: 8, shown: TEAMS_SHOWN_FIRST });
    expect(r.graph.edges.filter((e) => e.kind === 'person-in-team')).toHaveLength(
      TEAMS_SHOWN_FIRST,
    );
    expect(r.graph.nodes.filter((n) => n.kind === 'team')).toHaveLength(TEAMS_SHOWN_FIRST);
    const open = boundTeams(g, new Set(['person:1']));
    expect(open.graph).toBe(g);
    expect(open.people[0]!.shown).toBe(8);
  });
});

describe('evidenceDetail', () => {
  it('a membership names its query, input node and time, and is never ownership', () => {
    const g = liveShape().graph!;
    const e = g.edges.find((x) => x.kind === 'person-in-team')!;
    const d = evidenceDetail(e, g);
    expect(d).toMatchObject({
      query: 'atlassianUserInTeams',
      inputLabel: 'Al',
      retrievedAt: AT,
      provenance: 'observed',
      synthetic: false,
      notOwnership: MEMBERSHIP_NOT_OWNERSHIP,
    });
    expect(JSON.stringify(d)).not.toMatch(/ari:|712020/);
  });

  it('the anchor is ScenarioForge’s own inferred check', () => {
    const g = liveShape().graph!;
    const d = evidenceDetail(
      g.edges.find((x) => x.kind === 'finding-reaches-page')!,
      g,
    );
    expect(d.query).toBe('ScenarioForge readiness check');
    expect(d.provenance).toBe('inferred');
  });
});

describe('freshness', () => {
  const t = Date.parse(AT);
  it('labels age and staleness', () => {
    expect(freshness(AT, t + 10_000)).toEqual({ label: 'just now', stale: false });
    expect(freshness(AT, t + 12 * 60_000)).toEqual({ label: '12 min ago', stale: false });
    expect(freshness(AT, t + 45 * 60_000)).toEqual({ label: '45 min ago', stale: true });
    expect(freshness(AT, t + 3 * 3600_000).label).toBe('3 h ago');
    expect(freshness(undefined, t)).toEqual({ label: 'time not recorded', stale: false });
    expect(freshness('garbage', t).label).toBe('time not recorded');
  });
});
