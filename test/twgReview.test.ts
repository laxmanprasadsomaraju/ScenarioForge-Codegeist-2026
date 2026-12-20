import { describe, expect, it, vi } from 'vitest';
import type { ChangeAnalysis } from '../shared/analysis/types';
import { twgGraphExtras } from '../shared/graph/twg';
import type { JiraIssueGateway, JiraResponse } from '../src/jira/client';
import type { TeamworkGraphGateway, TwgConfig, TwgResponse } from '../src/twg/gateway';
import {
  COMPONENT_ARI,
  TEAM_ARI,
  resolveTwgEnrichment,
  runPersistedQuery,
} from '../src/twg/gateway';

/**
 * Independent review of the Teamwork Graph gateway (docs/lanes/TWG_READY.md).
 * Each test pins a defect found in review. All fakes; no network.
 */

const NOW = () => new Date('2026-11-16T12:00:00.000Z');
const QK_IMPACTS = '11111111-1111-1111-1111-111111111111';
const QK_OWNERS = '22222222-2222-2222-2222-222222222222';
const CLOUD = 'cloud-123';
const CONFIG: TwgConfig = {
  flag: 'enabled',
  impactsKey: QK_IMPACTS,
  ownersKey: QK_OWNERS,
  cloudId: CLOUD,
};
const comp = (n: number) =>
  `ari:cloud:compass:${CLOUD}:component/${CLOUD}/${String(n).padStart(4, '0')}`;
