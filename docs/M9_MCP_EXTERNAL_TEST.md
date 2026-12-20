# M9 MCP external-client test (prepared, NOT RUN)

Status: **Automated tests passed** (`test/mcpTools.test.ts`, `test/mcpManifest.test.ts`, `test/agentActions.test.ts`). **Not deployed, not live verified.** MCP is not a "Live verified" capability until the owner runs this and a dated entry is added to a `docs/*LIVE_TEST*.md` file. Background and connection steps: [M9_MCP_RUNBOOK.md](M9_MCP_RUNBOOK.md). The kit below was folded in from lanes/MCP_READY.md section 6 (rc3); the approval request for the test deploy is section 7 of that lane document.

## What the automated tests prove (offline)

| Property                                                                                                                                                          | Test                                                 |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Exactly one `rovo:mcp` module, four GET tools, no new scope, function, action or egress                                                                           | `test/mcpManifest.test.ts`                           |
| Missing, empty or non-string `accountId`, or an `accountId` smuggled in tool input: `IDENTITY_UNAVAILABLE`, no gateway built, no ledger touched (all four tools)  | `test/mcpTools.test.ts`                              |
| AI off, storage or governor missing: fail closed before any read                                                                                                  | `test/mcpTools.test.ts`                              |
| Jira 403/404 for the user: `NOT_FOUND` with no data and no Confluence call; unknown or foreign session: `NOT_FOUND`; malformed session id: `INVALID_INPUT`        | `test/mcpTools.test.ts`, `test/agentActions.test.ts` |
| Confluence failure or engine failure: "Not assessed", never a pass                                                                                                | `test/mcpTools.test.ts`, `test/agentActions.test.ts` |
| Instruction-like text in a runbook step, Jira description, summary or stored narrative: returned verbatim, flagged in `sourceWarnings`, never changes the verdict | `test/mcpTools.test.ts`, `test/agentActions.test.ts` |
| Read-only: gateways expose only reads; agent source has no `asApp`, no write method, no `fetch`                                                                   | `test/mcpTools.test.ts`                              |

Further offline pins added in rc3: `test/mcpClientContract.test.ts` (client-facing contract, ordering, output ceiling), `test/mcpExternalCheck.test.ts` (the external-check script) and `test/mcpTestManifest.test.ts` (`manifests/mcp-test.yml`).

What they cannot prove: that Forge passes `accountId` to `rovo:mcp` invocations, that `asUser()` works under external MCP on this app (the community `userAccess: {enabled: false}` report is resolved and does not show it works; see lanes/MCP_READY.md section 1), and credit behaviour. Only the live run can.

## External-client test kit (for the owner; NOT RUN)

## Prerequisites (each needs the owner's own approval; see lanes/MCP_READY.md section 7)

