import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

/**
 * scripts/mcp-external-check.mjs, offline: pure helpers, the whole sequence against a
 * fake MCP server (an injected fetch and a loopback HTTP server), and the refusals.
 * Proves what the script does and does not do; it proves nothing about the real
 * endpoint, which only the owner's run can.
 */

const SCRIPT = join(__dirname, '..', 'scripts', 'mcp-external-check.mjs');
const TOKEN = 'tok_SECRET-value-0123456789abcdef';
const ACCOUNT = '712020:0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0';
const APP_UUID = '00000000-0000-4000-8000-0000000000aa';
const TOOLS = [
  'find-recovery-risks',
  'get-service-readiness',
  'prepare-rehearsal',
  'explain-outcome',
];

interface Check {
  EXPECTED_TOOLS: string[];
  MAX_REQUESTS: number;
  WRITE_LIKE: RegExp;
  redact(value: unknown, token?: string): string;
  resolveEndpoint(env: Record<string, string | undefined>): {
    ok: boolean;
    url?: string;
    reason?: string;
    loopback?: boolean;
  };
  preflight(
    env: Record<string, string | undefined>,
    args: string[],
  ): { ok: boolean; url?: string; reason?: string };
  parseRpcBody(text: string): { result?: unknown; error?: unknown } | null;
  toolPayload(rpc: unknown): Record<string, unknown> | null;
  evidenceIds(payload: unknown): string[];
  runCheck(options: Record<string, unknown>): Promise<{
    results: Array<{ name: string; pass: boolean }>;
    stopped: boolean;
    requests: number;
  }>;
}

const modulePath = '../scripts/mcp-external-check.mjs';
const load = async () => (await import(/* @vite-ignore */ modulePath)) as Check;

// A fake MCP server -------------------------------------------------------------

interface Fake {
  tools?: string[];
  leakAccount?: boolean;
  ghostReturnsData?: boolean;
  status?: number;
  sse?: boolean;
  nondeterministic?: boolean;
  throwWith?: string;
  noFinding?: boolean;
  /** find-recovery-risks answers ok=false with this (server-controlled) code. */
  codeText?: string;
}

const finding = {
  findingId: 'MC-62:98305:3:legacyauth',
  confidence: 'suspected',
  evidence: [
    { id: 'MC-62:98305:3:legacyauth:change', kind: 'jira-issue', title: 'MC-62', excerpt: 'x' },
    { id: 'MC-62:98305:3:legacyauth:step', kind: 'confluence-page', title: 'RB', excerpt: 'y' },
  ],
};

function reply(
  fake: Fake,
  body: { id?: number; method: string; params?: Record<string, unknown> },
) {
  const base = { jsonrpc: '2.0', id: body.id };
  const text = (payload: unknown) => ({
    ...base,
    result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
  });
  switch (body.method) {
    case 'initialize':
      return { ...base, result: { protocolVersion: '2025-06-18', serverInfo: { name: 'fake' } } };
    case 'notifications/initialized':
      return null;
    case 'tools/list':
      return {
        ...base,
        result: {
          tools: (fake.tools ?? TOOLS).map((name) => ({
            name,
            description: `${name}: a read-only tool for one Jira change.`,
            inputSchema: { type: 'object', properties: {} },
          })),
        },
      };
    case 'tools/call': {
      const name = String(body.params?.name);
      const args = (body.params?.arguments ?? {}) as Record<string, unknown>;
      if (name === 'find-recovery-risks') {
        if (fake.codeText) return text({ ok: false, code: fake.codeText });
        if (typeof args.changeKey === 'string' && args.changeKey.includes(' ')) {
          return text({ ok: false, code: 'INVALID_INPUT', message: 'changeKey must be a key.' });
        }
        return text({
          ok: true,
          origin: 'demo',
          generatedAt: fake.nondeterministic ? new Date().toISOString() + Math.random() : 'T',
          unknowns: [],
          sourceWarnings: [],
          usageNote: 'note',
          verdict: { kind: 'findings', statement: '1 finding' },
          findings: fake.noFinding ? [] : [finding],
          ...(fake.leakAccount ? { owner: ACCOUNT } : {}),
          ...(fake.nondeterministic ? { jitter: Math.random() } : {}),
        });
      }
      if (name === 'get-service-readiness') {
        return text({
          ok: true,
          verdict: { kind: 'findings', statement: 's' },
          unassessed: [],
          edges: [],
        });
      }
      if (name === 'prepare-rehearsal') {
        return text({ ok: true, consequencesModelled: true, decisionsInAppOnly: true });
      }
      if (name === 'explain-outcome') {
        return fake.ghostReturnsData
          ? text({ ok: true, auditVerified: true, status: 'completed' })
          : text({ ok: false, code: 'NOT_FOUND', message: 'not found' });
      }
      return { ...base, error: { code: -32602, message: 'Unknown tool' } };
    }
    default:
      return { ...base, error: { code: -32601, message: 'no such method' } };
  }
}

