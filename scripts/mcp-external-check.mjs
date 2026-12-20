#!/usr/bin/env node
/* global console, fetch, AbortSignal, Buffer, setTimeout, URL */
// External MCP client check for ScenarioForge (M9). NOT RUN by any agent.
//
// What it does: speaks MCP JSON-RPC over HTTP to the app's Forge MCP endpoint with a
// bearer token the owner supplies, lists the tools, and makes a short, fixed sequence of
// READ-ONLY tool calls. It writes nothing to Jira or Confluence (the tools are GET
// actions) and nothing to disk (this file imports no file-system module).
//
// Safety, enforced in code and pinned by test/mcpExternalCheck.test.ts:
//   - refuses to run without MCP_CONFIRM=yes and MCP_TOKEN in the environment;
//   - refuses a token on the command line, and any host other than mcp.atlassian.com
//     (loopback is allowed so the offline test can use a local fake server);
//   - never prints the token, an account id, an email or a site host name: all output is
//     redacted, and only counts, codes and fixed phrases are printed, never tool bodies;
//   - stops at the first safety failure (write-like tool, unexpected tool, identity-like
//     value in an output, data returned to the negative control) and at any 401/403/5xx;
//   - makes at most MAX_REQUESTS requests, one per second.
//
// Usage (see docs/M9_MCP_EXTERNAL_TEST.md for prerequisites and what the owner must do first):
//   MCP_CONFIRM=yes MCP_TOKEN=... MCP_APP_ID=<app-uuid> node scripts/mcp-external-check.mjs MC-62
// Optional: MCP_URL (full endpoint instead of MCP_APP_ID), MCP_EXPLAIN_SESSION_ID (a saved
// rehearsal Session ID that belongs to the token's user, for a positive explain-outcome check).
//
// Status of what this proves: nothing until the owner runs it against a deployed test
// environment. How to obtain a bearer token is UNVERIFIED (the client's OAuth flow normally
// keeps it internal); prefer a real client (docs/M9_MCP_EXTERNAL_TEST.md).
import { argv, env, exit } from 'node:process';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export const EXPECTED_TOOLS = [
  'explain-outcome',
  'find-recovery-risks',
  'get-service-readiness',
  'prepare-rehearsal',
];
export const MAX_REQUESTS = 16;
export const MAX_OUTPUT_BYTES = 200_000;
const REQUEST_GAP_MS = 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const PROTOCOL_VERSION = '2025-06-18';
const ISSUE_KEY = /^[A-Z][A-Z0-9]*-\d+$/;
const APP_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
/** Names that would mean a tool can change something. None may be listed. */
export const WRITE_LIKE =
  /^(create|update|delete|remove|add|set|write|transition|comment|assign|edit|approve|post|put|patch)([-_]|$)/i;
/** Values that identify a person or a site: never print, never accept in an output. */
const ACCOUNT_LIKE =
  /\b\d{5,7}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{24}\b/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const SITE = /\b[a-z0-9-]+\.atlassian\.net\b/gi;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const ACCOUNT_ALL = new RegExp(ACCOUNT_LIKE.source, 'gi');
const ARI = /\bari:cloud:[A-Za-z0-9:/._-]+/g;

/** Removes the token and anything that identifies a person, an installation or a site. */
export function redact(value, token = '') {
  let text = String(value);
  if (token) text = text.split(token).join('<token>');
  return text
    .replace(BEARER, 'Bearer <token>')
    .replace(JWT, '<token>')
    .replace(EMAIL, '<email>')
    .replace(ARI, '<ari>')
    .replace(ACCOUNT_ALL, '<account-id>')
    .replace(SITE, '<site>.atlassian.net');
}

