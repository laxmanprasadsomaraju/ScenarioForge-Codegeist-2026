import { createLimiter, type Limiter } from '../src/twg/limit';
import { describe, expect, it } from 'vitest';
import type { IntelSectionResult } from '../shared/graph/twgIntel';
import {
  MAX_PEOPLE,
  PEOPLE_SPECS,
  peopleFindings,
  peopleQueryText,
} from '../shared/graph/twgPeople';
import type { TeamworkGraphGateway, TwgResponse } from '../src/twg/gateway';
import { resolvePeople } from '../src/twg/people';

/** Fake gateways only; nothing here is a live Teamwork Graph read. */
const NOW = () => new Date('2026-11-18T12:00:00.000Z');
const CONFIG = { flag: 'enabled', cloudId: 'cloud-1' };
const user = (n: number) => `ari:cloud:identity::user/712020:u${n}`;
const TEAM = 'ari:cloud:identity::team/t-1';
const WORK = 'ari:cloud:jira:cloud-1:issue/1001';

type Node = Record<string, unknown>;
type Handler = (op: string, vars: Record<string, unknown>, query: string) => TwgResponse;

function ok(field: string, nodes: Node[]): TwgResponse {
  return {
    ok: true,
    status: 200,
    json: async () => ({
      data: {
        [field]: { edges: nodes.map((node) => ({ node })), pageInfo: { hasNextPage: false } },
      },
    }),
  };
}
const status = (s: number): TwgResponse => ({ ok: false, status: s, json: async () => ({}) });

function gateway(handler: Handler, log: string[] = []): TeamworkGraphGateway {
  return {
    origin: 'demo',
    request: async (query, vars, op) => {
      log.push(op);
      return handler(op.replace('scenarioforge_', ''), vars, query);
    },
  };
}

const standard: Handler = (op, vars) => {
  switch (op) {
    case 'confluencePageCreator':
      return ok(op, [{ __typename: 'AtlassianUser', id: user(1), name: 'Ana' }]);
    case 'confluencePageOwners':
      return ok(op, [{ __typename: 'AtlassianUser', id: user(2), name: 'Bo' }]);
    case 'confluencePageContributors':
      return ok(op, [
        { __typename: 'AtlassianUser', id: user(1), name: 'Ana' },
        { __typename: 'AtlassianUser', id: user(3) },
      ]);
    case 'atlassianUserInTeams':
      return vars.userId === user(1)
        ? ok(op, [{ __typename: 'AtlassianTeam', id: TEAM, displayName: 'Payments SRE' }])
        : ok(op, []);
    case 'atlassianUserAssignedJiraWorkItems':
      return ok(op, [
        { __typename: 'JiraWorkItem', id: WORK, key: 'MC-9', summary: 'Rotate keys' },
      ]);
    default:
      return status(500);
  }
};

async function section(
  handler: Handler,
  pageIds = ['98305'],
  extra = {},
  log: string[] = [],
  limiter?: Limiter,
) {
  const out = await resolvePeople({ twg: gateway(handler, log), now: NOW, limiter }, CONFIG, {
    pageIds,
    ...extra,
  });
  if ('kind' in out) throw new Error(out.detail);
  return out as IntelSectionResult;
}

describe('people query specs', () => {
  it('uses one inline fragment, on the one returned type, and the documented argument', () => {
    for (const spec of Object.values(PEOPLE_SPECS)) {
      const text = peopleQueryText(spec, 5);
      expect(text.match(/\.\.\. on /g)).toHaveLength(1);
      expect(text).toContain(`${spec.field}(${spec.arg}: $${spec.arg}, first: 5)`);
    }
    expect(PEOPLE_SPECS.teams.arg).toBe('userId');
    expect(PEOPLE_SPECS.creator.arg).toBe('id');
    expect(PEOPLE_SPECS.teams.scopes).toContain('read:graph:team:atlassian');
  });
});