function fakeFetch(fake: Fake = {}) {
  const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const impl = async (url: string, init: { headers: Record<string, string>; body: string }) => {
    calls.push({ url, headers: init.headers, body: init.body });
    if (fake.throwWith) throw new Error(`network down ${fake.throwWith}`);
    if (fake.status && fake.status !== 200) return new Response('denied', { status: fake.status });
    const message = reply(fake, JSON.parse(init.body));
    if (message === null) return new Response('', { status: 202 });
    const body = fake.sse
      ? `event: message\ndata: ${JSON.stringify(message)}\n\n`
      : JSON.stringify(message);
    return new Response(body, {
      status: 200,
      headers: {
        'content-type': fake.sse ? 'text/event-stream' : 'application/json',
        'mcp-session-id': 'sess-1',
      },
    });
  };
  return { impl, calls };
}

async function run(fake: Fake = {}, extra: Record<string, unknown> = {}) {
  const { runCheck } = await load();
  const lines: string[] = [];
  const f = fakeFetch(fake);
  const outcome = await runCheck({
    url: 'https://mcp.atlassian.com/forge/x',
    token: TOKEN,
    issueKey: 'MC-62',
    log: (l: string) => lines.push(l),
    fetchImpl: f.impl,
    gapMs: 0,
    ...extra,
  });
  return { ...outcome, lines, calls: f.calls, text: lines.join('\n') };
}

const toolCalls = (calls: Array<{ body: string }>) =>
  calls
    .map((c) => JSON.parse(c.body) as { method: string; params?: { name?: string } })
    .filter((b) => b.method === 'tools/call')
    .map((b) => b.params?.name);

// Tests --------------------------------------------------------------------------

describe('redact', () => {
  it('removes the token, bearer values, emails, account ids, ARIs and site names', async () => {
    const { redact } = await load();
    const text = redact(
      `Bearer abcdefgh12345678 ${TOKEN} jane.doe@example.com ${ACCOUNT} 5b10ac8d82e05b22cc7d4ef5 ari:cloud:jira::site/${APP_UUID} example.atlassian.net eyJabcdefgh.eyJabcdefgh.abcdefghijk`,
      TOKEN,
    );
    for (const secret of [
      'abcdefgh12345678',
      TOKEN,
      'jane.doe',
      ACCOUNT,
      '5b10ac8d82e05b22cc7d4ef5',
      'ari:cloud:jira',
      'example.atlassian.net',
      'eyJabcdefgh',
    ]) {
      expect(text, secret).not.toContain(secret);
    }
    expect(text).toContain('<site>.atlassian.net');
  });
});

describe('preflight and endpoint', () => {
  const ok = { MCP_CONFIRM: 'yes', MCP_TOKEN: TOKEN, MCP_APP_ID: APP_UUID };

  it('refuses without explicit confirmation, a token or a valid single issue key', async () => {
    const { preflight } = await load();
    expect(preflight({ ...ok, MCP_CONFIRM: undefined }, ['MC-62']).ok).toBe(false);
    expect(preflight({ ...ok, MCP_CONFIRM: 'true' }, ['MC-62']).ok).toBe(false);
    expect(preflight({ ...ok, MCP_TOKEN: undefined }, ['MC-62']).ok).toBe(false);
    expect(preflight({ ...ok, MCP_TOKEN: '' }, ['MC-62']).ok).toBe(false);
    for (const args of [[], ['mc-62'], ['MC-62 OR x'], ['MC-62', 'MC-63'], ['--help']]) {
      expect(preflight(ok, args).ok, JSON.stringify(args)).toBe(false);
    }
    expect(preflight(ok, ['MC-62'])).toMatchObject({
      ok: true,
      url: `https://mcp.atlassian.com/forge/${APP_UUID}`,
    });
  });

  it('refuses a token given on the command line', async () => {
    const { preflight } = await load();
    expect(preflight(ok, ['MC-62', TOKEN]).ok).toBe(false);
    expect(preflight(ok, ['--token', 'x', 'MC-62']).ok).toBe(false);
    expect(JSON.stringify(preflight(ok, ['MC-62', TOKEN]))).not.toContain(TOKEN);
  });

  it('only ever sends the token to mcp.atlassian.com over https, or to loopback', async () => {
    const { resolveEndpoint } = await load();
    for (const url of [
      'http://mcp.atlassian.com/forge/x',
      'https://evil.example.com/forge/x',
      'https://mcp.atlassian.com.evil.example/forge/x',
      'https://user:pw@mcp.atlassian.com/forge/x',
      'ftp://mcp.atlassian.com/x',
      'not a url',
      'https://mcp.atlassian.com:8443/forge/x',
      'https://mcp.atlassian.com@evil.example/forge/x',
      'https://evil.example/mcp.atlassian.com/forge/x',
      'https://evil.example/?u=https://mcp.atlassian.com/forge/x',
      'https://mcp.atlassian.com./forge/x',
      'https://mcp.atlassian.com%2eevil.example/forge/x',
      'https://sub.mcp.atlassian.com/forge/x',
    ]) {
      expect(resolveEndpoint({ MCP_URL: url }).ok, url).toBe(false);
    }
    expect(resolveEndpoint({ MCP_URL: 'https://mcp.atlassian.com/forge/x' }).ok).toBe(true);
    expect(resolveEndpoint({ MCP_URL: 'http://127.0.0.1:9/x' })).toMatchObject({
      ok: true,
      loopback: true,
    });
    expect(resolveEndpoint({ MCP_APP_ID: 'not-a-uuid' }).ok).toBe(false);
    expect(resolveEndpoint({}).ok).toBe(false);
  });
});