const team = (n: number) =>
  `ari:cloud:identity::team/00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;

function res(status: number, body: unknown = {}): TwgResponse & JiraResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    headers: { get: () => null },
  };
}

function page(column: string, aris: string[], hasNextPage = false, endCursor?: string) {
  return {
    data: {
      customQuery: {
        edges: aris.map((id) => ({
          node: { columns: [{ key: column, value: { __typename: 'CypherQueryResultNode', id } }] },
        })),
        pageInfo: { hasNextPage, ...(endCursor ? { endCursor } : {}) },
      },
    },
  };
}

function jiraOk(): JiraIssueGateway {
  return {
    getIssue: vi.fn(async () => res(200, { id: '10062', key: 'MC-62' })),
    getRemoteLinks: vi.fn(async () => res(200, [])),
  } as unknown as JiraIssueGateway;
}

function gatewayOf(handler: (vars: Record<string, unknown>) => Promise<TwgResponse> | TwgResponse) {
  const request = vi.fn(async (_q: string, vars: Record<string, unknown>) => handler(vars));
  return { request } satisfies TeamworkGraphGateway;
}

const runImpacts = (gw: TeamworkGraphGateway, options = {}) =>
  runPersistedQuery(gw, 'scenarioforge_changeImpacts', QK_IMPACTS, 'component', 'ari:x', NOW, {
    ariPattern: COMPONENT_ARI,
    ...options,
  });

describe('review: a rate limit on a LATER page also stops the request', () => {
  it('429 on page 2 of an owners query: rows kept, and no further owner lookup is made', async () => {
    const gw = gatewayOf(async (vars) => {
      if (vars.queryKey === QK_IMPACTS) {
        return res(200, page('component', [comp(1), comp(2), comp(3)]));
      }
      return vars.after === undefined ? res(200, page('team', [team(1)], true, 'c1')) : res(429);
    });
    const e = await resolveTwgEnrichment({ twg: gw, jira: jiraOk(), now: NOW }, CONFIG, 'MC-62');
    if (e.kind !== 'read') throw new Error('expected read');
    // impacts + owner 1 page 1 + owner 1 page 2 (429). Nothing after that.
    expect(gw.request).toHaveBeenCalledTimes(3);
    expect(e.owners[0]?.call.status).toBe('ok');
    expect(e.owners[1]?.call).toMatchObject({ status: 'error', cause: 'skipped' });
    expect(e.owners[2]?.call).toMatchObject({ status: 'error', cause: 'skipped' });
  });

  it('a 200 rate-limit error on a later page is recorded on the partial call', async () => {
    const gw = gatewayOf(async (vars) =>
      vars.after === undefined
        ? res(200, page('component', [comp(1)], true, 'c1'))
        : res(200, { errors: [{ extensions: { code: 'RATE_LIMIT_EXCEEDED' } }] }),
    );
    const call = await runImpacts(gw);
    expect(call).toMatchObject({
      status: 'ok',
      truncated: true,
      partial: { cause: 'rate-limited' },
    });
  });
});

describe('review: rate-limit codes written with underscores or camel case', () => {
  it.each(['TOO_MANY_REQUESTS', 'TooManyRequests', 'THROTTLED'])(
    '%s is a rate limit',
    async (code) => {
      const gw = gatewayOf(async () => res(200, { errors: [{ extensions: { code } }] }));
      expect(await runImpacts(gw)).toMatchObject({ status: 'error', cause: 'rate-limited' });
    },
  );
});

describe('review: the time budget bounds pagination, not only the owner loop', () => {
  it('stops following pages once the deadline has passed (injected clock)', async () => {
    let t = 0;
    const gw = gatewayOf(async () => {
      t += 10_000;
      return res(200, page('component', [comp(t / 10_000)], true, `c${t}`));
    });
    const call = await runImpacts(gw, { clock: () => t, deadlineAt: 15_000 });
    expect(gw.request).toHaveBeenCalledTimes(2);
    expect(call).toMatchObject({ status: 'ok', truncated: true });
  });

  it('a call cannot outlive the remaining budget even when its own timeout is longer', async () => {
    const gw = gatewayOf(() => new Promise<TwgResponse>(() => undefined));
    const started = Date.now();
    const call = await runImpacts(gw, {
      timeoutMs: 8_000,
      clock: Date.now,
      deadlineAt: Date.now() + 60,
    });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(call).toMatchObject({ status: 'error', cause: 'timeout' });
  });

  it('the whole enrichment finishes near totalBudgetMs when every call hangs', async () => {
    const gw = gatewayOf(() => new Promise<TwgResponse>(() => undefined));
    const started = Date.now();
    const e = await resolveTwgEnrichment(
      { twg: gw, jira: jiraOk(), now: NOW, callTimeoutMs: 8_000, totalBudgetMs: 80 },
      CONFIG,
      'MC-62',
    );
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(e.kind).toBe('read');
  });
});

describe('review: incomplete owner lists are never presented as complete', () => {
  const analysis = { change: { key: 'MC-62' } } as ChangeAnalysis;

  it('a partial owners call is named in the source detail', async () => {
    const gw = gatewayOf(async (vars) => {
      if (vars.queryKey === QK_IMPACTS) return res(200, page('component', [comp(1)]));
      return vars.after === undefined ? res(200, page('team', [team(1)], true, 'c1')) : res(500);
    });
    const e = await resolveTwgEnrichment({ twg: gw, jira: jiraOk(), now: NOW }, CONFIG, 'MC-62');
    const x = twgGraphExtras(analysis, e);
    expect(x.edges?.some((edge) => edge.kind === 'team-owns-service')).toBe(true);
    expect(x.sources?.[0]?.detail).toMatch(/owning.team list may be incomplete/i);
  });

  it('a truncated impacts call whose later page failed says why', async () => {
    const gw = gatewayOf(async (vars) =>
      vars.queryKey === QK_IMPACTS
        ? vars.after === undefined
          ? res(200, page('component', [comp(1)], true, 'c1'))
          : res(500)
        : res(200, page('team', [])),
    );
    const e = await resolveTwgEnrichment({ twg: gw, jira: jiraOk(), now: NOW }, CONFIG, 'MC-62');
    const x = twgGraphExtras(analysis, e);
    expect(x.sources?.[0]?.detail).toMatch(/HTTP 500/);
  });
});

describe('review: page-count wording', () => {
  it('reports the pages actually read when the page cap is hit', async () => {
    const gw = gatewayOf(async () => res(200, page('component', [], true, 'same')));
    const call = await runImpacts(gw);
    expect(call.status === 'error' && call.reason).toContain('first 3 page(s)');
  });
});

describe('review: the team cap neither drops known teams nor hides what it dropped', () => {
  const analysis = { change: { key: 'MC-62' } } as ChangeAnalysis;
  const many = Array.from({ length: 20 }, (_, i) => team(i + 1));

  it('a team already drawn keeps its edge to a later service; extra new teams are Not assessed', async () => {
    const gw = gatewayOf(async (vars) => {
      if (vars.queryKey === QK_IMPACTS) {
        return res(200, page('component', [comp(1), comp(2), comp(3)]));
      }
      const id = (vars.queryParams as { id: string }).id;
      if (id === comp(1)) return res(200, page('team', many));
      if (id === comp(2)) return res(200, page('team', [team(1)]));
      return res(200, page('team', [team(99)]));
    });
    const e = await resolveTwgEnrichment({ twg: gw, jira: jiraOk(), now: NOW }, CONFIG, 'MC-62');
    const x = twgGraphExtras(analysis, e);
    const owns = (x.edges ?? []).filter((edge) => edge.kind === 'team-owns-service');
    expect(owns.some((edge) => edge.to.endsWith(comp(2)) && edge.from.endsWith(team(1)))).toBe(
      true,
    );
    expect((x.nodes ?? []).filter((n) => n.kind === 'team')).toHaveLength(20);
    const note = (x.unassessed ?? []).find((u) => u.from.endsWith(comp(3)));
    expect(note?.reason).toMatch(/not shown/);
    expect(x.sources?.[0]?.detail).toMatch(/owning team\(s\) were not shown/);
  });
});

describe('review: ARI patterns (official shapes accepted, hostile rejected)', () => {
  it('accepts real shapes and rejects hostile ones', () => {
    const site = 'a436116f-02ce-4520-8fbb-7301462a1674';
    const id = '19441f6d-f53e-4e35-a89f-265a30db4e68';
    expect(COMPONENT_ARI.test(`ari:cloud:compass:${site}:component/${site}/${id}`)).toBe(true);
    expect(TEAM_ARI.test(`ari:cloud:identity::team/${id}`)).toBe(true);
    expect(TEAM_ARI.test(`ari:cloud:teams::team/${id}`)).toBe(true);
    for (const bad of [
      'ari:cloud:identity::user/abc',
      'ari:cloud:identity::team/abc\n',
      'ari:cloud:identity::team/abc def',
      'ari:cloud:identity::team/<b>',
      'ari:cloud:compass:x:component/a\nb',
      'ari:cloud:jira:x:issue/1',
    ]) {
      expect(TEAM_ARI.test(bad) || COMPONENT_ARI.test(bad)).toBe(false);
    }
  });
});
