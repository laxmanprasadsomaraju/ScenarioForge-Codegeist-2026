import { afterEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain ESM script without types
import { buildPlan, DEMO_LABEL } from '../scripts/demo-seed/plan.mjs';
// @ts-expect-error plain ESM script without types
import { cleanupTargets, credentials, run } from '../scripts/demo-seed/seed.mjs';

type Rec = { title: string; labels: string[]; kind: string };

describe('demo seed plan', () => {
  it('is deterministic', () => {
    expect(JSON.stringify(buildPlan())).toBe(JSON.stringify(buildPlan()));
  });

  it('titles every record [DEMO] and labels it', () => {
    const plan = buildPlan({ editAnchorPage: true, assignSelf: true });
    for (const r of plan.records as Rec[]) {
      expect(r.title.startsWith('[DEMO]')).toBe(true);
      expect(r.labels).toContain(DEMO_LABEL);
    }
  });

  it('does not edit RB-AUTH-01 by default', () => {
    expect((buildPlan().records as Rec[]).some((r) => r.kind === 'confluence-anchor-append')).toBe(
      false,
    );
  });

  it('contains no hostnames or emails', () => {
    const text = JSON.stringify(buildPlan({ editAnchorPage: true }));
    expect(text).not.toMatch(/atlassian\.net|https?:\/\//i);
    expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
  });
});

describe('cleanupTargets', () => {
  it('only keeps manifest entries with an id and the demo label', () => {
    const targets = cleanupTargets({
      entries: [
        { kind: 'jira-issue', id: 'MC-100', labels: [DEMO_LABEL] },
        { kind: 'jira-issue', id: 'MC-62', labels: [] },
        { kind: 'confluence-page', id: '', labels: [DEMO_LABEL] },
        { kind: 'confluence-page', labels: [DEMO_LABEL] },
        { kind: 'something-else', id: 'x', labels: [DEMO_LABEL] },
        { kind: 'confluence-page', id: '42', labels: [DEMO_LABEL] },
      ],
    });
    expect(targets.map((t: { id: string }) => t.id)).toEqual(['MC-100', '42']);
  });

  it('handles a missing manifest', () => {
    expect(cleanupTargets(undefined)).toEqual([]);
  });
});

describe('seed CLI', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('dry run (default) makes zero network calls', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const log = vi.fn();
    const res = await run({ argv: [], env: {}, fetchImpl: fetchMock, log });
    await run({ argv: ['--verify'], env: {}, fetchImpl: fetchMock, log });
    expect(res.mode).toBe('dry-run');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('apply and cleanup refuse without --i-have-approval', async () => {
    const fetchMock = vi.fn();
    const env = {
      SF_DEMO_SITE: 'x.atlassian.net',
      SF_DEMO_EMAIL: 'a',
      SF_DEMO_API_TOKEN: 'secret-token',
    };
    await expect(
      run({ argv: ['--apply'], env, fetchImpl: fetchMock, log: vi.fn() }),
    ).rejects.toThrow(/--i-have-approval/);
    await expect(
      run({ argv: ['--cleanup'], env, fetchImpl: fetchMock, log: vi.fn() }),
    ).rejects.toThrow(/--i-have-approval/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('never logs the token when a call fails', async () => {
    const fetchMock = vi.fn(async () => ({ ok: false, status: 401 }));
    const log = vi.fn();
    const env = {
      SF_DEMO_SITE: 'x.atlassian.net',
      SF_DEMO_EMAIL: 'a',
      SF_DEMO_API_TOKEN: 'secret-token',
    };
    const err = await run({
      argv: ['--apply', '--i-have-approval'],
      env,
      fetchImpl: fetchMock,
      log,
      manifestPath: '/nonexistent/never-written.json',
    }).catch((e: Error) => e);
    expect(String(err)).not.toContain('secret-token');
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret-token');
  });
});

describe('final review fixes: cleanup re-checks live records', () => {
  it('skips a page whose live title changed, and deletes the remote link by globalId only', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'sf-seed-'));
    const manifestPath = join(dir, 'manifest.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        entries: [
          {
            kind: 'confluence-page',
            ref: 'p',
            id: '111',
            title: '[DEMO] Page',
            labels: ['scenarioforge-demo'],
          },
          {
            kind: 'jira-remote-link',
            ref: 'r',
            id: '999',
            issue: 'MC-62',
            globalId: 'scenarioforge-demo:rb-auth-01',
            title: '[DEMO] link',
            labels: ['scenarioforge-demo'],
          },
        ],
      }),
    );
    const calls: Array<[string, string]> = [];
    const fetchImpl = async (url: string, init: { method: string }) => {
      calls.push([init.method, url]);
      const body = url.includes('/labels')
        ? { results: [{ name: 'scenarioforge-demo' }] }
        : url.includes('/wiki/api/v2/pages/111')
          ? { title: 'RB-AUTH-01 renamed by someone' }
          : {};
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(body),
      } as unknown as Response;
    };
    await run({
      argv: ['--cleanup', '--i-have-approval'],
      env: {
        SF_DEMO_SITE: 'example.atlassian.net',
        SF_DEMO_EMAIL: 'user@example.com',
        SF_DEMO_API_TOKEN: 'x',
      },
      fetchImpl,
      log: () => {},
      manifestPath,
    });
    const deletes = calls.filter(([m]) => m === 'DELETE').map(([, u]) => u);
    expect(deletes.some((u) => u.includes('/wiki/api/v2/pages/111'))).toBe(false);
    expect(deletes).toEqual([
      'https://example.atlassian.net/rest/api/3/issue/MC-62/remotelink?globalId=scenarioforge-demo%3Arb-auth-01',
    ]);
  });
});

