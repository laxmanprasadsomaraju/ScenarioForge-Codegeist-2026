import { createLimiter, type Limiter } from '../src/twg/limit';
import { describe, expect, it, vi } from 'vitest';
import type { JiraIssueGateway } from '../src/jira/client';
import { jiraIssueAri, resolveEngineering, specQueryText } from '../src/twg/engineering';
import type { TeamworkGraphGateway, TwgResponse } from '../src/twg/gateway';
import type { IntelSectionResult } from '../shared/graph/twgIntel';
import {
  ENGINEERING_SPECS,
  engineeringFindings,
  engineeringGraph,
} from '../shared/graph/twgEngineering';

const CLOUD = 'site-123';
const NOW = () => new Date('2026-11-18T10:00:00Z');
const ISSUE_ARI = `ari:cloud:jira:${CLOUD}:issue/10062`;
const PR = 'ari:cloud:jira:site-123:pull-request/activation/abc/repo/1';
const DEP = 'ari:cloud:jira:site-123:deployment/activation/abc/pipe/7';
const DESIGN = 'ari:cloud:jira:site-123:design/activation/abc/fig/9';
const USER = 'ari:cloud:identity::user/712020:5fb4febc';

const res = (status: number, body: unknown = {}): TwgResponse => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});
const conn = (field: string, nodes: unknown[], hasNextPage = false) =>
  res(200, {
    data: { [field]: { edges: nodes.map((node) => ({ node })), pageInfo: { hasNextPage } } },
  });

function jira(id: unknown = '10062'): JiraIssueGateway {
  return {
    getIssue: vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ id }) })),
    getRemoteLinks: vi.fn(),
  } as unknown as JiraIssueGateway;
}

type Handler = (query: string, field: string) => TwgResponse;
function twg(handler: Handler): TeamworkGraphGateway & { request: ReturnType<typeof vi.fn> } {
  return {
    request: vi.fn(async (query: string, _v: Record<string, unknown>, op: string) =>
      handler(query, op.replace('scenarioforge_', '')),
    ),
  };
}

const rowsFor: Record<string, unknown[]> = {
  jiraWorkItemLinkedExternalPullRequests: [
    {
      __typename: 'ExternalPullRequest',
      id: PR,
      displayName: 'Retire queue',
      url: 'https://example.test/pr/1',
    },
    { __typename: 'ExternalPullRequest', id: PR, displayName: 'dup' },
  ],
  jiraWorkItemLinkedExternalDeployments: [
    {
      __typename: 'ExternalDeployment',
      id: DEP,
      displayName: 'prod #7',
      url: 'javascript:alert(1)',
    },
  ],
  jiraWorkItemLinkedExternalDesigns: [{ __typename: 'ExternalDesign', id: DESIGN }],
};
const happy: Handler = (_q, field) => conn(field, rowsFor[field] ?? []);
const cfg = { flag: 'enabled', cloudId: CLOUD };

async function readOk(
  gateway: TeamworkGraphGateway,
  limiter?: Limiter,
): Promise<IntelSectionResult> {
  const r = await resolveEngineering(
    { twg: gateway, jira: jira(), now: NOW, ...(limiter ? { limiter } : {}) },
    cfg,
    'MC-62',
  );
  if ('kind' in r) throw new Error(r.detail);
  return r;
}

describe('jiraIssueAri', () => {
  it('builds only from plain ids', () => {
    expect(jiraIssueAri(CLOUD, '10062')).toBe(ISSUE_ARI);
    expect(jiraIssueAri(CLOUD, '10062/../x')).toBeNull();
    expect(jiraIssueAri('a:b', '1')).toBeNull();
    expect(jiraIssueAri(CLOUD, 10062)).toBeNull();
  });
});

describe('specs', () => {
  it('one inline fragment per returned type, no person fields, first <= 25', () => {
    for (const spec of ENGINEERING_SPECS) {
      for (const text of [specQueryText(spec), specQueryText(spec, false)]) {
        expect(text.match(/\.\.\. on /g)).toHaveLength(1);
        expect(text).not.toMatch(
          /author|reviewers|owners|createdBy|lastUpdatedBy|creator|lastEditor/,
        );
        expect(Number(/first: (\d+)/.exec(text)![1])).toBeLessThanOrEqual(25);
        expect(text).toContain(`${spec.field}(id: $id`);
      }
      expect(spec.scopes).toContain('read:graph:issue:jira');
    }
  });
});

