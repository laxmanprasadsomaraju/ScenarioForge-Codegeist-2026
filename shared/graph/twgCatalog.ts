import type { CuratedQuerySpec } from './twgIntel';

/**
 * Teamwork Graph curated-query catalog, built from the official docs
 * (read 2026-11-18). Source of truth for fields, arguments, types and scopes:
 * docs/twg/QUERY_CATALOG.md.
 *
 * Rules:
 * - One inline fragment per returned type; never a fragment on a type the
 *   field cannot return (that is a GraphQL ValidationError).
 * - Fragments use only fields documented on the type's object-type page.
 * - `CATALOG` holds only queries whose field, argument, returned type and
 *   returned ARI shape are all documented. `PROVISIONAL` holds queries that
 *   exist in the docs but whose returned type or ARI shape is not documented;
 *   they must be confirmed by schema introspection before use.
 */

/** `ari:cloud:confluence:{siteId}:page/{pageId}` (Understanding ARIs page). */
export const CONFLUENCE_PAGE_ARI = /^ari:cloud:confluence:[A-Za-z0-9-]{1,64}:page\/[0-9]{1,20}$/;
/** `ari:cloud:identity::user/{accountId}` (Understanding ARIs page). */
export const ATLASSIAN_USER_ARI = /^ari:cloud:identity::user\/[A-Za-z0-9:_-]{1,128}$/;
/** `ari:cloud:identity::team/{uuid}` (Understanding ARIs page). */
export const ATLASSIAN_TEAM_ARI = /^ari:cloud:identity::team\/[0-9a-fA-F-]{36}$/;
/** `ari:cloud:jira:{siteId}:issue/{issueId}` (Understanding ARIs page). */
export const JIRA_WORK_ITEM_ARI = /^ari:cloud:jira:[A-Za-z0-9-]{1,64}:issue\/[0-9]{1,20}$/;
/**
 * General documented ARI structure `ari:cloud:{app}:{siteId}:{objectType}/{objectId}`.
 * Used only for PROVISIONAL specs, whose exact ARI shape the docs do not give.
 */
export const GENERIC_ARI =
  /^ari:cloud:[a-z0-9-]{1,32}:[A-Za-z0-9-]{0,64}:[a-z0-9-]{1,48}\/[A-Za-z0-9._:/-]{1,256}$/;

const USER = 'read:graph:user:atlassian';
const PAGE = 'read:graph:page:confluence';
const ISSUE = 'read:graph:issue:jira';
const TEAM = 'read:graph:team:atlassian';

export const CATALOG: Record<string, CuratedQuerySpec> = {
  confluencePageContributors: {
    field: 'confluencePageContributors',
    start: 'page',
    arg: 'id',
    fragment: '... on AtlassianUser { id name }',
    fragmentIdsOnly: '... on AtlassianUser { id }',
    returnsAri: ATLASSIAN_USER_ARI,
    nodeKind: 'person',
    edgeKind: 'page-has-contributor',
    section: 'people',
    basis:
      'Teamwork Graph lists this person as having contributed to the page. Contributors are not verified recovery owners.',
    scopes: [PAGE, USER],
  },
  confluencePageCreator: {
    field: 'confluencePageCreator',
    start: 'page',
    arg: 'id',
    fragment: '... on AtlassianUser { id name }',
    fragmentIdsOnly: '... on AtlassianUser { id }',
    returnsAri: ATLASSIAN_USER_ARI,
    nodeKind: 'person',
    edgeKind: 'page-has-creator',
    section: 'people',
    basis:
      'Teamwork Graph lists this person as the creator of the page. Creating a page does not make someone a recovery owner.',
    scopes: [PAGE, USER],
  },
  confluencePageOwners: {
    field: 'confluencePageOwners',
    start: 'page',
    arg: 'id',
    fragment: '... on AtlassianUser { id name }',
    fragmentIdsOnly: '... on AtlassianUser { id }',
    returnsAri: ATLASSIAN_USER_ARI,
    nodeKind: 'person',
    edgeKind: 'page-has-owner',
    section: 'people',
    basis:
      'Teamwork Graph lists this person as an owner of the Confluence page (document ownership). That is not a verified recovery owner.',
    scopes: [PAGE, USER],
  },
  confluencePageLinkedConfluencePages: {
    field: 'confluencePageLinkedConfluencePages',
    start: 'page',
    arg: 'id',
    fragment: '... on ConfluencePage { id title webUrl }',
    fragmentIdsOnly: '... on ConfluencePage { id }',
    returnsAri: CONFLUENCE_PAGE_ARI,
    nodeKind: 'document',
    edgeKind: 'page-links-page',
    section: 'documentation',
    basis:
      'Teamwork Graph lists this page as linked from the runbook page. A link is not a confirmed recovery dependency.',
    scopes: [PAGE],
  },
  atlassianUserAssignedJiraWorkItems: {
    field: 'atlassianUserAssignedJiraWorkItems',
    start: 'user',
    arg: 'userId',
    fragment: '... on JiraWorkItem { id key summary webUrl }',
    fragmentIdsOnly: '... on JiraWorkItem { id }',
    returnsAri: JIRA_WORK_ITEM_ARI,
    nodeKind: 'work-item',
    edgeKind: 'person-assigned-work',
    section: 'people',
    basis:
      'Teamwork Graph lists this Jira work item as assigned to the person. Assignment says nothing about recovery responsibility or risk.',
    scopes: [USER, ISSUE],
  },
  atlassianUserInTeams: {
    field: 'atlassianUserInTeams',
    start: 'user',
    arg: 'userId',
    fragment: '... on AtlassianTeam { id displayName }',
    fragmentIdsOnly: '... on AtlassianTeam { id }',
    returnsAri: ATLASSIAN_TEAM_ARI,
    nodeKind: 'team',
    edgeKind: 'person-in-team',
    section: 'people',
    basis:
      'Teamwork Graph lists the person as a member of this team. Team membership does not mean the team owns or recovers anything.',
    scopes: [USER, TEAM],
  },
};

