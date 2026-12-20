# Demo data seed (synthetic, create by hand)

Everything on this page is **synthetic**. It contains no real people, systems, customers or procedures: the "LegacyAuth" and "NimbusID" identity providers, the `authctl` command and the dates are invented for the demo. Every title starts with `[DEMO]` and every body says it is synthetic. ScenarioForge is read-only, so a judge or the owner creates this data by hand in their own Jira and Confluence. Nothing here needs a real account name, e-mail address or site name.

These texts are the ones used in the owner's live tests ([../M2_CONFLUENCE_TEST.md](../M2_CONFLUENCE_TEST.md), [../M3_LIVE_TEST.md](../M3_LIVE_TEST.md)); the result column says which results were seen live and which are expected from the engine. The `MC-62` / `MC-63` keys in the demo video belong to the owner's demo project: **on a new site the keys are your own** (for example `ABC-1`). Wherever this page says `<ISSUE-A>` use the key Jira gave your issue A.

Time: about 5 minutes. Needed: permission to create Jira work items and to create a Confluence space (or any space where you may create pages; then use that space key instead of `SFDEMO`).

## 0. No data at all: the built-in synthetic demo

If you do not want to create anything, open **Command center** and choose **Try the synthetic demo** (or open **Rehearsals** and choose **Use the synthetic demo scenario**). It plays a short exercise on a simulated clock using data bundled with the app. It reads nothing from Jira or Confluence, is labelled "Synthetic demo data" wherever it appears, and is never mixed into live results. It does not show the Detect and Understand steps (the live readiness check), which need sections 1 and 2.

## 1. Confluence: space `SFDEMO`, three pages

Create a space named **ScenarioForge Demo**, key `SFDEMO`. (Any space works; ScenarioForge finds recovery pages by words such as "runbook", "recovery", "failover" in the page, optionally limited by space key on the **Runbooks** screen.)

**Page 1.** Title `[DEMO] RB-AUTH-01 Customer sign-in recovery`. Body (the steps must be a real numbered list: type `1.` then a space):

> Synthetic runbook for ScenarioForge testing. Not a real procedure.
>
> Use this runbook when customers cannot sign in.
>
> 1. Confirm elevated sign-in failures on the auth dashboard.
> 2. Check the primary IdP status page.
> 3. If the primary IdP is unavailable for more than 5 minutes, run `authctl failover --target legacyauth`.
> 4. Post a status update to customers.

**Page 2** (control; unrelated to the change). Title `[DEMO] RB-DB-02 Database failover runbook`:

> Synthetic runbook for ScenarioForge testing. Not a real procedure.
>
> 1. Confirm the primary database is unreachable from two regions.
> 2. Promote the read replica in the secondary region.
> 3. Update the connection string secret.
> 4. Verify writes succeed, then notify the incident channel.

**Page 3** (no steps). Title `[DEMO] Recovery notes without steps`:

> Synthetic page for ScenarioForge testing. This page discusses disaster recovery in prose only. It has no numbered list, so ScenarioForge should not invent steps.

Confluence search can lag a little behind page creation. If the Runbooks screen or a check does not find a new page straight away, wait a few minutes and search again **[unverified: lag was not measured on a new site]**.

## 2. Jira: two Tasks, status To Do

Create both in any space you can create work in. Leave the status as **To Do** (a cancelled status such as "Won't Do" is treated as cancelled, by design). Paste the description as plain text.

**Issue A.** Summary `[DEMO] Retire LegacyAuth backup SSO tenant`. Description:

> Synthetic change for ScenarioForge testing.
>
> We will decommission the LegacyAuth tenant on 30 November. NimbusID replaces LegacyAuth as the secondary identity provider.

**Issue B** (the control). Summary `[DEMO] Upgrade marketing email templates`. Description: `Synthetic change. Refresh the email campaign templates.`

New issues appear in **Readiness checks** straight away: the list shows issues updated in the last 30 days.

## 3. What you should see

| Step                                                                                                               | Expected                                                                                                                                              | Seen live (owner, own test site)                                                 |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **Runbooks**, space key `SFDEMO`, Search                                                                           | The three `[DEMO]` pages; the query is shown                                                                                                          | Yes (2026-11-10)                                                                 |
| Open page 1                                                                                                        | Four steps in order; step 3 contains the `authctl` line                                                                                               | Yes (2026-11-10)                                                                 |
| Open page 3                                                                                                        | The app says it did not guess any steps                                                                                                               | Yes (2026-11-10)                                                                 |
| **Readiness checks**, **Check recovery impact** on issue A                                                         | Subject LegacyAuth, replaced by NimbusID, exact sentence quoted; one finding on RB-AUTH-01 step 3 labelled **Suspected, text match**; coverage 1 of 1 | Yes (2026-11-10, earlier build; unified build 2026-11-16)                        |
| Add the line `Related change: <ISSUE-A>` to page 1, check again                                                    | The same finding becomes **Confirmed, explicit link**                                                                                                 | Yes (2026-11-10)                                                                 |
| Check issue B                                                                                                      | **Not assessed**, with a reason (nothing retired or replaced); never "no conflicts"                                                                   | Yes (2026-11-10)                                                                 |
| Open the impact path                                                                                               | Change, LegacyAuth, step 3, runbook page; service and team **Not assessed**                                                                           | Yes (2026-11-10; unified build 2026-11-16)                                       |
| **Rehearse this finding**, restore target 30, then the report, **Approve for the retest**, **Run targeted retest** | Modelled minutes and objectives; **Gap resolved** in the simulation only                                                                              | Yes (unified build 2026-11-16: 16 min 4/4, then 11 min 4/4; your choices decide) |

Source for the live column: [../UNIFIED_LIVE_TEST.md](../UNIFIED_LIVE_TEST.md) (owner-reported, screenshots not stored in the repo) and the two test docs above. None of it was run through an installation link on a second site.

## 4. If a part is missing

- **No Confluence on the site, or no page mentions LegacyAuth:** a check on issue A still reads the change and shows the subject, then says **Not assessed** with the reason ("Runbooks were not checked: ..."). That is the intended behaviour: the app never reports "no conflicts" when it could not search. The **Runbooks** screen shows an error panel naming Confluence, or "No recovery pages found".
- **No recent issues:** Readiness checks and Changes say "No Jira issues updated in the last 30 days" with a button to browse older changes.
- **History, Crisis room, AI off:** expected on a fresh install; see the table in JUDGE_INSTALL_GUIDE.md.

## 5. Clean up

Delete the `SFDEMO` space (or the three pages) and the two `[DEMO]` issues. Uninstalling the app does not delete them. If the owner enabled saved History, saved rehearsals are retained under the judge's account id and installation; whether Forge purges them on uninstall is **unverified**.
