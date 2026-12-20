import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * 4.0 permission guard (Agent I). The 4.0 workstreams (readiness gate, drift,
 * twin, comparison, evidence passport, graph UI, Rovo/MCP actions) must ship
 * with no new write capability: no write/delete/manage scope, no egress, and
 * no new storage entity. The passport lives in the existing rehearsal-history
 * entity. Changing any of this needs owner approval (CLAUDE.md hard rules).
 */

interface Manifest {
  permissions: { scopes: string[]; external?: unknown };
  app: { storage?: { entities?: Array<{ name: string }> } };
}

const root = join(__dirname, '..');
const load = (p: string) => parse(readFileSync(join(root, p), 'utf8')) as Manifest;

const CASES: Array<[string, string[]]> = [
  ['manifest.yml', ['ai-governance', 'rehearsal-history', 'crisis-room', 'remediation-item']],
  ['manifests/judged-release.yml', ['ai-governance', 'rehearsal-history', 'crisis-room']],
  // Production candidate: judged release + the Forge Privacy API scope (docs/privacy/PERSONAL_DATA_REPORTING.md).
  ['manifests/judged-release-privacy.yml', ['ai-governance', 'rehearsal-history', 'crisis-room']],
];
const PRIVACY_SCOPE = 'report:personal-data';

describe.each(CASES)('v4 permissions: %s', (path, entities) => {
  const m = load(path);

  it('has only read, search or storage:app scopes', () => {
    for (const s of m.permissions.scopes) {
      if (s === PRIVACY_SCOPE && path === 'manifests/judged-release-privacy.yml') continue;
      expect(s, s).toMatch(/^(read:|search:|storage:app$)/);
      expect(s, s).not.toMatch(/write|delete|manage|admin/);
    }
  });

  it('declares no egress', () => {
    expect(m.permissions.external).toBeUndefined();
  });

  it('keeps the storage entity set unchanged', () => {
    expect((m.app.storage?.entities ?? []).map((e) => e.name).sort()).toEqual([...entities].sort());
  });
});