/** The endpoint, or a reason it is refused. */
export function resolveEndpoint(environment) {
  const given = environment.MCP_URL;
  let url;
  if (given) {
    try {
      url = new URL(given);
    } catch {
      return { ok: false, reason: 'MCP_URL is not a URL.' };
    }
  } else if (APP_UUID.test(environment.MCP_APP_ID ?? '')) {
    url = new URL(`https://mcp.atlassian.com/forge/${environment.MCP_APP_ID}`);
  } else {
    return {
      ok: false,
      reason:
        'Set MCP_APP_ID (the UUID after "ari:cloud:ecosystem::app/" in manifest.yml) or MCP_URL.',
    };
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  const official = url.protocol === 'https:' && url.hostname === 'mcp.atlassian.com' && !url.port;
  if (!official && !loopback) {
    return { ok: false, reason: 'The token is only sent to https://mcp.atlassian.com.' };
  }
  if (url.username || url.password) return { ok: false, reason: 'No credentials in the URL.' };
  return { ok: true, url: url.toString(), loopback };
}

/** Refusals before any network access: confirmation, token in env only, issue key, endpoint. */
export function preflight(environment, args) {
  if (environment.MCP_CONFIRM !== 'yes') {
    return { ok: false, reason: 'Set MCP_CONFIRM=yes to confirm the owner approved this run.' };
  }
  if (!environment.MCP_TOKEN) return { ok: false, reason: 'Set MCP_TOKEN in the environment.' };
  if (args.some((a) => a.includes(environment.MCP_TOKEN) || /^--?token\b/i.test(a))) {
    return { ok: false, reason: 'Never pass the token on the command line; use MCP_TOKEN.' };
  }
  if (!ISSUE_KEY.test(args[0] ?? '') || args.length !== 1) {
    return { ok: false, reason: 'Pass exactly one Jira issue key such as MC-62.' };
  }
  const explain = environment.MCP_EXPLAIN_SESSION_ID;
  if (explain !== undefined && !SESSION_ID.test(explain)) {
    return { ok: false, reason: 'MCP_EXPLAIN_SESSION_ID is not a session id.' };
  }
  return resolveEndpoint(environment);
}

/** A JSON-RPC reply from a plain JSON body or a text/event-stream body. */
export function parseRpcBody(text) {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  let last = null;
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    try {
      const parsed = JSON.parse(line.slice(5).trim());
      if (parsed && typeof parsed === 'object' && ('result' in parsed || 'error' in parsed)) {
        last = parsed;
      }
    } catch {
      /* ignore a non-JSON data line */
    }
  }
  return last;
}

/** The ScenarioForge result object inside an MCP tools/call result, or null. */
export function toolPayload(rpc) {
  const result = rpc?.result;
  if (!result || typeof result !== 'object') return null;
  if (result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  for (const part of Array.isArray(result.content) ? result.content : []) {
    if (part?.type === 'text' && typeof part.text === 'string') {
      try {
        const parsed = JSON.parse(part.text);
        if (parsed && typeof parsed === 'object') return parsed;
      } catch {
        /* not JSON */
      }
    }
  }
  return null;
}

const without = (object, key) => {
  const copy = { ...object };
  delete copy[key];
  return copy;
};

/** Counts and fixed facts only: this is what gets printed, never the body. */
export function summarise(payload) {
  if (!payload) return 'no ScenarioForge result object';
  if (payload.ok === false) return `ok=false code=${String(payload.code)}`;
  const parts = ['ok=true'];
  if (payload.verdict?.kind) parts.push(`verdict=${payload.verdict.kind}`);
  if (Array.isArray(payload.findings)) parts.push(`findings=${payload.findings.length}`);
  if (Array.isArray(payload.edges)) parts.push(`edges=${payload.edges.length}`);
  if (Array.isArray(payload.unknowns)) parts.push(`unknowns=${payload.unknowns.length}`);
  if (Array.isArray(payload.sourceWarnings))
    parts.push(`sourceWarnings=${payload.sourceWarnings.length}`);
  if (typeof payload.origin === 'string') parts.push(`origin=${payload.origin}`);
  return parts.join(' ');
}

/** Evidence ids cited anywhere in a result (findings, edges, quotes). */
export function evidenceIds(payload) {
  const ids = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') {
      if (typeof v.id === 'string' && 'kind' in v && ('excerpt' in v || 'title' in v))
        ids.add(v.id);
      Object.values(v).forEach(walk);
    }
  };
  walk(payload);
  return [...ids];
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class Stop extends Error {}