describe('resolvePeople', () => {
  it('keeps roles distinct per edge kind and never claims a recovery owner', async () => {
    const r = await section(standard);
    const kinds = r.edges.map((e) => e.kind).sort();
    expect(kinds).toEqual([
      'page-has-contributor',
      'page-has-contributor',
      'page-has-creator',
      'page-has-owner',
      'person-in-team',
    ]);
    for (const e of r.edges) expect(e.basis).toMatch(/not|Membership is not ownership/);
    const team = r.edges.find((e) => e.kind === 'person-in-team')!;
    expect(team.basis).toContain('Membership is not ownership');
    for (const e of r.edges) {
      if (/recovery owner/i.test(e.basis)) expect(e.basis).toMatch(/not a verified recovery owner/);
    }
  });

  it('maps people to opaque ids; no person ARI anywhere in the output', async () => {
    const r = await section(standard, ['98305'], { includeAssignedWork: true });
    const json = JSON.stringify(r);
    expect(json).not.toContain('identity::user');
    expect(r.nodes.filter((n) => n.kind === 'person').map((n) => n.id)).toEqual([
      'person:1',
      'person:2',
      'person:3',
    ]);
    expect(r.nodes.find((n) => n.id === 'person:3')!.label).toBe('Person (name not returned)');
    expect(r.nodes.find((n) => n.id === `team:${TEAM}`)!.label).toBe('Payments SRE');
  });

  it('dedupes people across pages and queries each person once', async () => {
    const log: string[] = [];
    const r = await section(standard, ['1', '2'], {}, log);
    expect(r.nodes.filter((n) => n.kind === 'person')).toHaveLength(3);
    expect(log.filter((op) => op.endsWith('atlassianUserInTeams'))).toHaveLength(3);
  });

  it('caps people followed at MAX_PEOPLE', async () => {
    const log: string[] = [];
    const many: Handler = (op, vars, q) =>
      op === 'confluencePageContributors'
        ? ok(
            op,
            Array.from({ length: 8 }, (_, i) => ({ id: user(i + 10) })),
          )
        : standard(op, vars, q);
    await section(many, ['1'], {}, log);
    expect(log.filter((op) => op.endsWith('atlassianUserInTeams'))).toHaveLength(MAX_PEOPLE);
  });

  it('assigned work is off by default and capped to 5 rows when on', async () => {
    const log: string[] = [];
    await section(standard, ['1'], {}, log);
    expect(log.some((op) => op.includes('Assigned'))).toBe(false);
    const lots: Handler = (op, vars, q) =>
      op === 'atlassianUserAssignedJiraWorkItems'
        ? ok(
            op,
            Array.from({ length: 9 }, (_, i) => ({ id: `ari:cloud:jira:cloud-1:issue/${i + 1}` })),
          )
        : standard(op, vars, q);
    const r = await section(lots, ['1'], { includeAssignedWork: true });
    const work = r.edges.filter((e) => e.kind === 'person-assigned-work');
    expect(work.length).toBeLessThanOrEqual(5 * 3);
    const perPerson = work.filter((e) => e.from === 'person:1');
    expect(perPerson).toHaveLength(5);
    expect(perPerson[0]!.basis).toContain('Context only');
  });

  it('separates empty from not-permitted', async () => {
    const h: Handler = (op, vars, q) =>
      op === 'confluencePageOwners'
        ? status(403)
        : op === 'confluencePageCreator'
          ? ok(op, [])
          : standard(op, vars, q);
    const r = await section(h);
    const reasons = r.unassessed.map((u) => u.reason);
    expect(reasons.some((x) => /returned no page creator.*disabled scope/.test(x))).toBe(true);
    expect(reasons.some((x) => x.includes('HTTP 403'))).toBe(true);
    const f = peopleFindings(r);
    expect(f.map((x) => x.kind)).toEqual([
      'contributors-available',
      'ownership-not-established',
      'not-assessed',
    ]);
  });

  it('stops every later call after a rate limit', async () => {
    const log: string[] = [];
    const h: Handler = (op, vars, q) =>
      op === 'confluencePageOwners' ? status(429) : standard(op, vars, q);
    // One call at a time, so every call after the 429 is one not yet started.
    const r = await section(h, ['1', '2'], {}, log, createLimiter(1));
    expect(log).toHaveLength(2);
    const skipped = r.calls.filter((c) => c.call.status === 'error' && c.call.cause === 'skipped');
    expect(skipped.length).toBeGreaterThan(0);
    expect(JSON.stringify(r)).not.toContain('identity::user');
  });

  it('always reports ownership not established, and never throws', async () => {
    const throwing: TeamworkGraphGateway = {
      request: async () => {
        throw new Error('boom');
      },
    };
    const out = await resolvePeople({ twg: throwing, now: NOW }, CONFIG, { pageIds: ['1'] });
    expect('kind' in out).toBe(false);
    const f = peopleFindings(out as IntelSectionResult);
    expect(f.map((x) => x.kind)).toEqual(['ownership-not-established', 'not-assessed']);
    expect(
      await resolvePeople({ twg: throwing }, { flag: undefined, cloudId: 'c' }, { pageIds: [] }),
    ).toMatchObject({ kind: 'not-connected' });
    expect(await resolvePeople({ twg: throwing }, CONFIG, { pageIds: ['x/1'] })).toMatchObject({
      kind: 'error',
    });
  });
});
