import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import {
  crisisStorage,
  governanceStorage,
  historyStorage,
  remediationStorage,
} from '../src/platform/storageFactory';

/**
 * manifests/mcp-test.yml: the undeployed variant for a future MCP test
 * environment (docs/lanes/MCP_READY.md). It must be manifests/unified-test.yml
 * plus exactly one `rovo:mcp` module: no scope, entity, action, function or
 * egress change. Also pins the documented `rovo:mcp` and `action` limits for
 * every manifest that carries the module.
 */

interface Input {
  title?: string;
  type?: string;
  required?: unknown;
  description?: string;
}
interface Action {
  key: string;
  name: string;
  function: string;
  actionVerb: string;
  description: string;
  inputs: Record<string, Input>;
}
interface Mcp {
  key: string;
  name: string;
  tools: string[];
}
interface Manifest {
  modules: Record<string, Array<Record<string, unknown> & { key: string }>>;
  resources: Array<{ key: string }>;
  permissions: { scopes: string[]; external?: unknown };
  app: { id: string; storage: { entities: Array<{ name: string }> } };
}

const root = join(__dirname, '..');
const text = (p: string) => readFileSync(join(root, p), 'utf8');
const load = (p: string) => parse(text(p)) as Manifest;
const clone = (m: Manifest) => JSON.parse(JSON.stringify(m)) as Manifest;
const m = load('manifests/mcp-test.yml');
const u = load('manifests/unified-test.yml');
const r = load('manifest.yml');

const FIVE_SCOPES = [
  'read:jira-work',
  'read:jira-user',
  'search:confluence',
  'read:page:confluence',
  'storage:app',
];
const TOOLS = [
  'compare-rehearsals',
  'explain-outcome',
  'explain-readiness',
  'find-recovery-risks',
  'get-evidence-passport',
  'get-service-readiness',
  'investigate-gaps',
  'prepare-rehearsal',
];

function reachable(env: Record<string, string>): string[] {
  const seen = new Set<string>();
  const options = {
    env,
    clientFor: vi.fn((n: string) => {
      seen.add(n);
      return {} as never;
    }),
  };
  historyStorage(options);
  crisisStorage(options);
  remediationStorage(options);
  governanceStorage(options);
  return [...seen].sort();
}

