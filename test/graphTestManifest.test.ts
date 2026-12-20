import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * manifests/graph-test.yml: the undeployed Teamwork Graph variant
 * (docs/lanes/TWG_READY.md). It must differ from manifests/unified-test.yml by
 * exactly three read-only `read:graph:*` scopes, and nothing else.
 */

interface Manifest {
  modules: Record<string, unknown>;
  resources: unknown;
  permissions: { scopes: string[]; content?: unknown; external?: unknown };
  app: { id: string; storage: { entities: unknown }; runtime: unknown; compatibility: unknown };
}

const root = join(__dirname, '..');
const text = (p: string) => readFileSync(join(root, p), 'utf8');
const load = (p: string) => parse(text(p)) as Manifest;
const g = load('manifests/graph-test.yml');
const u = load('manifests/unified-test.yml');
const r = load('manifest.yml');

/** Scope names from the Teamwork Graph scopes page (Preview); one per object type. */
const GRAPH_SCOPES = [
  'read:graph:issue:jira',
  'read:graph:component:compass',
  'read:graph:team:atlassian',
];

const code = (p: string) =>
  text(p)
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));

describe('manifests/graph-test.yml', () => {
  it('adds exactly the three documented read:graph:* scopes to the unified-test scopes', () => {
    expect([...g.permissions.scopes].sort()).toEqual(
      [...u.permissions.scopes, ...GRAPH_SCOPES].sort(),
    );
    const added = g.permissions.scopes.filter((s) => !u.permissions.scopes.includes(s));
    expect(added.sort()).toEqual([...GRAPH_SCOPES].sort());
    expect(g.permissions.scopes.every((s, i, a) => a.indexOf(s) === i)).toBe(true);
    // Forge caps an app at 50 scopes.
    expect(g.permissions.scopes.length).toBeLessThanOrEqual(50);
  });

  it('has no write, delete or manage scope and no read:graph scope beyond the three', () => {
    expect(g.permissions.scopes.some((s) => /^(write|delete|manage|admin):/.test(s))).toBe(false);
    expect(g.permissions.scopes.filter((s) => s.startsWith('read:graph'))).toEqual(
      expect.arrayContaining(GRAPH_SCOPES),
    );
    expect(g.permissions.scopes.filter((s) => s.startsWith('read:graph'))).toHaveLength(3);
    // The retiring product-wide EAP scopes are never used.
    expect(g.permissions.scopes).not.toContain('read:graph:jira');
    expect(g.permissions.scopes).not.toContain('read:graph:confluence');
  });

  it('is otherwise identical to unified-test: modules, resources, entities, runtime, app id', () => {
    expect(g.modules).toEqual(u.modules);
    expect(g.resources).toEqual(u.resources);
    expect(g.app).toEqual(u.app);
    expect(g.permissions.content).toEqual(u.permissions.content);
    expect(g.app.storage.entities).toEqual(u.app.storage.entities);
    expect(g.app.id).toBe(r.app.id);
  });

  it('differs from unified-test by only the three scope lines (ignoring comments)', () => {
    const gc = code('manifests/graph-test.yml');
    const uc = code('manifests/unified-test.yml');
    expect(gc.filter((l) => !uc.includes(l)).map((l) => l.trim())).toEqual(
      GRAPH_SCOPES.map((s) => `- ${s}`),
    );
    expect(uc.filter((l) => !gc.includes(l))).toEqual([]);
    expect(gc.length).toBe(uc.length + 3);
  });

  it('declares no egress, no indexes, no Teamwork Graph connector module and no new function', () => {
    const src = text('manifests/graph-test.yml');
    expect(code('manifests/graph-test.yml').join('\n')).not.toMatch(
      /^\s*(external|indexes|fetch):/m,
    );
    expect(Object.keys(g.modules).some((k) => /graph|connector/i.test(k))).toBe(false);
    expect(src).not.toMatch(/teamwork-graph-connector|graph:connector/);
  });

  it('the root manifest and unified-test still request no read:graph scope', () => {
    expect(r.permissions.scopes.some((s) => s.startsWith('read:graph'))).toBe(false);
    expect(u.permissions.scopes.some((s) => s.startsWith('read:graph'))).toBe(false);
  });

  it('carries no site host name, e-mail address or token', () => {
    const src = text('manifests/graph-test.yml');
    expect(src).not.toMatch(/[a-z0-9-]+\.atlassian\.net/i);
    expect(src).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    expect(src).not.toMatch(/ATATT|ghp_|sk-[A-Za-z0-9]{10}/);
  });
});
