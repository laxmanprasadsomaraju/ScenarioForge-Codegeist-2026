# Permissions audit

Rewritten 2026-11-16 (Lane 5) from the root `manifest.yml` and `manifests/unified-test.yml` on `release/unified-package` @ 2b4ba15. The earlier version audited `integration/lanes-1` @ `7a52db8` and several branches; it said "no write code path exists in `src/`", which is stale (see Writes). Why each scope exists: [ARCHITECTURE_AND_SECURITY.md](ARCHITECTURE_AND_SECURITY.md) section 3.

## Scopes by manifest

| Scope                                                                                | `development` (M1, older) | `confluence-test` (older builds) | root `manifest.yml` / `unified-test.yml` (this branch) | `graph-test` (planned) | Write path (planned) |
| ------------------------------------------------------------------------------------ | ------------------------- | -------------------------------- | ------------------------------------------------------ | ---------------------- | -------------------- |
| `read:jira-work`                                                                     | yes                       | yes                              | yes                                                    | yes                    | yes                  |
| `read:jira-user`                                                                     | yes                       | yes                              | yes                                                    | yes                    | yes                  |
| `search:confluence`                                                                  | no                        | yes                              | yes                                                    | yes                    | yes                  |
| `read:page:confluence`                                                               | no                        | yes                              | yes                                                    | yes                    | yes                  |
| `storage:app`                                                                        | no                        | no                               | **yes**                                                | no                     | yes                  |
| `read:graph:issue:jira`, `read:graph:component:compass`, `read:graph:team:atlassian` | no                        | no                               | **no**                                                 | yes (not approved)     | no                   |
| `write:jira-work`                                                                    | no                        | no                               | **no**                                                 | no                     | yes (not approved)   |

No `permissions.external` (no egress) in any manifest. Content security: `styles: unsafe-inline` (Atlaskit runtime styles).

Modules on this branch (root): one `global:fullPage`, five functions, two `rovo:agent`, four `action` (all `actionVerb: GET`), one `rovo:mcp` (four tools, **root manifest only**; `unified-test.yml` omits it), resource `agent-prompts`. Entities: root declares four (`ai-governance`, `rehearsal-history`, `crisis-room`, `remediation-item`); `unified-test.yml` declares three. A test asserts the two differ by exactly those two removals (`test/unifiedTestManifest.test.ts`).

## What each scope allows, where it is used, risk

| Scope                               | Allows                                          | Used by (code)                                                                                                                                 | Risk                                                                                                                          |
| ----------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `read:jira-work`                    | Read issues, fields, links the user can see     | `src/index.ts` (`/rest/api/3/search/jql`, `/issue/{key}`, `/remotelink`, `/field`); `src/remediation/forge.ts` (duplicate check, `serverInfo`) | Low. All calls `asUser()`; no `asApp` Jira calls                                                                              |
| `read:jira-user`                    | Read the calling user's profile                 | `src/index.ts` `/rest/api/3/myself` (connection check)                                                                                         | Low. Account id is not logged                                                                                                 |
| `search:confluence`                 | CQL search of content the user can see          | `src/index.ts` `/wiki/rest/api/search`; CQL built from a validated space key (`test/confluence.test.ts`)                                       | Low. Injection blocked by validation                                                                                          |
| `read:page:confluence`              | Read one page body                              | `src/index.ts` `/wiki/api/v2/pages/{id}`                                                                                                       | Low. Body is parsed for steps, not stored                                                                                     |
| `storage:app`                       | App-owned entity store                          | `src/ai/forgeStorage.ts`; History, Crisis Room and AI ledger resolvers; factories null unless `SF_STORAGE=enabled`                             | Medium. Entity names are permanent once deployed; history keys contain the caller's account id; major-version consent         |
| `read:graph:*` (not in manifest)    | Read Teamwork Graph objects of that type        | `src/twg/gateway.ts` (flag `SF_TWG`, off). Without the scope the call returns empty, handled as "not assessed"                                 | Medium. Preview API; needs org admin. Not requested                                                                           |
| `write:jira-work` (not in manifest) | Create or edit issues, links, comments          | `src/remediation/forgeWrite.ts` transport (POST, three fixed routes, `asUser()`), reachable only through the flag-gated write gateway          | High if ever added. Behind a server-issued, request-hash-bound human approval; **not requested, so Jira refuses any attempt** |
| Rovo modules (no scope)             | Agents call the four GET actions as the user    | `src/agents/actions.ts`, budget governor `shared/agents`                                                                                       | Medium. Credit cost; default per-user cap 50 units/day (range 50 to 300); off until `SF_AI=enabled`                           |
| `rovo:mcp` (no scope)               | External MCP clients call the same four actions | `manifest.yml` only                                                                                                                            | Medium. Preview module; exposure off until a site or org admin enables it. Not in `unified-test.yml`                          |

## Writes (correction of the earlier audit)

A write transport and gateway exist in code (`src/remediation/forgeWrite.ts`, `writeGateway.ts`, `gateways.ts`, `create.ts`) but cannot act: the manifest has no `write:jira-work`, `SF_REMEDIATION_WRITE` is unset, and `test/remediationCreate.test.ts` asserts `WRITE_NOT_PERMITTED` before any read. The M8 plan, not any deploy, is the only place the scope is proposed (../M8_PLAN.md).

## Consent screen for judges

Five scopes in the unified build (read Jira work, read Jira user profile, search Confluence, read Confluence pages, app storage). The older four-scope build would list four. See JUDGE_INSTALL_GUIDE.md "Build decision". Adding or removing any scope or entity after judges install forces a major version and re-approval.