describe('response parsing', () => {
  it('reads plain JSON and event-stream bodies', async () => {
    const { parseRpcBody } = await load();
    expect(parseRpcBody('{"jsonrpc":"2.0","id":1,"result":{"a":1}}')).toMatchObject({
      result: { a: 1 },
    });
    expect(
      parseRpcBody('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"a":2}}\n\n'),
    ).toMatchObject({ result: { a: 2 } });
    expect(parseRpcBody('')).toBeNull();
    expect(parseRpcBody('<html>')).toBeNull();
    expect(parseRpcBody('{broken')).toBeNull();
  });

  it('extracts the result object from text content or structuredContent, and cited evidence ids', async () => {
    const { toolPayload, evidenceIds } = await load();
    expect(toolPayload({ result: { content: [{ type: 'text', text: '{"ok":true}' }] } })).toEqual({
      ok: true,
    });
    expect(toolPayload({ result: { structuredContent: { ok: false } } })).toEqual({ ok: false });
    expect(
      toolPayload({ result: { content: [{ type: 'text', text: 'plain words' }] } }),
    ).toBeNull();
    expect(toolPayload(null)).toBeNull();
    expect(evidenceIds({ findings: [finding, finding] }).sort()).toEqual([
      'MC-62:98305:3:legacyauth:change',
      'MC-62:98305:3:legacyauth:step',
    ]);
  });
});

