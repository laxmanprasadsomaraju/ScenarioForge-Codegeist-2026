# Decisions

## D1. Forge-hosted only, no external backend (2026-11-09)

Forge hosts the UI and functions. No Docker, database or third-party hosting for M0/M1. Keeps Runs on Atlassian eligibility and avoids running costs.

## D2. TypeScript with a shared domain package (2026-11-09)

`shared/` holds the domain model, API contract and simulation engine, imported by the resolver (Forge bundler) and the UI (Vite alias `@shared`). One definition of every entity, tested once.

## D3. Jira calls run `asUser` (2026-11-09)

Permission-safe by default: the app cannot show anything the user could not already browse. `asApp` will be considered only for specific background jobs, documented when introduced.

## D4. The browser never sends JQL (2026-11-09)

The resolver accepts enum values and builds the query, removing JQL injection and over-broad queries.

## D5. Deterministic simulation engine (2026-11-09)

Consequences are authored scenario data; the engine is pure (no clock reads, randomness or AI). AI may later draft scenarios or explain results, but never decides what an action does.

## D6. Unknown is a first-class state (2026-11-09)

`FindingConfidence` includes `unknown`; objectives stay `pending` until the clock passes them. The Overview shows "Not assessed" rather than any score.

## D7. Dependency overrides instead of `npm audit fix --force` (2026-11-09)

The suggested fixes downgraded `@forge/api` to 6.x and `@forge/bridge` to 5.x. Instead we pin patched transitive versions with `overrides` (`glob` ^14.0.4, `minimatch` ^11.0.5, `prosemirror-view` ^1.42.3) and verify with tests, lint and build. Review on every Forge SDK upgrade.

## D8. TypeScript 6.0, React 18.3, Vite 8 (2026-11-09)

TypeScript 7 is not yet supported by typescript-eslint. React 18.3 is the most widely tested Atlaskit peer. Vite 8 replaces the template's Vite 5 (removes the esbuild dev-server advisory and the CJS warning).

## D9. Hallmark custom design route, app-screen scope (2026-11-09)

Design follows Hallmark's floor and app-screen rules with an idea of our own (the incident clock) rather than a dealt theme. Host ADS tokens for ground, ink and status colours so the app matches Jira in light and dark; one forge-copper accent. See DESIGN.md.

## D10. In-app navigation synced with Forge history (2026-11-09)

Eight destinations in a sidebar (collapses to a menu under 60rem). The current screen lives in Jira's URL via `view.createHistory()`.

## D11. Dev-only preview fixtures (2026-11-09)

`@forge/bridge` throws on import outside Jira, so local visual review uses a bridge stub (only for `vite serve` with `SF_PREVIEW=1`) and fixture data (only when `import.meta.env.DEV`). A banner marks the preview, and CI fails if fixtures reach the production bundle.

## D12. Repo-local Git identity (2026-11-09)

The machine's global Git identity is an employer account. This repo uses a local identity with the personal GitHub no-reply email.

## D13. Four development lanes with worktree isolation (2026-11-09)

Lane A (integrations, owns `manifest.yml` and root package files), Lane B (UI, owns `static/app` package files), Lane C (simulation engine, pure modules in `shared/simulation`), Lane D (bonus research). Each lane ran as a separate agent in its own git worktree and branch; only the lead merges, through `integration/lanes-1`, and only the lead deploys. Shared contracts in `shared/domain/types.ts` are owned by the lead.

## D14. Confluence scopes held from deployment (2026-11-09)

Lane A's Confluence code is merged but not deployed. The scopes make a major version requiring admin re-approval and per-user consent, and the demo site's Confluence availability and the Jira-to-Confluence compatibility declaration are unverified. The development install stays on the M1 build until the owner approves.

## D15. Retest verdicts are rule-based and conservative (2026-11-09)

A gap is `resolved` only if the retest actually followed the procedure that had the gap, that step was effective, and the tied objectives were met. A retest that avoids the procedure is `inconclusive`, even with every objective met. The UI shows the procedure's assessment before and after, not just objectives, because an objective can be met in both runs.

## D16. Contract-change proposals pending (2026-11-09)

Proposed by lanes, not yet applied to `shared/domain/types.ts`: `remediatedFrom` on scenarios and `scenarioFingerprint` / `appliedRemediationIds` on sessions (Lane C, needed for M5 persistence); an optional `path` on `EvidenceReference` and confidence on `RecoveryStep.dependsOn` (Lane A); `'teamwork-graph'` as an evidence kind (Lane D). To be decided when M5 persistence starts, with tests.

