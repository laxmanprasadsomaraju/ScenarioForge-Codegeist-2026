import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import allowlistJson from './privacyAllowlist.json';

/**
 * Privacy guard for a public repository. The scanner finds personal and site
 * identifiers in tracked text files. It never prints a matched value in full:
 * findings carry a rule name, a file, a line and a masked excerpt, so a failing
 * run does not republish what it found.
 */

export interface Allowlist {
  emailDomains: string[];
  emailDomainSuffixes: string[];
  emailAddresses: string[];
  atlassianNetLabels: string[];
  atlassianComSubdomains: string[];
  uuids: string[];
  ignoredFiles: string[];
  /**
   * SHA-256 of whole tokens. ONLY for values with at least 100 bits of randomness (UUID
   * installation ids). A hash of a word, a name, a short site label, an e-mail local part or
   * an 8-hex prefix can be brute-forced offline, so those belong in the local denylist.
   */
  deniedTokenSha256: string[];
  /**
   * Plain-text entries from the LOCAL, untracked denylist (see loadLocalDenylist). Never
   * committed. Optional: absent in the committed allowlist.
   */
  localDenylist?: readonly string[];
}

export const ALLOWLIST: Allowlist = allowlistJson as Allowlist;

export interface Finding {
  rule:
    | 'email'
    | 'atlassian-host'
    | 'uuid-near-install-word'
    | 'id-prefix-near-install-word'
    | 'user-path'
    | 'denied-token'
    | 'local-denied';
  file: string;
  line: number;
  excerpt: string;
}

const BINARY_EXT = /\.(png|jpe?g|gif|webp|ico|woff2?|ttf|otf|eot|pdf|zip|gz|mp4|mov)$/i;

// Every pattern that starts with a repeated class is anchored after a non-class character
// (lookbehind) so a long unbroken run of word characters is not rescanned from each offset.
const EMAIL =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})/g;
// Customer-style hosts. The label is checked against the allowlist.
const NET_HOST =
  /(?<![A-Za-z0-9-])([A-Za-z0-9][A-Za-z0-9-]*)\.(?:atlassian\.net|jira\.com|jira-dev\.com|atlassian-dev\.net)(?![A-Za-z0-9-])/g;
const COM_HOST =
  /(?<![A-Za-z0-9.-])((?:[A-Za-z0-9-]+\.){0,6}[A-Za-z0-9-]+)\.atlassian\.com(?![A-Za-z0-9-])/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
// A shortened id as docs write it: eight hex characters then an ellipsis.
const ID_PREFIX = /(?<![0-9a-f-])([0-9a-f]{8})-?(?:…|\.\.\.)/gi;
const INSTALL_WORDS =
  /install(?:ation)?[ -_]?id|installation|environment[ -_]?id|\benvironment\b|site[ -_]?id|cloud[ -_]?id|cloudId/i;
// /Users/<name>, /home/<name>, the claude scratch dirs and the dash-encoded form.
const USER_PATH = /(?<![\w.~-])\/(?:Users|home)\/([A-Za-z0-9._-]+)/g;
const SCRATCH_PATH = /\/private\/tmp\/claude-\d+|(?<![A-Za-z0-9])-Users-[A-Za-z0-9]+-/g;
const PLACEHOLDER_USERS = new Set([
  'user',
  'you',
  'name',
  'username',
  'me',
  'example',
  'runner',
  'shared',
  'foo',
  'alice',
  'bob',
]);

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

function mask(s: string): string {
  // Length only: even a first character narrows a low-entropy private value.
  return `*** (${s.length} chars)`;
}

function emailDomainAllowed(domain: string, a: Allowlist): boolean {
  const d = domain.toLowerCase();
  if (a.emailDomains.includes(d)) return true;
  if (a.emailDomainSuffixes.some((s) => d.endsWith(s))) return true;
  const m = /^([a-z0-9-]+)\.atlassian\.net$/.exec(d);
  return !!m && a.atlassianNetLabels.includes(m[1] ?? '');
}

export function isTestPath(file: string): boolean {
  return /^(test|static\/app\/test)\//.test(file) || /\.test\.tsx?$/.test(file);
}

