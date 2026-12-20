# Bonus prize evidence

Production app `113a7a88-0d52-4161-b72e-791a83bd9355`, environment `production` (`<environment-id>`), major version 3. Manifest: [manifests/judged-release-privacy.yml](../../manifests/judged-release-privacy.yml). All data shown is synthetic `[DEMO]` data.

Under the rules, one submission can win at most one Bonus Prize. We enter Rovo, MCP and Teamwork Graph. We don't enter Marketplace (not eligible; see MARKETPLACE_READINESS.md).

## 1. Best Agents: Rovo

**Modules:** `rovo:agent` ×2 and `action` ×8 (every one `actionVerb: GET`).

| Agent                 | Production agent id                                                                                                       | Actions                                                                                                          |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Recovery Investigator | production agent (id withheld from the public repo; identified 2026-12-20 via the Agent Studio `externalConfigReference`) | `find-recovery-risks`, `get-service-readiness`, `explain-readiness`, `investigate-gaps`, `get-evidence-passport` |
| Exercise Facilitator  | (not identified this session)                                                                                             | `find-recovery-risks`, `prepare-rehearsal`, `explain-outcome`, `compare-rehearsals`                              |

**Design rule:** the agents explain and cite. The deterministic engine owns every finding, verdict and score. Actions make **no model calls** and work with `SF_AI` unset. A failed read returns "Not assessed", never a pass.

**Production test (2026-12-20, filmed, video 3:52–4:16):**

- Question: `What are the recovery risks for change MC-62?`
- Observed: the agent invoked "Explain readiness" and "Find recovery risks". The answer said **BLOCKED**, with **1 confirmed finding**: step 3 of `[DEMO] RB-AUTH-01 Customer sign-in recovery` still says `authctl failover --target legacyauth`, while MC-62 retires LegacyAuth and names NimbusID as the replacement. Evidence ids (`MC-62:4259841:3:legacyauth:step`) are cited. It also listed Readiness gaps (no recovery owner, no security-controls statement, 2 pages without numbered steps, no retest yet) and Suggested actions.
- The wording varies between runs (the model writes it), but the counts come from the engine.
- **Gap:** record this as a dated entry in `docs/M6_PRODUCTION_LIVE_TEST.md` (a docs-only commit).

## 2. Best app with Atlassian MCP

**Module:** `rovo:mcp` `scenarioforge-mcp` ("ScenarioForge Recovery"), exposing the same 8 GET actions as tools. No extra scopes or egress.

| Tool                                                                                                                           | Status                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `find-recovery-risks`                                                                                                          | **Live PASS, production**, 2026-11-19 ([M9_MCP_EXTERNAL_TEST.md](../M9_MCP_EXTERNAL_TEST.md)): 1 Confirmed (RB-AUTH-01 step 3), coverage 3/3 pages. Empty key: `INVALID_INPUT`. Re-run 2026-12-20 on camera: "1 finding: 1 confirmed, 0 suspected" |
| `get-service-readiness`                                                                                                        | **Live PASS, production**, 2026-11-19: 1 Confirmed, 4 confirmed impact edges; JSM and Teamwork Graph links shown as Not assessed                                                                                                                   |
| `prepare-rehearsal`, `explain-outcome`, `explain-readiness`, `investigate-gaps`, `compare-rehearsals`, `get-evidence-passport` | **Implemented, unit-tested, code-reviewed.** Not externally tested through MCP. Some ran live as Rovo actions                                                                                                                                      |

**Connection (as tested):**

1. A site or org admin enables **"Expose tools to MCP-compatible apps"** for ScenarioForge in Atlassian Administration (Rovo / MCP settings). Without that, the server is not listed.
2. In the client (tested with Claude Code): add a remote MCP server at `https://mcp.atlassian.com/forge/113a7a88-0d52-4161-b72e-791a83bd9355` and sign in with OAuth as an Atlassian user who has ScenarioForge installed on their site.
3. The tools run **as that user**: Jira and Confluence reads use the user's own permissions. A user who can't see an issue gets "not found".
4. Example prompt: _Using the ScenarioForge server, call find-recovery-risks with changeKey MC-62. Show the status, the finding and its quoted runbook step._

Privacy note: tool results (findings and quoted Jira and Confluence text) go to the client the user connected.

## 3. Best Teamwork Graph integration

ScenarioForge **consumes** the Teamwork Graph API through curated read-only queries (7 `read:graph:*` scopes). Results are shown and never stored.

**Production (2026-12-20, filmed, video 1:54–2:16):**

| Relationship                  | Query                                                     | Result                                                                                                                                                                                                     |
| ----------------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linked documentation          | `confluencePageLinkedConfluencePages`                     | **4 linked pages, Observed**: RB-AUTH-01, LegacyAuth dependency map, NimbusID failover procedure, Sign-in incident escalation contacts (the "Documentation 6" filter counts runbook and linked-page nodes) |
| People                        | page contributors and owners                              | **1 person, Observed** (the demo author)                                                                                                                                                                   |
| Teams                         | `atlassianUserInTeams`                                    | **5 teams, Observed**, labelled **"Team (person is a member)"**                                                                                                                                            |
| Pull requests and deployments | `jiraWorkItemLinkedExternalPullRequests` / `…Deployments` | **Not assessed**: "GraphQL error NullValueInNonNullableField"                                                                                                                                              |

**Earlier, graph-test 3.10.0 (2026-11-18, [TWG_EXTENDED_LIVE_TEST.md](../twg/TWG_EXTENDED_LIVE_TEST.md)):** 1 pull request ("MC-62 [DEMO] Replace LegacyAuth with NimbusID") and 1 deployment, both **Observed**, on the second load. The first load returned a schema error. **These engineering links are intermittent. We don't claim they always return.**

**Vocabulary (as shown in the app):**

- **Observed**: a Teamwork Graph query returned this relationship.
- **Inferred**: ScenarioForge's own analysis connected it (for example, a runbook step names a component the change retires).
- **Partial**: the query answered, but some reads didn't, or results were cut to one bounded page ("Showing the first 5 results from 1 read that had more").
- **Not assessed**: the query failed, was rejected or wasn't run. This is shown as a gap, never as "no risk".

**Membership is not ownership:** a person who wrote the runbook belongs to 5 teams. That doesn't make any of those teams the recovery owner. The Readiness gate therefore keeps "Recovery owner: Not assessed" until a runbook declares an owner.

## 4. GitHub evidence (supports Teamwork Graph)

- Repo `scenarioforge-demo/nimbusid-cutover` (private, demo org). PR **#1 "MC-62 [DEMO] Replace LegacyAuth with NimbusID"** is **open and unmerged** (branch `MC-62-nimbusid-cutover`).
- Workflow run **44343636797** "MC-62 demo deployment (testing)": manual `workflow_dispatch`, **success, 12 s**, 2026-11-18. It recorded a GitHub deployment to the `testing` environment. **Its only step prints a message. It deploys no infrastructure.**
- GitHub for Atlassian is connected with access to this one repository only. Teamwork Graph saw the PR and deployment on graph-test, as above.

## 5. Marketplace

Not entered. No listing or review ticket exists (Marketplace search: 0 results).
