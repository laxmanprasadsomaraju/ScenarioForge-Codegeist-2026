import { describe, expect, it } from 'vitest';
import { CATALOG, PROVISIONAL, scopesFor } from '../shared/graph/twgCatalog';

/**
 * Fields documented on each object-type page
 * (developer.atlassian.com/platform/teamwork-graph/api-reference/object-types/<Type>/, read 2026-11-18).
 * Only scalar fields we select are listed:
 * - AtlassianUser: id, accountId, name, email (we never select accountId/email)
 * - ConfluencePage: id, title, webUrl (also pageId, createdAt, ...)
 * - JiraWorkItem: id, key, summary, webUrl
 * - AtlassianTeam: id, displayName
 * - ExternalPullRequest: id, title, url
 * - ExternalDeployment: id, displayName, url
 * - ExternalDesign: id, displayName, url
 */
const FIELD_ALLOWLIST: Record<string, readonly string[]> = {
  AtlassianUser: ['id', 'name'],
  ConfluencePage: ['id', 'title', 'webUrl'],
  JiraWorkItem: ['id', 'key', 'summary', 'webUrl'],
  AtlassianTeam: ['id', 'displayName'],
  ExternalPullRequest: ['id', 'title', 'url'],
  ExternalDeployment: ['id', 'displayName', 'url'],
  ExternalDesign: ['id', 'displayName', 'url'],
};

const FRAGMENT = /\.\.\. on (\w+) \{ ([^}]*) \}/g;

function parse(fragment: string): Array<{ type: string; fields: string[] }> {
  return [...fragment.matchAll(FRAGMENT)].map((m) => ({
    type: m[1]!,
    fields: m[2]!.trim().split(/\s+/),
  }));
}

const ALL = { ...CATALOG, ...PROVISIONAL };

describe('Teamwork Graph catalog', () => {
  it('has no field in both CATALOG and PROVISIONAL', () => {
    for (const k of Object.keys(CATALOG)) expect(PROVISIONAL[k]).toBeUndefined();
  });

  for (const [key, spec] of Object.entries(ALL)) {
    describe(key, () => {
      it('key matches field', () => expect(spec.field).toBe(key));

      it('uses exactly one fragment on one type, same type for ids-only', () => {
        const full = parse(spec.fragment);
        const ids = parse(spec.fragmentIdsOnly);
        expect(full).toHaveLength(1);
        expect(ids).toHaveLength(1);
        expect(ids[0]!.type).toBe(full[0]!.type);
        expect(ids[0]!.fields).toEqual(['id']);
        expect(spec.fragment.replace(FRAGMENT, '').trim()).toBe('');
      });

      it('selects only documented fields', () => {
        const { type, fields } = parse(spec.fragment)[0]!;
        const allowed = FIELD_ALLOWLIST[type];
        expect(allowed, `no allowlist for ${type}`).toBeDefined();
        for (const f of fields) expect(allowed).toContain(f);
        expect(fields).toContain('id');
      });

      it('has documented-form scopes', () => {
        expect(spec.scopes.length).toBeGreaterThan(0);
        for (const s of spec.scopes) expect(s).toMatch(/^read:graph:[a-z-]+:[a-z]+$/);
      });

      it('basis never claims recovery ownership or risk', () => {
        expect(spec.basis).not.toMatch(/\bis (the|a) (recovery )?owner\b/i);
        expect(spec.basis).toMatch(/not/);
      });
    });
  }

  it('user-returning specs never use a ConfluencePage fragment and vice versa', () => {
    for (const spec of Object.values(ALL)) {
      if (spec.nodeKind === 'person') expect(spec.fragment).not.toMatch(/ConfluencePage/);
      if (spec.nodeKind === 'document') expect(spec.fragment).not.toMatch(/AtlassianUser/);
    }
  });

  it('returnsAri accepts documented examples and rejects wrong types', () => {
    const user = 'ari:cloud:identity::user/5fb4febcfacfd60076a1c699';
    const page = 'ari:cloud:confluence:cloud123:page/12345623';
    const issue = 'ari:cloud:jira:cloud123:issue/12345643';
    const team = 'ari:cloud:identity::team/19441f6d-f53e-4e35-a89f-265a30db4e68';
    expect(CATALOG.confluencePageContributors!.returnsAri.test(user)).toBe(true);
    expect(CATALOG.confluencePageContributors!.returnsAri.test(page)).toBe(false);
    expect(CATALOG.confluencePageLinkedConfluencePages!.returnsAri.test(page)).toBe(true);
    expect(CATALOG.confluencePageLinkedConfluencePages!.returnsAri.test(user)).toBe(false);
    expect(CATALOG.atlassianUserAssignedJiraWorkItems!.returnsAri.test(issue)).toBe(true);
    expect(CATALOG.atlassianUserInTeams!.returnsAri.test(team)).toBe(true);
    expect(CATALOG.atlassianUserInTeams!.returnsAri.test(user)).toBe(false);
  });

  it('scopesFor dedupes and sorts', () => {
    expect(
      scopesFor([
        'confluencePageContributors',
        'confluencePageOwners',
        'atlassianUserInTeams',
        'unknown',
      ]),
    ).toEqual([
      'read:graph:page:confluence',
      'read:graph:team:atlassian',
      'read:graph:user:atlassian',
    ]);
    expect(scopesFor([])).toEqual([]);
  });
});
