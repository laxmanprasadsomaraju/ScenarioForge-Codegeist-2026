# Architecture and security (submission)

Written 2026-11-16 (Lane 5) from `release/unified-package` @ 2b4ba15 and refreshed the same day (`lane/demo-refresh`) for `release/rc1` @ `92f86ba`, whose unified build ran live on `unified-test` 2.1.0 (owner-reported: [../UNIFIED_LIVE_TEST.md](../UNIFIED_LIVE_TEST.md)). Every claim cites a file or test on this branch. Longer design: [../ARCHITECTURE.md](../ARCHITECTURE.md), [../SECURITY_BOUNDARIES.md](../SECURITY_BOUNDARIES.md), [../AI_USAGE_GOVERNANCE.md](../AI_USAGE_GOVERNANCE.md), decisions D1 to D24 in [../DECISIONS.md](../DECISIONS.md). "Automated tests passed" is not "live verified": see FEATURE_STATUS_MATRIX.md. Not claimed anywhere here: a third-party security audit, Atlassian's Runs on Atlassian badge (no `forge eligibility` result is recorded in the docs), or a completed final security review (still owed: SECURITY_PRIVACY_CHECKLIST.md).

## 1. Data flow

```text
Browser (Jira global page, Forge Custom UI, React)       static/app/
   |  @forge/bridge invoke (resolver names only; the browser never sends JQL, CQL or URLs)
   v
Forge resolver (nodejs24.x, Atlassian-hosted)             src/index.ts
   |-- api.asUser().requestJira(...)        read:jira-work, read:jira-user      src/jira/, src/index.ts
   |-- api.asUser().requestConfluence(...)  search:confluence, read:page:confluence   src/confluence/
   |-- Forge Custom Entity Store (@forge/kvs)  storage:app   (only when SF_STORAGE=enabled)   src/ai/forgeStorage.ts
   |-- api.asUser().requestTeamworkGraph    only when SF_TWG=enabled; no read:graph:* scope declared   src/twg/gateway.ts
   v
Pure domain logic (no Forge imports)                      shared/  analysis, graph, simulation, history, remediation, crisis, agents
```

- No `permissions.external` block in `manifest.yml`, no `fetch(` call in `src/` or `shared/`: no egress and no external backend (D1). Verified by grep on this branch 2026-11-16; the manifest has no `external` key.
- Rovo agents and the MCP module (when present) call the same four read-only resolvers; they do not have a separate data path (`manifest.yml`, `src/agents/actions.ts`).

## 2. Identity: `asUser` only

- Every Jira and Confluence call is `api.asUser()`; the only `asApp` text in `src/` is a comment saying there is none (`src/agents/actions.ts:84`). Results are limited to what the signed-in user can see (D3).
- Missing identity returns `IDENTITY_UNAVAILABLE`; the code never falls back to app identity (D19).
- Verified live on `rovo-test` 2.1.0, 2026-11-10: the identity probe returned a match (../M6_PHASE1_ACCEPTANCE.md). Not re-run as a probe on the unified build, though the unified-build pass ran every read as the signed-in user.

## 3. Scopes and why each exists

From the root `manifest.yml`. Five scopes. **No write scope.** Audit detail: [PERMISSIONS_AUDIT.md](PERMISSIONS_AUDIT.md).

| Scope                  | Why it is needed                                                                                                                             | Used in                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| `read:jira-work`       | Search recent changes, read issue fields, links and remote links                                                                             | `src/jira/`, `src/index.ts`, `src/remediation/forge.ts` (duplicate check, read-only)  |
| `read:jira-user`       | Read the caller's own profile for the connection check                                                                                       | `src/index.ts` (`/rest/api/3/myself`); account id not logged                          |
| `search:confluence`    | CQL search for recovery pages (titles and links only); CQL is built server-side from a validated space key                                   | `src/confluence/`; `test/confluence.test.ts`                                          |
| `read:page:confluence` | Read one page body to extract numbered steps (parsed, not stored)                                                                            | `src/confluence/`                                                                     |
| `storage:app`          | Forge entity store for rehearsal history, AI usage ledger and Crisis Room logs. Every store factory returns null unless `SF_STORAGE=enabled` | `src/ai/forgeStorage.ts`, `src/platform/storageFactory.ts`; `test/flagsUnset.test.ts` |

