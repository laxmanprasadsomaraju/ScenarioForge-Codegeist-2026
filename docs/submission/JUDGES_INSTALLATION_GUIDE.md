# ScenarioForge: installation and testing guide for judges

> **Installation link:** [Install ScenarioForge](https://developer.atlassian.com/console/install/113a7a88-0d52-4161-b72e-791a83bd9355?signature=AYABeHnmbEIvyKVgarh1wCzBpEIAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBYVa1ryogM6dM2yq8BFnzfwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDKh3LHdd%2F02rDfd9vQIBEIA7pP0bw%2BGWk3Ut1yN0hBeBo7iwendyA9HyVovajKd63jT3jwTjRzAas9cVLAU5tpVfMtXyaCvMk%2FyaZBkAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgG7ztgJHaw1ZCzzLZzE1jT6AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM5S%2FnECwv0Plc8v5LAgEQgDtLR%2Fa5nyFn9AqTgho1PqTcQtHHnpV7c8EaTx5uWpsaKPLZEYKRnZrbtk2r64HE%2BaCdvuOise%2FozQ92LAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAZUNZCgb65UuJspc87NEh4EAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzsHFeElcMVtthPqv4CARCAO4BSXVR7FWwPul2Z5smwMPBKgRR6cvULTj6Qi51Fkabi%2BrQb3AZYoeu9ydaYK9E864%2BZa32oKAplWv9rAgAAAAAMAAAQAAAAAAAAAAAAAAAAAGouneOtDbY%2FfNOy3mm%2F%2F9X%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLYfmuJUqqFwV1471HNLhh3V8EQjIS05iKz%2FXcE2RBhHLZoHWtr84LrhFf2W07TTFsL8Q0eQcZkk0fatS4OoI7G52w%3D&product=jira&product=confluence) (Forge sharing; not on the Atlassian Marketplace). Free Codegeist 2026 experimental beta, for demonstration and testing. [Privacy Policy](https://laxmanprasadsomaraju.github.io/ScenarioForge-public-docs/privacy.html) · [Terms of Use](https://laxmanprasadsomaraju.github.io/ScenarioForge-public-docs/terms.html) · [Support](https://laxmanprasadsomaraju.github.io/ScenarioForge-public-docs/support.html)

ScenarioForge is an **experimental beta** Forge app for Jira (Confluence optional). It is **read-only**: it never creates, edits or comments on Jira issues or Confluence pages. Rehearsal outcomes are **simulated**, never observed in a real outage.

## What you need

- An Atlassian Cloud site with **Jira**, where you are a **site admin**: Forge installation links can only be used by an admin. A free developer site works: https://developer.atlassian.com/platform/forge/provision-a-demo-development-site/
- **Confluence on the same site**: recommended. It's where ScenarioForge finds recovery runbooks. Without it, the app installs and the synthetic demo works, but readiness checks report runbooks as Not assessed.
- Optional: Rovo, to chat with the agents; an MCP client, to test the MCP tools; GitHub for Atlassian, to see engineering links.
- Nothing else: no API tokens and no external accounts.

## 1. Install (2 minutes)

1. Open the [installation link](https://developer.atlassian.com/console/install/113a7a88-0d52-4161-b72e-791a83bd9355?signature=AYABeHnmbEIvyKVgarh1wCzBpEIAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBYVa1ryogM6dM2yq8BFnzfwAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDKh3LHdd%2F02rDfd9vQIBEIA7pP0bw%2BGWk3Ut1yN0hBeBo7iwendyA9HyVovajKd63jT3jwTjRzAas9cVLAU5tpVfMtXyaCvMk%2FyaZBkAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgG7ztgJHaw1ZCzzLZzE1jT6AAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQM5S%2FnECwv0Plc8v5LAgEQgDtLR%2Fa5nyFn9AqTgho1PqTcQtHHnpV7c8EaTx5uWpsaKPLZEYKRnZrbtk2r64HE%2BaCdvuOise%2FozQ92LAAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAZUNZCgb65UuJspc87NEh4EAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAzsHFeElcMVtthPqv4CARCAO4BSXVR7FWwPul2Z5smwMPBKgRR6cvULTj6Qi51Fkabi%2BrQb3AZYoeu9ydaYK9E864%2BZa32oKAplWv9rAgAAAAAMAAAQAAAAAAAAAAAAAAAAAGouneOtDbY%2FfNOy3mm%2F%2F9X%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADLYfmuJUqqFwV1471HNLhh3V8EQjIS05iKz%2FXcE2RBhHLZoHWtr84LrhFf2W07TTFsL8Q0eQcZkk0fatS4OoI7G52w%3D&product=jira&product=confluence) and sign in as a site admin. The link is set up for Jira and Confluence; install on a site with both if you can.
2. Choose your site, review the permissions and click **Get app** or **Install**. All scopes are read-only, plus app storage and personal-data reporting. Teamwork Graph scopes may need an **organization admin** to consent.
3. In Jira, open **Apps → ScenarioForge**.

## 2. Fastest path: no data needed (3 minutes)

1. **Command center → Try the synthetic demo.** It plays a recovery exercise on a simulated clock, using data bundled with the app and labelled "Synthetic demo data".
2. Make the decisions and finish. Open **History** to see the saved after-action report, and **Evidence passport → Verify**.
3. **Crisis room → Demo scenario → Open room → Start exercise** for the team-exercise view.
4. **Help & Guides** has a guide for every screen. **Settings** lists every connected source and every scope.

## 3. Full path: your own change and runbook (about 8 minutes)

This reproduces the demo video with your own issue keys. All text is synthetic.

**Confluence:** create a page titled `[DEMO] RB-AUTH-01 Customer sign-in recovery` with this **numbered list** (type `1.` then a space):

1. Confirm elevated sign-in failures on the auth dashboard.
2. Check the primary IdP status page.
3. If the primary IdP is unavailable for more than 5 minutes, run authctl failover --target legacyauth.
4. Post a status update to customers.

Add the line `Related change: <YOUR-KEY>` once you have created the Jira issue below.

**Jira:** create a work item titled `[DEMO] Retire LegacyAuth backup SSO tenant`, with the description _We will decommission the LegacyAuth tenant on 30 November. NimbusID replaces LegacyAuth as the secondary identity provider._ Add a web link to the Confluence page. Then edit the page so it mentions the new key.

**In ScenarioForge:**

1. **Changes**: find your issue and click **Check recovery impact**. Expected: **1 confirmed finding, explicit link**, with the Jira sentence and step 3 quoted side by side, plus a "What was not checked" list.
2. **Readiness gate**: expected **BLOCKED**, with every reason listed.
3. **Runbook drift**: expected "Outdated dependency", with a correction marked **Suggested edit, not verified**. Nothing is written to Confluence.
4. On the readiness check, open the **Teamwork Graph** tab: runbook, linked pages, people and team memberships. Without GitHub connected, pull requests and deployments show none, or Not assessed.
5. **Rehearse this finding** (restore target 30), then make decisions. Following step 3 as written is costly. Then run a **retest** and compare the original run with the retest.
6. **Evidence passport → Create → Verify**: expected "Content hash matches".

Full seed text (more pages and linked tasks): [DEMO_DATA_SEED.md](DEMO_DATA_SEED.md).

## 4. Rovo agents (optional; needs Rovo on your site)

Open Rovo chat and choose the **Recovery Investigator** agent. Ask: `What are the recovery risks for change <YOUR-KEY>?` Expected: a BLOCKED verdict, 1 confirmed finding citing step 3, and readiness gaps. The agent explains the engine's result; it can't change it. Rovo chat may use your site's Rovo allowance; ScenarioForge's own actions make no model calls.

## 5. MCP (optional)

1. A site or org admin enables **"Expose tools to MCP-compatible apps"** for ScenarioForge (Atlassian Administration, Rovo / MCP settings).
2. In an MCP client, add the remote server `https://mcp.atlassian.com/forge/113a7a88-0d52-4161-b72e-791a83bd9355` and sign in to your site.
3. Ask the client to call `find-recovery-risks` with `changeKey=<YOUR-KEY>`.

## What you won't need

The private GitHub demo repository: GitHub evidence only enriches the Teamwork Graph tab. The judge path above doesn't depend on it.

## Known limitations

- Experimental beta, for evaluation only.
- Outcomes are modelled by fixed rules, not measured.
- Teamwork Graph coverage is partial and can be intermittent. Gaps show as Not assessed.
- READY is reachable only when a runbook declares a recovery owner and a security-controls statement.
- "Resolved in the simulation only": the real runbook keeps its gap until a person edits it.

---

## Owner only: fresh-site test (not for Devpost)

1. Developer console → ScenarioForge → **Distribution → Sharing** (not "within organization"). Select Jira (Confluence optional). **Generate the link once.** Regenerating disables the old link, and this can't be undone.
2. On a **second** site where you are admin (not the demo site), open the link, install, and follow sections 2 and 3 above exactly.
3. Record a dated PASS or FAIL in `docs/M10_LIVE_TEST.md`. Only then paste the link into Devpost.
4. Don't change scopes, regenerate the link or submit this app id to Marketplace until judging ends (about 15 Feb 2027).