describe('resolveEngineering', () => {
  it('flag off or not exactly enabled makes no calls', async () => {
    for (const flag of [undefined, 'true', 'Enabled']) {
      const g = twg(happy);
      const j = jira();
      const r = await resolveEngineering({ twg: g, jira: j }, { flag, cloudId: CLOUD }, 'MC-62');
      expect(r).toMatchObject({ kind: 'not-connected' });
      expect(g.request).not.toHaveBeenCalled();
      expect(j.getIssue).not.toHaveBeenCalled();
    }
  });

  it('rejects bad cloud id, bad key, bad issue id without calling Teamwork Graph', async () => {
    const g = twg(happy);
    expect(
      await resolveEngineering({ twg: g, jira: jira() }, { ...cfg, cloudId: 'x:y' }, 'MC-62'),
    ).toMatchObject({ kind: 'error' });
    expect(await resolveEngineering({ twg: g, jira: jira() }, cfg, 'mc-62"}')).toMatchObject({
      kind: 'error',
    });
    expect(await resolveEngineering({ twg: g, jira: jira('1/2') }, cfg, 'MC-62')).toMatchObject({
      kind: 'error',
    });
    expect(g.request).not.toHaveBeenCalled();
  });

  it('reads the issue id with fields=none and queries all three specs with the issue ARI', async () => {
    const g = twg(happy);
    const j = jira();
    const r = await resolveEngineering({ twg: g, jira: j, now: NOW }, cfg, 'MC-62');
    const params = (j.getIssue as ReturnType<typeof vi.fn>).mock.calls[0]![1] as URLSearchParams;
    expect(params.get('fields')).toBe('none');
    expect(g.request).toHaveBeenCalledTimes(3);
    for (const c of g.request.mock.calls) expect(c[1]).toEqual({ id: ISSUE_ARI });
    if ('kind' in r) throw new Error('unexpected');
    expect(r.section).toBe('engineering');
    expect(r.calls.map((c) => c.call.status)).toEqual(['ok', 'ok', 'ok']);
  });

  it('retries once ids-only on a schema rejection', async () => {
    const g = twg((q, field) =>
      q.includes('displayName')
        ? res(200, { errors: [{ message: "Cannot query field 'displayName'" }] })
        : conn(field, [
            { id: field.includes('Pull') ? PR : field.includes('Deploy') ? DEP : DESIGN },
          ]),
    );
    const r = await readOk(g);
    expect(g.request).toHaveBeenCalledTimes(6);
    expect(r.calls.every((c) => c.call.status === 'ok')).toBe(true);
  });

  it('distinguishes empty, not permitted and error', async () => {
    const g = twg((_q, field) =>
      field.includes('Pull') ? conn(field, []) : field.includes('Deploy') ? res(403) : res(500),
    );
    const r = await readOk(g);
    expect(r.calls.map((c) => c.call.status)).toEqual(['empty', 'not-permitted', 'error']);
    expect(r.nodes).toEqual([]);
    const f = engineeringFindings(r);
    expect(f.map((x) => x.kind)).toEqual(['not-assessed', 'not-assessed']);
    expect(f.every((x) => !x.observed)).toBe(true);
  });

  it('a rate limit stops later calls', async () => {
    const g = twg(() => res(429));
    // One call at a time, so every call after the 429 is one not yet started.
    const r = await readOk(g, createLimiter(1));
    expect(g.request).toHaveBeenCalledTimes(1);
    expect(
      r.calls.slice(1).every((c) => c.call.status === 'error' && c.call.cause === 'skipped'),
    ).toBe(true);
  });

  it('never throws when the gateway throws', async () => {
    const g: TeamworkGraphGateway = { request: () => Promise.reject(new Error('boom')) };
    const r = await readOk(g);
    expect(r.calls.every((c) => c.call.status === 'error')).toBe(true);
  });

  it('dedupes, drops unsafe urls, drops wrong-type and person ARIs, invents nothing', async () => {
    const g = twg((_q, field) =>
      field.includes('Design')
        ? conn(field, [{ id: DESIGN }, { id: USER }, { id: PR }])
        : happy(_q, field),
    );
    const r = await readOk(g);
    expect(r.nodes.map((n) => n.id).sort()).toEqual(
      [`deployment:${DEP}`, `design:${DESIGN}`, `pull-request:${PR}`].sort(),
    );
    expect(r.edges).toHaveLength(3);
    for (const e of r.edges) {
      expect(e.from).toBe('change:MC-62');
      expect(e.source).toBe('teamwork-graph');
      expect(e.evidence).toHaveLength(1);
      expect(e.basis).not.toMatch(/\brisk(y)?\b(?! or)/i);
    }
    const dep = r.edges.find((e) => e.kind === 'change-links-deployment')!;
    expect(dep.evidence[0]!.url).toBeUndefined();
    const pr = r.edges.find((e) => e.kind === 'change-links-pull-request')!;
    expect(pr.evidence[0]!.url).toBe('https://example.test/pr/1');
    expect(JSON.stringify(r)).not.toContain('identity::user');
    expect(JSON.stringify(r)).not.toContain('712020');
  });

  it('labels a demo gateway synthetic', async () => {
    const g = Object.assign(twg(happy), { origin: 'demo' as const });
    const r = await readOk(g);
    expect(r.origin).toBe('demo');
    expect(r.nodes.every((n) => n.origin === 'demo')).toBe(true);
  });
});

describe('engineeringFindings', () => {
  it('cites the queries and is observed only for returned rows', async () => {
    const r = await readOk(twg(happy));
    const f = engineeringFindings(r);
    expect(f).toEqual([
      expect.objectContaining({
        kind: 'engineering-work',
        observed: true,
        basedOn: ['jiraWorkItemLinkedExternalPullRequests', 'jiraWorkItemLinkedExternalDesigns'],
      }),
      expect.objectContaining({
        kind: 'linked-deployment',
        observed: true,
        basedOn: ['jiraWorkItemLinkedExternalDeployments'],
      }),
    ]);
    expect(f[0]!.text).toContain('1 pull request and 1 design');
    for (const x of f) expect(x.text).not.toMatch(/\brisk/i);
  });

  it('graph ignores non-ok calls and unknown queries', () => {
    const g = engineeringGraph('MC-1', {
      origin: 'live',
      calls: [
        {
          spec: 'x',
          input: 'issue',
          call: {
            query: 'other',
            retrievedAt: '',
            status: 'ok',
            rows: [{ ari: PR }],
            truncated: false,
          },
        },
        {
          spec: 'x',
          input: 'issue',
          call: {
            query: 'jiraWorkItemLinkedExternalDesigns',
            retrievedAt: '',
            status: 'ok',
            rows: [{ ari: PR }],
            truncated: false,
          },
        },
      ],
    });
    expect(g).toEqual({ nodes: [], edges: [] });
  });
});