/** Scan one file's text. `file` is the repo-relative path with forward slashes. */
export function scanText(file: string, text: string, a: Allowlist = ALLOWLIST): Finding[] {
  const out: Finding[] = [];
  const lines = text.split('\n');
  const push = (rule: Finding['rule'], i: number, value: string) =>
    out.push({ rule, file, line: i + 1, excerpt: mask(value) });

  lines.forEach((line, i) => {
    for (const m of line.matchAll(EMAIL)) {
      const whole = m[0];
      if (a.emailAddresses.includes(whole.toLowerCase())) continue;
      if (emailDomainAllowed(m[1] ?? '', a)) continue;
      push('email', i, whole);
    }
    for (const m of line.matchAll(NET_HOST)) {
      if (!a.atlassianNetLabels.includes((m[1] ?? '').toLowerCase()))
        push('atlassian-host', i, m[0]);
    }
    for (const m of line.matchAll(COM_HOST)) {
      if (!a.atlassianComSubdomains.includes((m[1] ?? '').toLowerCase()))
        push('atlassian-host', i, m[0]);
    }
    for (const m of line.matchAll(USER_PATH)) {
      if (!PLACEHOLDER_USERS.has((m[1] ?? '').toLowerCase())) push('user-path', i, m[0]);
    }
    for (const m of line.matchAll(SCRATCH_PATH)) push('user-path', i, m[0]);

    // UUIDs are fixtures in test code; in docs, manifests, scripts and source they are
    // only a problem when they sit next to installation / environment / site wording.
    if (!isTestPath(file)) {
      const ctx = [lines[i - 1] ?? '', line, lines[i + 1] ?? ''].join(' ');
      if (INSTALL_WORDS.test(ctx)) {
        for (const m of line.matchAll(UUID)) {
          if (!a.uuids.includes(m[0].toLowerCase())) push('uuid-near-install-word', i, m[0]);
        }
      }
    }

    // A shortened installation id ("1234abcd-…") is the same exposure as the full id.
    if (!isTestPath(file)) {
      const ctx = [lines[i - 1] ?? '', line, lines[i + 1] ?? ''].join(' ');
      if (INSTALL_WORDS.test(ctx)) {
        for (const m of line.matchAll(ID_PREFIX)) {
          const p8 = (m[1] ?? '').toLowerCase();
          if (/^\d+$/.test(p8) || /^[a-f]+$/.test(p8)) continue; // not id-like
          // A rehearsal session id is shown shortened in live-test notes; not an installation.
          if (/session/i.test(line.slice(Math.max(0, (m.index ?? 0) - 24), m.index))) continue;
          if (!a.uuids.some((u) => u.startsWith(p8))) push('id-prefix-near-install-word', i, m[0]);
        }
      }
    }

    // Denylists compare whole tokens (so a name does not match inside a longer public
    // identifier such as a repository path). Three tokenisations: hyphen-joined, plain
    // alphanumeric (this also splits a UUID into its segments) and dot/underscore-joined.
    const denied = new Set(a.deniedTokenSha256);
    const local = new Map((a.localDenylist ?? []).map((entry, n) => [entry, n + 1] as const));
    if (denied.size === 0 && local.size === 0) return;
    const lower = line.toLowerCase();
    const seen = new Set<string>();
    for (const re of [/[a-z0-9-]+/g, /[a-z0-9]+/g, /[a-z0-9._-]+/g]) {
      for (const m of lower.matchAll(re)) {
        const tok = m[0].replace(/^[-._]+|[-._]+$/g, '');
        if (tok.length < 4 || seen.has(tok)) continue;
        seen.add(tok);
        const n = local.get(tok);
        // Never echo any character of a denied token, not even a masked form.
        if (n !== undefined)
          out.push({ rule: 'local-denied', file, line: i + 1, excerpt: `entry #${n}` });
        else if (tok.length >= 6 && denied.has(sha256(tok))) push('denied-token', i, '');
      }
    }
  });
  return out;
}

export const LOCAL_DENYLIST_ENV = 'SF_PRIVACY_DENYLIST';
export const LOCAL_DENYLIST_FILE = '.privacy-denylist.local';
export const LOCAL_DENYLIST_MIN_LENGTH = 4;

/**
 * Parse the local denylist text: one entry per line, `#` starts a comment, blank lines
 * ignored, entries lower-cased, entries shorter than LOCAL_DENYLIST_MIN_LENGTH ignored (they
 * would match everywhere), duplicates dropped. An entry matches a whole token only.
 */
export function parseLocalDenylist(text: string): string[] {
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const entry = raw.replace(/#.*$/, '').trim().toLowerCase();
    if (entry.length >= LOCAL_DENYLIST_MIN_LENGTH) seen.add(entry);
  }
  return [...seen];
}

/**
 * Read the owner's untracked denylist: the file named by SF_PRIVACY_DENYLIST, else
 * `.privacy-denylist.local` at the repo root (git-ignored). Missing or unreadable means
 * no local entries, and the committed guard simply skips that check.
 */
export function loadLocalDenylist(
  root: string,
  env: Record<string, string | undefined> = process.env,
): string[] {
  const path = env[LOCAL_DENYLIST_ENV] || join(root, LOCAL_DENYLIST_FILE);
  try {
    if (!existsSync(path)) return [];
    return parseLocalDenylist(readFileSync(path, 'utf8'));
  } catch {
    return [];
  }
}

export function listScannableFiles(root: string, a: Allowlist = ALLOWLIST): string[] {
  let files: string[];
  try {
    files = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
      .split('\0')
      .filter(Boolean);
  } catch {
    files = walk(root, root);
  }
  return files
    .filter((f) => !a.ignoredFiles.includes(f))
    .filter((f) => f !== LOCAL_DENYLIST_FILE)
    .filter((f) => !BINARY_EXT.test(f))
    .filter((f) => !/(^|\/)(node_modules|build|dist|coverage|\.forge)\//.test(f));
}

function walk(root: string, dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (['node_modules', '.git', 'build', 'dist', 'coverage', '.forge', '.claude'].includes(name))
      continue;
    const p = join(dir, name);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(root, p));
    else out.push(relative(root, p).split('\\').join('/'));
  }
  return out;
}

export function scanTree(root: string, a: Allowlist = ALLOWLIST): Finding[] {
  const findings: Finding[] = [];
  for (const f of listScannableFiles(root, a)) {
    let buf: Buffer;
    try {
      buf = readFileSync(join(root, f));
    } catch {
      continue; // deleted but still indexed
    }
    if (buf.includes(0)) continue; // binary
    findings.push(...scanText(f, buf.toString('utf8'), a));
  }
  return findings;
}
