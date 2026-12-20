# Teamwork Graph curated query catalog

Read from the official docs on 2026-11-18. No Atlassian API was called while writing it; live results are in [TWG_EXTENDED_LIVE_TEST.md](TWG_EXTENDED_LIVE_TEST.md) (graph-test 3.3.0, 2026-11-18) and noted below. Code: [shared/graph/twgCatalog.ts](../../shared/graph/twgCatalog.ts), tests: [test/twgCatalog.test.ts](../../test/twgCatalog.test.ts).

Sources:

- Curated queries: https://developer.atlassian.com/platform/teamwork-graph/curated-queries/
- Scopes: https://developer.atlassian.com/platform/teamwork-graph/scopes/
- Object types: https://developer.atlassian.com/platform/teamwork-graph/api-reference/object-types/overview/ (and `/object-types/<Type>/`)
- Relationship types: https://developer.atlassian.com/platform/teamwork-graph/api-reference/relationship-types/overview/
- ARIs: https://developer.atlassian.com/platform/teamwork-graph/understanding-aris/

General rules from the curated-queries page: every field also takes `first: Int` and `after: String`; "Curated queries cap `first` at 25, and 25 is also the default"; "Requesting more than 25 returns an error". The page advises introspection (`/gateway/api/graphql/twg/schema`) to confirm current fields and types. Scopes page: a curated query needs scopes for "the types the field can return," plus the type the query starts from.

## Start-object ARIs (Understanding ARIs page)

| Object                            | ARI pattern                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------ |
| Confluence page                   | `ari:cloud:confluence:{siteId}:page/{pageId}`                                              |
| Jira work item                    | `ari:cloud:jira:{siteId}:issue/{issueId}`                                                  |
| Jira space                        | `ari:cloud:jira:{siteId}:project/{projectId}`                                              |
| Atlassian user                    | `ari:cloud:identity::user/{accountId}`                                                     |
| Atlassian team                    | `ari:cloud:identity::team/{teamId}` (UUID in the example)                                  |
| External PR / deployment / design | **not documented** (general form only: `ari:cloud:{app}:{siteId}:{objectType}/{objectId}`) |

## Queries

Returned type: the curated-queries page describes returns in prose only. Types below come from the scopes page and object-type pages; "inferred" means the curated page does not name it.

| Field                                    | Args (besides `first`, `after`)                                          | Start                 | Returned type                                                     | Documented display fields used | Scopes                                               | Returned ARI | In `CATALOG`                                                                                       |
| ---------------------------------------- | ------------------------------------------------------------------------ | --------------------- | ----------------------------------------------------------------- | ------------------------------ | ---------------------------------------------------- | ------------ | -------------------------------------------------------------------------------------------------- |
| `confluencePageContributors`             | `id: ID!`                                                                | page                  | `AtlassianUser`                                                   | `name`                         | page:confluence, user:atlassian                      | user ARI     | yes (live verified 2026-11-17 on graph-test)                                                       |
| `confluencePageCreator`                  | `id: ID!`                                                                | page                  | `AtlassianUser`                                                   | `name`                         | page:confluence, user:atlassian                      | user ARI     | yes                                                                                                |
| `confluencePageOwners`                   | `id: ID!`                                                                | page                  | `AtlassianUser`                                                   | `name`                         | page:confluence, user:atlassian                      | user ARI     | yes                                                                                                |
| `confluencePageLinkedConfluencePages`    | `id: ID!`                                                                | page                  | `ConfluencePage`                                                  | `title`, `webUrl`              | page:confluence                                      | page ARI     | yes                                                                                                |
| `atlassianUserAssignedJiraWorkItems`     | `userId: ID!`                                                            | user                  | `JiraWorkItem`                                                    | `key`, `summary`, `webUrl`     | user:atlassian, issue:jira                           | issue ARI    | yes                                                                                                |
| `atlassianUserInTeams`                   | `userId: ID!`                                                            | user                  | `AtlassianTeam`                                                   | `displayName`                  | user:atlassian, team:atlassian                       | team ARI     | yes                                                                                                |
| `jiraWorkItemLinkedExternalPullRequests` | `id: ID!`                                                                | issue                 | `ExternalPullRequest` (inferred)                                  | `title`, `url`                 | issue:jira, pull-request:external                    | UNVERIFIED   | no, `PROVISIONAL`                                                                                  |
| `jiraWorkItemLinkedExternalDeployments`  | `id: ID!`                                                                | issue                 | `ExternalDeployment` (inferred)                                   | `displayName`, `url`           | issue:jira, deployment:external                      | UNVERIFIED   | no, `PROVISIONAL`                                                                                  |
| `jiraWorkItemLinkedExternalDesigns`      | `id: ID!`                                                                | issue                 | `ExternalDesign` (inferred)                                       | `displayName`, `url`           | issue:jira, design:external                          | UNVERIFIED   | no, `PROVISIONAL`                                                                                  |
| `jiraWorkItemComments`                   | `id: ID!`, `since: String! = "P30D"`                                     | issue                 | `JiraWorkItemComment` (inferred)                                  | not used                       | issue:jira, issue-comment:jira                       | UNVERIFIED   | no (not relevant; comment text is user content)                                                    |
| `jiraWorkItemGoals`                      | `id: ID!`                                                                | issue                 | `AtlassianGoal` (inferred)                                        | not used                       | issue:jira, goal:atlassian                           | UNVERIFIED   | no (not relevant)                                                                                  |
| `atlassianUserPullRequests`              | `userId: ID!`, `roles: [AtlassianUserPullRequestRole!]`, `since: String` | user                  | `ExternalPullRequest` (inferred)                                  | not used                       | user:atlassian, pull-request:external                | UNVERIFIED   | no                                                                                                 |
| `atlassianUserGoalsAndProjects`          | `userId: ID!`, `roles: [AtlassianUserGoalsAndProjectsRole!]`             | user                  | `AtlassianGoal` / `AtlassianProject` (inferred)                   | not used                       | user:atlassian, goal:atlassian, project:atlassian    | UNVERIFIED   | no                                                                                                 |
| `atlassianUserWorkQuery`                 | `userId: ID!`                                                            | user                  | many types ("broad work activity across many relationship types") | not used                       | UNVERIFIED (union of many)                           | UNVERIFIED   | no                                                                                                 |
| `atlassianTeamMembers`                   | `teamAri: ID!`                                                           | team                  | `AtlassianUser`                                                   | `name`                         | team:atlassian, user:atlassian                       | user ARI     | no: arg `teamAri` is outside the contract's `arg: 'id' \| 'userId'` and `IntelStart` has no `team` |
| `atlassianTeamsBySpace`                  | `spaceAri: ID!`                                                          | Jira/Confluence space | `AtlassianTeam`                                                   | `displayName`                  | team:atlassian, project:jira and/or space:confluence | team ARI     | no: same contract reason                                                                           |

