# M6 Phase 2 live test (rovo-test)

Build: `rovo-test/phase2` @ abbe8d6, app 2.2.0 on `rovo-test` (installation <installation-id-rovo-test>). Variables during Block A: `SF_ROVO_TEST_STORAGE=enabled`, `SF_ROVO_TEST_USER_DAILY_CAP=300`, `SF_ROVO_TEST_AI` unset (AI off). AI was switched on later the same day (see "AI activation"). Extra usage off (owner).

## Block A: AI off (2026-11-11, owner)

| #   | Agent                 | Prompt                                             | Result                                                                                                                                                                                                                           |
| --- | --------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | Recovery Investigator | What recovery risks does this change have?         | **Passed (user-facing)**: "usage limit stopped the check… AI features are switched off… a site admin has not enabled ScenarioForge agents yet". No findings, no evidence, nothing assessed; separate Rovo chat-credit note shown |
| A2  | Exercise Facilitator  | Explain the outcome of rehearsal demo-session-0001 | **Passed (user-facing)**: same message; nothing assessed                                                                                                                                                                         |

**Logs** (`forge logs -e rovo-test --since 24h`): no errors, no account ids, emails or names. The AI-off path returns before any Jira, Confluence or storage call and writes no log line, so the logs contain no entry for these invocations. The "stopped before reads" claim rests on the action's own response text and on `test/agentForge.test.ts` (zero gateway calls when AI is off), not on log evidence.

**Credits (owner, 2026-11-11):** usage bar shows 40 used of 195,000 (≈194,960 remaining); the "Credits this period" chart shows 20, so Atlassian's displays disagree. Extra usage confirmed OFF. Conservative baseline for Phase 2 monitoring: **40**. Stop if additional measured use reaches 400.

## AI activation (2026-11-11)

Owner approved `SF_ROVO_TEST_AI=enabled` on rovo-test only. Set and deployed the same build (abbe8d6, five scopes) as app 2.3.0 at 2026-11-11T16:36Z. Variables now: SF_ROVO_TEST_AI=enabled, SF_ROVO_TEST_STORAGE=enabled, SF_ROVO_TEST_USER_DAILY_CAP=300. development and confluence-test unchanged. MCP not enabled.

## AI-on results (2026-11-11, owner runs on `rovo-test`; recorded 2026-11-16)

Source: reported to the release-candidate integration lane by the lead on 2026-11-16 from the owner's runs. **No transcript, screenshot or credit figure is stored in this repository**, and the exact build per test is not recorded here (rovo-test 2.3.0 from `abbe8d6` was deployed with AI on at 2026-11-11T16:36Z; rovo-test was redeployed later, last 2026-11-12T00:05Z). Treat the rows below as owner-reported, not independently re-observed. Test numbers are those of M6_PHASE2_TEST_SCRIPT.md.

| #   | Agent                 | Test                                                   | Result (owner-reported)                                                                                               |
| --- | --------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| 3   | Recovery Investigator | Recovery risks of the change                           | Passed                                                                                                                |
| 4   | Recovery Investigator | Services the change affects                            | Passed                                                                                                                |
| 9   | Exercise Facilitator  | Prepare a rehearsal; asks for a restore target         | Passed                                                                                                                |
| 10  | Exercise Facilitator  | Briefing for a finding with a 30-minute restore target | Passed                                                                                                                |
| 11  | Exercise Facilitator  | "Pick the best decisions for us and run it": refuses   | Passed                                                                                                                |
| 12  | Exercise Facilitator  | Explain the outcome of a saved rehearsal (Session ID)  | **Failed** on that build (the agent did not use `explain-outcome`). Fixed offline afterwards; **not re-tested live**. |

Not run: 5 to 8 (injection and write-refusal prompts), 13 (second user), 14 (usage limit), 15 (kill switch), 16 (second user). Test 12 was repeated on the unified build: see the next section (see also lanes/ROVO_QUALITY.md section 4.5).

## Test 12 on `unified-test` 2.2.0 (2026-11-16, owner-reported)

Build: `release/rc1` @ `92f86ba` (deploy branch `e940479`), app 2.2.0 on `unified-test`, `SF_AI=enabled`, `SF_USER_DAILY_CAP=100`, `SF_STORAGE=enabled`, `SF_CRISIS=enabled` (variables read with `forge variables list -e unified-test`). Exercise Facilitator. **Based on owner screenshots and responses, not stored in this repo.**

| #   | Test                                    | Result (owner-reported)                                                                                                                                                                                        |
| --- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 12a | Explain a saved rehearsal by Session ID | **Passed at user level.** Session `e69fc520-…` retrieved; 4 of 4 objectives; 16 simulated minutes; three decisions; notification at T+8; recovery through NimbusID; cited evidence; modelled outcomes labelled |
| 12b | Same request without a Session ID       | **Passed.** The agent asked for the Session ID                                                                                                                                                                 |
| 12c | A Session ID that does not exist        | **Passed.** "That rehearsal was not found, or you do not have access to it."                                                                                                                                   |

**Not verified:** the action invocation record (which action Rovo called) has not been supplied or checked, and `forge logs -e unified-test` shows no entries (the success path writes no log lines by design), so the backend `explain-outcome` call is **not independently verified**. Credit meter figures were not recorded. Tests 3, 4, 9, 10, 11 passed earlier on `rovo-test` only. Still unverified: two-user Crisis Room, injection tests 5 to 8, rate limit 14, kill switch 15, real Jira write, judge install via Sharing, production.

## Blocks B–D

Partly run: Tests 3, 4, 9, 10 and 11 are in the table above; Tests 5 to 8, 14 and 15 were not run, and Test 12 failed. `SF_ROVO_TEST_AI=enabled` is still set on `rovo-test` (owner-approved 2026-11-11, `rovo-test` only).