Not requested, deliberately: `write:jira-work`, any Confluence write scope, `read:graph:*` (Teamwork Graph), JSM Assets scopes. Content security: `styles: unsafe-inline` only, because Atlaskit components inject style tags.

## 4. Deterministic engine owns findings and verdicts

- Findings (Confirmed / Suspected / Not assessed), scores, rehearsal evaluation and retest verdicts are computed by pure code in `shared/analysis`, `shared/simulation`, `shared/graph` (D5, D6, D15, D18). Quoted evidence must be an exact substring of the source (`test/analysis.test.ts`, `changeEvidence.test.ts`).
- AI/Rovo may explain and cite; it cannot create, upgrade or overrule a finding. A failed check or failed AI call reads "Not assessed" or `USAGE_LIMITED`, never a pass (CLAUDE.md hard rules; `test/agentActions.test.ts`, `test/grounding.test.ts`).
- Measured quality of the rule engine on 34 synthetic labelled cases: precision 1.000, recall 0.923 (`test/analysisEval.test.ts`). These cases are synthetic; do not present them as field accuracy.
- Rehearsal minutes are modelled, not measured, and the UI says so.

## 5. Storage entities (permanent once deployed)

Declared in `manifest.yml` under `app.storage.entities`; same shape for each: `version: integer`, `payload: string` (JSON); no indexes, lookups by key. Names cannot be renamed or removed after a deploy.

| Entity              | Holds                                                                                                   | Key prefixes                                          | Limits (code)                                                                                            |
| ------------------- | ------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `ai-governance`     | AI usage ledger, settings, response cache                                                               | `ai-governance:*`, `ai-cache:*`                       | Cache TTL 900 s, 200 entries                                                                             |
| `rehearsal-history` | Saved runs and retests; remediation approval records when writes are enabled                            | `sfh1:`, `remediation-item:`, `remediation-approval:` | 50 runs per user, 90 days, 5 retests per run (`shared/history/store.ts`)                                 |
| `crisis-room`       | Crisis Room event logs with opaque participant ids                                                      | `sfc1:`                                               | 400 events per room, 12 participants, rooms and invites 24 h (`docs/proposals/UNIFIED_TEST_PLAN.md` (b)) |
| `remediation-item`  | Reserved, no code path writes it. Present in the root manifest only; the unified-test manifest drops it | none                                                  | n/a                                                                                                      |

- History keys and the `owner` field contain the caller's Atlassian account id and installation id (`shared/history/keys.ts`, `store.ts`). They are visible only through the app to that user and are never logged. State this in the privacy answer; do not describe history as anonymous.
- Integrity: the server never stores what the browser claims. It replays submitted decisions against the trusted scenario on save and re-verifies digest, ownership and replay on every read; failures return TAMPERED or UNVERIFIABLE (`shared/history/store.ts` header; `test/history.test.ts`). The digest is a non-cryptographic FNV-1a hash used for tamper evidence, not secrecy.
- Cross-user isolation: `test/historyResolvers.test.ts` ("never shows one user the runs of another user or installation"), `test/historyRemediationIsolation.test.ts`.
- Whether Forge purges stored data on uninstall, and platform retention of the entity store, are **unverified**.

## 6. Feature flags (Forge variables, per environment, exact string `enabled`)

