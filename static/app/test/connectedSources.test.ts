import { describe, expect, it } from 'vitest';
import { declaredScopeRows, MANIFEST_SCOPES } from '@shared/environment';
import { connectedSources, type SourceInputs } from '../src/lib/connectedSources';
import { manifestScopes } from '../manifestScopes';

const base: SourceInputs = {
  jira: { kind: 'ready', teamworkGraph: 'configured' },
  confluencePagesRead: 0,
  twg: null,
};
const byName = (inputs: SourceInputs, name: string) =>
  connectedSources(inputs).find((r) => r.name === name)!;
const AT = '2026-11-18T09:15:00.000Z';

describe('Jira', () => {
  it.each([
    [{ kind: 'ready' } as const, 'Connected'],
    [{ kind: 'loading' } as const, 'Checking'],
    [{ kind: 'error', code: 'UNAUTHENTICATED' } as const, 'Permission required'],
    [{ kind: 'error', code: 'FORBIDDEN' } as const, 'Permission required'],
    [{ kind: 'error', code: 'UPSTREAM_ERROR' } as const, 'Temporarily unavailable'],
  ])('%j → %s', (jira, status) => {
    expect(byName({ ...base, jira }, 'Jira').status).toBe(status);
  });
});

describe('Confluence', () => {
  it('Connected only after a readiness check actually read a runbook page in this tab', () => {
    expect(byName(base, 'Confluence').status).toBe('Permitted, checked on use');
    const read = byName({ ...base, confluencePagesRead: 2 }, 'Confluence');
    expect(read.status).toBe('Connected');
    expect(read.check).toBe('2 runbook pages read in readiness checks in this tab.');
  });
});

describe('Jira Service Management', () => {
  it('is never shown as connected: it is a Jira field, not a separate connection', () => {
    const jsm = byName(base, 'Jira Service Management');
    expect(jsm.status).toBe('Read through Jira');
    expect(jsm.check).toMatch(/No separate Jira Service Management connection/);
  });
});

describe('Teamwork Graph', () => {
  it('configured but not used in this tab: available, never connected', () => {
    const t = byName(base, 'Teamwork Graph');
    expect(t.status).toBe('Available, checked when used');
    expect(t.check).toMatch(/Impact path → Teamwork Graph/);
    expect(t.use).toBe(
      'Reads Confluence document contributors and related page relationships on demand, subject to permissions.',
    );
    expect(t.use).not.toMatch(/owner|verified/i);
  });

  it('not configured, or a build that does not report it: Not configured', () => {
    expect(
      byName(
        { ...base, jira: { kind: 'ready', teamworkGraph: 'not-configured' } },
        'Teamwork Graph',
      ).status,
    ).toBe('Not configured');
    const old = byName({ ...base, jira: { kind: 'ready' } }, 'Teamwork Graph');
    expect(old.status).toBe('Not configured');
    expect(old.check).toMatch(/does not report/);
  });

  it.each([
    ['connected', 'Connected'],
    ['connected-empty', 'Connected'],
    ['permission-required', 'Permission required'],
    ['unavailable', 'Temporarily unavailable'],
  ] as const)('after the Teamwork Graph view answered %s → %s, with the time', (status, label) => {
    const t = byName({ ...base, twg: { status, connectivity: 'ok', at: AT } }, 'Teamwork Graph');
    expect(t.status).toBe(label);
    expect(t.check).toMatch(/at 09:15 UTC/);
  });

  it('an empty answer says so, so Connected is not mistaken for data', () => {
    const t = byName(
      { ...base, twg: { status: 'connected-empty', connectivity: 'ok', at: AT } },
      'Teamwork Graph',
    );
    expect(t.check).toMatch(/no relationships/);
  });

  it('the declared flag alone never makes it Connected', () => {
    for (const jira of [
      { kind: 'ready', teamworkGraph: 'configured' },
      { kind: 'loading' },
    ] as const) {
      expect(byName({ ...base, jira }, 'Teamwork Graph').status).not.toBe('Connected');
    }
  });
});

describe('declared scopes', () => {
  it('the build reads the scopes of the manifest it is built from', () => {
    // Tests run against the shared root manifest.
    expect(manifestScopes()).toEqual(MANIFEST_SCOPES.map((s) => s.scope));
  });

  it('reads an environment manifest, including the two graph scopes', async () => {
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { tmpdir } = await import('node:os');
    const dir = mkdtempSync(join(tmpdir(), 'sf-manifest-'));
    writeFileSync(
      join(dir, 'manifest.yml'),
      [
        'modules: {}',
        'permissions:',
        '  scopes:',
        '    # comment',
        '    - read:jira-work',
        "    - 'read:graph:page:confluence'",
        '    - read:graph:user:atlassian',
        '  content:',
        '    styles: []',
        'app:',
        '  id: x',
      ].join('\n'),
    );
    expect(manifestScopes(dir)).toEqual([
      'read:jira-work',
      'read:graph:page:confluence',
      'read:graph:user:atlassian',
    ]);
  });

  it('describes the graph scopes, and an unknown scope plainly, never as granted', () => {
    const rows = declaredScopeRows([
      'read:graph:page:confluence',
      'read:graph:user:atlassian',
      'read:something:new',
    ]);
    expect(rows.map((r) => r.product)).toEqual(['Teamwork Graph', 'Teamwork Graph', 'Other']);
    expect(rows[2]!.use).toBe("Declared in this build's manifest.");
    expect(JSON.stringify(rows)).not.toMatch(/granted/i);
  });
});
