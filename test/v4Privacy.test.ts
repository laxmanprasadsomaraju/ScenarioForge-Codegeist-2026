import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 4.0 privacy guard (Agent I). The repo is public: committed docs and source
 * must not carry person ARIs, Atlassian account ids, real email addresses or
 * site hostnames, and server code must not log raw payloads. Directory scans,
 * so new 4.0 modules (readiness, drift, twin, comparison, passport, graph UI,
 * agent actions) are covered as soon as they land.
 *
 * Test fixtures under test/ are deliberately out of scope: they use fake ids
 * to exercise identity handling.
 */

const root = join(__dirname, '..');
const SCAN_DIRS = ['docs', 'src', 'shared', 'static/app/src'];
const TEXT = /\.(md|ts|tsx|js|jsx|json|ya?ml|css|html|txt)$/;

function files(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : files(path);
    return TEXT.test(name) ? [path] : [];
  });
}

const scanned = SCAN_DIRS.flatMap((d) => files(join(root, d))).map((path) => ({
  rel: relative(root, path),
  text: readFileSync(path, 'utf8'),
}));

/** Documented, obviously fake placeholders that are allowed to match. */
const ALLOWED: RegExp[] = [
  // Template placeholders such as identity::user/{accountId} or <site>.atlassian.net.
  /[<>{}]/,
  /^identity::user\/(preview|synthetic|example|demo|fake|test)[\w-]*$/i,
  /^[\w.+-]*@(users\.)?noreply\.github\.com$/i,
  /^noreply@anthropic\.com$/i,
  /@example\.(com|org|net)$/i,
  /^(example|your-site|your-domain|<[^>]+>|\{[^}]+\}|\*)\.atlassian\.net$/i,
];

const PATTERNS: Record<string, RegExp> = {
  personAri: /identity::user\/[A-Za-z0-9:_<>{}-]+/g,
  accountId:
    /\b[0-9]{6}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b|\b[0-9a-f]{24}\b/g,
  email: /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[a-z]{2,}/g,
  siteHost: /[A-Za-z0-9<>{}*-]+\.atlassian\.net/g,
};

export function findLeaks(rel: string, text: string): string[] {
  const out: string[] = [];
  for (const [kind, re] of Object.entries(PATTERNS)) {
    for (const m of text.matchAll(re)) {
      const hit = m[0];
      if (ALLOWED.some((a) => a.test(hit))) continue;
      // Package scopes in import specifiers (`@forge/api`) are not emails.
      if (kind === 'email' && /^@/.test(hit)) continue;
      out.push(`${rel}: ${kind}`);
    }
  }
  return out;
}

describe('v4 privacy: committed files', () => {
  it('scans a non-trivial file set', () => {
    expect(scanned.length).toBeGreaterThan(50);
  });

  it('no person ARIs, account ids, emails or site hostnames in docs/src/shared/static/app/src', () => {
    expect(scanned.flatMap((f) => findLeaks(f.rel, f.text))).toEqual([]);
  });

  it('the detector itself catches real-looking values', () => {
    const sample = [
      'identity::user/5b10ac8d82e05b22cc7d4ef5',
      '557058:00000000-0000-4000-8000-000000000001',
      ['someone', 'company.io'].join('@'),
      ['acme-prod', 'atlassian', 'net'].join('.'),
    ].join('\n');
    const kinds = findLeaks('x', sample).map((s) => s.split(': ')[1]);
    expect(new Set(kinds)).toEqual(new Set(['personAri', 'accountId', 'email', 'siteHost']));
    expect(findLeaks('x', 'identity::user/preview-1 example.atlassian.net')).toEqual([]);
  });
});

describe('v4 privacy: server logging', () => {
  const server = scanned.filter(
    (f) => /^(src|shared)\//.test(f.rel) && /\.tsx?$/.test(f.rel) && !f.rel.includes('/probes/'),
  );
  const RAW = '(payload|context|req|request|event|body|data|args|input|user|principal)';

  it('no console.log in shipped server code (structured console.info/warn/error only)', () => {
    const hits = server.filter((f) => /console\.log\s*\(/.test(f.text)).map((f) => f.rel);
    expect(hits).toEqual([]);
  });

  it('no console call logs a raw payload object or its JSON', () => {
    const direct = new RegExp(`console\\.\\w+\\(\\s*${RAW}\\s*[,)]`);
    const json = new RegExp(`console\\.\\w+\\([^;]*JSON\\.stringify\\(\\s*${RAW}\\s*[,)]`);
    const hits = server.filter((f) => direct.test(f.text) || json.test(f.text)).map((f) => f.rel);
    expect(hits).toEqual([]);
  });
});