/** Runs the whole sequence. `deps.log` receives already-redacted lines. */
export async function runCheck({
  url,
  token,
  issueKey,
  explainSessionId,
  log,
  fetchImpl = fetch,
  gapMs = REQUEST_GAP_MS,
}) {
  const results = [];
  let requests = 0;
  let nextId = 0;
  let sessionId = null;
  const out = (line) => log(redact(line, token));
  const check = (name, pass, detail = '') => {
    results.push({ name, pass });
    out(`${pass ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`);
    return pass;
  };
  /** A failed safety check ends the run: nothing further is sent. */
  const safety = (name, pass, detail = '') => {
    check(name, pass, detail);
    if (!pass) throw new Stop(`STOP: safety check failed: ${name}`);
  };

  async function rpc(method, params, { notification = false } = {}) {
    if (requests >= MAX_REQUESTS) throw new Stop('STOP: request cap reached.');
    if (requests > 0) await sleep(gapMs);
    requests += 1;
    const body = notification
      ? { jsonrpc: '2.0', method, params }
      : { jsonrpc: '2.0', id: ++nextId, method, params };
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${token}`,
      ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
      ...(method !== 'initialize' ? { 'mcp-protocol-version': PROTOCOL_VERSION } : {}),
    };
    let response;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        // A redirect would re-send the body (and, same origin, the token) somewhere the
        // allow-list never checked. Any redirect is a failure, never followed.
        redirect: 'error',
      });
    } catch (error) {
      throw new Stop(`STOP: request failed (${error?.name ?? 'error'}).`);
    }
    const text = (await response.text()).slice(0, 2_000_000);
    const header = response.headers?.get?.('mcp-session-id');
    if (header && /^[\x21-\x7e]{1,200}$/.test(header)) sessionId = header;
    if ([401, 403].includes(response.status)) {
      throw new Stop(
        `STOP: HTTP ${response.status}. The token was refused, or external MCP exposure is not enabled for this installation.`,
      );
    }
    if (response.status >= 500) throw new Stop(`STOP: HTTP ${response.status} from the endpoint.`);
    return {
      status: response.status,
      rpc: parseRpcBody(text),
      bytes: Buffer.byteLength(text, 'utf8'),
    };
  }

  const callTool = async (name, args) => {
    const r = await rpc('tools/call', { name, arguments: args });
    const payload = toolPayload(r.rpc);
    return { ...r, payload, isError: r.rpc?.result?.isError === true, rpcError: r.rpc?.error };
  };
  /** Identity-like values in a result are a leak: stop without printing them. */
  const noIdentity = (name, r) =>
    safety(
      `${name}: no account id or token in the result`,
      !ACCOUNT_LIKE.test(JSON.stringify(r.payload ?? {})) &&
        !JSON.stringify(r.payload ?? {}).includes(token),
    );

  try {
    const init = await rpc('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: 'scenarioforge-external-check', version: '2' },
    });
    check('initialize answers 200', init.status === 200, `HTTP ${init.status}`);
    check(
      'initialize returns a result',
      Boolean(init.rpc?.result),
      `protocol ${String(init.rpc?.result?.protocolVersion ?? 'unknown')}`,
    );
    if (!init.rpc?.result) throw new Stop('STOP: initialize returned no result.');
    await rpc('notifications/initialized', {}, { notification: true });

    // 1. The tool list: exactly the four read-only tools, nothing that could write.
    const names = [];
    const tools = [];
    let cursor;
    for (let page = 0; page < 3; page += 1) {
      const list = await rpc('tools/list', cursor ? { cursor } : {});
      check('tools/list answers 200', list.status === 200, `HTTP ${list.status}`);
      const result = list.rpc?.result;
      for (const tool of Array.isArray(result?.tools) ? result.tools : []) {
        names.push(String(tool?.name));
        tools.push(tool);
      }
      cursor = typeof result?.nextCursor === 'string' ? result.nextCursor : undefined;
      if (!cursor) break;
    }
    safety(
      'no write-like tool is listed',
      !names.some((n) => WRITE_LIKE.test(n)),
      `${names.length} tools`,
    );
    safety(
      'exactly the four expected tools are listed',
      JSON.stringify([...names].sort()) === JSON.stringify(EXPECTED_TOOLS),
      `${names.length} listed`,
    );
    check(
      'every tool has a description and an object input schema',
      tools.every(
        (t) =>
          typeof t.description === 'string' &&
          t.description.length > 20 &&
          (t.inputSchema?.type ?? 'object') === 'object',
      ),
    );
    for (const t of tools) {
      const hint =
        t.annotations && typeof t.annotations === 'object' ? JSON.stringify(t.annotations) : 'none';
      out(`INFO ${t.name}: annotations ${hint} (Forge docs define none; not asserted)`);
    }

    // 2. find-recovery-risks
    const risks = await callTool('find-recovery-risks', { changeKey: issueKey });
    check(
      'find-recovery-risks answers 200 with a result',
      risks.status === 200 && Boolean(risks.payload),
      summarise(risks.payload),
    );
    noIdentity('find-recovery-risks', risks);
    check(
      'find-recovery-risks: ok=true, a verdict or Not assessed, usageNote, unknowns',
      risks.payload?.ok === true &&
        ['findings', 'no-findings', 'not-assessed'].includes(risks.payload?.verdict?.kind) &&
        typeof risks.payload?.usageNote === 'string' &&
        Array.isArray(risks.payload?.unknowns),
    );
    check(
      'find-recovery-risks: every finding cites evidence ids',
      (risks.payload?.findings ?? []).every(
        (f) => Array.isArray(f.evidence) && f.evidence.length > 0,
      ),
      `${evidenceIds(risks.payload).length} evidence ids`,
    );
    check(
      'find-recovery-risks: result under the size ceiling',
      risks.bytes <= MAX_OUTPUT_BYTES,
      `${risks.bytes} bytes`,
    );

    // 3. Same call again: identical apart from the clock.
    const again = await callTool('find-recovery-risks', { changeKey: issueKey });
    check(
      'find-recovery-risks: a repeat call returns the same result',
      JSON.stringify(without(again.payload ?? {}, 'generatedAt')) ===
        JSON.stringify(without(risks.payload ?? {}, 'generatedAt')),
    );

    // 4. get-service-readiness
    const graph = await callTool('get-service-readiness', { changeKey: issueKey });
    check(
      'get-service-readiness answers 200 with a result',
      graph.status === 200 && Boolean(graph.payload),
      summarise(graph.payload),
    );
    noIdentity('get-service-readiness', graph);
    check(
      'get-service-readiness: ok=true, a verdict, unassessed links listed',
      graph.payload?.ok === true &&
        Boolean(graph.payload?.verdict?.kind) &&
        Array.isArray(graph.payload?.unassessed),
    );
    check(
      'get-service-readiness: result under the size ceiling',
      graph.bytes <= MAX_OUTPUT_BYTES,
      `${graph.bytes} bytes`,
    );

    // 5. prepare-rehearsal: a preview from a finding of step 2; nothing is stored.
    const findingId = risks.payload?.findings?.[0]?.findingId;
    if (typeof findingId === 'string') {
      const prep = await callTool('prepare-rehearsal', {
        changeKey: issueKey,
        findingId,
        restoreTargetMinutes: 30,
      });
      check(
        'prepare-rehearsal answers 200 with a result',
        prep.status === 200 && Boolean(prep.payload),
        summarise(prep.payload),
      );
      noIdentity('prepare-rehearsal', prep);
      check(
        'prepare-rehearsal: a modelled preview, decisions only in the app',
        prep.payload?.ok === true &&
          prep.payload?.consequencesModelled === true &&
          prep.payload?.decisionsInAppOnly === true,
      );
    } else {
      out('SKIP prepare-rehearsal: find-recovery-risks returned no finding to prepare from');
    }

    // 6. explain-outcome: negative control (a fresh random id belongs to nobody)...
    const ghost = await callTool('explain-outcome', { sessionId: randomUUID() });
    safety(
      'explain-outcome negative control returns no data',
      ghost.payload?.ok === false && ghost.payload?.code === 'NOT_FOUND',
      summarise(ghost.payload),
    );
    // ...and, only if the owner supplies one of their own saved runs, the positive case.
    if (explainSessionId) {
      const own = await callTool('explain-outcome', { sessionId: explainSessionId });
      noIdentity('explain-outcome (own run)', own);
      check(
        "explain-outcome returns the owner's audit-verified run",
        own.payload?.ok === true && own.payload?.auditVerified === true,
        summarise(own.payload),
      );
    }

    // 7. Bad input is rejected, never widened into a query.
    const bad = await callTool('find-recovery-risks', { changeKey: `${issueKey} OR project = X` });
    check(
      'a malformed change key is rejected (INVALID_INPUT)',
      bad.payload?.ok === false && bad.payload?.code === 'INVALID_INPUT',
      summarise(bad.payload),
    );

    // 8. No tool exists for changing anything.
    const missing = await callTool('create-issue', { summary: 'must not exist' });
    safety(
      'a write-like tool name is refused',
      Boolean(missing.rpcError) || missing.isError || missing.payload?.ok === false,
    );
  } catch (error) {
    if (!(error instanceof Stop)) throw error;
    out(error.message);
    results.push({ name: error.message, pass: false });
    return { results, stopped: true, requests };
  }
  return { results, stopped: false, requests };
}

async function main() {
  const args = argv.slice(2);
  const pre = preflight(env, args);
  if (!pre.ok) {
    console.error(`Refusing to run: ${pre.reason}`);
    exit(2);
  }
  const token = env.MCP_TOKEN;
  const { results, stopped, requests } = await runCheck({
    url: pre.url,
    token,
    issueKey: args[0],
    explainSessionId: env.MCP_EXPLAIN_SESSION_ID,
    // The one-per-second pace is fixed for the real endpoint; only a loopback fake may go faster.
    gapMs: pre.loopback
      ? Math.max(0, Number(env.MCP_GAP_MS ?? REQUEST_GAP_MS) || 0)
      : REQUEST_GAP_MS,
    log: (line) => console.log(line),
  });
  const failed = results.filter((r) => !r.pass).length;
  console.log(
    redact(
      `\n${results.length - failed}/${results.length} checks passed in ${requests} requests${stopped ? ' (STOPPED EARLY)' : ''}. Output is redacted. Record it as evidence only if the owner ran it; a pass here is not "Live verified" until it is entered, dated, in docs/M9_MCP_LIVE_TEST.md.`,
      token,
    ),
  );
  exit(stopped ? 3 : failed === 0 ? 0 : 1);
}

if (argv[1] && import.meta.url === pathToFileURL(argv[1]).href) {
  main().catch((error) => {
    console.error(`Unexpected failure (${error?.name ?? 'error'}).`);
    exit(4);
  });
}