## D17. `storage:app` scope added on branch; not deployed until owner approval (2026-11-10)

Lane A2 added `@forge/kvs` 2.1.2, the `ai-governance` custom entity and the `storage:app` scope so the usage governor and response cache have a Forge-backed `StorageAdapter` (`src/ai/forgeStorage.ts`). `forge lint` reports that the scope change triggers a major version upgrade, which needs admin re-approval. The owner has not approved it, so the change stays on the branch: no `forge deploy` or `forge install`, and no resolver uses the governor yet. Deploying it also creates an entity whose attributes cannot be deleted later. Before AI actions ship, check on a development deploy the undocumented failed-condition error and that `notExists()` permits create-only writes (AI_USAGE_GOVERNANCE.md §8).

## D18. "Not assessed" when a change names nothing to check (2026-11-10)

A change with no recognised retirement, replacement, migration, rename, disable or upgrade is `not-assessed`, not `no-findings`. `no-findings` only follows a real search and read of runbooks. Confirmed live on MC-63 and MC-42. Also accepted: runbooks read without numbered steps give `not-assessed`. M3 contract additions: `ChangeAnalysis.change`, `AnalysisCoverage.pagesChecked`, `ChangeRecoveryFinding.pageWebuiPath`. Deferred: a partial-scope flag on subjects and coded not-assessed reasons.

## D19. M6/M8 foundations as built (2026-11-10)

- Action identity: a missing or unusable user identity returns `IDENTITY_UNAVAILABLE`; there is no app-level gateway (supersedes M6_PLAN §3.1 "INVALID_INPUT"). Whether Rovo actions can call Jira as the user is unverified until the `whoami-probe` spike (docs/M6_DEPLOYMENT_READINESS.md §1.4); if it fails, M6 actions ship disabled.
- Budget refusals return `USAGE_LIMITED` (never "not assessed"), with `retryAfterSeconds` only from the governor's own calculation (rate window or monthly reset); a governor that cannot be reached returns `GOVERNANCE_UNAVAILABLE` and fails closed (supersedes M6_PLAN §3.1). Every result states that Rovo chat credits are charged outside ScenarioForge's guard.
- Rehearsal history: one entity with `version` + `payload` only, per-user index inside the payload, no separate `rehearsal-fix` entity; records are recomputed on save and re-verified on every read. Tamper detection proves consistency, not authenticity (an HMAC secret would need approval).
- M8 idempotency label is `sf-rem-<16 hex>` from change + finding + fix (stable across summary edits), with the fixed label `scenarioforge-remediation` (supersedes M8_PLAN §2–3 `sf-<draftHash>`). Approval is a SHA-256 over the exact draft; `checkApproval` order is missing → wrong-approver → stale → valid.
- Still before any real write: ADF description hashed as sent, absolute links built server-side, server-side approval re-check and storage (needs `storage:app`), `write:jira-work` approval.

## D20. Saved generated rehearsals compare content, not retrieval time (2026-11-10)

The server rebuilds a generated rehearsal as the user before saving it. Its exact fingerprint includes each evidence `retrievedAt`, which always differs from the browser's copy, so browser and server compare `rehearsalContentFingerprint` (the scenario without `retrievedAt`). If the content matches, the server stores its own rebuilt scenario with its exact fingerprint; any change to the change text or runbook step is rejected (SCENARIO_MISMATCH). Reads re-check, as the user, that the change is still visible; a 403/404 hides the record.

## D21. Remediation-item is a key prefix, not an entity (2026-11-11)

The planned `remediation-item` storage entity is dropped. Remediation records use the key prefix `remediation-item:` inside the existing `rehearsal-history` entity, so no manifest entity change is needed. Tests (`test/historyRemediationIsolation.test.ts`, `test/manifestVariants.test.ts`) prove history cannot read, list, prune or overwrite these keys.

## D22. Approvals are server-issued (2026-11-11)

The browser no longer sends approver, approval time or approval age. `approveRemediation` takes the approver from the Forge invocation context, stamps the server clock, rebuilds the draft server-side and stores the approval under `remediation-approval:<sfa-id>` in `rehearsal-history`, bound to request hash, project and source state, valid 24 h. Create accepts only the approval id. Account ids stay in storage and never reach a client payload. Supersedes the browser-supplied approval in D19.

