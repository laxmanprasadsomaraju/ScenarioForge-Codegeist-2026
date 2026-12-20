# Why ScenarioForge

ScenarioForge detects recovery risks introduced by software changes, helps teams rehearse failures before incidents occur, and preserves evidence of recovery readiness.

Status words follow CLAUDE.md. Nothing below claims a prize, bonus or eligibility decision.

## 1. What makes it different

Most recovery practice is generic: a scheduled exercise against a scenario someone wrote months ago. ScenarioForge starts from the specific change a team is about to ship and asks whether the recovery procedure still works after that change. Every verdict traces back to a deterministic finding with quoted evidence, and the outcome is kept as an evidence passport that re-verifies itself.

## 2. The problem

Runbooks drift. When a change replaces a component (for example LegacyAuth with NimbusID), the runbook that would bring the service back can still name the old one. That is discovered during the outage, at the worst time.

## 3. Jira and Confluence evidence

The app reads the change from Jira and searches Confluence for recovery runbooks that depend on it, as the signed-in user. Findings are Confirmed, Suspected or Not assessed, each quoting the runbook step and showing an impact path. On the MC-62 demo change this produced one Confirmed finding (step 3 of RB-AUTH-01 still references LegacyAuth): Live verified, owner-reported, 2026-11-16 ([UNIFIED_LIVE_TEST](../UNIFIED_LIVE_TEST.md)). Demo data is synthetic and labelled `[DEMO]`.

## 4. Teamwork Graph context

Teamwork Graph tells the team who stands behind a runbook. Live verified: runbook contributors (2026-11-17, [QUERY_CATALOG](../twg/QUERY_CATALOG.md)); one person behind the runbook and the five teams that person is a member of (2026-11-18, [TWG_EXTENDED_LIVE_TEST](../twg/TWG_EXTENDED_LIVE_TEST.md)). These are memberships, never presented as ownership. Linked pages, pull requests, deployments and designs returned nothing because no source tool is connected on the test site, and the UI says so.

## 5. Rovo and MCP

Two read-only Rovo agents (Recovery Investigator, Exercise Facilitator) and one `rovo:mcp` server share eight read-only `GET` actions over the same engine. They make no model call of their own and work with AI off. They may explain and cite; they cannot create, upgrade or overrule a result. MCP evidence: owner-run, log-corroborated tests on an isolated test environment (mcp-test); not verified from an independent external client. The four 4.0 actions are Automated tests passed and deployed to graph-test 3.8.0, not live verified.

## 6. Deterministic engine

One engine in `shared/` produces findings, the readiness gate, drift items, simulations, comparisons and passports for the UI, the agents and MCP alike. The same inputs give the same outputs. A failed check or call is "Not assessed", never a pass. See [ARCHITECTURE](../ARCHITECTURE.md).

## 7. Reproducible rehearsals and passports

Rehearsals run on a simulated clock from seeded inputs, so they replay exactly. Simulation, comparison and passport records carry hashes; opening a passport replays the run and detects tampering. Comparisons accept only like-for-like runs and say when two runs are not comparable. The "fixed runbook, same failures" comparison for MC-62 is modelled, never a measured improvement.

## 8. What is tested

| Kind      | Evidence                                                                                                                                                                                                                     |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automated | Root 3,079 passed / 1 skipped (103 files); frontend 461 passed (48 files); focused post-merge 744 passed / 1 skipped (11 files). Privacy, permission and replay guards included ([TESTING_STRATEGY](../TESTING_STRATEGY.md)) |
| Live      | Core MC-62 journey (2026-11-16, owner-reported); Teamwork Graph contributors (2026-11-17) and person → 5 team memberships (2026-11-18)                                                                                       |
| Deployed  | All 4.0 features on graph-test 3.8.0; not live verified                                                                                                                                                                      |

## 9. Limitations

- 4.0 features are not live verified yet.
- READY is hard to reach live: there is no identity-verified ownership source; a declared owner is labelled "declared in runbook, not identity-verified" ([D28](../DECISIONS.md)).
- No write-back: remediation is preview only; drift edits are suggestions.
- Crisis Room has not been run live with several people.
- MCP is not verified from an independent external client.
- Rehearsal minutes are simulated, not measured outages.
- No production deploy, no sharing link, no Marketplace listing. Video and screenshots: to be added.
