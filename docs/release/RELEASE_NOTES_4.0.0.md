# ScenarioForge 4.0.0 release notes

Consolidated 2026-11-18 on `release/v4.0.0` from V4_RELEASE_NOTES.md (the lane draft), [JUDGED_RELEASE.md](JUDGED_RELEASE.md) and ../AGENT_HANDOFF.md. **Deployed to the graph-test environment as 3.8.0 (feature freeze). Not deployed to production. No sharing link. Not submitted to Marketplace.**

## Status of the 4.0 features

Every 4.0 feature is **Automated tests passed; Deployed to test environment (graph-test 3.8.0); not live verified.** Browser checks on 3.8.0 are pending the owner. No 4.0 feature is "Live verified" until a dated `docs/*LIVE_TEST*.md` entry exists.

| Feature                                                                                                                     | Where                                 |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Readiness gate: BLOCKED > UNKNOWN > NEEDS REVIEW > READY, each reason linked to a finding                                   | `shared/readiness`                    |
| Runbook drift review with provenance; corrections are "Suggested edit, not verified"; nothing is written                    | `shared/runbookDrift`, `shared/drift` |
| Digital twin rehearsals with failure injection and presets (incl. `mc62-fixed-runbook-same-failures`)                       | `shared/simulation`                   |
| Rehearsal comparison with like-for-like rules; says when runs are not comparable; runbook-fix is modelled                   | `shared/comparison`                   |
| Evidence passport, re-verified by replay; stored in the existing `rehearsal-history` entity                                 | `shared/passport`                     |
| Teamwork Graph explore view (person → team memberships; membership, not ownership)                                          | `static/app/src`                      |
| Four new read-only Rovo/MCP actions: `explain-readiness`, `investigate-gaps`, `compare-rehearsals`, `get-evidence-passport` | `src/agents`, manifests               |
| Navigation and overview                                                                                                     | `static/app/src`                      |

## Changes during hardening (2026-11-18)

- Passport listing re-checks access; storage-off reason reads "Storage not enabled".
- Comparison not-comparable rules and an optional twin descriptor (older runs still verify).
- Rovo passports use the shared gate.
- Drift corrections carry provenance.
- [D28](../DECISIONS.md) accepted by the owner: a declared recovery owner counts toward READY and is always shown as "declared in runbook, not identity-verified".
- All eight Rovo/MCP actions are decoupled from the `SF_AI` opt-in after confirming they make no model call; identity is still enforced and output bounded.

## Unchanged by 4.0 (guarded by tests)

- No new scopes, no egress, no new storage entity (`test/v4Permissions.test.ts`). The judged manifest keeps 12 read-only scopes ([JUDGED_RELEASE.md](JUDGED_RELEASE.md) section 1).
- The deterministic engine owns findings, gate results, drift and verdicts; AI only explains.
- MCP evidence remains: owner-run, log-corroborated tests on an isolated test environment (mcp-test); not verified from an independent external client.

## Tests

- Root suite: 3,079 passed / 1 skipped (103 files) on the final decoupling branch.
- Frontend: 461 passed (48 files).
- Focused post-merge run: 744 passed / 1 skipped (11 files).

## Not in this release

Production deploy, sharing link, fresh-site install, recorded video and screenshots, remediation write-back, live multi-person Crisis Room, and verification of MCP from an independent external client.