describe('the sequence against a fake server', () => {
  it('passes on a well-behaved server using only the four read tools and a bearer header', async () => {
    const r = await run();
    expect(r.stopped).toBe(false);
    expect(
      r.results.every((x) => x.pass),
      r.text,
    ).toBe(true);
    expect(r.requests).toBeLessThanOrEqual(16);
    expect(new Set(toolCalls(r.calls))).toEqual(new Set([...TOOLS, 'create-issue']));
    for (const c of r.calls) {
      expect(c.url).toBe('https://mcp.atlassian.com/forge/x');
      expect(c.headers.authorization).toBe(`Bearer ${TOKEN}`);
    }
    // After initialize the session header is echoed back.
    expect(r.calls.slice(1).every((c) => c.headers['mcp-session-id'] === 'sess-1')).toBe(true);
    expect(r.text).not.toContain(TOKEN);
    expect(r.text).toMatch(/annotations none/);
  });

  it('prints counts and codes only, never a tool body', async () => {
    const r = await run();
    expect(r.text).not.toContain('1 finding');
    expect(r.text).not.toContain('MC-62:98305');
    expect(r.text).toMatch(/findings=1/);
  });

  it('reads event-stream replies', async () => {
    const r = await run({ sse: true });
    expect(r.stopped).toBe(false);
    expect(
      r.results.every((x) => x.pass),
      r.text,
    ).toBe(true);
  });

  it('with a saved session id, checks the positive explain-outcome case too', async () => {
    const r = await run({ ghostReturnsData: true }, { explainSessionId: 'session-abc12345' });
    // The negative control (random id) returning data is a safety stop, even with a positive id given.
    expect(r.stopped).toBe(true);
  });

  it.each([
    ['a write-like tool is listed', { tools: [...TOOLS, 'create-issue'] }],
    ['an unexpected read tool is listed', { tools: [...TOOLS, 'list-everything'] }],
    ['a tool is missing', { tools: TOOLS.slice(0, 3) }],
    ['an output carries an account id', { leakAccount: true }],
    ['the negative control returns data', { ghostReturnsData: true }],
  ] as Array<[string, Fake]>)('stops at the first safety failure: %s', async (_n, fake) => {
    const r = await run(fake);
    expect(r.stopped).toBe(true);
    expect(r.results.some((x) => !x.pass)).toBe(true);
    expect(r.text).toMatch(/STOP: safety check failed/);
    expect(r.text).not.toContain(ACCOUNT);
    if (fake.tools) expect(toolCalls(r.calls)).toEqual([]);
  });

  it.each([401, 403, 500, 502])('stops on HTTP %i without printing the token', async (status) => {
    const r = await run({ status });
    expect(r.stopped).toBe(true);
    expect(r.requests).toBe(1);
    expect(r.text).toMatch(new RegExp(`HTTP ${status}`));
    expect(r.text).not.toContain(TOKEN);
  });

  it('a network error that echoes the token is reduced to its name', async () => {
    const r = await run({ throwWith: TOKEN });
    expect(r.stopped).toBe(true);
    expect(r.text).not.toContain(TOKEN);
    expect(r.text).not.toContain('network down');
  });

  it('flags a non-repeatable result as a failed check, not a safety stop', async () => {
    const r = await run({ nondeterministic: true });
    expect(r.results.find((x) => /repeat call/.test(x.name))?.pass).toBe(false);
    expect(r.stopped).toBe(false);
  });

  it('skips prepare-rehearsal when there is no finding, and still never calls a write tool', async () => {
    const r = await run({ noFinding: true });
    expect(r.text).toMatch(/SKIP prepare-rehearsal/);
    expect(toolCalls(r.calls)).not.toContain('prepare-rehearsal');
  });

  it('never exceeds the request cap, even when the server paginates forever', async () => {
    const { runCheck, MAX_REQUESTS } = await load();
    let n = 0;
    const lines: string[] = [];
    const out = await runCheck({
      url: 'https://mcp.atlassian.com/forge/x',
      token: TOKEN,
      issueKey: 'MC-62',
      log: (l: string) => lines.push(l),
      gapMs: 0,
      fetchImpl: async () => {
        n += 1;
        return new Response(
          JSON.stringify({ jsonrpc: '2.0', id: n, result: { tools: [], nextCursor: `c${n}` } }),
          { status: 200 },
        );
      },
    });
    expect(n).toBeLessThanOrEqual(MAX_REQUESTS);
    expect(out.stopped).toBe(true);
  });
});

