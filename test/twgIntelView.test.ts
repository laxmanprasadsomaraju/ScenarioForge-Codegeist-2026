import { describe, expect, it } from 'vitest';
import type { PageEnrichment, TwgCall } from '../shared/graph/twg';
import type { IntelSectionResult } from '../shared/graph/twgIntel';
import { composeIntelView } from '../shared/graph/twgIntelView';
import { teamworkGraphPagesView } from '../shared/graph/twgView';
import { peopleGraph, peopleFindings } from '../shared/graph/twgPeople';

/** Integration owner's merge of the page view with the people and engineering sections. */
const AT = '2026-11-18T10:00:00.000Z';
const PAGE = 'ari:cloud:confluence:c1:page/98305';
const AL = 'ari:cloud:identity::user/712020:al';
const TEAM = 'ari:cloud:identity::team/t-identity';
const ok = (
  query: string,
  input: string,
  rows: Array<{ ari: string; name?: string }>,
): TwgCall => ({
  status: 'ok',
  query,
  retrievedAt: AT,
  input,
  origin: 'live',
  truncated: false,
  rows,
});
const empty = (query: string, input: string): TwgCall => ({
  status: 'empty',
  query,
  retrievedAt: AT,
  input,
  origin: 'live',
});

const pages = (contributors: TwgCall): PageEnrichment => ({
  kind: 'read',
  origin: 'live',
  pages: [
    {
      pageId: '98305',
      pageAri: PAGE,
      calls: {
        confluencePageContributors: contributors,
        confluencePageOwners: ok('confluencePageOwners', PAGE, [{ ari: AL, name: 'Al' }]),
        confluencePageLinkedConfluencePages: empty('confluencePageLinkedConfluencePages', PAGE),
      },
    },
  ],
});

function compose(contributors = ok('confluencePageContributors', PAGE, [{ ari: AL, name: 'Al' }])) {
  const opaque = new Map<string, string>();
  const base = teamworkGraphPagesView('MC-62', pages(contributors), null, opaque);
  const people = peopleGraph(
    {
      origin: 'live',
      pages: [
        {
          pageId: '98305',
          pageAri: PAGE,
          calls: {
            confluencePageCreator: ok('confluencePageCreator', PAGE, [{ ari: AL, name: 'Al' }]),
            confluencePageOwners: ok('confluencePageOwners', PAGE, [{ ari: AL, name: 'Al' }]),
            confluencePageContributors: contributors,
          },
        },
      ],
      people: [
        {
          ari: AL,
          teams: ok('atlassianUserInTeams', AL, [{ ari: TEAM, name: 'Identity Platform' }]),
        },
      ],
      notFollowed: 0,
    },
    opaque,
  );
  const engineering: IntelSectionResult = {
    section: 'engineering',
    origin: 'live',
    calls: [
      {
        spec: 'jiraWorkItemLinkedExternalPullRequests',
        input: 'issue',
        call: empty('jiraWorkItemLinkedExternalPullRequests', 'issue'),
      },
    ],
    nodes: [],
    edges: [],
    unassessed: [],
  };
  return composeIntelView(base, [people, engineering], peopleFindings(people));
}

describe('composeIntelView', () => {
  it('one person keeps one opaque id across the page view and the people section', () => {
    const v = compose();
    const persons = v.graph!.nodes.filter((n) => n.kind === 'person');
    expect(persons.map((p) => p.id)).toEqual(['person:1']);
  });

  it('a relationship found by two paths is drawn once (canonical kind|from|to)', () => {
    const v = compose();
    const ownerEdges = v.graph!.edges.filter((e) => e.kind === 'page-has-owner');
    expect(ownerEdges).toHaveLength(1);
    const keys = v.graph!.edges.map((e) => `${e.kind}|${e.from}|${e.to}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('roles stay separate: creator, owner, contributor and team member are distinct edges, none a recovery owner', () => {
    const v = compose();
    const kinds = new Set(v.graph!.edges.map((e) => e.kind));
    for (const k of [
      'page-has-creator',
      'page-has-owner',
      'page-has-contributor',
      'person-in-team',
    ]) {
      expect(kinds.has(k as never)).toBe(true);
    }
    // Every mention of recovery ownership is a denial, never a claim.
    expect(JSON.stringify(v)).not.toMatch(/is (the|a) (verified )?recovery owner/i);
    for (const e of v.graph!.edges.filter((x) => x.kind !== 'person-in-team')) {
      if (/recovery owner/i.test(e.basis))
        expect(e.basis).toMatch(/not a verified recovery owner/i);
    }
    expect(v.findings.some((f) => f.kind === 'ownership-not-established')).toBe(true);
  });

  it('never draws a dangling edge and never adds a node no section returned', () => {
    const v = compose();
    const ids = new Set(v.graph!.nodes.map((n) => n.id));
    for (const e of v.graph!.edges) {
      expect(ids.has(e.from)).toBe(true);
      expect(ids.has(e.to)).toBe(true);
    }
    expect(v.graph!.nodes.map((n) => n.kind).sort()).toEqual([
      'change',
      'person',
      'runbook-page',
      'team',
    ]);
  });

  it('no person ARI or account id reaches the browser view', () => {
    const raw = JSON.stringify(compose());
    expect(raw).not.toContain('identity::user');
    expect(raw).not.toContain('712020');
  });

  it('status is recomputed over every section: rows in the people section make an empty base connected', () => {
    const v = compose(empty('confluencePageContributors', PAGE));
    expect(v.status).toBe('connected');
    expect(v.teams).toBe(1);
  });

  it('records every section call outcome, including the empty engineering read', () => {
    const v = compose();
    expect(v.sectionStatus).toContainEqual({
      section: 'engineering',
      query: 'jiraWorkItemLinkedExternalPullRequests',
      status: 'empty',
    });
  });

  it('findings carry provenance and the documentation dependency comes from ScenarioForge, not observed', () => {
    const v = compose();
    for (const f of v.findings) expect(f.basedOn.length).toBeGreaterThan(0);
    const doc = v.findings.find((f) => f.kind === 'documentation-dependency')!;
    expect(doc.observed).toBe(false);
    expect(doc.basedOn).toEqual(['scenarioforge readiness check']);
  });

  it('a failed echo passes through unchanged with no graph and no findings', () => {
    const base = teamworkGraphPagesView('MC-62', {
      kind: 'echo-failed',
      status: 'not-permitted',
      reason: 'HTTP 403',
    });
    const v = composeIntelView(base, [], []);
    expect(v).toMatchObject({ status: 'permission-required', graph: null, findings: [] });
  });
});