describe('seed --check (read-only existence report)', () => {
  it('makes only GET requests, needs no approval flag, and reports every record', async () => {
    const methods: string[] = [];
    const fetchImpl = async (_url: string, init: { method: string }) => {
      methods.push(init.method);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ issues: [], results: [] }),
      };
    };
    const lines: string[] = [];
    const out = (await run({
      argv: ['--check'],
      env: {
        SF_DEMO_SITE: 'example.atlassian.net',
        SF_DEMO_EMAIL: 'x@example.com',
        SF_DEMO_API_TOKEN: 't',
      },
      fetchImpl: fetchImpl as never,
      log: (l: string) => lines.push(l),
    })) as { mode: string; report: Array<{ exists: boolean }> };
    expect(out.mode).toBe('check');
    expect(new Set(methods)).toEqual(new Set(['GET']));
    expect(out.report.length).toBe(12);
    expect(out.report.every((r) => r.exists === false)).toBe(true);
  });
});

describe('seed credentials: scoped tokens route through api.atlassian.com', () => {
  const CLOUD = '11111111-2222-4333-8444-555555555555';
  const env = {
    SF_DEMO_SITE: 'example.atlassian.net',
    SF_DEMO_EMAIL: 'user@example.com',
    SF_DEMO_CLOUD_ID: CLOUD,
    SF_DEMO_JIRA_TOKEN: 'jira-secret',
    SF_DEMO_CONFLUENCE_TOKEN: 'conf-secret',
  };
  it('sends Jira and Confluence to their /ex bases with their own token, GET only for --check', async () => {
    const seen: Array<{ url: string; method: string; auth: string }> = [];
    const fetchImpl = async (
      url: string,
      init: { method: string; headers: Record<string, string> },
    ) => {
      seen.push({ url, method: init.method, auth: init.headers.Authorization! });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ issues: [], results: [] }),
      };
    };
    const lines: string[] = [];
    await run({
      argv: ['--check'],
      env,
      fetchImpl: fetchImpl as never,
      log: (l: string) => lines.push(l),
    });
    const b64 = (t: string) => `Basic ${Buffer.from(`user@example.com:${t}`).toString('base64')}`;
    const jira = seen.filter((s) => s.url.includes('/rest/api/'));
    const conf = seen.filter((s) => s.url.includes('/wiki/'));
    expect(jira.length).toBeGreaterThan(0);
    expect(conf.length).toBeGreaterThan(0);
    for (const s of jira) {
      expect(s.url.startsWith(`https://api.atlassian.com/ex/jira/${CLOUD}/rest/api/3/`)).toBe(true);
      expect(s.auth).toBe(b64('jira-secret'));
    }
    for (const s of conf) {
      expect(s.url.startsWith(`https://api.atlassian.com/ex/confluence/${CLOUD}/wiki/`)).toBe(true);
      expect(s.auth).toBe(b64('conf-secret'));
    }
    expect(new Set(seen.map((s) => s.method))).toEqual(new Set(['GET']));
    expect(lines.join('\n')).not.toMatch(/secret/);
  });
  it('rejects a partial scoped configuration and a malformed cloud id', async () => {
    expect(() => credentials({ ...env, SF_DEMO_CONFLUENCE_TOKEN: '' })).toThrow(
      /Scoped mode needs/,
    );
    expect(() => credentials({ ...env, SF_DEMO_CLOUD_ID: 'not-a-uuid' })).toThrow(/cloud id/);
  });
});

describe('seed --apply resume safety', () => {
  it('keeps created issue keys in the manifest when a later step fails, and never GETs /issue/{key}', async () => {
    const { mkdtempSync, readFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const manifestPath = join(mkdtempSync(join(tmpdir(), 'seed-')), 'manifest.json');
    const urls: Array<[string, string]> = [];
    let n = 0;
    const fetchImpl = async (url: string, init: { method: string }) => {
      urls.push([init.method, url]);
      if (init.method === 'POST' && url.endsWith('/rest/api/3/issue'))
        return {
          ok: true,
          status: 201,
          text: async () => JSON.stringify({ key: `MC-${100 + ++n}` }),
        };
      if (url.includes('jql=key')) return { ok: false, status: 401, text: async () => '' };
      return { ok: true, status: 200, text: async () => JSON.stringify({ issues: [] }) };
    };
    await expect(
      run({
        argv: ['--apply', '--i-have-approval'],
        env: {
          SF_DEMO_SITE: 'example.atlassian.net',
          SF_DEMO_EMAIL: 'u@example.com',
          SF_DEMO_API_TOKEN: 't',
        },
        fetchImpl: fetchImpl as never,
        log: () => {},
        manifestPath,
      }),
    ).rejects.toThrow(/HTTP 401/);
    const saved = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(saved.entries.map((e: { id: string }) => e.id)).toEqual([
      'MC-101',
      'MC-102',
      'MC-103',
      'MC-104',
    ]);
    expect(urls.some(([m, u]) => m === 'GET' && /\/rest\/api\/3\/issue\/[A-Z]+-\d+/.test(u))).toBe(
      false,
    );
  });
});
