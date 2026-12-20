# Judged release package (final)

Refreshed 2026-11-18 on `final/release-docs` (from `v4/integration` @ `c759c62`). This version **supersedes** the earlier recipe written on `twg-intel/release`; the sections it replaced are folded in below, nothing else carries the old text. **Nothing here is approved or has been run.** Every deploy, variable and distribution step is the owner's, approved in the owner's own words and recorded in ../AGENT_HANDOFF.md. Approvals are never inferred from a lead or another agent.

## 1. What the judged build is

Manifest: [`manifests/judged-release.yml`](../../manifests/judged-release.yml), pinned by `test/judgedReleaseManifest.test.ts` and `test/manifestVariants.test.ts`.

| Item     | Value                                                                                                                                                                                                                                                                                                                                   |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scopes   | 12: `read:jira-work`, `read:jira-user`, `search:confluence`, `read:page:confluence`, `storage:app`, `read:graph:page:confluence`, `read:graph:user:atlassian`, `read:graph:team:atlassian`, `read:graph:issue:jira`, `read:graph:pull-request:external`, `read:graph:deployment:external`, `read:graph:design:external`. No write scope |
| Egress   | None (`permissions.external` absent)                                                                                                                                                                                                                                                                                                    |
| Modules  | `global:fullPage`; two `rovo:agent` (Recovery Investigator, Exercise Facilitator); eight read-only `GET` actions with eight functions plus `resolver`; one `rovo:mcp` server (ScenarioForge Recovery) exposing the same eight actions as tools                                                                                          |
| Entities | `ai-governance`, `rehearsal-history`, `crisis-room`. No `remediation-item`. Evidence passports reuse `rehearsal-history` (no new entity)                                                                                                                                                                                                |
| Runtime  | `nodejs24.x`; Jira required, Confluence optional                                                                                                                                                                                                                                                                                        |

### 1.1 Manifest consistency check (4.0 actions), 2026-11-18

Checked `manifests/judged-release.yml` against the root `manifest.yml` at `c759c62`:

- The four 4.0 actions (`explain-readiness`, `investigate-gaps`, `compare-rehearsals`, `get-evidence-passport`) and their functions (`fn-explain-readiness`, `fn-investigate-gaps`, `fn-compare-rehearsals`, `fn-evidence-passport`) are present in both, and all four are listed as `rovo:mcp` tools in both.
- The `modules:` blocks are identical (comments ignored).
- The only differences are the intended ones: the judged manifest has the 12 scopes (root has the 5 non-graph scopes) and its own header and compatibility comments.

**Gap list for the lead: none.** No manifest was edited by this lane.

### 1.2 Owner decisions this package relies on

- [D27](../DECISIONS.md) (owner, 2026-11-18): Crisis Room, Rovo agents, MCP, storage and the Teamwork Graph scopes are in the judged manifest; five extended graph scopes only after the graph-test verification ([../twg/TWG_EXTENDED_LIVE_TEST.md](../twg/TWG_EXTENDED_LIVE_TEST.md), 2026-11-18); `SF_AI` unset at launch.
- [D28](../DECISIONS.md) READY policy (owner, 2026-11-18): **accepted**. A declared recovery owner counts and is always shown as "declared in runbook, not identity-verified"; no identity-verified ownership source exists.
- **Entities are permanent once deployed to production.** Graph scopes need org-admin consent; any later scope change is a major version with re-consent, so this set is fixed before the Sharing link exists.

## 2. Build recipe (lead and owner)

1. Source: branch `<owner: branch>` at `<owner: SHA>`. Record both in the handoff.
2. Clean checkout; `source ~/.nvm/nvm.sh && nvm use 24` (`node -v` is 24.x).
3. `npm ci && npm run frontend:install`.
4. `cp manifests/judged-release.yml manifest.yml` on a `deploy/production-<date>` branch only (never committed to a shared branch).
5. `npm run verify` **after** the swap, so `static/app/build` matches the deployed manifest.
6. Gates: `npx prettier --check .`; `npx vitest run test/publicDocsPrivacy.test.ts test/judgedReleaseManifest.test.ts`; `forge lint -e production` 0 errors; build fixture grep (no `previewFixtures`, `PREVIEW-14`, `bridgeStub`, `crisisPreview`, no `data:` image URIs); `npm audit` 0.

## 3. Production variable plan (D27; not set)

