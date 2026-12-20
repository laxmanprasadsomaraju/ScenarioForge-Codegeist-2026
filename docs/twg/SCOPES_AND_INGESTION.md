# Teamwork Graph: scopes, ingestion and prerequisites

Research only. Every page below was fetched on 2026-11-18. Short quotes come from those pages. **UNVERIFIED** marks anything the cited pages do not state. No authenticated calls were made, and nothing was deployed, granted or written.

Sources:

- Scopes: https://developer.atlassian.com/platform/teamwork-graph/scopes/
- Limitations: https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/ (the older `/limitations/` URL returns 404)
- Forge versions: https://developer.atlassian.com/platform/forge/versions/
- Curated queries: https://developer.atlassian.com/platform/teamwork-graph/curated-queries/
- Relationship types: https://developer.atlassian.com/platform/teamwork-graph/api-reference/relationship-types/overview/
- Object types used: `JiraWorkItemRemoteLink`, `ExternalPullRequest` (under `/api-reference/object-types/`)
- Dev linking: https://support.atlassian.com/jira-software-cloud/docs/reference-issues-in-your-development-work/
- Figma: https://support.atlassian.com/jira-software-cloud/docs/integrate-figma-with-jira/
- Teams: https://support.atlassian.com/platform-experiences/docs/what-are-team-types/ and https://support.atlassian.com/platform-experiences/docs/start-an-atlassian-team/

## 1. Scope verification

The following applies to all five scopes:

- **Read-only.** Every scope is a `read:` scope. The scopes page lists no write counterpart for these object types.
- **Deprecated scopes.** The scopes page says the EAP product-wide scopes `read:graph:jira` and `read:graph:confluence` are "being retired in favour of the per-object-type scopes on this page".
- **Admin restrictions.** Site admins "can manage and restrict data access using granular Teamwork Graph scopes in Atlassian Administration". When an admin switches off a scope, queries against that entity or relationship are blocked on the server. A blocked query must therefore render as "Not assessed" or "permission required", never as an empty pass.
- **Org-admin consent.** The limitations page says "Installing apps with the Teamwork Graph scopes requires organization administrator permissions".
- **Major version.** The Forge versions page lists "Adding a scope" as a major change. It also says "a new major version won't be applied to a site until its admin consents to the upgrade". The scopes page adds that "existing installations need to consent again before your queries return data".
- **Consent screen text.** The exact wording the installer or consent screen shows for each scope is **UNVERIFIED**. No fetched page reproduces it.

