import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as pathJoin, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ALLOWLIST,
  loadLocalDenylist,
  parseLocalDenylist,
  scanText,
  scanTree,
} from './helpers/privacyScan';

/**
 * The repository is public. This guard fails the normal test run when a tracked text file
 * carries a personal address, a real site host, an installation / environment / site id, or
 * a local user path. Failures print the rule, file, line and a masked excerpt, never the value.
 *
 * Synthetic probes below are assembled at run time so this file itself stays clean.
 */

const at = '@';
const join = (...p: string[]) => p.join('');

describe('privacy guard rules (synthetic probes)', () => {
  it('flags a personal email address', () => {
    const f = scanText('docs/x.md', `Owner: ${join('jane.doe', at, 'gmail.com')}`);
    expect(f.map((x) => x.rule)).toEqual(['email']);
    expect(f[0]?.excerpt).not.toContain('jane');
  });

  it('flags a company email address', () => {
    expect(scanText('docs/x.md', join('ops', at, 'acme-corp.io')).map((x) => x.rule)).toEqual([
      'email',
    ]);
  });

  it('allows the GitHub noreply form, placeholders and obvious test domains', () => {
    const text = [
      join('<id>+<github-user>', at, 'users.noreply.github.com'),
      join('user', at, 'example.com'),
      join('pw', at, 'evil.example'),
      join('a', at, 'example.atlassian.net'),
      join('noreply', at, 'anthropic.com'),
    ].join('\n');
    expect(scanText('docs/x.md', text)).toEqual([]);
  });

  it('does not treat package versions or scoped packages as email', () => {
    expect(scanText('docs/x.md', 'eslint@10.14.0 and @forge/api and vitest@5.1.0')).toEqual([]);
  });

  it('flags a real-looking site host but allows placeholders and public hosts', () => {
    const bad = scanText(
      'docs/x.md',
      `Open https://${join('acme-demo', '.atlassian', '.net')}/jira`,
    );
    expect(bad.map((x) => x.rule)).toEqual(['atlassian-host']);
    const ok = [
      'https://<site>.atlassian.net/apps/full-page/<installation-id>/scenarioforge',
      'https://example.atlassian.net',
      'https://developer.atlassian.com/platform/forge/',
      'https://community.developer.atlassian.com/t/x/1',
      'https://support.atlassian.com/jira-cloud-administration/',
    ].join('\n');
    expect(scanText('docs/x.md', ok)).toEqual([]);
  });

  it('flags an unlisted atlassian.com subdomain', () => {
    expect(
      scanText('docs/x.md', `https://${join('acme', '.atlassian', '.com')}/x`).map((x) => x.rule),
    ).toEqual(['atlassian-host']);
  });

  it('flags a UUID near installation or environment wording in docs, not an allowlisted one', () => {
    const uuid = join('7b1f4a52', '-3c2d-4e8a-9f10-5d6e7a8b9c0d');
    expect(scanText('docs/x.md', `Installation id: ${uuid}`).map((x) => x.rule)).toEqual([
      'uuid-near-install-word',
    ]);
    expect(scanText('docs/x.md', `The session is ${uuid}`)).toEqual([]);
    const app = ALLOWLIST.uuids[0] ?? '';
    expect(scanText('docs/x.md', `Installation of app ${app}`)).toEqual([]);
  });

  it('flags a shortened installation id near installation wording, not the app id', () => {
    const prefix = join('7b1f4a52', '-…');
    expect(
      scanText('docs/x.md', `development installation (${prefix}) 2.3.0`).map((x) => x.rule),
    ).toEqual(['id-prefix-near-install-word']);
    expect(
      scanText('docs/x.md', `installation ${prefix.replace('-…', '...')}`).map((x) => x.rule),
    ).toEqual(['id-prefix-near-install-word']);
    const app = `${(ALLOWLIST.uuids[0] ?? '').slice(0, 8)}-…`;
    expect(scanText('docs/x.md', `Installation of app ${app}`)).toEqual([]);
    expect(scanText('docs/x.md', `Session ${prefix} retrieved`)).toEqual([]);
    expect(scanText('docs/x.md', 'installation 12345678-… or abcdefab-…')).toEqual([]);
  });

  it('does not apply the UUID rule to test fixtures', () => {
    const uuid = join('7b1f4a52', '-3c2d-4e8a-9f10-5d6e7a8b9c0d');
    expect(scanText('test/foo.test.ts', `const INSTALL = '${uuid}'`)).toEqual([]);
  });

  it('flags local absolute user paths and scratch dirs', () => {
    const p1 = scanText('docs/x.md', `see ${join('/Us', 'ers/', 'jdoe/Desktop/app')}`);
    expect(p1.map((x) => x.rule)).toEqual(['user-path']);
    const p2 = scanText('docs/x.md', `at ${join('/private', '/tmp/', 'claude-501/x')}`);
    expect(p2.map((x) => x.rule)).toEqual(['user-path']);
    expect(scanText('docs/x.md', `see ${join('/Us', 'ers/<user>/Desktop')}`)).toEqual([]);
    expect(scanText('docs/x.md', 'https://x.example/home/dashboard')).toEqual([]);
  });

  it('flags a hash-denylisted token without containing it', () => {
    const probe = 'probe-token-for-test';
    const hash = createHash('sha256').update(probe).digest('hex');
    const a = { ...ALLOWLIST, deniedTokenSha256: [hash] };
    const f = scanText('docs/x.md', `see ${probe}.`, a);
    expect(f.map((x) => x.rule)).toEqual(['denied-token']);
    expect(f[0]?.excerpt).not.toContain(probe.slice(0, 2));
    expect(scanText('docs/x.md', 'nothing here', a)).toEqual([]);
  });

  it('flags a local-denylist entry anywhere in a line and reports only its number', () => {
    const word = 'zq-private-word';
    const a = { ...ALLOWLIST, localDenylist: parseLocalDenylist(`# note\n\n${word}\n`) };
    const f = scanText(
      'docs/x.md',
      `Connected as ZQ-Private-Word today, not zq-private-wordson`,
      a,
    );
    expect(f.map((x) => x.rule)).toEqual(['local-denied']);
    expect(JSON.stringify(f)).not.toContain('zq');
    expect(scanText('docs/x.md', 'clean line', a)).toEqual([]);
  });

  it('local denylist parsing drops comments, blanks, short entries and duplicates', () => {
    expect(parseLocalDenylist('# c\n  Alpha1  # trailing\nab\n\nALPHA1\nbeta-two\r\n')).toEqual([
      'alpha1',
      'beta-two',
    ]);
  });

  it('loads the local denylist from the env path, and returns nothing when absent', () => {
    const dir = mkdtempSync(pathJoin(tmpdir(), 'sf-priv-'));
    try {
      const file = pathJoin(dir, 'deny.txt');
      writeFileSync(file, 'one-private\n');
      expect(loadLocalDenylist(dir, { SF_PRIVACY_DENYLIST: file })).toEqual(['one-private']);
      expect(loadLocalDenylist(dir, {})).toEqual([]);
      expect(loadLocalDenylist(dir, { SF_PRIVACY_DENYLIST: pathJoin(dir, 'missing') })).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the committed hash list to 128-bit identifiers only', () => {
    // Hashes of words, names, labels or prefixes are brute-forceable from a public file, so
    // the committed list must stay small and every entry a full SHA-256 digest.
    expect(ALLOWLIST.deniedTokenSha256.length).toBeLessThanOrEqual(8);
    for (const h of ALLOWLIST.deniedTokenSha256) expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(ALLOWLIST).not.toHaveProperty('localDenylist');
  });

  it('scans a very long line in linear time (no quadratic regex)', () => {
    const shapes = [
      'a'.repeat(200_000),
      'a.'.repeat(100_000),
      'a.b'.repeat(70_000),
      'a-'.repeat(100_000),
    ];
    for (const text of shapes) {
      const t = Date.now();
      scanText('docs/x.md', text);
      expect(Date.now() - t).toBeLessThan(1500);
    }
  });
});

describe('local denylist (owner machine only)', () => {
  const root = resolve(__dirname, '..');
  const local = loadLocalDenylist(root);
  // The committed run has no private values to look for, so it skips instead of passing as if
  // it had checked. Put private words in .privacy-denylist.local (ignored by version control)
  // or point SF_PRIVACY_DENYLIST at a file to enable this check.
  it.skipIf(local.length === 0)('finds none of the private words in tracked text files', () => {
    const findings = scanTree(root, { ...ALLOWLIST, localDenylist: local });
    const report = findings
      .filter((f) => f.rule === 'local-denied')
      .map((f) => `${f.rule}  ${f.file}:${f.line}  ${f.excerpt}`);
    expect(report).toEqual([]);
  });
});

describe('public docs privacy guard (current tree)', () => {
  it('has no personal or site identifiers in tracked text files', () => {
    const findings = scanTree(resolve(__dirname, '..'));
    const report = findings.map((f) => `${f.rule}  ${f.file}:${f.line}  ${f.excerpt}`);
    expect(
      report,
      'Redact with a placeholder (<site>.atlassian.net, <installation-id>, <environment-id>, /Users/<user>/...) or, for a public value, add it to test/helpers/privacyAllowlist.json.',
    ).toEqual([]);
  });
});
