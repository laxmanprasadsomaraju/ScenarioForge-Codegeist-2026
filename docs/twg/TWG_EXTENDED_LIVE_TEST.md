# Teamwork Graph extended scopes: live test

## 2026-11-18, graph-test 3.3.0 (`deploy-prep/graph-test-extended`)

Setup: graph-test upgraded to 3.0.0 with the five extended read-only scopes (owner approved `MAJOR_VERSION_RULE` and personally accepted the install consent); `SF_TWG_EXTENDED=enabled`; redeployed (3.1.0, then 3.3.0 with the label fix below). Tested in the browser as the site admin on MC-62 → Readiness check → Teamwork Graph tab. No Jira or Confluence writes.

| Section / query                                                                                    | Live result                                                                                                                                          | Status                |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Connectivity (echo)                                                                                | Connected                                                                                                                                            | Live verified         |
| People: `confluencePageCreator`, `confluencePageOwners`, `confluencePageContributors` (RB-AUTH-01) | 1 person returned (document roles; never shown as recovery owner)                                                                                    | Live verified         |
| Teams: `atlassianUserInTeams`                                                                      | 5 teams returned for that person, drawn as Observed; section reports "partial results: some results were cut short" (more pages exist, not followed) | Live verified         |
| Documentation: `confluencePageLinkedConfluencePages`                                               | No relationships returned (graph shows "Linked pages: Not assessed")                                                                                 | Live verified (empty) |
| Engineering: `jiraWorkItemLinkedExternalPullRequests` / `Deployments` / `Designs` (MC-62)          | No relationships returned. Expected: no GitHub/Bitbucket/GitLab, CI or Figma integration is connected on the site                                    | Live verified (empty) |
| GraphQL / schema / permission errors                                                               | None shown in any section                                                                                                                            | Live verified         |

Bug found live and fixed: team nodes reached through person membership were labelled "Owning team". Now labelled "Team (person is a member)"; "Owning team" is kept only for real ownership edges (Compass/JSM). Commit on `feature/twg-intel`; verified on 3.3.0.

Not shown by this test: page-body link ingestion, Jira issue/remote links (no curated query), real PRs/deployments/designs (need integrations).

## 2026-11-18, graph-test 3.4.0

Same scopes. Section-state and wording fixes deployed. Live: people-and-teams section reads "Showing the first 5 results from 1 read that had more; ScenarioForge reads one bounded page and does not fetch the rest." Team node evidence reads "member of this team. Membership is not ownership of any service or recovery", source `atlassianUserInTeams`. Live verified.

## 2026-11-18, graph-test 3.5.0 (`feature/twg-intel` @ 093de47)

Browser re-check after the final review fixes: graph node and details panel both read "Team (person is a member)" for all 5 teams; details say membership is not ownership, source `atlassianUserInTeams`; bounded-page note unchanged; documentation and engineering show no relationships returned. Live verified.

## 2026-11-18, graph-test 3.9.0: after A1 demo records

Setup: owner ran the approved demo seeder (A1) with scoped tokens; all 12 planned [DEMO] records exist (owner-reported: 4 Jira tasks, 4 Relates links to MC-62, 1 remote link MC-62 → RB-AUTH-01, 3 Confluence pages in SFDEMO). Checked in the browser on MC-62 → Readiness check → Teamwork Graph. No writes by ScenarioForge.

| Relationship                                                              | Live result                                                                                                                                                                                                                                          | Status                           |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| Readiness check runbooks                                                  | MC-62 now reaches 3 runbook pages (RB-AUTH-01, [DEMO] NimbusID failover procedure, [DEMO] LegacyAuth dependency map)                                                                                                                                 | Live verified                    |
| `confluencePageLinkedConfluencePages`                                     | From [DEMO] LegacyAuth dependency map: 3 linked pages returned, Observed: RB-AUTH-01, [DEMO] NimbusID failover procedure, [DEMO] Sign-in incident escalation contacts. **Page-body links are ingested by Teamwork Graph** (first live confirmation). | Live verified                    |
| Same query for RB-AUTH-01 and NimbusID failover procedure                 | Not assessed (reads did not answer within the bounded view)                                                                                                                                                                                          | Not assessed, not a pass         |
| People and teams                                                          | Person → 5 team memberships still shown ("Team (person is a member)"); 3 of 10 people reads did not answer; the person's display name was not returned on this read                                                                                  | Live verified (partial)          |
| Jira issue links and remote link (MC-62 → demo tasks, MC-62 → RB-AUTH-01) | Not shown: no curated Teamwork Graph query for Jira issue links or remote links (see INTEGRATION_PATHS.md)                                                                                                                                           | Not supported by curated queries |
| Engineering (PR, deployment, design)                                      | No relationships returned (no integrations connected yet)                                                                                                                                                                                            | Live verified (empty)            |

Observation: with three runbooks the per-view budget leaves some reads unanswered; the view reports them as Not assessed rather than empty.

## 2026-11-18, graph-test 3.10.0: GitHub connected (B1–B4) and C1 run