| Exact scope                        | Object type           | Our queries that need it                                                                                                                                |
| ---------------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read:graph:issue:jira`            | `JiraWorkItem`        | Every query that starts at an issue (the three `jiraWorkItemLinkedExternal*` queries). Also `atlassianUserAssignedJiraWorkItems`, which returns issues. |
| `read:graph:pull-request:external` | `ExternalPullRequest` | `jiraWorkItemLinkedExternalPullRequests` (starts at an issue, returns PRs)                                                                              |
| `read:graph:deployment:external`   | `ExternalDeployment`  | `jiraWorkItemLinkedExternalDeployments`                                                                                                                 |
| `read:graph:design:external`       | `ExternalDesign`      | `jiraWorkItemLinkedExternalDesigns`                                                                                                                     |
| `read:graph:team:atlassian`        | `AtlassianTeam`       | `atlassianUserInTeams` (starts at a user, returns teams)                                                                                                |

The rule in `shared/graph/twgCatalog.ts` is that a query needs the scope for its start type and the scope for its returned type. The scopes page supports this rule, but it is an inference from that page, not a direct quote.

**Conclusion.** These are the only scope lines to add (subject to owner approval; this is a manifest change and a major version):

```yaml
- read:graph:issue:jira
- read:graph:pull-request:external
- read:graph:deployment:external
- read:graph:design:external
- read:graph:team:atlassian
```

Do not add `read:graph:jira` or any other product-wide scope. Since 2026-11-18 graph-test (3.3.0, `deploy-prep/graph-test-extended`) declares all five, owner approved; see [TWG_EXTENDED_LIVE_TEST.md](TWG_EXTENDED_LIVE_TEST.md). (`manifests/graph-test.yml` on this branch is an older variant and is not what is deployed.)

## 2. Ingestion

| Source data                         | Relationship type (reference)                                                                                                                           | Curated query that reads it                                                                                                                                                                              | Cypher-only?                                                                                                                                                               |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (a) Jira issue links                | "Jira work item links Jira work item" (also "blocks", "has child")                                                                                      | **None.** The curated page has no issue-link field.                                                                                                                                                      | Yes. It needs a persisted Cypher query over "Jira work item links Jira work item".                                                                                         |
| (b) Jira remote/web links           | "Jira work item links Jira work item remote link". The object page says a remote link can point to "web pages, Confluence pages, or other Jira issues". | **None.**                                                                                                                                                                                                | Yes. It needs a persisted Cypher query over "Jira work item links Jira work item remote link". Whether the Confluence page itself is resolved as a node is **UNVERIFIED**. |
| (c) Confluence body links to pages  | "Content entity links entity" exists, and Confluence pages are among its listed sources.                                                                | `confluencePageLinkedConfluencePages` ("Pages linked from a Confluence page"). The curated page does not say which relationship backs this field, so whether it comes from body links is **UNVERIFIED**. | No (curated).                                                                                                                                                              |
| (d) Page owner/creator/contributors | "Atlassian user owns / created / contributed to Confluence page"                                                                                        | `confluencePageOwners`, `confluencePageCreator`, `confluencePageContributors`                                                                                                                            | No.                                                                                                                                                                        |
| (e) Jira assignee                   | "Atlassian user assigned Jira work item"                                                                                                                | `atlassianUserAssignedJiraWorkItems` (starts at a user, not at an issue)                                                                                                                                 | Issue→assignee is Cypher-only (**UNVERIFIED** whether any curated field goes in that direction).                                                                           |

**Latency.** No fetched page documents ingestion latency. Treat it as **UNVERIFIED**. The curated page's "no propagation delay" applies to registering fields, not to how fresh the data is.

**Contradiction.** The curated page lists `jiraWorkItemLinkedExternalPullRequests` and `jiraWorkItemLinkedExternalDeployments`. However, the relationship-types overview I fetched lists no "Jira work item links external pull request" or "...deployment" relationship. It lists only "Jira work item links external design", plus branch, build and commit links. The `ExternalPullRequest` page connects to Jira only through "Content entity links entity". The backing relationship for those two curated fields is therefore **UNVERIFIED**.

## 3. Prerequisites for real data

- **Pull requests.**
  - Connect Bitbucket Cloud, GitHub or GitLab to Jira. The support page says to "Include the work item key in the pull request title" (or in the source branch, or for Bitbucket only, in a commit).
  - A Jira site admin installs the integration app (GitHub for Jira or GitLab for Jira; Bitbucket is built in). The repository side needs an admin of that repository or organisation.
  - The integration can be uninstalled. Basic tiers are free (exact pricing **UNVERIFIED**).
  - The result is real data.
  - That this populates Teamwork Graph `ExternalPullRequest` or the curated PR field is **UNVERIFIED**.
- **Deployments.**
  - Deployment linking "works by default in Bamboo and Bitbucket Pipelines". GitHub Actions and the `devops:deploymentInfoProvider` path are **UNVERIFIED** here.
  - The limitations page warns that data sent through both the DevOps API and Teamwork Graph makes "the Jira work item ... surface two deployments".
  - Needs a site admin plus a pipeline owner. The result is real data. Whether the curated field picks it up is **UNVERIFIED**.
- **Designs.**
  - Requires the "free Figma for Jira app", installed by someone with "Jira site administrator permissions and Figma team admin permissions". Then a user selects "Add design" and pastes the Figma URL.
  - Reversible (unlink the design or uninstall the app).
  - The result is real data. The "Jira work item links external design" relationship exists, so this is the best-documented of the three external links.
- **Teams.**
  - "anyone in an organization can create" a standard team. Verified (official) teams are created only by org admins. A team needs at least one member.
  - Free and reversible (the team can be deleted).
  - `atlassianUserInTeams` returns "Teams the user belongs to". A team created only for a demo is real platform data, but it is staged, and should be labelled as such.

Creating any of these by hand counts as a write to Atlassian. Under CLAUDE.md that needs the owner's approval in the owner's own words.

## 4. Demo honesty verdicts

| Relationship                     | Can we honestly show it?                                                                                                                                    |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Page owners/creator/contributors | Yes. It is curated and documented, and needs no extra scopes beyond those already present.                                                                  |
| Assigned issues / user teams     | Yes, if real teams exist. Label any team staged for the demo as staged.                                                                                     |
| Page→page links                  | Show the curated result, but do not claim it comes from body links (UNVERIFIED).                                                                            |
| Issue links, remote links        | Not through curated queries. Show them only if a persisted Cypher query is built and verified live, otherwise "Not assessed".                               |
| Linked PRs / deployments         | Only after a real integration exists and a dated live test shows data. Until then show "not queried / unavailable", never synthetic data presented as live. |
| Linked designs                   | Possible with Figma for Jira and the new scope. Live verification is still required.                                                                        |
