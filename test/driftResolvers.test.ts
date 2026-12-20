import { describe, expect, it, vi } from 'vitest';
import type { ApiResult, RehearsalSourceRef } from '../shared/api';
import { HISTORY_NOT_ENABLED, rehearsalContentFingerprint } from '../shared/api';
import { InMemoryStorage } from '../shared/agents/storage';
import type { StorageAdapter } from '../shared/agents/storage';
import type { SimulationScenario } from '../shared/domain/types';
import type { CheckRehearsalDriftResponse, DriftReport } from '../shared/drift';
import { generateRehearsal } from '../shared/rehearsal/generate';
import { applyDecision, evaluateSession, startSession } from '../shared/simulation/engine';
import { authBackupRetiredScenario } from '../shared/simulation/scenarios/authBackupRetired';
import { analyzeChange } from '../src/analysis/analyzeChange';
import { ruleEngine } from '../src/analysis/ruleEngine';
import type { ConfluenceGateway, ConfluenceResponse } from '../src/confluence/client';
import { MAX_BODY_CHARS } from '../src/confluence/mapping';
import { createDriftResolvers } from '../src/drift/resolvers';
import { createHistoryResolvers, HISTORY_MESSAGES } from '../src/history/resolvers';
import type { JiraIssueGateway, JiraResponse } from '../src/jira/client';

/** Synthetic fixtures only (the [DEMO] MC-62 / RB-AUTH-01 shapes); no live reads. */
const SITE = 'ari:cloud:jira::site/0b6f3f3c-1111-2222-3333-444455556666';
const ALICE = '5b10ac8d82e05b22cc7d4ef5';
const BOB = '712020:0d1e2f3a-4b5c-6d7e-8f90-a1b2c3d4e5f6';
const ctx = (accountId = ALICE) => ({ accountId, installContext: SITE });
const START = '2026-11-10T10:00:00.000Z';
const RUN_ID = 'session-run00001';
const DESCRIPTION =
  'We will decommission the LegacyAuth tenant on 30 November. NimbusID replaces LegacyAuth as the secondary identity provider.';
const STEP3 =
  'If the primary IdP is unavailable for more than 5 minutes, run authctl failover --target legacyauth.';

function response(status: number, body: unknown = {}): JiraResponse & ConfluenceResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

interface World {
  issueStatus: number;
  description: string;
  updated: string;
  pageStatus: number;
  step3: string;
  padding: number;
}

function gateways(world: World) {
  const jira = {
    getIssue: vi.fn(async () =>
      response(world.issueStatus, {
        key: 'MC-62',
        fields: {
          summary: '[DEMO] Retire LegacyAuth backup SSO tenant',
          description: {
            type: 'doc',
            version: 1,
            content: [{ type: 'paragraph', content: [{ type: 'text', text: world.description }] }],
          },
          status: { name: 'To Do' },
          issuetype: { name: 'Change' },
          updated: world.updated,
        },
      }),
    ),
    getRemoteLinks: vi.fn(async () => response(200, [])),
  } satisfies JiraIssueGateway;
  const confluence = {
    searchContent: vi.fn(async () =>
      response(200, {
        results: [{ content: { id: '98305', type: 'page', title: '[DEMO] RB-AUTH-01' } }],
        size: 1,
      }),
    ),
    getPage: vi.fn(async () =>
      response(world.pageStatus, {
        id: '98305',
        title: '[DEMO] RB-AUTH-01 Customer sign-in recovery',
        _links: { webui: '/spaces/SFDEMO/pages/98305/RB-AUTH-01' },
        version: { createdAt: '2026-11-01T00:00:00.000Z' },
        body: {
          storage: {
            value: `<ol><li>Confirm elevated sign-in failures.</li><li>Check the primary IdP status page.</li><li>${world.step3}</li></ol>${' '.repeat(world.padding)}`,
          },
        },
      }),
    ),
  } satisfies ConfluenceGateway;
  return { jira, confluence };
}

function play(scenario: SimulationScenario, sessionId: string) {
  let session = startSession(scenario, sessionId, START);
  while (session.status !== 'completed') {
    const step = scenario.steps[session.currentStepId!]!;
    session = applyDecision(scenario, session, step.decisions[0]!.id);
  }
  return {
    sessionId,
    startedAt: START,
    decisionIds: session.decisions.map((d) => d.decisionId),
    contentFingerprint: rehearsalContentFingerprint(scenario),
    evaluation: evaluateSession(scenario, session),
    flags: session.flags,
  };
}

