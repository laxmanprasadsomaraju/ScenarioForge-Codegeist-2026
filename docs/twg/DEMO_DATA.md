# Demo data for the Teamwork Graph view

Status: **Code complete** (tool and plan). Nothing has been written to any site. Every write below needs the owner's own written approval, recorded in AGENT_HANDOFF.

All seeded records are **synthetic**. They are titled `[DEMO] ...`, labelled `scenarioforge-demo`, and must be presented as synthetic in the app and the video. A TWG result built on them is a demo result, not an observed production relationship.

## Architecture

- `scripts/demo-seed/plan.mjs`: declarative, offline spec of every record (pure data, deterministic).
- `scripts/demo-seed/seed.mjs`: CLI.
  - `--dry-run` (default): prints the plan. Zero network calls.
  - `--verify`: prints which curated TWG queries should change. Zero network calls; real verification is done in the app.
  - `--apply --i-have-approval [--assign-self] [--edit-anchor-page]`: creates missing records. Idempotent: issues are matched by label + exact summary, pages by space + exact title, the remote link is an upsert by `globalId`, issue links are skipped if already present on MC-62.
  - `--cleanup --i-have-approval`: deletes only entries in the local manifest that have an id and the `scenarioforge-demo` label, and re-checks the label (and summary for issues) on the live record before deleting.
- Manifest of created ids: `scripts/demo-seed/.state/manifest.json` (gitignored).
- Credentials: env only (`SF_DEMO_SITE`, `SF_DEMO_EMAIL`, `SF_DEMO_API_TOKEN`); never printed; error messages carry method, path and HTTP status only.
- Runs as the **owner's user token locally**. The Forge app keeps its existing read-only scopes; no manifest, scope or egress change.
- Tests: `test/demoSeed.test.ts`.

## Planned records (12 by default)

| Kind                     | Count | Content                                                                                                            |
| ------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------ |
| Jira Task in MC          | 4     | Migrate sign-in to NimbusID; Test NimbusID failover; Release NimbusID-only config; Recovery drill after retirement |
| Jira issue link          | 4     | Each task "Relates" MC-62                                                                                          |
| Jira remote link         | 1     | MC-62 to RB-AUTH-01 page (`globalId` `scenarioforge-demo:remote-mc62-rbauth01`)                                    |
| Confluence page (SFDEMO) | 3     | NimbusID failover procedure; LegacyAuth dependency map; Sign-in escalation contacts (roles only, no people)        |
| RB-AUTH-01 edit          | 0     | Only with `--edit-anchor-page` after separate approval; not automated, appended by hand                            |

The new pages link **to** RB-AUTH-01 and to each other via storage-format `<ac:link><ri:page/>` links. RB-AUTH-01 is not modified by default.

## Per relationship

| TWG query                                | Authoritative source                 | Creation method                                                                       | TWG ingestion                                                                                                                                            | Creatable without new connectors                                                                                                             | Reversible / cleanup                                 |
| ---------------------------------------- | ------------------------------------ | ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `confluencePageContributors`             | Confluence page versions             | Create/edit page (Confluence REST v2 `POST /wiki/api/v2/pages`)                       | Already returns data live                                                                                                                                | Yes                                                                                                                                          | Page delete moves to trash                           |
| `confluencePageCreator`                  | Page `authorId`                      | Same; creator is the running user                                                     | UNVERIFIED on this site (returned nothing so far)                                                                                                        | Yes                                                                                                                                          | Page delete                                          |
| `confluencePageOwners`                   | Page `ownerId` (defaults to creator) | Same; ownership change is a UI action (no seeded change)                              | UNVERIFIED                                                                                                                                               | Yes (owner = running user)                                                                                                                   | Page delete                                          |
| `confluencePageLinkedConfluencePages`    | Links in page body                   | Storage-format page links in body                                                     | UNVERIFIED. TWG documents "Entity links entity" covering Confluence page to Confluence page ([ref][rel-links]); whether body links feed it is not stated | Yes                                                                                                                                          | Page delete                                          |
| `atlassianUserAssignedJiraWorkItems`     | Jira `assignee`                      | `POST /rest/api/3/issue` with `assignee` = running user (`--assign-self` only)        | UNVERIFIED delay                                                                                                                                         | Yes                                                                                                                                          | Issue delete                                         |
| Jira issue links / remote links          | Jira issue links, remote links       | `POST /rest/api/3/issueLink`, `POST /rest/api/3/issue/{key}/remotelink`               | Not read by the current curated catalog; visible to ScenarioForge's own Jira reads                                                                       | Yes                                                                                                                                          | Issue delete removes its links; remote link `DELETE` |
| `jiraWorkItemLinkedExternalPullRequests` | Connected source tool                | Issue key in branch name, commit message or PR title in a connected repo ([ref][dev]) | Documented TWG relationship "Jira work item links external pull request" ([ref][rel])                                                                    | **No**: needs GitHub for Jira, Bitbucket Cloud or GitLab connected by a site admin (GitHub also needs org owner) ([ref][gh])                 | Delete repo/PR on the tool side                      |
| `jiraWorkItemLinkedExternalDeployments`  | Deployment provider                  | CI/CD integration whose deployed commits carry the issue key ([ref][deploy])          | Documented as dev data                                                                                                                                   | **No**: needs a deployment integration (GitHub Actions via GitHub for Jira, Bitbucket Pipelines, or a Forge/Connect deployment provider app) | Tool side                                            |
| `jiraWorkItemLinkedExternalDesigns`      | Figma for Jira                       | Attach a Figma design to the issue                                                    | Documented TWG "Jira work item links external design" ([ref][wi])                                                                                        | **No**: needs Figma for Jira installed                                                                                                       | Unlink design                                        |
| `atlassianUserInTeams`                   | Atlassian Teams                      | Create a team in the Teams UI / Teams API; any licensed user may usually create one   | UNVERIFIED                                                                                                                                               | Possible but **not seeded**: a team would contain real people; out of scope without separate approval                                        | Delete team                                          |