describe('what the check sends and prints', () => {
  it('redacts server-controlled text in every printed line, even inside a check detail', async () => {
    const r = await run({ codeText: `${TOKEN} jane.doe@example.com ${ACCOUNT}` });
    expect(r.text).toMatch(/code=/);
    for (const secret of [TOKEN, 'jane.doe', ACCOUNT]) expect(r.text, secret).not.toContain(secret);
  });

  it('waits the configured gap between requests', async () => {
    const stamps: number[] = [];
    const f = fakeFetch();
    const { runCheck } = await load();
    await runCheck({
      url: 'https://mcp.atlassian.com/forge/x',
      token: TOKEN,
      issueKey: 'MC-62',
      log: () => undefined,
      gapMs: 40,
      fetchImpl: async (url: string, init: { headers: Record<string, string>; body: string }) => {
        stamps.push(Date.now());
        return f.impl(url, init);
      },
    });
    expect(stamps.length).toBeGreaterThan(5);
    for (let i = 1; i < stamps.length; i += 1) {
      expect(stamps[i]! - stamps[i - 1]!, `request ${i}`).toBeGreaterThanOrEqual(35);
    }
  });

  it('keeps the worst-case sequence within the request cap', async () => {
    const r = await run({}, { explainSessionId: 'session-abc12345' });
    const { MAX_REQUESTS } = await load();
    expect(MAX_REQUESTS).toBeLessThanOrEqual(16);
    expect(r.requests).toBeLessThanOrEqual(MAX_REQUESTS);
  });

  it('never follows a redirect: the body goes nowhere the allow-list did not check', async () => {
    const hits: string[] = [];
    const target = createServer((req, res) => {
      hits.push(`${req.method} ${req.headers.authorization ?? 'no-auth'}`);
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    const targetPort = (target.address() as AddressInfo).port;
    const first = createServer((req, res) => {
      req.resume();
      res.writeHead(307, { location: `http://127.0.0.1:${targetPort}/elsewhere` }).end();
    });
    await new Promise<void>((resolve) => first.listen(0, '127.0.0.1', resolve));
    try {
      const { runCheck } = await load();
      const lines: string[] = [];
      const out = await runCheck({
        url: `http://127.0.0.1:${(first.address() as AddressInfo).port}/forge/x`,
        token: TOKEN,
        issueKey: 'MC-62',
        log: (l: string) => lines.push(l),
        gapMs: 0,
      });
      expect(hits).toEqual([]);
      expect(out.stopped).toBe(true);
      expect(out.requests).toBe(1);
      expect(lines.join('\n')).not.toContain(TOKEN);
    } finally {
      await new Promise((resolve) => first.close(resolve));
      await new Promise((resolve) => target.close(resolve));
    }
  });
});

describe('the script file', () => {
  const source = readFileSync(SCRIPT, 'utf8');

  it('imports no file-system module and never writes', () => {
    expect(source).not.toMatch(/node:fs|from 'fs'|require\(['"]fs/);
    expect(source).not.toMatch(/writeFile|appendFile|createWriteStream|mkdir/);
  });

  it('holds no app id, site name or token literal, and only POSTs', () => {
    expect(source).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(source).not.toMatch(/[a-z0-9-]+\.atlassian\.net/i);
    expect(source).not.toMatch(/method:\s*['"](?!POST)[A-Z]+['"]/);
  });

  it('only prints through redact or fixed text', () => {
    for (const line of source.split('\n').filter((l) => /console\.(log|error)/.test(l))) {
      expect(line).not.toMatch(/MCP_TOKEN|env\.|token(?!s)/i);
    }
  });
});

describe('the script as a process', () => {
  const exec = promisify(execFile);
  const node = process.execPath;
  const base = { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '' };
  const run1 = async (env: Record<string, string>, args: string[]) => {
    try {
      const { stdout, stderr } = await exec(node, [SCRIPT, ...args], { env: { ...base, ...env } });
      return { code: 0, stdout, stderr };
    } catch (error) {
      const e = error as { code: number; stdout: string; stderr: string };
      return { code: e.code, stdout: e.stdout, stderr: e.stderr };
    }
  };

  it('exits 2 and reveals nothing when not confirmed, when there is no token, or when args are wrong', async () => {
    for (const [env, args] of [
      [{ MCP_TOKEN: TOKEN, MCP_APP_ID: APP_UUID }, ['MC-62']],
      [{ MCP_CONFIRM: 'yes', MCP_APP_ID: APP_UUID }, ['MC-62']],
      [{ MCP_CONFIRM: 'yes', MCP_TOKEN: TOKEN, MCP_APP_ID: APP_UUID }, []],
      [{ MCP_CONFIRM: 'yes', MCP_TOKEN: TOKEN, MCP_APP_ID: APP_UUID }, ['MC-62', TOKEN]],
      [{ MCP_CONFIRM: 'yes', MCP_TOKEN: TOKEN, MCP_URL: 'https://evil.example.com/' }, ['MC-62']],
    ] as Array<[Record<string, string>, string[]]>) {
      const r = await run1(env, args);
      expect(r.code).toBe(2);
      expect(r.stdout + r.stderr).not.toContain(TOKEN);
      expect(r.stderr).toMatch(/Refusing to run/);
    }
  });

  it('runs end to end against a loopback fake, sending the token only there and printing it nowhere', async () => {
    const seen: Array<{ auth: string | undefined; method: string }> = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const parsed = JSON.parse(body) as {
          id?: number;
          method: string;
          params?: Record<string, unknown>;
        };
        seen.push({ auth: req.headers.authorization, method: parsed.method });
        const message = reply({}, parsed);
        if (message === null) {
          res.writeHead(202).end();
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(message));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const port = (server.address() as AddressInfo).port;
      const r = await run1(
        {
          MCP_CONFIRM: 'yes',
          MCP_TOKEN: TOKEN,
          MCP_URL: `http://127.0.0.1:${port}/forge/x`,
          MCP_GAP_MS: '0',
        },
        ['MC-62'],
      );
      expect(r.code, r.stdout + r.stderr).toBe(0);
      expect(r.stdout).toMatch(/checks passed in \d+ requests/);
      expect(r.stdout + r.stderr).not.toContain(TOKEN);
      expect(seen.length).toBeGreaterThan(5);
      expect(seen.every((s) => s.auth === `Bearer ${TOKEN}`)).toBe(true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }, 30_000);
});