/**
 * Documented curated queries whose returned GraphQL type is not named on the
 * curated-queries page (inferred from the scopes page) and whose returned ARI
 * shape is not documented. NOT live-usable until confirmed by introspection.
 */
export const PROVISIONAL: Record<string, CuratedQuerySpec> = {
  jiraWorkItemLinkedExternalPullRequests: {
    field: 'jiraWorkItemLinkedExternalPullRequests',
    start: 'issue',
    arg: 'id',
    fragment: '... on ExternalPullRequest { id title url }',
    fragmentIdsOnly: '... on ExternalPullRequest { id }',
    returnsAri: GENERIC_ARI,
    nodeKind: 'pull-request',
    edgeKind: 'change-links-pull-request',
    section: 'engineering',
    basis:
      'Teamwork Graph lists this pull request as linked to the Jira work item. A linked pull request is not a risk by itself.',
    scopes: [ISSUE, 'read:graph:pull-request:external'],
  },
  jiraWorkItemLinkedExternalDeployments: {
    field: 'jiraWorkItemLinkedExternalDeployments',
    start: 'issue',
    arg: 'id',
    fragment: '... on ExternalDeployment { id displayName url }',
    fragmentIdsOnly: '... on ExternalDeployment { id }',
    returnsAri: GENERIC_ARI,
    nodeKind: 'deployment',
    edgeKind: 'change-links-deployment',
    section: 'engineering',
    basis:
      'Teamwork Graph lists this deployment as linked to the Jira work item. A linked deployment is not a risk or an outage by itself.',
    scopes: [ISSUE, 'read:graph:deployment:external'],
  },
  jiraWorkItemLinkedExternalDesigns: {
    field: 'jiraWorkItemLinkedExternalDesigns',
    start: 'issue',
    arg: 'id',
    fragment: '... on ExternalDesign { id displayName url }',
    fragmentIdsOnly: '... on ExternalDesign { id }',
    returnsAri: GENERIC_ARI,
    nodeKind: 'design',
    edgeKind: 'change-links-design',
    section: 'engineering',
    basis:
      'Teamwork Graph lists this design as linked to the Jira work item. A linked design is not a risk by itself.',
    scopes: [ISSUE, 'read:graph:design:external'],
  },
};

/** Deduplicated, sorted union of the scopes the given catalog fields need. */
export function scopesFor(fields: string[]): string[] {
  const out = new Set<string>();
  for (const f of fields) {
    const spec = CATALOG[f] ?? PROVISIONAL[f];
    if (spec) for (const s of spec.scopes) out.add(s);
  }
  return [...out].sort();
}