We will **not** fake pull requests, deployments or designs (for example with a custom Forge connector posting synthetic dev data). Those queries stay "no data" in the demo and the UI must say so honestly.

### Ingestion delay

No official SLA was found for how fast Jira/Confluence changes reach Teamwork Graph. Treat it as **UNVERIFIED**; re-check in the app after apply and record dated results in a `docs/*LIVE_TEST*.md` entry before calling anything "Live verified".

## Honest bonus-relevant summary

- Can demonstrate: page contributors/creator/owner on new demo pages, page-to-page links (pending TWG confirmation), assignee for the running user, Jira links and remote link from MC-62 to RB-AUTH-01.
- Cannot demonstrate without new integrations: PRs, deployments, designs. Teams membership is not seeded.

## Approval request (owner must approve in their own words)

> I approve running `node scripts/demo-seed/seed.mjs --apply --i-have-approval` locally with **my own** Atlassian API token against `<demo-site>.atlassian.net`, creating in Jira project **MC**: 4 `[DEMO]` Tasks labelled `scenarioforge-demo`, 4 "Relates" issue links to MC-62, 1 remote link on MC-62 to RB-AUTH-01; and in Confluence space **SFDEMO**: 3 `[DEMO]` pages labelled `scenarioforge-demo` that link to RB-AUTH-01. [Optional: assign the tasks to me (`--assign-self`).] RB-AUTH-01 is **not** edited. Required permissions: my user's Browse/Create/Link/Edit issues and Delete issues (for cleanup) in MC; Add/Delete page in SFDEMO. The ScenarioForge app's scopes, egress and manifest are unchanged. GitHub, Bitbucket, GitLab, deployment providers, Figma and Teams are out of scope. Expected TWG effect after an unspecified ingestion delay: see `--verify`. Cleanup: `--cleanup --i-have-approval` deletes only manifest entries carrying the label (pages go to trash).

[rel]: https://developer.atlassian.com/platform/teamwork-graph/api-reference/relationship-types/overview/
[rel-links]: https://developer.atlassian.com/platform/teamwork-graph/api-reference/relationship-types/entity-links-entity/
[wi]: https://developer.atlassian.com/platform/teamwork-graph/api-reference/object-types/JiraWorkItem/
[dev]: https://support.atlassian.com/jira-software-cloud/docs/reference-issues-in-your-development-work/
[gh]: https://support.atlassian.com/jira-cloud-administration/docs/integrate-with-github/
[deploy]: https://support.atlassian.com/jira-cloud-administration/docs/set-up-your-deployment-integration/

## Read-only existence check

`node scripts/demo-seed/seed.mjs --check` (needs `SF_DEMO_SITE`, `SF_DEMO_EMAIL`, `SF_DEMO_API_TOKEN`) issues GET requests only and prints `exists` or `missing` for each of the 12 planned records. It writes nothing, so it needs no `--i-have-approval`; `test/demoSeed.test.ts` asserts it sends only GETs.

## Scoped API tokens (preferred)

Atlassian accepts scoped API tokens only through `https://api.atlassian.com/ex/{jira|confluence}/{cloudId}`. Set `SF_DEMO_SITE`, `SF_DEMO_EMAIL`, `SF_DEMO_CLOUD_ID`, `SF_DEMO_JIRA_TOKEN` and `SF_DEMO_CONFLUENCE_TOKEN`; Jira calls use the Jira token and Confluence (`/wiki/...`) calls the Confluence token. A classic token still works with `SF_DEMO_API_TOKEN` alone. Tokens are read from the environment only and never printed. Scopes per mode: `--check` Jira `read:issue-details:jira`, `read:issue-meta:jira`, `read:field-configuration:jira`, `read:avatar:jira`, `read:audit-log:jira`, `read:issue.remote-link:jira`, `read:status:jira`; Confluence `read:space:confluence`, `read:page:confluence`. `--apply` adds Jira `read:issue:jira`, `read:issue-security-level:jira`, `read:issue.vote:jira`, `read:issue.changelog:jira`, `read:user:jira`, `write:issue:jira`, `write:comment:jira`, `write:comment.property:jira`, `write:attachment:jira`, `write:issue-link:jira`, `write:issue.remote-link:jira`; Confluence `write:page:confluence`, `read:label:confluence`, `write:label:confluence`. `--cleanup` adds `delete:issue:jira`, `delete:issue.remote-link:jira`, `delete:page:confluence`.

## Cleanup tracking

The manifest (`scripts/demo-seed/.state/manifest.json`, gitignored) lists 8 deletable records: 4 Jira issues, 1 remote link, 3 Confluence pages. The 4 "Relates" issue links are not listed on purpose: Jira removes an issue's links when the issue is deleted, so `--cleanup` removes them with the 4 demo issues. All 12 records are therefore covered. Cleanup deletes only entries whose live label and title still match; Confluence pages go to the trash. Cleanup needs the delete scopes and, because it reads single issues, the larger Jira read set listed above.
