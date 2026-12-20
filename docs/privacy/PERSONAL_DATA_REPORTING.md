# Personal-data reporting and closed-account erasure

Status: **Automated tests passed** (2026-11-19). Not deployed anywhere. Needs owner approval
before any deploy, because it adds a scope.

## 1. Audit: where Atlassian account IDs are stored (judged release, production 2.2.0)

| Entity / key prefix                                | What holds an account ID                                                                                        | Written in production?                          |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `rehearsal-history` `sfh1:<inst>:<acct>:…`         | Raw account ID, escaped (not hashed), in every history key; `owner` and `approvedBy` in run records             | Yes (SF_STORAGE)                                |
| `rehearsal-history` `sf-passport:<hash>:…`         | SHA-256 of (installation, account ID) in the key; no raw ID in records                                          | Yes                                             |
| `crisis-room` `sfc1:<inst>:room:<id>`              | Raw IDs of owner, commander and participants in the event log; free text participants type                      | Yes (SF_CRISIS)                                 |
| `crisis-room` `sfc1:<inst>:ridx:<hash>`            | Per-person room list, keyed by SHA-256 of the account ID                                                        | Yes                                             |
| `ai-governance` `ai-cache:entry:<hash>`            | Cache scope = raw account ID inside `canonicalKey`; 15-min validity, max 200 entries, evicted on the next write | **Yes, even with SF_AI off** (Rovo/MCP actions) |
| `ai-governance` `ai-governance:ledger:<period>`    | Per-user counters and reservations keyed by raw account ID                                                      | No: only with SF_AI=enabled                     |
| `rehearsal-history` `remediation-item:…`           | `approvedBy`                                                                                                    | No: only with SF_REMEDIATION_WRITE              |
| `rehearsal-history` `sf-privacy:v1:accounts` (new) | Registry: account ID → last stored time, installations, room ids                                                | After this release                              |

No names, emails or avatars are stored by the app. Teamwork Graph names are shown, not stored.
Crisis Room free text could contain a name if a participant types one.

## 2. Design (minimum necessary)

- **Registry** ([src/privacy/registry.ts](../../src/privacy/registry.ts)): forge storage cannot be listed
  without custom indexes, so each resolver that stores personal data records the caller:
  `saveRehearsalRun`, `saveRetest`, `createPassport`, `crisisOpenRoom`, `crisisCommand` (includes
  join), `crisisInviteToken`, `crisisSaveDebrief`, and Rovo/MCP cache writes. Rewritten at most
  daily per account; never fails the user's call; capped at 1000 accounts.
- **Weekly cycle** ([src/privacy/report.ts](../../src/privacy/report.ts)): scheduled trigger
  `interval: week` → `privacy.reportPersonalData` (Forge Privacy API, batches of 90 handled by
  the SDK). Not more than once per 7-day cycle. `closed` → mark, erase, drop. `updated` → no
  action (no profile data stored). A failed report changes nothing; a failed erasure stays marked
  and is retried next week without re-reporting. Logs carry counts only.
- **Erasure** ([src/privacy/erase.ts](../../src/privacy/erase.ts)): keys derived only from the
  account ID and installation: history index, runs, retests, own pending deletes; passport index
  and passports; the account's room index; every listed room whose record contains the account
  (whole room deleted; redacting an append-only log would break replay); cache entries whose scope
  is the account.

### Known limits (stated, not hidden)

- Accounts that stored data before this release are registered on their next write. Production
  2.2.0 has had no users besides the owner (the judges' link has not been generated).
- Crisis rooms an account joined before this release are not known to the registry; they are
  still removed by the existing lazy retention.
- AI ledger and remediation approvals are not erased, because the judged release never writes them.
  Enabling `SF_AI` or `SF_REMEDIATION_WRITE` requires extending `eraseAccount` first.

## 3. Permission change (exact)

Proposed manifest: [manifests/judged-release-privacy.yml](../../manifests/judged-release-privacy.yml).
Diff against the deployed `manifests/judged-release.yml` (enforced by
[test/privacyReporting.test.ts](../../test/privacyReporting.test.ts)):

```diff
+    - key: fn-privacy-report
+      handler: index.privacyReport
+  scheduledTrigger:
+    - key: privacy-report-weekly
+      function: fn-privacy-report
+      interval: week
 ...
+    - report:personal-data
```

No egress, no new entity, no Jira or Confluence write. `report:personal-data` is the scope the
Forge docs list for the User privacy API.

## 4. Impact on the existing production install

`forge lint -e production` on the variant (2026-11-19): _"This deployment triggers a major version
upgrade in the production environment because: Change due to scope modification"_.

- The install stays on major version 2 (current 2.2.0) and keeps working until a site admin
  accepts the update in Manage apps. Nothing breaks if they do not.
- Until accepted, the weekly trigger does not run on that site, so reporting starts only after
  acceptance.
- If the judges' link is generated later, it installs the latest major version (with the scope).

## 5. Deployment plan (each step needs owner approval)

1. Owner approves the scope change and this design.
2. Deploy to a test environment first (graph-test) and accept the upgrade there. Save one
   rehearsal so the tester is registered. A weekly trigger first runs within its interval, so
   check `forge logs -e graph-test` for the "Privacy report" status line (counts only) and no
   "Privacy report failed" line.
3. Owner approves production. Merge into `deploy/production-v4`, copy the variant to
   `manifest.yml`, `forge deploy -e production` (major version 3).
4. Site admin accepts the upgrade on the existing install. No reinstall, no sharing change.
5. Publish the privacy policy paragraph on closed accounts only after step 4.

## 6. Distribution declaration

- "Does your app store personal data?" → **Yes** (account IDs, and free text in Crisis Room).
- Personal-data reporting: **Yes, via the Forge Privacy API, weekly**, effective only once step 4 is
  done. Until then the honest answer is Yes-with-no-reporting.