/** Saves one generated run for ALICE through the real History resolvers, then returns a drift checker over the same storage. */
async function setup(options: { storage?: StorageAdapter | null } = {}) {
  const storage = options.storage === undefined ? new InMemoryStorage() : options.storage;
  const world: World = {
    issueStatus: 200,
    description: DESCRIPTION,
    updated: '2026-11-10T09:00:00.000+0000',
    pageStatus: 200,
    step3: STEP3,
    padding: 0,
  };
  const g = gateways(world);
  const now = () => new Date('2026-11-10T12:00:00.000Z');
  const history = createHistoryResolvers({
    historyStorage: () => storage,
    ...g,
    engine: ruleEngine,
    now,
  });
  if (storage) {
    const analysis = await analyzeChange({ ...g, engine: ruleEngine, now }, { issueKey: 'MC-62' });
    if (!analysis.ok) throw new Error(analysis.error.message);
    const generated = generateRehearsal({
      analysis: analysis.data,
      findingId: analysis.data.findings[0]!.id,
      restoreTargetMinutes: 30,
    });
    if (!generated.ok) throw new Error(generated.message);
    const source: RehearsalSourceRef = {
      kind: 'generated',
      changeKey: 'MC-62',
      findingId: generated.rehearsal.provenance.findingId,
      restoreTargetMinutes: 30,
      notifyTargetMinutes: 15,
    };
    const saved = await history.saveRehearsalRun({
      context: ctx(),
      payload: { source, submission: play(generated.rehearsal.scenario, RUN_ID) },
    });
    expect(saved).toMatchObject({ ok: true, data: { status: 'SAVED' } });
  }
  const historyStorage = vi.fn(() => storage);
  const drift = createDriftResolvers({
    historyStorage,
    ...g,
    now: () => new Date('2026-11-17T09:00:00.000Z'),
  });
  return { drift, world, g, history, historyStorage, storage };
}

function okData<T>(result: ApiResult<T>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
}

function report(result: ApiResult<CheckRehearsalDriftResponse>): DriftReport {
  const value = okData(result);
  if (value.status !== 'OK') throw new Error(value.status);
  return value.report;
}

describe('drift resolver: identity, storage and ownership', () => {
  it('rejects an invalid run id before anything else', async () => {
    const { drift, historyStorage } = await setup();
    const result = await drift.checkRehearsalDrift({ context: ctx(), payload: { runId: 'x' } });
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } });
    expect(historyStorage).not.toHaveBeenCalled();
  });

  it('answers IDENTITY_UNAVAILABLE without a user and ignores ids in the payload', async () => {
    const { drift, g } = await setup();
    g.jira.getIssue.mockClear();
    const result = await drift.checkRehearsalDrift({
      context: {},
      payload: { runId: RUN_ID, accountId: ALICE, installContext: SITE },
    });
    expect(okData(result)).toEqual({
      status: 'IDENTITY_UNAVAILABLE',
      detail: HISTORY_MESSAGES.noIdentity,
    });
    expect(g.jira.getIssue).not.toHaveBeenCalled();
  });

  it('answers UNAVAILABLE when history storage is not enabled', async () => {
    const { drift } = await setup({ storage: null });
    const result = await drift.checkRehearsalDrift({ context: ctx(), payload: { runId: RUN_ID } });
    expect(okData(result)).toEqual({ status: 'UNAVAILABLE', detail: HISTORY_NOT_ENABLED });
  });

  it("another user cannot check someone else's run, and no source is read", async () => {
    const { drift, g } = await setup();
    g.jira.getIssue.mockClear();
    g.confluence.getPage.mockClear();
    const result = await drift.checkRehearsalDrift({
      context: ctx(BOB),
      payload: { runId: RUN_ID },
    });
    expect(okData(result)).toEqual({ status: 'NOT_FOUND' });
    expect(g.jira.getIssue).not.toHaveBeenCalled();
    expect(g.confluence.getPage).not.toHaveBeenCalled();
  });

  it('a tampered record is reported by status only', async () => {
    const { drift, storage } = await setup();
    const memory = storage as InMemoryStorage;
    const key = memory.keys().find((k) => k.includes(':run:'))!;
    const stored = (await memory.get<{ completedAt: string }>(key))!;
    const write = await memory.set(
      key,
      { ...stored.value, completedAt: '2020-01-01T00:00:00.000Z' },
      stored.version,
    );
    expect(write.ok).toBe(true);
    const result = await drift.checkRehearsalDrift({ context: ctx(), payload: { runId: RUN_ID } });
    expect(okData(result)).toEqual({ status: 'TAMPERED' });
  });

  it('a synthetic demo run is NOT_APPLICABLE (no live source to compare)', async () => {
    const { drift, history } = await setup();
    const demoId = 'session-demo0001';
    const saved = await history.saveRehearsalRun({
      context: ctx(),
      payload: {
        source: { kind: 'demo', scenarioId: authBackupRetiredScenario.id },
        submission: play(authBackupRetiredScenario, demoId),
      },
    });
    expect(saved).toMatchObject({ ok: true, data: { status: 'SAVED' } });
    const result = await drift.checkRehearsalDrift({ context: ctx(), payload: { runId: demoId } });
    expect(okData(result)).toEqual({ status: 'NOT_APPLICABLE' });
  });
});

