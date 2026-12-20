#!/usr/bin/env node
/* global process, console, Buffer */
// ScenarioForge demo seeding CLI. Default mode is an OFFLINE dry run.
//
//   node scripts/demo-seed/seed.mjs [--dry-run]            print the plan, no network
//   node scripts/demo-seed/seed.mjs --verify               print expected TWG effects, no network
//   node scripts/demo-seed/seed.mjs --apply --i-have-approval [--assign-self] [--edit-anchor-page]
//   node scripts/demo-seed/seed.mjs --cleanup --i-have-approval
//
// --apply/--cleanup write to an Atlassian site and need the owner's written approval
// (docs/twg/DEMO_DATA.md). Credentials come only from env: SF_DEMO_SITE (host, e.g.
// <demo-site>.atlassian.net), SF_DEMO_EMAIL, SF_DEMO_API_TOKEN. They are never printed.
// This runs as the owner's own user locally; the Forge app's scopes are unchanged.

import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPlan, DEMO_LABEL, EXPECTED_TWG } from './plan.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MANIFEST = join(HERE, '.state', 'manifest.json');

export function parseArgs(argv) {
  const flags = new Set(argv);
  const modes = ['--apply', '--verify', '--cleanup', '--dry-run', '--check'].filter((m) =>
    flags.has(m),
  );
  if (modes.length > 1) throw new Error(`Choose one mode, got ${modes.join(' ')}`);
  return {
    mode: (modes[0] ?? '--dry-run').slice(2),
    approved: flags.has('--i-have-approval'),
    assignSelf: flags.has('--assign-self'),
    editAnchorPage: flags.has('--edit-anchor-page'),
  };
}

/** Pure: which manifest entries cleanup may delete. Needs an id AND the demo label. */
export function cleanupTargets(manifest, label = DEMO_LABEL) {
  const entries = Array.isArray(manifest?.entries) ? manifest.entries : [];
  return entries.filter(
    (e) =>
      e &&
      typeof e.id === 'string' &&
      e.id.length > 0 &&
      Array.isArray(e.labels) &&
      e.labels.includes(label) &&
      ['jira-issue', 'jira-remote-link', 'confluence-page'].includes(e.kind),
  );
}

export function formatPlan(plan) {
  const lines = [
    `ScenarioForge demo plan (offline). Project ${plan.project}, anchor ${plan.anchorIssue}, space ${plan.space}.`,
  ];
  const counts = {};
  for (const r of plan.records) {
    counts[r.kind] = (counts[r.kind] ?? 0) + 1;
    lines.push(`  [${r.kind}] ${r.title}`);
  }
  lines.push(
    `Totals: ${Object.entries(counts)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ')}`,
  );
  lines.push('Dry run only: nothing was read from or written to any site.');
  return lines.join('\n');
}

const CLOUD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const basic = (email, token) => `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;

/**
 * Two credential modes; secrets come only from env and are never printed.
 * - Scoped tokens (preferred): SF_DEMO_CLOUD_ID + SF_DEMO_JIRA_TOKEN +
 *   SF_DEMO_CONFLUENCE_TOKEN. Calls go to api.atlassian.com/ex/{jira|confluence}/{cloudId},
 *   the only base Atlassian accepts for scoped API tokens.
 * - Classic token: SF_DEMO_API_TOKEN, calls go to https://<site>.
 * SF_DEMO_SITE and SF_DEMO_EMAIL are always required (the site also builds absolute links).
 */
export function credentials(env) {
  const site = env.SF_DEMO_SITE;
  const email = env.SF_DEMO_EMAIL;
  if (!site || !email) throw new Error('Set SF_DEMO_SITE and SF_DEMO_EMAIL.');
  if (!/^[a-z0-9-]+\.atlassian\.net$/i.test(site))
    throw new Error('SF_DEMO_SITE must be <name>.atlassian.net');
  const siteBase = `https://${site}`;
  const { SF_DEMO_CLOUD_ID: cloudId, SF_DEMO_JIRA_TOKEN: jt, SF_DEMO_CONFLUENCE_TOKEN: ct } = env;
  if (cloudId || jt || ct) {
    if (!cloudId || !jt || !ct)
      throw new Error(
        'Scoped mode needs SF_DEMO_CLOUD_ID, SF_DEMO_JIRA_TOKEN and SF_DEMO_CONFLUENCE_TOKEN.',
      );
    if (!CLOUD_ID.test(cloudId))
      throw new Error('SF_DEMO_CLOUD_ID must be the site cloud id (UUID).');
    return {
      mode: 'scoped',
      siteBase,
      jira: { base: `https://api.atlassian.com/ex/jira/${cloudId}`, auth: basic(email, jt) },
      confluence: {
        base: `https://api.atlassian.com/ex/confluence/${cloudId}`,
        auth: basic(email, ct),
      },
    };
  }
  const token = env.SF_DEMO_API_TOKEN;
  if (!token)
    throw new Error(
      'Set SF_DEMO_API_TOKEN, or scoped SF_DEMO_CLOUD_ID + SF_DEMO_JIRA_TOKEN + SF_DEMO_CONFLUENCE_TOKEN.',
    );
  const both = { base: siteBase, auth: basic(email, token) };
  return { mode: 'classic', siteBase, jira: both, confluence: both };
}