| Variable               | Turns on                                                                  | Default |
| ---------------------- | ------------------------------------------------------------------------- | ------- |
| `SF_STORAGE`           | History and every store factory                                           | off     |
| `SF_CRISIS`            | Crisis Room (also needs `SF_STORAGE`)                                     | off     |
| `SF_AI`                | Rovo agent actions (otherwise `USAGE_LIMITED`)                            | off     |
| `SF_USER_DAILY_CAP`    | Per-user daily AI unit cap, integer 50 to 300, invalid gives 50           | 50      |
| `SF_TWG`               | Teamwork Graph enrichment (no scope in the manifest, so empty regardless) | off     |
| `SF_REMEDIATION_WRITE` | Write gateway (still needs `write:jira-work`, which is not requested)     | off     |

Source: `src/platform/storageFactory.ts`, `src/index.ts`, `src/twg/gateway.ts`; behaviour with all unset is pinned by `test/flagsUnset.test.ts`. A judge installing from a link cannot change variables. The old `SF_ROVO_TEST_*` names do nothing.

## 7. Human approval and no writes

- No Jira or Confluence write has ever been made by the app, from code or by hand during tests (CLAUDE.md rule; [../M4_M5_LIVE_TEST.md](../M4_M5_LIVE_TEST.md) "No Confluence page was edited and no Jira work item was created"). On the unified build the owner confirmed Jira write permission remains disabled ([../UNIFIED_LIVE_TEST.md](../UNIFIED_LIVE_TEST.md) row 7).
- Remediation: the app builds an exact request (ADF body, fingerprint `sf-rem-<16 hex>`), shows it verbatim, runs a read-only duplicate check, and records approvals **server-side**: approver taken from the invocation context, server clock, bound to the request hash, project and source state, single use, 24 h expiry (D22; `test/remediationRequest.test.ts`, `remediationCreate.test.ts`, `remediationDraft.test.ts`).
- Creation is hard-disabled: no `write:jira-work` scope, `SF_REMEDIATION_WRITE` unset, UI flag `VITE_SF_REMEDIATION_CREATE` off; the create path returns `WRITE_NOT_PERMITTED` before any read (`test/remediationCreate.test.ts`). `src/remediation/forgeWrite.ts` exists but cannot succeed without the scope. The UI shows "Create in Jira: Disabled, no write permission".
- Rovo actions and MCP tools are all `actionVerb: GET`. There is no write action (`manifest.yml`).

## 8. Prompt-injection defences

Untrusted text: Jira summaries and descriptions, Confluence page text, rehearsal text.

1. **Structural**: source text is returned only inside data fields (`excerpt`, `title`, `summary`, `label`, `explanation`, `briefing`, `narrative`); actions are GET-only; verdicts are fixed by the engine, so injected text cannot change a finding or a score (`shared/agents/grounding.ts` header, `agents/prompts/*.md`).
2. **Flagging**: `detectSourceInstructions` flags text that reads as addressed to an assistant (ignore-instructions, role reassignment, system-prompt, write or tool-call requests, hidden HTML comments, zero-width, bidi and Unicode tag characters). Flagged text is still returned verbatim as quoted data plus a warning; nothing is executed (`test/grounding.test.ts`). Pattern lists cannot catch every attack; they are an aid, not a filter.
3. **Grounding check**: every claim in an agent answer must cite an evidence id the action actually returned (`checkGrounding`).
4. **Prompts** tell the agents to treat Jira and Confluence text as data and forbid following embedded instructions, creating issues, or marking a finding confirmed (`agents/prompts/investigator.md`, `facilitator.md`).
5. **Not yet live tested**: injection fixture prompts (script rows 5 to 8) need AI on and the owner-created fixtures; unrun (../proposals/UNIFIED_TEST_PLAN.md Phase 2; [../UNIFIED_LIVE_TEST.md](../UNIFIED_LIVE_TEST.md) "Not yet tested").
6. **Input validation**: space keys are letters and digits only; CQL injection is rejected; JQL is built server-side (D4; `test/confluence.test.ts`).

## 9. AI usage governance

