# Teamwork Graph: integration paths for real data

Research only, public pages fetched on 2026-11-18. No authenticated calls were made, and nothing was installed, connected or written. This file extends [SCOPES_AND_INGESTION.md](SCOPES_AND_INGESTION.md) and does not repeat it. **UNVERIFIED** means no official page fetched today states it. Every owner action below is a write to or a connection with Atlassian or a third party, so under CLAUDE.md it needs the owner's approval in the owner's own words.

## 0. Cross-cutting finding: the source behind the curated fields is undocumented

- The curated-queries page (https://developer.atlassian.com/platform/teamwork-graph/curated-queries/) describes `jiraWorkItemLinkedExternalPullRequests`, `...Deployments` and `...Designs` only as "linked to a work item". It does not say which systems feed them. It also says the product is in Preview and that "every row returned is permission-filtered".
- The `ExternalPullRequest` and `ExternalDeployment` object pages connect to Jira work items only through "Content entity links entity". They do not name GitHub for Jira, the DevOps APIs or connectors as sources. See https://developer.atlassian.com/platform/teamwork-graph/api-reference/object-types/ExternalPullRequest/ and https://developer.atlassian.com/platform/teamwork-graph/api-reference/object-types/ExternalDeployment/.
- The limitations page (https://developer.atlassian.com/platform/teamwork-graph/limitations-and-considerations/) says DevOps data sent through Jira Software and through Teamwork Graph are "scoped separately". Its example: a deployment sent through both makes "the Jira work item ... surface two deployments". Atlassian also recommends that apps "start sending data through Teamwork Graph instead". This **suggests, but does not prove**, that legacy DevOps-API data (GitHub for Jira, `/rest/deployments/0.1`) is visible in the graph. Whether the curated fields return it is **UNVERIFIED** and can only be settled by a dated live test.

## 1. GitHub for Jira (now "GitHub for Atlassian")

Source: https://support.atlassian.com/jira-cloud-administration/docs/integrate-with-github/

- **Install.** A Jira **site admin** goes to Apps > Explore more apps > "GitHub for Atlassian" > Get app. The page requires "Site administrator permission for your Jira site".
- **Connect.** Get started > GitHub Cloud > sign in > **Connect** next to the organisation. The button appears only for the "Organization owner". Anyone else gets a link to send to the owner (see also https://support.atlassian.com/jira/kb/integrating-github-cloud-with-jira-cloud-when-jira-admin-is-not-a-github-organization-owner/). Repository access is "All repositories" or "Only select repositories". There is also an option for whether GitHub data appears in Rovo.
- **Personal account or private repo.** The official page covers organisations only. Community threads conflict: some users report it working, others see "requires an organization" (https://community.atlassian.com/t5/Jira-questions/Can-I-integrate-with-a-Github-personal-account/qaq-p/997699). The status is **UNVERIFIED**. The safe path is a free GitHub organisation owned by the owner, with the private repo inside it. Private repos within a selected organisation fall under the repository selection above. Private-repo specifics are **UNVERIFIED**.
- **Linking.** Put the issue key in the branch name, the commit message and the PR title. See https://support.atlassian.com/jira-software-cloud/docs/reference-issues-in-your-development-work/ and the GitHub workflows page in section 2.
- **Time to appear.** Data appears "after you push your branch". No SLA is documented, so latency is **UNVERIFIED**.
- **Cost.** The repo README says only "A separate Jira subscription is required" (https://github.com/atlassian/github-for-jira; repo deprecated). The price is **UNVERIFIED** but widely understood to be free.
- **Feeds `ExternalPullRequest` / the curated PR field?** **UNVERIFIED** (see section 0).
- **Owner actions.** (a) A site admin installs a Marketplace app, which grants the app its Jira permissions. (b) A GitHub organisation owner connects the organisation, which grants the GitHub App access to the selected repos. (c) The owner creates a branch and PR with the issue key.
- **What ScenarioForge could show.** Real linked PRs on the change issue (title, status, URL), provided the curated query returns them.
- **Confidence.** High for the Jira dev panel. Low for the curated field.

## 2. Deployments

### 2a. Jira Software Deployments API (`POST /rest/deployments/0.1/bulk`)

- **Auth.** For on-premises or system tools, a **site admin** creates OAuth 2.0 credentials (client ID and secret) in Jira Software and grants them permissions such as deployments. These are "system-to-system" and not tied to the admin's user. The admin page's exact menu path is not given there; "Apps > OAuth credentials" is **UNVERIFIED**.
- **Token.** `POST https://api.atlassian.com/oauth/token` with `grant_type: client_credentials`. The token lifetime is about 15 minutes.
- **Call base.** `https://api.atlassian.com/jira/deployments/0.1/cloud/<cloudId>/bulk`, where the cloud ID comes from `/_edge/tenant_info`. Source: https://developer.atlassian.com/cloud/jira/software/integrate-jsw-cloud-with-onpremises-tools/
- **Other auth routes.** OAuth scope `write:deployment-info:jira`. Connect apps need `jiraDeploymentInfoProvider`. Forge apps need the `devops:deploymentInfoProvider` module. Source: https://developer.atlassian.com/cloud/jira/software/rest/api-group-deployments/
- **ScenarioForge must not take this route.** A Forge module is a manifest change and the call is a write, so CLAUDE.md forbids it. Only an owner-run external script with admin-created credentials would fit, and that is still a Jira write needing approval.
- **Fields.** The example payload has `deploymentSequenceNumber`, `updateSequenceNumber`, `pipeline`, `environment` (`id`, `displayName`, `type`) and `state`. Associations use `associationType: "issueIdOrKeys"` with `values: [issue keys]`. Which fields are mandatory is **UNVERIFIED**: the fetched schema was truncated. Check the swagger linked on that page.
- **Environment type.** The `ExternalDeployment` object page lists DEVELOPMENT, TESTING, STAGING, PRODUCTION and UNMAPPED. A `testing` or `development` event is therefore a valid type and implies no production deployment. The REST enum is consistent with this per third-party docs; the REST page itself is **UNVERIFIED**.
- **Feeds the graph?** **UNVERIFIED** (section 0).

### 2b. GitHub Actions through GitHub for Atlassian (preferred)

Source: https://support.atlassian.com/jira-cloud-administration/docs/link-github-workflows-and-deployments-to-jira-issues/

- **How a deployment gets in.** Create a GitHub deployment (API or `chrnorm/deployment-action`) and at least one deployment status. The app "only listens to `deployment_status` events".
- **Linking.** Jira links the deployment through commits with issue keys on the deployed branch.
- **Environment type.** Mapped by name to development, testing, staging or production. A `.jira/config.yml` `environmentMapping` file can override this, with up to 10 globs per type. Naming the environment `testing` gives a non-production deployment.
- **Who can see it.** Viewers need the "View Development Tools" permission to see the dev panel.
- **Owner actions.** Section 1 actions, then commit a workflow to the owner's repo and run it once. This needs no new credentials in Jira.
- **What ScenarioForge could show.** A real deployment to a "testing" environment linked to the change issue.
- **Confidence.** High that it shows in the Jira dev panel. Low for the curated field.

## 3. Designs: Figma for Jira

Source: https://support.atlassian.com/jira-software-cloud/docs/integrate-figma-with-jira/

- **Install.** Needs "Jira site administrator permissions and Figma team admin permissions". The Marketplace app is free.
- **Link.** In the issue view, choose "Add design", paste the Figma URL, select Link, and allow access if prompted. The page also says designs can be linked without the app setup when the team already uses Figma.
- **Figma plan.** Not stated. Whether a free Starter plan works is **UNVERIFIED**.
- **Other design tools.** None are named on this page.
- **Graph.** The relationship "Jira work item links external design" exists (per SCOPES_AND_INGESTION.md). This is the best-documented of the three external paths, but the curated field still needs live verification.
- **Owner actions.** Install the app (grants permissions), authorise Figma (connects a service), then link one file (a Jira write).
- **Confidence.** Medium.

## 4. Confluence links

- **Page to page.** `confluencePageLinkedConfluencePages` returns pages "linked from a given page" (outbound). Whether body links or some other mechanism feed it is **UNVERIFIED**; the curated page does not say. The test is to create (with approval) a page whose body links to a runbook page, then query the field.
- **Jira issue to Confluence page (remote link or mention).** There is no curated field (per SCOPES_AND_INGESTION.md). It needs persisted Cypher over "Jira work item links Jira work item remote link". Whether the remote link resolves to a Confluence page node is **UNVERIFIED**.
- **Owner actions.** None beyond page edits, which are writes and need approval. No new service connection is needed.
- **Confidence.** Medium for page to page. Low for issue to page through curated queries.

## 5. Ingestion latency

No official page fetched documents latency for any path: GitHub, deployments, Figma, Confluence links or the graph generally. Status: **UNVERIFIED** for all. A live test should record the timestamp of the action and of the first non-empty query.

## Ranked recommendation (minimum genuine integrations for MC-62)

1. **Confluence page-to-page body link.** No new service, the curated field exists, and the cost is a page edit. Do it first, with approval.
2. **GitHub for Atlassian plus one PR with the issue key, in an owner-owned free organisation.** This is the most recognisable "real change" signal. Pair it with
3. **One GitHub Actions deployment to an environment named `testing`.** It reuses integration 2, adds no Jira credentials and implies no production deploy. Prefer this over the raw Deployments API.
4. **Figma for Jira, one linked design.** Optional. The design relationship is best documented, but it adds the least value to a recovery-rehearsal story.

Skip the raw Deployments API (2a) and any Forge DevOps module (it would be a manifest change).

For every path, only a dated entry in a `docs/*LIVE_TEST*.md` showing the curated query returning data permits a "live" claim. Until then the UI shows "Not assessed / unavailable".
