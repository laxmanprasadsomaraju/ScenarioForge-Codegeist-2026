import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * manifests/judged-release.yml: the undeployed judged build variant
 * (docs/release/JUDGED_RELEASE.md). Pins exactly the intended 12 scopes: the five
 * base scopes plus seven read-only Teamwork Graph scopes verified on graph-test
 * (2026-11-17 and 2026-11-18, docs/twg/TWG_EXTENDED_LIVE_TEST.md). No write scope, no egress, no remediation-item entity,
 * and the Rovo and MCP modules match the root manifest (production names).
 */

interface Manifest {
  modules: Record<string, Array<Record<string, unknown>>>;
  permissions: { scopes: string[]; external?: unknown; content?: unknown };
  app: { id: string; storage: { entities: Array<{ name: string }> } };
}

const root = join(__dirname, '..');
const text = readFileSync(join(root, 'manifests/judged-release.yml'), 'utf8');
const j = parse(text) as Manifest;
const r = parse(readFileSync(join(root, 'manifest.yml'), 'utf8')) as Manifest;

const INTENDED_SCOPES = [
  'read:jira-work',
  'read:jira-user',
  'search:confluence',
  'read:page:confluence',
  'storage:app',
  'read:graph:page:confluence',
  'read:graph:user:atlassian',
  'read:graph:issue:jira',
  'read:graph:team:atlassian',
  'read:graph:pull-request:external',
  'read:graph:deployment:external',
  'read:graph:design:external',
];

/** Not used by any judged-release query; must stay out. */
const NOT_YET = ['read:graph:component:compass'];

describe('manifests/judged-release.yml', () => {
  it('declares exactly the intended scopes', () => {
    expect(j.permissions.scopes).toHaveLength(12);
    expect([...j.permissions.scopes].sort()).toEqual([...INTENDED_SCOPES].sort());
    for (const s of NOT_YET) expect(j.permissions.scopes).not.toContain(s);
  });

  it('has no write, delete or manage scope', () => {
    for (const s of j.permissions.scopes) expect(s).not.toMatch(/^(write|delete|manage):/);
  });

  it('has no egress or external permissions', () => {
    expect(j.permissions.external).toBeUndefined();
    expect(text).not.toMatch(/^\s*external:/m);
    expect(text).not.toMatch(/^\s*fetch:/m);
  });

  it('declares the crisis-room entity (owner decision) and no remediation-item entity', () => {
    const names = j.app.storage.entities.map((e) => e.name).sort();
    expect(names).toEqual(['ai-governance', 'crisis-room', 'rehearsal-history']);
  });

  it('keeps rovo:mcp and the Rovo agents identical to the root manifest, with production names', () => {
    for (const k of ['rovo:agent', 'rovo:mcp', 'action', 'function', 'global:fullPage']) {
      expect(j.modules[k], k).toEqual(r.modules[k]);
    }
    for (const m of [...j.modules['rovo:agent']!, ...j.modules['rovo:mcp']!]) {
      expect(String(m.name)).not.toMatch(/TEST/i);
    }
  });

  it('keeps the app id of the root manifest', () => {
    expect(j.app.id).toBe(r.app.id);
  });
});