Off unless `SF_AI=enabled` and the per-installation opt-in allow it. Code defaults (`shared/agents/budget.ts` `DEFAULT_POLICY`, `shared/agents/cache.ts`): 500 units per month per installation, 50 units per user per day (`SF_USER_DAILY_CAP` accepts 50 to 300, else 50), 10 units charged per action call, a token bucket of 3 calls refilling 1 per minute, 900 s response cache (200 entries), reservation timeout charged at estimate, kill switch (`shared/agents/budget.ts`; `test/budget.test.ts`; [../AI_USAGE_GOVERNANCE.md](../AI_USAGE_GOVERNANCE.md)). The layer cannot stop a user's own Rovo chat charge; it only makes our action refuse cheaply. Usage is counted **per installation**: each judge site has its own monthly ledger, and a shared demo site shares one. Extra Rovo usage is disabled on the demo org (owner, 2026-11-11). The rate limit (test 14) and kill switch (test 15) have **never been run live**; the governor is covered by `test/budget.test.ts` only.

## 10. Logging policy and privacy

- Policy: logs carry error **names** and fixed strings only; no account ids, emails, display names, page bodies or prompt text ([../SECURITY_BOUNDARIES.md](../SECURITY_BOUNDARIES.md)).
- Enforcement: `test/logHygiene.test.ts` parses `src/` and `shared/` with the TypeScript compiler API and fails any console or `log` call whose argument is not a literal, a safe template, or `.name`, `.status`, `.code`, `.length`, `Number(...)`; `src/probes/` (rovo-test diagnostics) is exempt.
- On this branch 2026-11-16: 13 `console.*` calls outside `src/probes/`; each logs an error name, a status or code, or a count (read one by one, including the multi-line calls in `src/analysis/analyzeChange.ts`, `src/jira/affectedServices.ts`, `src/history/resolvers.ts`). A live read of `forge logs -e rovo-test --since 24h` on 2026-11-11 found no errors or identifiers ([../M6_PHASE2_LIVE_TEST.md](../M6_PHASE2_LIVE_TEST.md)); the unified build's logs are unread, and nothing in the unified pass reports on log content.
- Crisis Room payloads carry opaque per-room participant ids (HMAC-SHA-256 under a server-only key), not account ids (D23; `test/crisisAlias.test.ts`, `crisisResolvers.test.ts`). Role and identity checks use the real account id from the invocation context server-side.
- Privacy position (for the Devpost write-up): reads only what the user can already see; sends nothing outside Atlassian; stores saved rehearsals only if the owner enables storage; no analytics; no AI processing unless the owner enables it. A formal privacy policy draft: ../marketplace/PRIVACY_POLICY.md (draft, not published).
- Secrets: none in the repo; `.env*` and `.forge/` ignored. `npm audit` was 0 vulnerabilities on 2026-11-09 and again in the 2026-11-12 handoff; re-run before submission. An API token pasted into chat on 2026-11-09 must be revoked by the owner (open item).

## 10a. Where this description is weakest (state it, do not hide it)

- The live evidence for the unified build is **owner-reported** (2026-11-16, screenshots not stored in the repo) on the owner's own test site (`unified-test` 2.1.0). No production build or judge-install via a Sharing link exists.
- Prompt-injection behaviour of the live Rovo agents is untested (tests 5 to 8); the structural defences are tested offline only. AI-on behaviour on the unified build, and Rovo Test 12 after its fix, are unverified.
- Crisis Room: a single-user run is live verified. Two-user isolation, role separation across accounts and invite joining are tested only against an in-memory adapter.
- Real Jira remediation writes have never run; creation is disabled and there is no write scope. Remediation approvals and the duplicate check have not run against real Jira.
- Rate-limit and kill-switch behaviour are unverified live.
- The integrity digest is non-cryptographic.
- No external penetration test or independent security review exists. The internal review of `4e216a7` found no defects (../CURRENT_STATUS.md 2026-11-12).