## D23. Crisis participants use opaque ids (2026-11-11)

Crisis Room client payloads use opaque per-room `participantId` values; `assign-role` and `hand-off-command` take `participantId` / `toParticipantId`. Account ids are not sent to the browser.

## D24. Manifest variants are undeployed files (2026-11-11)

`manifests/judged-release.yml`, `m7-test.yml` and `m8-write-test.yml` document the minimal manifests each target would need. They are never deployed from this branch; the root `manifest.yml` is unchanged. `test/manifestVariants.test.ts` checks each variant's entities against what the real storage factories can reach under its flags. Deploying any of them needs owner approval for that environment.

## D25. Root manifest still declares the `remediation-item` entity (OPEN, owner decision, 2026-11-16)

D21 dropped `remediation-item` as a storage entity: remediation records are key prefixes (`remediation-item:`, `remediation-approval:`, `remediation-aidx:`) inside the existing `rehearsal-history` entity. The root `manifest.yml` nevertheless still declares a `remediation-item` entity ("Reserved: no code path writes it"), while `manifests/unified-test.yml`, `m7-test.yml` and `m8-write-test.yml` omit it. Storage entities are permanent once deployed, so deploying the root manifest to any environment would create one the code never uses. `release/rc1` did **not** change the manifest (hard rule). Owner decision needed before any production or judged-build deploy: remove the entity from the root manifest (a manifest change needing approval) or deploy a variant that omits it. Recorded, not decided.

## D26. Approval index key prefix (2026-11-16)

Per-person approval bookkeeping uses `remediation-aidx:<first 32 hex of SHA-256(account id)>` inside `rehearsal-history`, holding approval ids and server times only; no account id appears in a key or a payload. `test/historyRemediationIsolation.test.ts` proves history cannot read, list, prune or overwrite it and that its key space is disjoint from history (`sfh1:`), crisis (`sfc1:`), `remediation-item:` and `remediation-approval:` keys, including for hostile ids. Pruning deletes only `remediation-approval:` keys built from ids that match the approval id pattern.

## D27. Judged release scope and flags (owner, 2026-11-18)

Owner's own decisions: the judged manifest includes Crisis Room (`crisis-room` entity), Rovo agents, MCP, storage, and the Teamwork Graph scopes, with the five extended graph scopes added only after approval and live verification on graph-test (recorded in docs/twg/TWG_EXTENDED_LIVE_TEST.md, 2026-11-18). Flags planned: `SF_STORAGE`, `SF_CRISIS`, `SF_TWG`, `SF_TWG_EXTENDED` enabled; `SF_AI` unset at launch. No remediation-item entity, no write scope, no egress. Production deploy, production variables, sharing link and Marketplace each need separate owner approval.

## D28. READY policy: declared ownership and documented security controls (ACCEPTED by the owner, 2026-11-18)

Status: accepted. Owner's own message (2026-11-18): "Approve and record D28, preserving the distinction between declared and identity-verified recovery ownership." A **declared** recovery owner (quoted from the runbook) is sufficient ownership evidence for READY. It is always labelled "declared in runbook, not identity-verified" and is never presented as an identity-verified owner; no identity-verified ownership source exists in this build.

The readiness gate keeps the order BLOCKED > UNKNOWN > NEEDS REVIEW > READY, and READY still needs every input assessed and clean. Ownership and security were always "not assessed" live, so READY was unreachable. Proposal (`shared/readiness/declarations.ts`, `READY_POLICY` in `shared/readiness/gate.ts`):

- **Recovery owner** is clean only when every runbook read for the change has an explicit `Recovery owner:` (or `Runbook owner:`) line or Page Properties-style table row naming a team or role, and a `Last reviewed:` date within 180 days. It is shown as "declared in runbook, not identity-verified", quoted verbatim. Stale or undated: review. Missing on any page: not assessed. Placeholders (TBD, n/a) and emails/mentions do not count. Page creator, owner, contributors, Teamwork Graph roles and team membership never count.
- **Security controls** are clean only when every runbook read has an explicit `Security controls preserved:` line naming a recognised control (MFA, break-glass, audit logging, least privilege, SSO, encryption, approval/change control, key rotation). A `Security controls bypassed:` line is blocking. A security keyword in a finding without such a statement is review, never clean.
- Source: the runbook text `analyzeChange` already read (observed through the engine, `observeRunbooks`), so no new API call, scope, egress, entity or write. A saved rehearsal's security objective is not used yet.