describe('drift resolver: visibility and reads as the caller', () => {
  it.each([403, 404])('hides the record as NOT_FOUND when Jira answers %i', async (status) => {
    const { drift, world } = await setup();
    world.issueStatus = status;
    const result = await drift.checkRehearsalDrift({ context: ctx(), payload: { runId: RUN_ID } });
    expect(okData(result)).toEqual({ status: 'NOT_FOUND' });
  });

  it('returns an error, with nothing quoted, when Jira fails otherwise', async () => {
    const { drift, world } = await setup();
    world.issueStatus = 503;
    const result = await drift.checkRehearsalDrift({ context: ctx(), payload: { runId: RUN_ID } });
    expect(result).toMatchObject({ ok: false, error: { code: 'UPSTREAM_ERROR' } });
  });

  it('reports NO DRIFT when nothing changed', async () => {
    const { drift } = await setup();
    const r = report(
      await drift.checkRehearsalDrift({ context: ctx(), payload: { runId: RUN_ID } }),
    );
    expect(r.overall).toBe('no-drift');
    expect(r.items).toHaveLength(6);
  });

  it('reports VERIFIED DRIFT when the runbook step was fixed, and offers a retest', async () => {
    const { drift, world } = await setup();
    world.step3 = STEP3.replace('legacyauth', 'nimbusid');
    const r = report(
      await drift.checkRehearsalDrift({ context: ctx(), payload: { runId: RUN_ID } }),
    );
    expect(r.overall).toBe('verified-drift');
    expect(r.items.find((i) => i.id === 'runbook-step')?.after?.text).toContain('nimbusid');
    expect(r.actions).toContainEqual({ kind: 'prepare-retest', runId: RUN_ID });
  });

  it('a forbidden runbook page leaves page items UNKNOWN, never drift', async () => {
    const { drift, world } = await setup();
    world.pageStatus = 403;
    const r = report(
      await drift.checkRehearsalDrift({ context: ctx(), payload: { runId: RUN_ID } }),
    );
    expect(r.overall).toBe('unknown');
    expect(r.items.find((i) => i.id === 'runbook-step')?.classification).toBe('unknown');
  });

  it('a page body over the size limit is treated as truncated', async () => {
    const { drift, world } = await setup();
    world.step3 = 'Call the duty manager.';
    world.padding = MAX_BODY_CHARS;
    const r = report(
      await drift.checkRehearsalDrift({ context: ctx(), payload: { runId: RUN_ID } }),
    );
    expect(r.items.find((i) => i.id === 'runbook-step')?.classification).toBe('unknown');
    expect(r.items.some((i) => i.classification === 'verified-drift')).toBe(false);
  });

  it('a description cut short by the ADF node limit is UNKNOWN, never verified drift', async () => {
    const { drift, g } = await setup();
    const many = Array.from({ length: 10_001 }, () => ({ type: 'paragraph', content: [] }));
    g.jira.getIssue.mockImplementation(async () =>
      response(200, {
        key: 'MC-62',
        fields: {
          summary: 'Tidy SSO docs',
          description: {
            type: 'doc',
            version: 1,
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'Update diagrams.' }] },
              ...many,
            ],
          },
          status: { name: 'To Do' },
          issuetype: { name: 'Change' },
          updated: '2026-11-10T09:00:00.000+0000',
        },
      }),
    );
    const r = report(
      await drift.checkRehearsalDrift({ context: ctx(), payload: { runId: RUN_ID } }),
    );
    expect(r.items.find((i) => i.id === 'change-statement')?.classification).toBe('unknown');
    expect(r.items.some((i) => i.classification === 'verified-drift')).toBe(false);
  });

  it('an unreadable issue body (HTTP 200) still returns a report with change items UNKNOWN', async () => {
    const { drift, g } = await setup();
    g.jira.getIssue.mockImplementation(async () => response(200, { nonsense: true }));
    const r = report(
      await drift.checkRehearsalDrift({ context: ctx(), payload: { runId: RUN_ID } }),
    );
    expect(r.items.find((i) => i.id === 'change-statement')?.classification).toBe('unknown');
    expect(r.items.find((i) => i.id === 'runbook-step')?.classification).toBe('no-drift');
  });

  it('never writes: storage holds the same keys after a check', async () => {
    const { drift, storage } = await setup();
    const before = (storage as InMemoryStorage).keys();
    await drift.checkRehearsalDrift({ context: ctx(), payload: { runId: RUN_ID } });
    expect((storage as InMemoryStorage).keys()).toEqual(before);
  });
});