Display fields per object-type page: `AtlassianUser` {id, accountId, name, email}; `ConfluencePage` {id, title, webUrl, pageId, ...}; `JiraWorkItem` {id, key, summary, webUrl, ...}; `AtlassianTeam` {id, displayName, profileUrl, ...}; `ExternalPullRequest` {id, title, url, displayName, ...}; `ExternalDeployment` {id, displayName, url, ...}; `ExternalDesign` {id, displayName, url, ...}. We never select `accountId` or `email`.

## Not in docs / does not exist

All 16 requested fields exist on the curated-queries page. Other curated fields there (not requested): `spacesByAtlassianTeam`, `atlassianUserReportedJiraWorkItems`, `jiraSpaceWorkItems`, `atlassianGoalUpdates`, `atlassianUserLinkedLoomVideos`, `atlassianUserCreatedLoomVideos`, `atlassianUserRecentlyViewed`, `atlassianUserLinkedExternalCalendarEvents`, `atlassianUserLinkedLoomMeetings`.

Not documented anywhere read: ARI shapes for `ExternalPullRequest`, `ExternalDeployment`, `ExternalDesign`, `JiraWorkItemComment`, `AtlassianGoal`; GraphQL return type names for any curated field.

## Scope table

| Scope                              | Object type         | Queries needing it                                                                                                                 |
| ---------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `read:graph:page:confluence`       | ConfluencePage      | confluencePageContributors, confluencePageCreator, confluencePageOwners, confluencePageLinkedConfluencePages                       |
| `read:graph:user:atlassian`        | AtlassianUser       | all `confluencePage*` user queries, atlassianUserAssignedJiraWorkItems, atlassianUserInTeams, atlassianTeamMembers, atlassianUser* |
| `read:graph:issue:jira`            | JiraWorkItem        | atlassianUserAssignedJiraWorkItems, all `jiraWorkItem*`                                                                            |
| `read:graph:team:atlassian`        | AtlassianTeam       | atlassianUserInTeams, atlassianTeamMembers, atlassianTeamsBySpace                                                                  |
| `read:graph:pull-request:external` | ExternalPullRequest | jiraWorkItemLinkedExternalPullRequests, atlassianUserPullRequests                                                                  |
| `read:graph:deployment:external`   | ExternalDeployment  | jiraWorkItemLinkedExternalDeployments                                                                                              |
| `read:graph:design:external`       | ExternalDesign      | jiraWorkItemLinkedExternalDesigns                                                                                                  |
| `read:graph:issue-comment:jira`    | JiraWorkItemComment | jiraWorkItemComments                                                                                                               |
| `read:graph:goal:atlassian`        | AtlassianGoal       | jiraWorkItemGoals, atlassianUserGoalsAndProjects                                                                                   |
| `read:graph:project:atlassian`     | AtlassianProject    | atlassianUserGoalsAndProjects                                                                                                      |

**graph-test (3.3.0, 2026-11-18) has `read:graph:page:confluence`, `read:graph:user:atlassian` and the five extended scopes** (`read:graph:issue:jira`, `read:graph:team:atlassian`, `read:graph:pull-request:external`, `read:graph:deployment:external`, `read:graph:design:external`), owner approved. Live: page people and `atlassianUserInTeams` returned data (Live verified); `confluencePageLinkedConfluencePages` and `jiraWorkItemLinkedExternalPullRequests` / `Deployments` / `Designs` returned no relationships (Live verified (empty); no integrations connected). The judged manifest declares the same seven graph scopes. Adding any other scope is a manifest permission change and needs owner approval.

## Doc contradictions and gaps

- The relationship-types overview has no Jira work item → external pull request or → external deployment relationship, yet the curated queries `jiraWorkItemLinkedExternalPullRequests` / `...Deployments` exist. Treat their return types as UNVERIFIED until introspected.
- The relationship overview has "Atlassian user assigned work items" to both `ExternalWorkItem` and `JiraWorkItem`; the curated field name says Jira only. We fragment on `JiraWorkItem` only; other rows fail the ARI filter and are counted as ignored.
- The existing code comment in `src/twg/curated.ts` says AtlassianUser `name` "is not" documented; the AtlassianUser object-type page now documents `name: String` ("Display name of the Atlassian account user").
- The docs' own Cypher example misspells a relationship (`atlassian_user_assigned_jira_worhok_item`); not used here.