| Variable                                | Plan      | Note                                                                                                                                                          |
| --------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SF_STORAGE`                            | `enabled` | History, passports, governance ledger                                                                                                                         |
| `SF_CRISIS`                             | `enabled` | Needs `crisis-room` entity (declared)                                                                                                                         |
| `SF_TWG`                                | `enabled` | Page people; needs org-admin consent                                                                                                                          |
| `SF_TWG_EXTENDED`                       | `enabled` | Team memberships, engineering links                                                                                                                           |
| `SF_AI`                                 | **Unset** | All eight agent actions make no model call and run with AI off (identity enforced, output bounded, read-only). AI governance applies only if AI is turned on. |
| `SF_USER_DAILY_CAP`                     | Unset     | Only with `SF_AI`                                                                                                                                             |
| `SF_REMEDIATION_WRITE`, `SF_IDENTITY_*` | Unset     | No write scope anyway                                                                                                                                         |
| `SF_ROVO_TEST_AI`                       | Never set | Hard rule                                                                                                                                                     |

## 4. Owner approval gates, in order

Each gate needs its own message from the owner naming the environment and action. Record each in the handoff before running it.

| #   | Gate                                                                                                      | Status                       |
| --- | --------------------------------------------------------------------------------------------------------- | ---------------------------- |
| G0  | Accept D28 READY policy (or decide to ship it as "proposed")                                              | Done (2026-11-18)            |
| G1  | Choose release SHA (after `3.8.0` live checks)                                                            | Pending                      |
| G2  | `forge deploy -e production` of the judged manifest (never omit `-e`)                                     | Not approved                 |
| G3  | Install on the owner's production site; an **org admin** consents to the graph scopes                     | Not approved                 |
| G4  | `forge variables set -e production` per section 3                                                         | Not approved                 |
| G5  | Developer console > Distribution > **Sharing**, Jira and Confluence; copy the link once, never regenerate | Not approved; no link exists |
| G6  | Fresh-site install by a second site (FRESH_SITE_INSTALL.md)                                               | Not started                  |
| G7  | Devpost submission (DEVPOST.md)                                                                           | Not started                  |

Never submit this app to Marketplace (a listing blocks installation-link sharing; MARKETPLACE_READINESS.md).

## 5. Rollback

- Code: redeploy the previous production SHA (owner approval). Deployed entities and scopes cannot be removed.
- Feature: unset `SF_TWG`, `SF_TWG_EXTENDED`, `SF_CRISIS` or `SF_STORAGE`; features fail closed to "not enabled" / Not assessed.
- During judging: do not regenerate the link, uninstall judge sites, or change scopes.

## 6. Feature evidence (status vocabulary from CLAUDE.md)

| Feature                                                                          | Status                                                                                                                         |
| -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Core journey on MC-62 (detect, finding, impact path, rehearsal, retest)          | Live verified (owner-reported, `unified-test`, 2026-11-16; [../UNIFIED_LIVE_TEST.md](../UNIFIED_LIVE_TEST.md))                 |
| History with Session ID, Help & Guides                                           | Live verified (`unified-test`)                                                                                                 |
| Rovo agents (Investigator MC-62, Facilitator saved run)                          | Live verified at user level (owner-reported); invocation record not checked                                                    |
| Teamwork Graph: page contributors / people                                       | Live verified (`graph-test`, 2026-11-17 / 2026-11-18)                                                                          |
| Teamwork Graph: person → 5 team memberships (membership, not ownership; partial) | Live verified (`graph-test` 3.3.0–3.5.0, 2026-11-18)                                                                           |
| Teamwork Graph: linked pages, PRs, deployments, designs                          | Live verified (empty): no integration connected                                                                                |
| Crisis Room                                                                      | Automated tests passed; single-user only; **multiplayer not live verified**                                                    |
| MCP (original four tools)                                                        | Owner-run, log-corroborated tests on an isolated test environment (mcp-test); not verified from an independent external client |
| 4.0 readiness gate (MC-62 BLOCKED on step-3 gap)                                 | Automated tests passed; Deployed (graph-test `3.8.0`, final); not live verified                                                |
| 4.0 runbook drift with provenance (`authctl failover --target nimbusid`)         | Automated tests passed; Deployed; not live verified. The edit is "Suggested edit, not verified"                                |
| 4.0 digital twin presets (incl. `mc62-fixed-runbook-same-failures`)              | Automated tests passed; Deployed; not live verified                                                                            |
| 4.0 rehearsal comparison (like-for-like rules)                                   | Automated tests passed; Deployed; not live verified                                                                            |
| 4.0 evidence passport                                                            | Automated tests passed; Deployed; not live verified                                                                            |
| 4.0 Teamwork Graph explore UI, navigation                                        | Automated tests passed; Deployed; not live verified (the underlying graph data is live verified, above)                        |
| 4.0 Rovo/MCP actions (4 new)                                                     | Automated tests passed; Deployed; not live verified                                                                            |
| Remediation write to Jira                                                        | Not claimed: no write scope; preview only                                                                                      |
| Production deploy, sharing link, fresh-site install, demo records                | Not started                                                                                                                    |

## 7. Go / no-go checklist

| Item                                                                        | Current status                                                                            |
| --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `npm run verify` green and prettier clean on the release SHA                | Automated tests passed on `fe62651` (root 3077 / frontend 461); re-run on the release SHA |
| Judged manifest matches root modules; 12 scopes; no write, no egress        | Checked 2026-11-18 (section 1.1)                                                          |
| `forge lint -e production` 0 errors                                         | Not run for production                                                                    |
| Privacy guard passes; no hostnames, ids, emails, names in docs or video     | Passes in CI; video not recorded                                                          |
| D28 READY policy accepted by owner                                          | Done (2026-11-18)                                                                         |
| 4.0 live checks on graph-test `3.8.0` with dated entry                      | Not started (blocks 4.0 claims)                                                           |
| Production deploy (G2), install with org-admin consent (G3), variables (G4) | Not approved                                                                              |
| Sharing link (G5)                                                           | Not approved; no link                                                                     |
| Fresh-site install recorded (G6)                                            | Not started                                                                               |
| Video recorded per VIDEO_SCRIPT.md                                          | Not started                                                                               |
| Devpost text final per DEVPOST.md, held claims removed or dated             | Draft                                                                                     |
| Marketplace: not submitted                                                  | Holds                                                                                     |

**Go** requires every row above Done except 4.0 live checks; if those are missing, ship with 4.0 claims held (DEVPOST section "4.0") and the video fallbacks.

## 8. What to say and not say

Say: read-only as the user; no egress; deterministic findings, AI only explains; synthetic demo data labelled `[DEMO]`; Teamwork Graph shows the people behind a runbook and the teams they are members of.

Do not say: that ScenarioForge writes to Jira or Confluence; that Teamwork Graph shows owning teams or real PRs, deployments or designs; that a team ran a live multi-person Crisis Room; that MCP is verified from an external client; that rehearsal minutes are measured outages; that MC-62 is READY; that the drift edit is verified; that the runbook-fix comparison is anything but modelled; that any 4.0 feature is live verified before its dated entry; anything "production verified" before G6.