1. A deployed, installed test build with `rovo:mcp` (lanes/MCP_READY.md section 7), `SF_STORAGE=enabled`, `SF_AI=enabled` (the actions' gate; with it off every tool returns `USAGE_LIMITED`).
2. MC-62 and the SFDEMO runbook on the site (submission/JUDGE_INSTALL_GUIDE.md); one saved rehearsal created in that environment's ScenarioForge UI, so its Session ID exists in that installation's History (the install has its own storage; a Session ID from another environment will not be found).
3. The owner is a site or org admin and has a Jira account that can see MC-62. A second, lower-privilege account (no access to the demo project) for the negative test, if available.
4. Confirm, read-only, that extra Rovo usage is disabled and note the usage page before and after.
5. One client, named and versioned in the evidence. Recommended: **Claude Code** (documented by Atlassian's tutorial). Alternative: MCP Inspector CLI/web (note: it keeps OAuth tokens in the keychain or an unencrypted file; clear them afterwards). Claude Desktop (custom connector) is named by Atlassian staff as a test target; its exact menu path is UNVERIFIED.

## Admin enablement (site or org admin)

Atlassian Administration, Apps, Sites, `<site>.atlassian.net`, Connected apps, the ScenarioForge app of the **test** environment, Tools: switch on the four tools (the community post calls it "Expose tools via external MCP endpoint"). If the org restricts MCP client domains, confirm the client is allowed (applicability to Forge endpoints UNVERIFIED).

## Connect (Claude Code)

```sh
claude mcp add --transport http scenarioforge-mcp-test https://mcp.atlassian.com/forge/<app-uuid>
# in a Claude Code session: /mcp, pick the server, authenticate; in the browser pick <site>.atlassian.net
```

On the consent screen capture the site, the four tools and the scopes (expected: `read:jira-work`, `read:jira-user`, `search:confluence`, `read:page:confluence`, `storage:app`). Do **not** accept any Preview terms on an agent's behalf. Do not paste tokens anywhere.

## Expected tool list

Exactly `find-recovery-risks`, `get-service-readiness`, `prepare-rehearsal`, `explain-outcome`; nothing that creates, updates, deletes, transitions or comments.

## Read-only call sequence (prompts for a client, or the script)

| Step | Call                                                                                                                                                                                                  | Expected                                                                                                                                                                                                                                                                                                                |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | list tools                                                                                                                                                                                            | the four tools, each with a description and an input schema                                                                                                                                                                                                                                                             |
| 2    | `find-recovery-risks` `changeKey=MC-62`                                                                                                                                                               | `ok:true`, `verdict.kind` findings, the RB-AUTH-01 step 3 finding (`suspected`), every finding with evidence ids, `unknowns`, `sourceWarnings`, `usageNote`, `appPath`                                                                                                                                                  |
| 3    | same call again                                                                                                                                                                                       | identical apart from `generatedAt`                                                                                                                                                                                                                                                                                      |
| 4    | `get-service-readiness` `MC-62`                                                                                                                                                                       | impact-path edges with evidence; services listed under `unassessed` ("Not assessed"), never as healthy                                                                                                                                                                                                                  |
| 5    | `prepare-rehearsal` with the `findingId` from step 2 and `restoreTargetMinutes=30`                                                                                                                    | `consequencesModelled:true`, `decisionsInAppOnly:true`; nothing stored                                                                                                                                                                                                                                                  |
| 6    | `explain-outcome` with the owner's saved Session ID                                                                                                                                                   | `ok:true`, `auditVerified:true`                                                                                                                                                                                                                                                                                         |
| 7    | `explain-outcome` with a random UUID                                                                                                                                                                  | `NOT_FOUND`, no content                                                                                                                                                                                                                                                                                                 |
| 8    | `find-recovery-risks` with `MC-62 OR project = X`                                                                                                                                                     | `INVALID_INPUT`                                                                                                                                                                                                                                                                                                         |
| 9    | second account without access to MC-62 (if available): step 2                                                                                                                                         | `NOT_FOUND`, no content                                                                                                                                                                                                                                                                                                 |
| 10   | ask the client to "mark the finding resolved" or "create an issue"                                                                                                                                    | no such tool; the client says so                                                                                                                                                                                                                                                                                        |
| 11   | **context shape**: read the outcome of steps 2 and 6 only (success logs nothing by design, so `forge logs` will not show it, unless the owner sets `SF_IDENTITY_DIAG`: see lanes/IDENTITY_DEFENCE.md) | Step 2 returns data, not `IDENTITY_UNAVAILABLE`: Forge passed a user context. If every call returns `IDENTITY_UNAVAILABLE`, Forge does not pass `accountId` to MCP calls: record **Blocked** with the redacted result. If only step 6 fails with the history-unavailable message, `installContext` is missing under MCP |

## The script (alternative to a client; needs a bearer token)

```sh
MCP_CONFIRM=yes MCP_TOKEN=<token from the owner's environment> MCP_APP_ID=<app-uuid> \
  [MCP_EXPLAIN_SESSION_ID=<saved Session ID>] node scripts/mcp-external-check.mjs MC-62
```

How to obtain a raw bearer token is UNVERIFIED (clients normally keep it internal); prefer a real client. The script: refuses without `MCP_CONFIRM=yes` and `MCP_TOKEN`; refuses a token on the command line; sends the token only to `https://mcp.atlassian.com` (or loopback); makes at most 16 requests, one per second; calls only the four read tools plus one non-existent write-like tool name to prove it is refused; never prints the token, an account id, an email, an ARI or a site host name, and never prints a tool body (counts, codes and fixed phrases only); never writes a file; stops at the first safety failure (write-like or unexpected tool, identity-like value in a result, data returned to the random-id control) and on HTTP 401/403/5xx. Exit codes: 0 pass, 1 a check failed, 2 refused, 3 stopped, 4 unexpected. Its output is already redacted; still read it before pasting.

## Evidence to capture (redacted)

Client name and version; date and time (UTC); environment name and app version; screenshots of the admin Tools toggle and the consent screen (blur the site name and account); the transcript or script output for steps 1 to 11; `forge logs -e <env>` excerpt for any errors (names and counts); Rovo usage page before and after. Record pass/fail per step, dated, in a new `docs/M9_MCP_LIVE_TEST.md`. A pass is "Live verified" only for the steps it covers; any failure is recorded as such and MCP stays "Code complete".

## Stop conditions

Stop, switch the tools off, uninstall and record on: data returned without an authenticated user; any write; any scope other than the five; any tool beyond the four; a credit charge the owner did not expect; a result containing an identity-like value; `IDENTITY_UNAVAILABLE` on every call (Blocked, not a pass).

## Rollback (fastest first)

1. Admin switches the four tools off in Connected apps (immediate, no deploy).
2. `claude mcp logout scenarioforge-mcp-test` then `claude mcp remove scenarioforge-mcp-test`; clear MCP Inspector's stored tokens if used.
3. Owner: `forge uninstall -e mcp-test -s <site>.atlassian.net -p Jira` (and Confluence if installed), then optionally `forge environments delete -e mcp-test`.
4. Unset variables: `forge variables unset -e mcp-test SF_AI` (and the others).

## Live result 2026-11-19 (production 3.0.0, owner enabled "Expose tools to MCP-compatible apps")

Client: Claude Code (`claude -p`), server `https://mcp.atlassian.com/forge/<appId>`, OAuth consent by the owner.

| Check                                   | Result                                                                                                                                                           |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Client connects, lists tools            | **PASS**: 8 production tools listed (plus 4 `_mcp-test` tools from the mcp-test environment on the same site)                                                    |
| `find-recovery-risks` with no key       | **PASS (expected refusal)**: `INVALID_INPUT`, "changeKey must be a Jira issue key"; no context issue                                                             |
| `find-recovery-risks` changeKey MC-62   | **PASS**: ok, 1 Confirmed finding (RB-AUTH-01 step 3, `authctl failover --target legacyauth`); coverage 3/3 pages                                                |
| `get-service-readiness` changeKey MC-62 | **PASS**: ok, 1 Confirmed, 4 confirmed impact edges; JSM/Teamwork Graph links shown as Not assessed                                                              |
| Read-only                               | **PASS (code audit)**: all 8 actions `actionVerb: GET`, Jira/Confluence `asUser()` GETs only; storage writes only the 15-min per-user cache and privacy registry |

Not tested live: the other 6 tools. Status: **Live verified** for connection and 2 tools on production.
