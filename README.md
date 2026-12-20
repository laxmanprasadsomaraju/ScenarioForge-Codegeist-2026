# ScenarioForge

**Rehearse recovery for the change you are about to ship.**

ScenarioForge is an Atlassian Forge app for Jira, with optional Confluence. It finds the recovery runbooks that a Jira change quietly breaks, rehearses that failure on a simulated clock, and keeps a verifiable record of what was found and fixed. It is an entry in **Atlassian Codegeist 2026, Apps for Software Teams**.

> **Experimental beta.** This repository is a public snapshot of the source deployed as the Codegeist production build (major version 3). Rehearsal outcomes are **modelled by fixed rules, not observed** in real outages. All demo data is synthetic and labelled `[DEMO]`. This is not production-ready software.

Demo video: [youtu.be/0Nqnoc0kQeY](https://youtu.be/0Nqnoc0kQeY) · Devpost: `<Devpost link>` · Judges' guide: [docs/submission/JUDGES_INSTALLATION_GUIDE.md](docs/submission/JUDGES_INSTALLATION_GUIDE.md)

## Install ScenarioForge

**[Install ScenarioForge on your Atlassian site](https://developer.atlassian.com/console/install/113a7a88-0d52-4161-b72e-791a83bd9355?signature=AYABeHnmbEIvyKVgarh1wCzBpEIAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBYVa1ryogM6dM2yq8BFnzfwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDKh3LHdd%2F02rDfd9vQIBEIA7pP0bw%2BGWk3Ut1yN0hBeBo7iwendyA9HyVovajKd63jT3jwTjRzAas9cVLAU5tpVfMtXyaCvMk%2FyaZBkAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgG7ztgJHaw1ZCzzLZzE1jT6AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM5S%2FnECwv0Plc8v5LAgEQgDtLR%2Fa5nyFn9AqTgho1PqTcQtHHnpV7c8EaTx5uWpsaKPLZEYKRnZrbtk2r64HE%2BaCdvuOise%2FozQ92LAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAZUNZCgb65UuJspc87NEh4EAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzsHFeElcMVtthPqv4CARCAO4BSXVR7FWwPul2Z5smwMPBKgRR6cvULTj6Qi51Fkabi%2BrQb3AZYoeu9ydaYK9E864%2BZa32oKAplWv9rAgAAAAAMAAAQAAAAAAAAAAAAAAAAAGouneOtDbY%2FfNOy3mm%2F%2F9X%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLYfmuJUqqFwV1471HNLhh3V8EQjIS05iKz%2FXcE2RBhHLZoHWtr84LrhFf2W07TTFsL8Q0eQcZkk0fatS4OoI7G52w%3D&product=jira&product=confluence)**

- **Free Codegeist 2026 experimental beta**, for demonstration and testing only. Please install it on a test Atlassian site and use non-sensitive demonstration data.
- A **Jira site administrator** opens the link, signs in, chooses the site and approves the read-only permissions. The link is set up for **Jira and Confluence**. Confluence is where ScenarioForge finds recovery runbooks, so install it on a site that has both if you can. Teamwork Graph permissions may need an organization admin to consent.
- Then open **Jira → Apps → ScenarioForge**. With no data at all, choose **Command center → Try the synthetic demo**.
- ScenarioForge is distributed through **Forge sharing (an installation link). It is not listed on the Atlassian Marketplace.**
- [Privacy Policy](https://laxmanprasadsomaraju.github.io/ScenarioForge-public-docs/privacy.html) · [Terms of Use](https://laxmanprasadsomaraju.github.io/ScenarioForge-public-docs/terms.html) · [Support](https://laxmanprasadsomaraju.github.io/ScenarioForge-public-docs/support.html) · Step-by-step guide: [JUDGES_INSTALLATION_GUIDE](docs/submission/JUDGES_INSTALLATION_GUIDE.md)

![ScenarioForge product illustration: a Jira change connected to its Confluence runbook, people and teams, a readiness verdict, a rehearsal timeline and an evidence passport](docs/assets/scenarioforge-overview.png)

_**Illustration, not an application screenshot.** The values in it are illustrative; the live MC-62 verdict is BLOCKED. Real screenshots are in [Screenshots from production](#screenshots-from-production)._

## The problem

A change retires a component. The runbook that would bring the service back still says to use it. The Jira change and the Confluence runbook are both there, but nothing connects them, so teams find out mid-incident when step 3 no longer works. Changes ship daily. Runbooks are reviewed rarely.

## The workflow

```
 Jira change ──► Detect ──► Understand ──► Assess ──► Rehearse ──► Fix ──► Verify ──► Prove
                 runbooks    findings +     readiness   simulated     preview   targeted   evidence
                 that        quoted         gate +      outage on a   only, no  retest,    passport
                 depend on   evidence       runbook     simulated     writes    before vs  (SHA-256,
                 the change                 drift       clock                   after      replay)
```

## Worked example: MC-62 (synthetic)

- **Jira MC-62** "[DEMO] Retire LegacyAuth backup SSO tenant": _"We will decommission the LegacyAuth tenant on 30 November. NimbusID replaces LegacyAuth as the secondary identity provider."_
- **Confluence RB-AUTH-01**, step 3: _"If the primary IdP is unavailable for more than 5 minutes, run `authctl failover --target legacyauth`."_
- ScenarioForge reads 3 of 3 candidate runbooks and reports **1 Confirmed finding (explicit link)**. Both texts are quoted side by side.
- **Readiness gate: BLOCKED.** Reasons: a confirmed runbook gap; 2 pages without numbered steps; no declared recovery owner; no security-controls statement.
- **Runbook drift:** "Outdated dependency (high)", with a proposed correction (`--target nimbusid`) labelled **Suggested edit, not verified**.
- **Rehearsal:** following step 3 as written is _Costly_. 3 of 4 objectives met, 26 modelled minutes, gap found.
- **Retest** after the approved correction: 4 of 4 objectives in 11 minutes, "Gap resolved **in the simulation only**". The real runbook keeps the gap until a person edits it.
- **Evidence passport:** a SHA-256 content hash, and **Verify** reports "Content hash matches".

## Screenshots from production

These are real screens from the production app on 2026-12-20, cropped from the demo recording. The data is synthetic `[DEMO]` data, and the sidebar and personal details are cropped out.

**Readiness gate: BLOCKED**, each reason tied to the evidence read.

![Readiness gate for MC-62 showing BLOCKED, with reasons and the confirmed step-3 runbook gap quoted](docs/assets/screens/readiness-gate-blocked.png)

**Runbook drift: outdated dependency.** The correction is a suggestion, marked not verified; nothing is written to Confluence.

![Runbook drift for MC-62: high severity outdated dependency in RB-AUTH-01 step 3, a proposed correction to nimbusid, marked Suggested edit, not verified](docs/assets/screens/runbook-drift.png)

**Targeted retest: 3/4 → 4/4 objectives, 26 → 11 modelled minutes**, resolved in the simulation only.

![Retest report: 4 of 4 objectives met in 11 minutes, with a table comparing the original run (26 min, 3/4) to the retest (11 min, 4/4)](docs/assets/screens/targeted-retest.png)

**Evidence passport: Verified.** The content hash matches on re-check.

![Evidence passport for MC-62: Verified, content hash matches, SHA-256 shown, readiness verdict BLOCKED and the confirmed finding](docs/assets/screens/evidence-passport-verified.png)

## Capabilities and where they run

| Capability                                | What it does                                                                                                          | Status                                   |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Command center                            | The journey strip and a recovery overview                                                                             | Production                               |
| Changes and recovery impact               | Live Jira list; per-change check of up to 5 runbooks; findings with quotes, an impact path and "What was not checked" | Production                               |
| Readiness gate                            | One verdict (BLOCKED > UNKNOWN > NEEDS REVIEW > READY), each reason linked to evidence                                | Production                               |
| Runbook drift                             | Stale steps, a proposed correction with provenance, approve or reject recorded in the session only                    | Production                               |
| Rehearsals                                | A simulated outage built from a finding; decisions scored against objectives on a simulated clock                     | Production                               |
| Targeted retest and comparison            | Before and after on the same failure; "not like for like" is refused                                                  | Production                               |
| Evidence passport                         | A versioned, hash-checked record; re-verified by replay                                                               | Production                               |
| History                                   | Saved rehearsals and retests, re-checked when opened                                                                  | Production                               |
| Crisis room                               | A team exercise: roles, objectives, decision trail, shared timeline                                                   | Production; live-tested with one user    |
| Teamwork Graph tab                        | People, teams, linked pages, PRs and deployments                                                                      | Production (partial coverage, see below) |
| Rovo agents (2) and MCP tools (8)         | Explain the engine's results from chat or an external AI client                                                       | Production                               |
| Help & Guides, Settings                   | A guide per screen; connected sources and every scope in plain words                                                  | Production                               |
| Writing corrections to Confluence or Jira | Not in this build (no write scope)                                                                                    | Planned                                  |
| Verified recovery owners (Compass or JSM) | Not in this build                                                                                                     | Planned                                  |

## Architecture

```
 Custom UI (React 18 + TypeScript, ADS tokens)        Rovo chat            External MCP client
          │ @forge/bridge invoke                         │ rovo:agent            │ rovo:mcp
          ▼                                              ▼                       ▼
 Forge resolver (Node 24) ◄──────────── 8 read-only `action` functions (actionVerb GET) ──┘
          │
          ├─ Jira REST (asUser, GET)          ─┐
          ├─ Confluence REST (asUser, GET)     ├─► shared/ deterministic engine
          ├─ Teamwork Graph (curated queries) ─┘    analysis · readiness · drift · simulation ·
          │                                         comparison · passport · crisis
          └─ Forge storage (custom entities) ◄── history, passports, crisis rooms, governance
             Forge Privacy API ◄── a scheduled weekly personal-data report
```

- **`src/`**: the Forge backend: resolvers, Jira and Confluence gateways, Teamwork Graph client (`src/twg`), agent actions (`src/agents`), storage, privacy reporter.
- **`shared/`**: pure TypeScript domain logic used by the backend and the UI, with no I/O. It contains every rule that produces a finding, a verdict or a score.
- **`static/app/`**: the Custom UI. `agents/prompts/`: the agent prompts.
- **Manifest**: [manifests/judged-release-privacy.yml](manifests/judged-release-privacy.yml) is the production manifest. The other files in `manifests/` are development-environment variants, kept because tests pin them (see [manifests/README.md](manifests/README.md)). `m8-write-test` is an experiment-only variant with a write scope; it was **never** used in production.

### The deterministic engine

The engine owns every finding, verdict, score and retest result. A finding is **Confirmed** when the change and the runbook reference each other (a link or a key mention) _and_ a numbered step names what the change retires. It is **Suspected** on a text match only, and **Not assessed** when a read failed or was not possible. Agents and MCP clients call the same engine. They can explain and cite, but never create, upgrade or overrule a result. **A failed check is never a pass.**

### Simulation and verification

A rehearsal is a sequence of decisions on a simulated clock. Each consequence comes from fixed, named scenario rules derived from the finding (for example, `mc62-baseline-gap` and `mc62-fixed-runbook-same-failures`). Runs record their inputs, so the same decisions give the same outcome. The **Evidence passport** stores what was read, found and rehearsed, with a SHA-256 hash over the canonical content. **Verify** recomputes the hash and replays the saved decisions; any change is detected. Comparisons refuse to rank runs that are not like for like.

## Atlassian integrations

**Jira and Confluence.** All calls are `asUser()` GETs, so you see only what you may see. A 403 or 404 becomes "not found" with no data. Runbooks are found by CQL and read one page body at a time, with no writes.

**Teamwork Graph** (7 read-only `read:graph:*` scopes; results shown, never stored). Curated queries: `confluencePageLinkedConfluencePages`, `confluencePageContributors`, `confluencePageOwners`, `confluencePageCreator`, `atlassianUserInTeams`, `jiraWorkItemLinkedExternalPullRequests`, `jiraWorkItemLinkedExternalDeployments`. Every edge is labelled **Observed** (returned by the graph), **Inferred** (from ScenarioForge's analysis) or **Not assessed** (the query failed or did not run). Sections say when they are **partial** ("Showing the first 5 results…"). **Team membership is never treated as ownership.** On production (2026-12-20), MC-62 showed 4 linked pages, 1 person and 5 team memberships as Observed. PR and deployment queries returned a GraphQL error, shown as Not assessed. On the graph-test environment (2026-11-18) the same queries **observed** the demo pull request and its testing deployment. These links are intermittent. Evidence: [docs/twg/TWG_EXTENDED_LIVE_TEST.md](docs/twg/TWG_EXTENDED_LIVE_TEST.md).

**GitHub (via GitHub for Atlassian).** A private demo repository holds an open, unmerged PR #1, "MC-62 [DEMO] Replace LegacyAuth with NimbusID", and a manually triggered workflow that recorded one deployment to a `testing` environment (success, 12 s). **The workflow deploys no infrastructure; its only step prints a message.** It exists so Teamwork Graph has a real PR and deployment to link to MC-62. Judges don't need it.

**Rovo agents.**

| Agent                 | Actions                                                                                                          |
| --------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Recovery Investigator | `find-recovery-risks`, `get-service-readiness`, `explain-readiness`, `investigate-gaps`, `get-evidence-passport` |
| Exercise Facilitator  | `find-recovery-risks`, `prepare-rehearsal`, `explain-outcome`, `compare-rehearsals`                              |

Actions make **no model calls** and work with AI generation off. On production (2026-12-20), "What are the recovery risks for change MC-62?" returned BLOCKED with 1 confirmed finding citing step 3.

**MCP** (`rovo:mcp` server "ScenarioForge Recovery", 8 tools, the same GET actions).

| Tool                                                                                                                           | Live test                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `find-recovery-risks`                                                                                                          | **Passed from an external client on production**: 1 Confirmed, coverage 3/3    |
| `get-service-readiness`                                                                                                        | **Passed on production**: 1 Confirmed, 4 impact edges, unassessed links listed |
| `prepare-rehearsal`, `explain-outcome`, `explain-readiness`, `investigate-gaps`, `compare-rehearsals`, `get-evidence-passport` | Unit-tested and code-reviewed; not externally tested                           |

To connect: an admin enables "Expose tools to MCP-compatible apps", then you add `https://mcp.atlassian.com/forge/113a7a88-0d52-4161-b72e-791a83bd9355` to the client and sign in. Tools run as you. Evidence: [docs/M9_MCP_EXTERNAL_TEST.md](docs/M9_MCP_EXTERNAL_TEST.md), [docs/submission/BONUS_PRIZE_EVIDENCE.md](docs/submission/BONUS_PRIZE_EVIDENCE.md).

## Permissions, storage and privacy

- **13 scopes, all read-only:** `read:jira-work`, `read:jira-user`, `search:confluence`, `read:page:confluence`, `storage:app`, `report:personal-data`, and 7 `read:graph:*`. **No write scope, no egress** (`permissions.external` is absent; enforced by `test/v4Permissions.test.ts`).
- **Stored in Forge (custom entities):** rehearsal history and passports, Crisis Room event logs (rooms last 8 hours), a 15-minute per-user action cache, and AI-governance settings. All are keyed by account id, which is never logged or sent to the browser.
- **Privacy API:** a scheduled weekly report of stored account ids. Closed accounts are erased.
- Details: [docs/SECURITY_BOUNDARIES.md](docs/SECURITY_BOUNDARIES.md), [docs/privacy/PERSONAL_DATA_REPORTING.md](docs/privacy/PERSONAL_DATA_REPORTING.md).

## Testing

`npm run verify` (typecheck, lint, tests, build) was run on this snapshot on 2026-12-20 with Node 24: **root 3,114 tests passed (106 files); frontend 494 passed (51 files).** The suites cover the analysis rules, the gate, drift, the simulation and replay, passport tamper detection, permission and manifest pins, prompt-injection cases for agent output, and a privacy guard (`test/publicDocsPrivacy.test.ts`) that fails if a site host, account id or email address reaches a tracked file. Method: [docs/TESTING_STRATEGY.md](docs/TESTING_STRATEGY.md).

```sh
nvm use 24
npm ci && npm run frontend:install
npm run verify
```

## For judges

Install from the Devpost installation link as a Jira site admin. You don't need this repository or the CLI. With no data at all, open **Command center → Try the synthetic demo**. To reproduce MC-62 with your own keys, follow [docs/submission/JUDGES_INSTALLATION_GUIDE.md](docs/submission/JUDGES_INSTALLATION_GUIDE.md) and [docs/submission/DEMO_DATA_SEED.md](docs/submission/DEMO_DATA_SEED.md).

## Deploying your own copy

The manifests' `app.id` is a placeholder (`00000000-…`), so this snapshot cannot deploy to the Codegeist app. To run your own copy: `forge register` (this writes your id), `npm run frontend:build`, then `forge deploy -e development` and `forge install -e development --product jira --site <your-site>.atlassian.net`. Feature flags (`SF_STORAGE`, `SF_CRISIS`, `SF_TWG`, `SF_TWG_EXTENDED`) are Forge variables; unset features fail closed.

## Known limitations

- Rehearsal outcomes are modelled, not measured.
- Teamwork Graph coverage is partial, and PR and deployment links are intermittent.
- READY requires a runbook that declares a recovery owner and a security-controls statement.
- Suggested edits are never verified or applied automatically.
- The Crisis Room has been live-tested with one participant only.
- npm audit (2026-12-20) reports moderate advisories in transitive dependencies (`css-what`, `glob`); not yet updated.

## Acknowledgements and licence

Built on Atlassian Forge, `@forge/*` packages and the Atlassian Design System (their own licences), React, Vite, Vitest and other open-source packages under MIT, Apache-2.0, ISC, BSD, MPL-2.0 and BlueOak licences. See [docs/THIRD_PARTY.md](docs/THIRD_PARTY.md). **No licence is granted; all rights reserved.** Public visibility does not grant reuse permission; see [COPYRIGHT.md](COPYRIGHT.md).