describe('manifests/mcp-test.yml', () => {
  it('is unified-test plus exactly one rovo:mcp module', () => {
    const expected = clone(u);
    expected.modules['rovo:mcp'] = m.modules['rovo:mcp']!;
    expect(clone(m)).toEqual(expected);
    expect(Object.keys(m.modules).filter((k) => !(k in u.modules))).toEqual(['rovo:mcp']);
    expect(m.modules['rovo:mcp']).toHaveLength(1);
  });

  it('is the root manifest minus the reserved remediation-item entity', () => {
    const expected = clone(r);
    expected.app.storage.entities = expected.app.storage.entities.filter(
      (e) => e.name !== 'remediation-item',
    );
    expect(clone(m)).toEqual(expected);
  });

  it('keeps the app id and exactly the same five read-only scopes', () => {
    expect(m.app.id).toBe(r.app.id);
    expect([...m.permissions.scopes].sort()).toEqual([...FIVE_SCOPES].sort());
    expect([...m.permissions.scopes].sort()).toEqual([...u.permissions.scopes].sort());
    expect(m.permissions.scopes.some((s) => s.startsWith('write:'))).toBe(false);
    expect(m.permissions.external).toBeUndefined();
    expect(text('manifests/mcp-test.yml')).not.toMatch(/^\s*(external|indexes):/m);
  });

  it('declares the same three entities as unified-test and every one is reachable', () => {
    const declared = m.app.storage.entities.map((e) => e.name).sort();
    expect(declared).toEqual(['ai-governance', 'crisis-room', 'rehearsal-history']);
    expect(declared).toEqual(u.app.storage.entities.map((e) => e.name).sort());
    expect(reachable({ SF_STORAGE: 'enabled', SF_CRISIS: 'enabled', SF_AI: 'enabled' })).toEqual(
      declared,
    );
  });

  it('adds no action, function, agent or resource beyond unified-test', () => {
    for (const k of ['action', 'function', 'rovo:agent', 'global:fullPage'] as const) {
      expect(m.modules[k], k).toEqual(u.modules[k]);
    }
    expect(m.resources).toEqual(u.resources);
  });

  it('is labelled as an undeployed variant and nothing copies it over manifest.yml', () => {
    expect(text('manifests/mcp-test.yml').split('\n')[0]).toMatch(/^# VARIANT, NOT DEPLOYED/);
    const pkg = JSON.parse(text('package.json')) as { scripts: Record<string, string> };
    for (const [k, v] of Object.entries(pkg.scripts)) expect(v, k).not.toMatch(/manifests\//);
  });
});

describe.each([
  ['manifest.yml', r],
  ['manifests/mcp-test.yml', m],
])('%s: rovo:mcp and tool definitions follow the documented limits', (_path, manifest) => {
  const mcp = (manifest.modules['rovo:mcp'] ?? []) as unknown as Mcp[];
  const actions = manifest.modules.action as unknown as Action[];
  const functions = new Set(manifest.modules.function!.map((f) => f.key));

  it('has one module with a valid key, a name of at most 30 characters and the four tools', () => {
    expect(mcp).toHaveLength(1);
    expect(mcp[0]!.key).toMatch(/^[a-zA-Z0-9_-]+$/);
    expect(mcp[0]!.name.length).toBeGreaterThan(0);
    expect(mcp[0]!.name.length).toBeLessThanOrEqual(30);
    expect([...mcp[0]!.tools].sort()).toEqual(TOOLS);
    expect(new Set(mcp[0]!.tools).size).toBe(mcp[0]!.tools.length);
  });

  it('every tool is an existing GET action with a short unique key and a declared function', () => {
    expect(actions.length).toBeLessThanOrEqual(50);
    for (const tool of mcp[0]!.tools) {
      const a = actions.find((x) => x.key === tool);
      expect(a, tool).toBeDefined();
      expect(tool.length).toBeLessThan(64);
      expect(tool).toMatch(/^[a-zA-Z0-9_-]+$/);
      expect(a!.actionVerb).toBe('GET');
      expect(functions.has(a!.function), tool).toBe(true);
    }
  });

  it('every tool says it is read-only and has a concise description (about 100 tokens at most)', () => {
    for (const a of actions) {
      expect(a.name.length, a.key).toBeGreaterThan(0);
      expect(a.description, a.key).toMatch(/^Read-only/);
      // RFC-134: descriptions should be concise (about 40 to 100 tokens); 450 characters is a safe proxy.
      expect(a.description.length, a.key).toBeLessThanOrEqual(450);
      expect(a.description.length, a.key).toBeGreaterThan(40);
    }
  });

  it('every input is a flat primitive with a title, a boolean required flag and a description', () => {
    for (const a of actions) {
      const inputs = Object.entries(a.inputs);
      expect(inputs.length, a.key).toBeGreaterThan(0);
      for (const [name, input] of inputs) {
        const where = `${a.key}.${name}`;
        expect(name, where).toMatch(/^[a-zA-Z][a-zA-Z0-9]*$/);
        expect(['string', 'integer', 'number', 'boolean'], where).toContain(input.type);
        expect(typeof input.required, where).toBe('boolean');
        expect(input.title?.length, where).toBeGreaterThan(0);
        expect(input.description?.length, where).toBeGreaterThan(20);
        expect(input.description!.length, where).toBeLessThanOrEqual(300);
      }
    }
  });

  it('no input is named like an identity or a query that the handlers must not trust', () => {
    for (const a of actions) {
      for (const name of Object.keys(a.inputs)) {
        expect(name.toLowerCase(), `${a.key}.${name}`).not.toMatch(
          /account|user|email|token|jql|cql|query|context|install/,
        );
      }
    }
  });
});
