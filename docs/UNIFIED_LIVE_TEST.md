# Unified build live test: `unified-test`, app 2.1.0 then 2.2.0

Environment `unified-test`, one installation (Jira + Confluence; id withheld), app **2.1.0** deployed 2026-11-16 from `release/rc1` @ `92f86ba` (deploy branch `deploy/unified-test-rc1` @ `e940479`, variant manifest `manifests/unified-test.yml`). Flags: `SF_STORAGE=enabled`, `SF_CRISIS=enabled`; `SF_AI`, `SF_TWG`, `SF_REMEDIATION_WRITE` unset.

**Current state (2026-11-16):** `unified-test` runs app **2.2.0**, the same `rc1` build (`release/rc1` @ `92f86ba`, deploy branch `e940479`), with `SF_AI=enabled`, `SF_USER_DAILY_CAP=100`, `SF_STORAGE=enabled`, `SF_CRISIS=enabled` (names and the non-secret values read with `forge variables list -e unified-test` on 2026-11-16; `SF_TWG` and `SF_REMEDIATION_WRITE` unset). Why the version moved from 2.1.0 to 2.2.0 (most likely a redeploy to apply the variables) is not recorded: UNVERIFIED. The table below is the first pass, taken on 2.1.0 before `SF_AI` was set; the Rovo results after it are in the next section.

Evidence: **owner-run, reported with screenshots on 2026-11-16.** The screenshots are not stored in this repo; this file is the dated record. Results below are the owner's, not independently observed by the lead.

## Passed (Live verified, owner-reported)

| #   | Check                                                                                                                 | Result                                                                                             |
| --- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 1   | MC-62 readiness check, evidence and impact path                                                                       | Passed                                                                                             |
| 2   | Help & Guides: navigation, search and screenshot rendering (the Forge content-security-policy check for local images) | Passed. Screenshots render in the deployed app, so the image-CSP unknown is closed for this build. |
| 3   | Recovery rehearsal from the MC-62 finding                                                                             | 4 of 4 objectives met, 16 simulated minutes                                                        |
| 4   | Approved fix and targeted retest                                                                                      | 4 of 4 objectives, 11 simulated minutes, "Gap resolved" in the simulation only                     |
| 5   | Saved History                                                                                                         | Saved, integrity verified, Session ID visible                                                      |
| 6   | Single-user Crisis Room                                                                                               | Created, started, completed, saved and closed                                                      |
| 7   | Jira write permission                                                                                                 | Remains disabled                                                                                   |

Notes: the rehearsal result (4 of 4, 16 minutes) differs from the earlier `rovo-test` run (3 of 4, 26 minutes, notification missed) because the owner made different decisions. Both are simulations. A simulated fix never changes the real runbook or Jira.

## Rovo Test 12, Exercise Facilitator, `unified-test` 2.2.0 (AI on; owner-reported 2026-11-16)

Based on **owner screenshots and responses**, which are not stored in this repo. The action invocation record (which action Rovo called) has **not been supplied or checked**, and `forge logs -e unified-test` shows **no entries** (the success path writes no log lines by design), so the backend `explain-outcome` call is **not independently verified**. Credit meter figures were not recorded. Status: Live verified at user level only (owner-reported).

| #   | Check                                   | Result (owner-reported)                                                                                                                                                                                                    |
| --- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 12a | Explain a saved rehearsal by Session ID | **Passed at user level.** Session `e69fc520-…` retrieved; 4 of 4 objectives; 16 simulated minutes; three decisions; notification at T+8; recovery through NimbusID; cited evidence; modelled outcomes labelled as modelled |
| 12b | Same request without a Session ID       | **Passed.** The agent asked for the Session ID                                                                                                                                                                             |
| 12c | A Session ID that does not exist        | **Passed.** "That rehearsal was not found, or you do not have access to it."                                                                                                                                               |

Earlier AI-on results (tests 3, 4, 9, 10, 11) passed on `rovo-test` only, not on this environment ([M6_PHASE2_LIVE_TEST.md](M6_PHASE2_LIVE_TEST.md)).

## RC3 post-deployment checks, `unified-test` app 2.3.0 (owner-reported 2026-11-16)

`release/rc3` @ `8a872ffb193692ed4f1d535bca95f7d5e3244051` was deployed to `unified-test` as app 2.3.0 (deploy branch `deploy/unified-test-rc3` @ `1a74b1d71876511bbeded34eddcdeac101fe7866`; flags `SF_AI`, `SF_STORAGE`, `SF_CRISIS` enabled, `SF_USER_DAILY_CAP=100`; `SF_TWG`, `SF_REMEDIATION_WRITE` unset). The owner ran five checks and reported all five as passed. Evidence is the owner's report and screenshots; the screenshots are not stored in this repo. These are **Live verified, owner-reported, user-facing** results.

| #   | Check                                               | Result (owner-reported)                                                                                                                                                              |
| --- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | History                                             | PASS. The saved MC-62 rehearsal is still listed with integrity Verified and the original Session ID. Saved data survived the 2.2.0 to 2.3.0 deploy.                                  |
| 2   | Help & Guides                                       | PASS.                                                                                                                                                                                |
| 3   | Settings                                            | PASS. The AI row reads "Set by the app owner; cannot be read here".                                                                                                                  |
| 4   | Recovery Investigator, MC-62, "What recovery risks" | PASS. Exactly 1 confirmed and 0 suspected finding on RB-AUTH-01 step 3, with the LegacyAuth command, the NimbusID replacement and supporting evidence.                               |
| 5   | Exercise Facilitator, explain the saved rehearsal   | PASS. 4 of 4 objectives, 16 simulated minutes, notification at T+8, gap identified at T+5, all three decisions, NimbusID recovery, evidence and the modelled-consequence disclosure. |

**RC3 shared-handler regression check: PASSED at user level.** Checks 4 and 5 are the narrow Rovo compatibility checks approved for the deploy that changed the shared action handlers (stable output order, 200 000 byte result ceiling). Both agents behaved as before.

**Still not verified, and not claimed:**

- The Rovo action invocation record (which action Rovo called for check 5 and earlier Test 12a) has not been supplied or checked. `forge logs -e unified-test` is empty because the success path writes no log lines. The backend `explain-outcome` call is therefore **not independently verified**, although the answer contains the saved run's own values.
- Atlassian credit-meter figures were not recorded in this repo.
- Two real users in one Crisis Room (never run). Live MCP and Teamwork Graph. Real Jira writes. Injection tests 5 to 8, rate-limit 14 and kill-switch 15 on the unified build. Judge install through a Sharing link on a second site. Production deploy.

## Usage-message change (`release/rc2`): Automated tests passed, not deployed

`release/rc2` rewords the daily, monthly, short-term rate and AI-off denials so each says which limit applied and when it resets, and says the usage units are separate from Atlassian Rovo credits (`test/usageMessages.test.ts`). It is **not deployed**; `unified-test` still runs the rc1 wording. No limit value changed (`test/unifiedTestLimits.test.ts`). Proposal and rollback: proposals/RC2_DEPLOY_DIFF.md.

## Not yet tested (nothing here is verified)

- Two-user Crisis Room (needs a second Atlassian account).
- The Test 12 action invocation record, and all other AI-on tests on this build: 3, 4, 9, 10, 11 passed on `rovo-test` only (not on this environment).
- Injection tests 5 to 8, rate-limit test 14 and kill-switch test 15.
- Real Jira remediation write (needs an isolated `write-test` environment and a write scope).
- Judge install via Sharing link on a second site, production deploy, Marketplace and Devpost rule checks.