Setup: owner installed GitHub for Atlassian and connected org `scenarioforge-demo` with selected-repository access (`nimbusid-cutover` only). Claude created the private demo repo and PR #1 "MC-62 [DEMO] Replace LegacyAuth with NimbusID" (open, not merged) and ran the manual-only workflow once (run 44343636797, success; its only step echoes a message; GitHub recorded deployment 7888853989 to environment `testing`, status success). graph-test 3.10.0 = bounded parallel reads (max 4 in flight). Checked in the browser as the site admin.

| Relationship                             | Live result                                                                                                           | Status                            |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Jira MC-62: linked work items            | MC-64..MC-67 "relates to" (the A1 records)                                                                            | Live verified (Jira UI)           |
| Jira MC-62: web link                     | [DEMO] RB-AUTH-01 Customer sign-in recovery                                                                           | Live verified (Jira UI)           |
| Jira MC-62: Development panel            | **Not shown.** MC-62 is in a business space (Marketing Content); Jira shows the Development panel in software spaces. | Not shown in Jira UI              |
| `jiraWorkItemLinkedExternalPullRequests` | **1 pull request**, Observed: "MC-62 [DEMO] Replace LegacyAuth with NimbusID"                                         | Live verified (second load)       |
| `jiraWorkItemLinkedExternalDeployments`  | **1 deployment**, Observed                                                                                            | Live verified (second load)       |
| `jiraWorkItemLinkedExternalDesigns`      | GraphQL ValidationError (query rejected by the schema); Figma not connected                                           | Not assessed                      |
| `confluencePageLinkedConfluencePages`    | 3–5 linked pages returned across loads; 1–2 of 3 page reads did not answer                                            | Live verified (partial)           |
| People and teams                         | 1 person; teams 1–5 across loads; 7–8 of 10 people reads did not answer                                               | Live verified (partial, degraded) |

Findings, not fixed in this build:

- On the first load the PR and deployment queries also returned a schema ValidationError; on the next load the same queries returned results. Treated as intermittent; each load shows Not assessed rather than empty when it happens.
- With 4 reads in flight, fewer people reads answer than on 3.9.0 (7–8 of 10 unanswered vs 3 of 10). Bounded concurrency did not improve people coverage; it should be lowered or reverted before the judged build. Documentation coverage improved (up to 5 linked pages).

## 2026-11-18, concurrency comparison on MC-62 (graph-test 3.10.0–3.12.0)

Same data (3 runbooks, connected GitHub demo). Each load: open MC-62 → Readiness check → Teamwork Graph, read the section notes. Durations: every load finished within the 15 s observation window (not timed more precisely).

| Concurrency | Load | People reads unanswered | Teams shown | Documentation reads unanswered | PR + deployment |
| ----------- | ---- | ----------------------- | ----------- | ------------------------------ | --------------- |
| 4 (3.10.0)  | 1    | 8 of 10                 | 1           | 1 of 3                         | schema error    |
| 4 (3.10.0)  | 2    | 7 of 10                 | 5           | 2 of 3                         | returned        |
| 1 (3.11.0)  | 1    | 7 of 10                 | 1           | 1 of 3                         | schema error    |
| 1 (3.11.0)  | 2    | 0                       | 5           | 0                              | returned        |
| 1 (3.11.0)  | 3    | 5 of 10                 | 1           | 3 of 3                         | returned        |
| 2 (3.12.0)  | 1    | 1 of 10                 | 1           | 0                              | returned        |
| 2 (3.12.0)  | 2    | 0                       | 5           | 0                              | returned        |

(A further 3.12.0 load was discarded: the click missed the tab.)

Root cause of the unanswered reads, from the app's own evidence panel: Teamwork Graph intermittently answers valid curated queries with `GraphQL error ValidationError (query rejected by the schema)`; the same queries succeed on the next load. It is not a timeout and not caused by our query text. ScenarioForge keeps showing these as Not assessed. Decision: concurrency 2 (fewest unanswered reads in this sample, no limit or budget change). The intermittent schema rejection is a platform behaviour of the Teamwork Graph Preview API; no unsupported queries or extra retries were added.

## 2026-11-18, graph-test 3.14.0 final stabilisation check

| Check                                                                  | Result                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Readiness gate for MC-62 (opened from Readiness checks, then the gate) | PASS: BLOCKED; reasons: 1 Confirmed runbook gap (RB-AUTH-01 step 3 quoted), 3 of 3 pages read (2 without numbered steps), latest rehearsal 4/4 objectives with no retest, security and recovery-owner inputs not assessed (no declarations) |
| Bug found and fixed in 3.14.0                                          | Gate, drift and passport screens showed "No change selected" after a check; they now open on the change last checked in the tab                                                                                                             |
| Runbooks, people, teams, linked documentation, PR, testing deployment  | PASS on the 3.12.0 concurrency-2 loads above (same code path; 3.13.0/3.14.0 change no Teamwork Graph logic beyond the release constant)                                                                                                     |
| Designs                                                                | NOT ASSESSED (schema rejection; Figma not connected)                                                                                                                                                                                        |
| Jira Development panel                                                 | NOT SHOWN (business space)                                                                                                                                                                                                                  |