function client(env, fetchImpl) {
  const creds = credentials(env);
  const call = async function call(method, path, body) {
    const target = path.startsWith('/wiki/') ? creds.confluence : creds.jira;
    const res = await fetchImpl(`${target.base}${path}`, {
      method,
      headers: {
        Authorization: target.auth,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`${method} ${path.split('?')[0]} failed: HTTP ${res.status}`);
    const text = res.status === 204 ? '' : await res.text();
    return text ? JSON.parse(text) : {};
  };
  // Absolute site origin, for links stored in other products (a remote link needs a full URL).
  call.base = creds.siteBase;
  call.mode = creds.mode;
  return call;
}

const esc = (s) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function pageBody(rec, titles) {
  // Confluence storage format page links: <ac:link><ri:page ri:content-title="..."/></ac:link>
  const paras = rec.paragraphs.map((p) => `<p>${esc(p)}</p>`).join('');
  const links = rec.linksTo
    .map((ref) => `<li><ac:link><ri:page ri:content-title="${esc(titles[ref])}" /></ac:link></li>`)
    .join('');
  return `${paras}<p>Related pages:</p><ul>${links}</ul>`;
}

function adf(text) {
  return {
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

async function apply(plan, call, log, opts, manifest) {
  const keys = {};

  // Existing demo issues: Jira REST v3 "Search for issues using JQL (enhanced search)"
  // GET /rest/api/3/search/jql  https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/
  const jql = encodeURIComponent(`project = ${plan.project} AND labels = "${plan.label}"`);
  const found = await call(
    'GET',
    `/rest/api/3/search/jql?jql=${jql}&fields=summary,labels&maxResults=100`,
  );
  const byTitle = new Map((found.issues ?? []).map((i) => [i.fields.summary, i.key]));

  let selfId;
  if (opts.assignSelf) {
    // GET /rest/api/3/myself (Jira REST v3 Myself). Only ever the running user.
    selfId = (await call('GET', '/rest/api/3/myself')).accountId;
  }

  for (const r of plan.records.filter((x) => x.kind === 'jira-issue')) {
    let key = byTitle.get(r.title);
    if (key) log(`exists  ${r.title}`);
    else {
      // POST /rest/api/3/issue  https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issues/#api-rest-api-3-issue-post
      const fields = {
        project: { key: r.project },
        issuetype: { name: r.issueType },
        summary: r.title,
        labels: r.labels,
        description: adf(r.text),
      };
      if (selfId) fields.assignee = { accountId: selfId };
      key = (await call('POST', '/rest/api/3/issue', { fields })).key;
      log(`created ${r.title}`);
    }
    keys[r.ref] = key;
    manifest.entries.push({ kind: r.kind, ref: r.ref, id: key, title: r.title, labels: r.labels });
  }

  // Existing links on the anchor issue, to stay idempotent. Read through enhanced JQL
  // search (same scopes as --check) rather than GET /issue/{key}, whose granular
  // scope set is larger; a scoped token without those returns 401.
  const anchorJql = encodeURIComponent(`key = ${plan.anchorIssue}`);
  const anchor = (
    await call('GET', `/rest/api/3/search/jql?jql=${anchorJql}&fields=issuelinks&maxResults=1`)
  ).issues?.[0];
  if (!anchor) throw new Error(`Anchor issue ${plan.anchorIssue} not found or not visible.`);
  const linked = new Set(
    (anchor.fields?.issuelinks ?? [])
      .map((l) => (l.inwardIssue ?? l.outwardIssue)?.key)
      .filter(Boolean),
  );
  for (const r of plan.records.filter((x) => x.kind === 'jira-issue-link')) {
    const fromKey = keys[r.from];
    if (linked.has(fromKey)) {
      log(`exists  ${r.title}`);
      continue;
    }
    // POST /rest/api/3/issueLink  https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-links/
    // Removed implicitly when the demo issue is deleted at cleanup.
    await call('POST', '/rest/api/3/issueLink', {
      type: { name: r.linkType },
      inwardIssue: { key: fromKey },
      outwardIssue: { key: r.to },
    });
    log(`created ${r.title}`);
  }

  // Confluence REST v2: GET /wiki/api/v2/spaces?keys=  https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-space/
  const space = (await call('GET', `/wiki/api/v2/spaces?keys=${plan.space}`)).results?.[0];
  if (!space) throw new Error(`Space ${plan.space} not found`);
  // GET /wiki/api/v2/pages?space-id=&title=  https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/
  const findPage = async (title) =>
    (
      await call(
        'GET',
        `/wiki/api/v2/pages?space-id=${space.id}&title=${encodeURIComponent(title)}&status=current`,
      )
    ).results?.[0];
  const anchorPage = await findPage(plan.anchorPageTitle);
  if (!anchorPage) throw new Error('Anchor runbook page not found');
  const titles = { anchor: plan.anchorPageTitle };
  for (const r of plan.records) if (r.kind === 'confluence-page') titles[r.ref] = r.title;

  for (const r of plan.records.filter((x) => x.kind === 'confluence-page')) {
    let page = await findPage(r.title);
    if (page) log(`exists  ${r.title}`);
    else {
      // POST /wiki/api/v2/pages (storage representation)
      page = await call('POST', '/wiki/api/v2/pages', {
        spaceId: space.id,
        status: 'current',
        title: r.title,
        body: { representation: 'storage', value: pageBody(r, titles) },
      });
      // v2 has no label-add endpoint; v1 POST /wiki/rest/api/content/{id}/label
      // https://developer.atlassian.com/cloud/confluence/rest/v1/api-group-content-labels/
      await call('POST', `/wiki/rest/api/content/${page.id}/label`, [
        { prefix: 'global', name: plan.label },
      ]);
      log(`created ${r.title}`);
    }
    manifest.entries.push({
      kind: r.kind,
      ref: r.ref,
      id: String(page.id),
      title: r.title,
      labels: r.labels,
    });
  }

  const remote = plan.records.find((x) => x.kind === 'jira-remote-link');
  if (remote) {
    // POST /rest/api/3/issue/{key}/remotelink with globalId is an upsert (same globalId updates).
    // https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-remote-links/
    // v2 list results carry only a relative webui link; the remote link needs an absolute URL.
    const webui = anchorPage._links?.webui ?? '';
    const url = `${call.base}/wiki${webui}`;
    const res = await call('POST', `/rest/api/3/issue/${remote.issue}/remotelink`, {
      globalId: remote.globalId,
      object: { url, title: plan.anchorPageTitle },
    });
    manifest.entries.push({
      kind: remote.kind,
      ref: remote.ref,
      id: String(res.id),
      issue: remote.issue,
      globalId: remote.globalId,
      title: remote.title,
      labels: remote.labels,
    });
    log(`upserted ${remote.title}`);
  }

  if (plan.records.some((x) => x.kind === 'confluence-anchor-append')) {
    log(
      'NOTE: --edit-anchor-page is planned but not automated; append links to RB-AUTH-01 by hand after approval.',
    );
  }
  return manifest;
}

async function cleanup(manifest, call, log) {
  for (const e of cleanupTargets(manifest)) {
    if (e.kind === 'jira-issue') {
      const issue = await call('GET', `/rest/api/3/issue/${e.id}?fields=labels,summary`);
      if (!issue.fields?.labels?.includes(DEMO_LABEL) || issue.fields.summary !== e.title) {
        log(`skip    ${e.title} (label/title mismatch)`);
        continue;
      }
      // DELETE /rest/api/3/issue/{key}
      await call('DELETE', `/rest/api/3/issue/${e.id}`);
    } else if (e.kind === 'confluence-page') {
      // GET /wiki/api/v2/pages/{id}/labels
      const labels = await call('GET', `/wiki/api/v2/pages/${e.id}/labels`);
      // GET /wiki/api/v2/pages/{id}: the live title must still match too.
      const page = await call('GET', `/wiki/api/v2/pages/${e.id}`);
      if (!(labels.results ?? []).some((l) => l.name === DEMO_LABEL) || page.title !== e.title) {
        log(`skip    ${e.title} (label/title mismatch)`);
        continue;
      }
      // DELETE /wiki/api/v2/pages/{id} moves the page to trash (recoverable).
      await call('DELETE', `/wiki/api/v2/pages/${e.id}`);
    } else if (e.kind === 'jira-remote-link') {
      if (!e.globalId?.startsWith(`${DEMO_LABEL}:`)) continue;
      // Delete by globalId (documented form), so only the link this tool created can match,
      // whatever the manifest's numeric id says.
      // DELETE /rest/api/3/issue/{key}/remotelink?globalId=
      await call(
        'DELETE',
        `/rest/api/3/issue/${encodeURIComponent(e.issue)}/remotelink?globalId=${encodeURIComponent(e.globalId)}`,
      );
    }
    log(`deleted ${e.title}`);
  }
}

/**
 * Read-only: report which planned records already exist on the site. GETs only;
 * never writes, so it needs no approval flag (it does need the owner's credentials).
 */
export async function check(plan, call, log) {
  const report = [];
  const jql = encodeURIComponent(`project = ${plan.project} AND labels = "${plan.label}"`);
  const found = await call(
    'GET',
    `/rest/api/3/search/jql?jql=${jql}&fields=summary,labels,issuelinks&maxResults=100`,
  );
  const issues = new Map((found.issues ?? []).map((i) => [i.fields.summary, i]));
  const space = (await call('GET', `/wiki/api/v2/spaces?keys=${plan.space}`)).results?.[0];
  const pageExists = async (title) =>
    space
      ? Boolean(
          (
            await call(
              'GET',
              `/wiki/api/v2/pages?space-id=${space.id}&title=${encodeURIComponent(title)}&status=current`,
            )
          ).results?.[0],
        )
      : false;
  const titleOf = new Map(
    plan.records.filter((r) => r.kind === 'jira-issue').map((r) => [r.ref, r.title]),
  );
  const remotes = new Map();
  for (const r of plan.records) {
    let exists = false;
    if (r.kind === 'jira-issue') exists = issues.has(r.title);
    else if (r.kind === 'jira-issue-link') {
      const links = issues.get(titleOf.get(r.from))?.fields?.issuelinks ?? [];
      exists = links.some((l) => (l.outwardIssue ?? l.inwardIssue)?.key === r.to);
    } else if (r.kind === 'jira-remote-link') {
      if (!remotes.has(r.globalId))
        remotes.set(
          r.globalId,
          await call(
            'GET',
            `/rest/api/3/issue/${encodeURIComponent(r.issue)}/remotelink?globalId=${encodeURIComponent(r.globalId)}`,
          ).catch(() => null),
        );
      const remote = remotes.get(r.globalId);
      exists = Boolean(remote && (Array.isArray(remote) ? remote.length : remote.id));
    } else if (r.kind === 'confluence-page') exists = await pageExists(r.title);
    report.push({ ref: r.ref, kind: r.kind, title: r.title, exists });
    log(`${exists ? 'exists ' : 'missing'} ${r.kind.padEnd(18)} ${r.title}`);
  }
  if (!space) log(`Space ${plan.space} not found: every page is reported missing.`);
  return report;
}

export async function run({
  argv = [],
  env = {},
  fetchImpl = globalThis.fetch,
  log = console.log,
  manifestPath = DEFAULT_MANIFEST,
} = {}) {
  const opts = parseArgs(argv);
  const plan = buildPlan(opts);
  if (opts.mode === 'dry-run') {
    log(formatPlan(plan));
    return { mode: 'dry-run', plan };
  }
  if (opts.mode === 'verify') {
    for (const t of EXPECTED_TWG) log(`${t.query.padEnd(42)} [${t.support}] ${t.expect}`);
    log('Verify in the app (Teamwork Graph view on MC-62); TWG ingestion delay is not guaranteed.');
    return { mode: 'verify' };
  }
  if (opts.mode === 'check') {
    const report = await check(plan, client(env, fetchImpl), log);
    return { mode: 'check', report };
  }
  if (!opts.approved) {
    throw new Error(
      `--${opts.mode} writes to an Atlassian site and requires --i-have-approval (owner approval recorded in docs/AGENT_HANDOFF.md).`,
    );
  }
  const call = client(env, fetchImpl);
  if (opts.mode === 'apply') {
    // The manifest is written even when apply fails part-way, so every record created
    // before the failure is recorded for cleanup. Re-running is idempotent (records
    // are found again by label and exact title), so nothing is duplicated.
    const manifest = { label: plan.label, createdAt: new Date().toISOString(), entries: [] };
    try {
      await apply(plan, call, log, opts, manifest);
    } finally {
      mkdirSync(dirname(manifestPath), { recursive: true });
      writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      log(`Manifest written (${manifest.entries.length} entries).`);
    }
    return { mode: 'apply', manifest };
  }
  if (!existsSync(manifestPath)) throw new Error('No manifest; nothing to clean up.');
  await cleanup(JSON.parse(readFileSync(manifestPath, 'utf8')), call, log);
  return { mode: 'cleanup' };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  run({ argv: process.argv.slice(2), env: process.env }).catch((err) => {
    console.error(String(err?.message ?? err));
    process.exit(1);
  });
}
