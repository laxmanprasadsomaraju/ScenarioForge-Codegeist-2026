// Lane 2 (Rovo quality): handler-level checks for the explain-outcome path that the
// Exercise Facilitator must reach for a saved rehearsal (M6 Test 12). This runs the
// Forge adapter (src/agents/forge.ts) over a real HistoryStore on in-memory storage.
// What cannot be proven here: that Rovo's model picks this action (docs/lanes/ROVO_QUALITY.md).
import { describe, expect, it, vi } from 'vitest';
import { UsageGovernor } from '../shared/agents/budget';
import type { StorageAdapter } from '../shared/agents/storage';
import { InMemoryStorage } from '../shared/agents/storage';
import { analyzeChange } from '../shared/analysis';
import type { ChangeAnalysis, RunbookEvidence } from '../shared/analysis/types';
import type { SimulationScenario } from '../shared/domain/types';
import { HistoryStore } from '../shared/history';
import type { HistoryUser, RunSubmission, TrustedScenario } from '../shared/history';
import { runKey } from '../shared/history/keys';
import { generateRehearsal } from '../shared/rehearsal/generate';
import { evaluateSession } from '../shared/simulation/engine';
import { replaySession, scenarioFingerprint } from '../shared/simulation/replay';
import { MESSAGES } from '../src/agents/actions';
import type { ActionCache } from '../src/agents/actions';
import type { ForgeActionDeps } from '../src/agents/forge';
import { MAX_TOOL_OUTPUT_BYTES, createForgeActionHandlers } from '../src/agents/forge';
import { ruleEngine } from '../src/analysis/ruleEngine';
import { change, RB_AUTH_STEPS, runbook } from './fixtures/analysis/cases';

vi.mock('@forge/api', () => ({
  default: {
    asUser: () => {
      throw new Error('asUser must not be reached on the explain-outcome path');
    },
  },
  route: () => '',
  getAppContext: () => {
    throw new Error('no runtime in tests');
  },
}));

const NOW = () => new Date('2026-11-12T12:00:00.000Z');
const START = '2026-11-12T10:00:00.000Z';
const INSTALL = 'ari:cloud:jira::site/4f7c1b2e-9d3a-4c61-8f00-1a2b3c4d5e6f';
const OTHER_INSTALL = 'ari:cloud:jira::site/aaaaaaaa-9d3a-4c61-8f00-1a2b3c4d5e6f';
const OWNER: HistoryUser = {
  installation: INSTALL,
  accountId: '557058:00000000-0000-4000-8000-000000000001',
};
const OTHER_ACCOUNT = '5b10ac8d82e05b22cc7d4ef5';
const SESSION = '1459b9cf-a8b0-464a-88c1-c2737e36098e';
const DECISIONS = [
  'follow-step',
  'retry-step',
  'notify-now',
  'investigate-step',
  'use-replacement',
];

function rehearsal(): TrustedScenario {
  const live: RunbookEvidence = {
    ...runbook('98305', '[DEMO] RB-AUTH-01 Customer sign-in recovery', RB_AUTH_STEPS),
    origin: 'live',
  };
  const analysis: ChangeAnalysis = analyzeChange(
    change(
      'MC-62',
      '[DEMO] Retire LegacyAuth backup SSO tenant',
      'We will decommission the LegacyAuth tenant on 30 November. NimbusID replaces LegacyAuth as the secondary identity provider.',
      { origin: 'live' },
    ),
    [live],
    '2026-11-12T09:30:00.000Z',
  );
  const result = generateRehearsal({
    analysis,
    findingId: analysis.findings[0]!.id,
    restoreTargetMinutes: 30,
  });
  if (!result.ok) throw new Error(result.message);
  return result.rehearsal;
}

function submit(scenario: SimulationScenario, sessionId: string): RunSubmission {
  const session = replaySession(scenario, DECISIONS, sessionId, START);
  return {
    sessionId,
    startedAt: START,
    decisionIds: DECISIONS,
    scenarioFingerprint: scenarioFingerprint(scenario),
    evaluation: evaluateSession(scenario, session),
    flags: session.flags,
  };
}

const cache = () =>
  ({
    get: vi.fn(async () => ({ hit: false as const, reason: 'MISS' as const })),
    put: vi.fn(async () => {}),
  }) as unknown as ActionCache;

interface Options {
  aiEnabled?: boolean;
  aiSetting?: boolean;
  storage?: InMemoryStorage;
  /** Replaces the store given to the handler (the seeded store is still returned). */
  historyStore?: ForgeActionDeps['historyStore'];
}

async function setup(options: Options = {}) {
  const storage = options.storage ?? new InMemoryStorage();
  await storage.set('ai-governance:settings', { aiEnabled: options.aiSetting ?? true }, null);
  const governor = new UsageGovernor({ storage, now: NOW });
  const reserve = vi.spyOn(governor, 'checkAndReserve');
  const store = new HistoryStore({ storage, now: NOW });
  const trusted = rehearsal();
  const saved = await store.saveRun(OWNER, trusted, submit(trusted.scenario, SESSION));
  expect(saved).toMatchObject({ status: 'SAVED', id: SESSION });
  const getRun = vi.spyOn(store, 'getRun');
  const userGateways = vi.fn(() => {
    throw new Error('no Jira or Confluence gateway may be built for explain-outcome');
  });
  const linkBase = vi.fn(async () => null);
  const handlers = createForgeActionHandlers({
    userGateways: userGateways as never,
    engine: ruleEngine,
    governor: () => governor,
    cache: () => cache(),
    historyStore: options.historyStore ?? (() => store),
    now: NOW,
    aiEnabled: () => options.aiEnabled ?? true,
    linkBase,
  });
  const explain = (input: unknown, context: Record<string, unknown> = {}) =>
    handlers['explain-outcome'](
      { sessionId: input },
      { accountId: OWNER.accountId, installContext: INSTALL, ...context },
    ) as Promise<Record<string, unknown>>;
  return { storage, store, getRun, reserve, userGateways, linkBase, explain, handlers };
}

describe('explain-outcome: session id inputs', () => {
  it('accepts a plain lowercase UUID and echoes it', async () => {
    const { explain } = await setup();
    expect(await explain(SESSION)).toMatchObject({ ok: true, sessionId: SESSION });
  });

  it.each([
    ['surrounding whitespace', `  ${SESSION}\n`],
    ['double quotes', `"${SESSION}"`],
    ['single quotes', `'${SESSION}'`],
    ['backticks', `\`${SESSION}\``],
    ['curly quotes', `“${SESSION}”`],
    ['braces', `{${SESSION}}`],
    ['angle brackets', `<${SESSION}>`],
    ['parentheses and a full stop', `(${SESSION}).`],
    ['uppercase', SESSION.toUpperCase()],
    ['mixed case with quotes', `"${SESSION.slice(0, 12).toUpperCase()}${SESSION.slice(12)}"`],
    ['a zero-width space inside quotes', `"\u200B${SESSION}\u200B"`],
    ['a non-breaking space', `\u00A0${SESSION}`],
    ['surrounding words', `rehearsal ${SESSION} please`],
    ['a Session ID label', `Session ID: ${SESSION}`],
    ['the same id twice', `${SESSION} ${SESSION.toUpperCase()}`],
  ])('finds the saved run despite %s', async (_label, input) => {
    const { explain, userGateways } = await setup();
    const out = await explain(input);
    expect(out).toMatchObject({ ok: true, sessionId: SESSION });
    expect(userGateways).not.toHaveBeenCalled();
  });

  it.each([
    ['a number', 12345678],
    ['null', null],
    ['undefined', undefined],
    ['an object', { id: SESSION }],
    ['an array', [SESSION]],
    ['a boolean', true],
    ['an empty string', ''],
    ['only spaces', '   '],
    ['only quotes', '""'],
    ['a too-short id', 'abc'],
    ['two different UUIDs', `${SESSION} 00000000-0000-4000-8000-000000000000`],
    ['the Starter placeholder', '<Session ID from ScenarioForge History>'],
    ['a very long string', 'a'.repeat(10_000)],
  ])('answers INVALID_INPUT for %s, without reading history', async (_label, input) => {
    const { explain, getRun, reserve } = await setup();
    const out = await explain(input);
    expect(out).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(out.message).toBe(MESSAGES.sessionId);
    expect(getRun).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
  });

  it('answers a missing sessionId key the same way', async () => {
    const { handlers, getRun } = await setup();
    const out = (await handlers['explain-outcome'](
      {},
      { accountId: OWNER.accountId, installContext: INSTALL },
    )) as Record<string, unknown>;
    expect(out).toMatchObject({ ok: false, code: 'INVALID_INPUT', message: MESSAGES.sessionId });
    expect(getRun).not.toHaveBeenCalled();
  });

  it.each(['MC-62', 'MC-12345678', 'Jira issue MC-62'])(
    'tells the agent that %s is a Jira key, not a Session ID, and does not look it up',
    async (input) => {
      const { explain, getRun } = await setup();
      const out = await explain(input);
      expect(out).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
      expect(out.message).toBe(MESSAGES.sessionIdIsIssueKey);
      expect(String(out.message)).toContain('Session ID');
      expect(String(out.message)).toContain('ScenarioForge History');
      expect(getRun).not.toHaveBeenCalled();
    },
  );

  it('ignores accountId and sessionId smuggled through the context-shaped input', async () => {
    const { handlers } = await setup();
    const out = (await handlers['explain-outcome'](
      { sessionId: SESSION, accountId: OTHER_ACCOUNT, context: { accountId: OTHER_ACCOUNT } },
      { accountId: OWNER.accountId, installContext: INSTALL },
    )) as Record<string, unknown>;
    // The trusted second argument wins; the input cannot switch the user.
    expect(out).toMatchObject({ ok: true, sessionId: SESSION });
  });
});

describe('explain-outcome: session ownership', () => {
  it('answers another account exactly like an unknown id', async () => {
    const { explain } = await setup();
    const other = await explain(SESSION, { accountId: OTHER_ACCOUNT });
    const unknown = await explain('00000000-0000-4000-8000-000000000000');
    expect(other).toMatchObject({
      ok: false,
      code: 'NOT_FOUND',
      message: MESSAGES.sessionNotFound,
    });
    expect(other).toEqual(unknown);
    expect(JSON.stringify(other)).not.toContain(OWNER.accountId);
    expect(other).not.toHaveProperty('objectives');
    expect(other).not.toHaveProperty('trail');
  });

  it('answers the same account in another installation with NOT_FOUND', async () => {
    const { explain } = await setup();
    const out = await explain(SESSION, { installContext: OTHER_INSTALL });
    expect(out).toMatchObject({ ok: false, code: 'NOT_FOUND', message: MESSAGES.sessionNotFound });
  });

  it('never returns the owner account id, even to the owner', async () => {
    const { explain } = await setup();
    expect(JSON.stringify(await explain(SESSION))).not.toContain(OWNER.accountId);
  });
});

describe('explain-outcome: history unavailable or unverifiable', () => {
  it('no history store: UPSTREAM_ERROR with the unavailable message, nothing spent', async () => {
    const { explain, reserve } = await setup({ historyStore: () => null });
    expect(await explain(SESSION)).toMatchObject({
      ok: false,
      code: 'UPSTREAM_ERROR',
      message: MESSAGES.historyUnreachable,
    });
    expect(reserve).not.toHaveBeenCalled();
  });

  it('history store factory throws: UPSTREAM_ERROR', async () => {
    const { explain, reserve } = await setup({
      historyStore: () => {
        throw new Error('boom');
      },
    });
    expect(await explain(SESSION)).toMatchObject({ ok: false, code: 'UPSTREAM_ERROR' });
    expect(reserve).not.toHaveBeenCalled();
  });

  it('getRun throws: UPSTREAM_ERROR, no stack or text leaks', async () => {
    const { explain } = await setup({
      historyStore: () => ({
        getRun: async () => {
          throw new Error('secret-internal-detail');
        },
      }),
    });
    const out = await explain(SESSION);
    expect(out).toMatchObject({ ok: false, code: 'UPSTREAM_ERROR' });
    expect(JSON.stringify(out)).not.toContain('secret-internal-detail');
  });

  it('missing installContext: NOT_ASSESSED (unscoped, not retryable), getRun is never called', async () => {
    const { handlers, getRun } = await setup();
    for (const installContext of [undefined, '', '   ', 42]) {
      const out = await handlers['explain-outcome'](
        { sessionId: SESSION },
        { accountId: OWNER.accountId, installContext },
      );
      expect(out).toMatchObject({
        ok: false,
        code: 'NOT_ASSESSED',
        message: MESSAGES.historyUnscoped,
      });
      expect(JSON.stringify(out)).not.toMatch(/try again shortly/i);
      expect(JSON.stringify(out)).not.toContain(OWNER.accountId);
    }
    expect(getRun).not.toHaveBeenCalled();
  });

  it('storage outage while reading: UPSTREAM_ERROR', async () => {
    const storage = new InMemoryStorage();
    const flaky = { down: false };
    const proxy: StorageAdapter = {
      get: async (key) => {
        if (flaky.down) throw new Error('kvs down');
        return storage.get(key);
      },
      set: (key, value, expected) => storage.set(key, value, expected),
      delete: (key) => storage.delete(key),
    };
    const { explain } = await setup({
      storage,
      historyStore: () => new HistoryStore({ storage: proxy, now: NOW }),
    });
    flaky.down = true;
    expect(await explain(SESSION)).toMatchObject({
      ok: false,
      code: 'UPSTREAM_ERROR',
      message: MESSAGES.historyUnreachable,
    });
  });

  it('TAMPERED record: NOT_ASSESSED, no objectives, no spend', async () => {
    const { explain, storage, reserve } = await setup();
    const key = runKey(OWNER, SESSION);
    const stored = (await storage.get<{ audit: { evaluation: { metCount: number } } }>(key))!;
    stored.value.audit.evaluation.metCount = 99;
    await storage.set(key, stored.value, stored.version);
    const out = await explain(SESSION);
    expect(out).toMatchObject({ ok: false, code: 'NOT_ASSESSED', message: MESSAGES.auditFailed });
    expect(out).not.toHaveProperty('objectives');
    expect(out).not.toHaveProperty('trail');
    expect(reserve).not.toHaveBeenCalled();
  });

  it('UNVERIFIABLE record (run row missing): NOT_ASSESSED, not a guess', async () => {
    const { explain, storage, reserve } = await setup();
    await storage.delete(runKey(OWNER, SESSION));
    const out = await explain(SESSION);
    expect(out).toMatchObject({ ok: false, code: 'NOT_ASSESSED', message: MESSAGES.auditFailed });
    expect(reserve).not.toHaveBeenCalled();
  });
});

describe('explain-outcome: nothing touches Jira or Confluence; AI off stays deterministic', () => {
  it('a successful explain builds no user gateway and resolves no site link', async () => {
    const { explain, userGateways, linkBase } = await setup();
    const out = await explain(SESSION);
    expect(out).toMatchObject({ ok: true });
    expect(out.appUrl).toBeUndefined();
    expect(userGateways).not.toHaveBeenCalled();
    expect(linkBase).not.toHaveBeenCalled();
  });

  it('every failure path also leaves Jira, Confluence and the site link alone', async () => {
    const { explain, userGateways, linkBase } = await setup();
    await explain('MC-62');
    await explain('');
    await explain('00000000-0000-4000-8000-000000000000');
    await explain(SESSION, { accountId: OTHER_ACCOUNT });
    expect(userGateways).not.toHaveBeenCalled();
    expect(linkBase).not.toHaveBeenCalled();
  });

  it('AI off (no SF_AI): returns the stored outcome with trusted identity, no governor, no Jira', async () => {
    const { explain, reserve, userGateways, linkBase } = await setup({ aiEnabled: false });
    expect(await explain(SESSION)).toMatchObject({ ok: true, sessionId: SESSION });
    expect(reserve).not.toHaveBeenCalled();
    expect(userGateways).not.toHaveBeenCalled();
    expect(linkBase).not.toHaveBeenCalled();
  });

  it('AI off: still refuses without a trusted identity, before history', async () => {
    const { handlers, getRun } = await setup({ aiEnabled: false });
    const out = await handlers['explain-outcome'](
      { sessionId: SESSION },
      { installContext: INSTALL },
    );
    expect(out).toMatchObject({ ok: false, code: 'IDENTITY_UNAVAILABLE' });
    expect(getRun).not.toHaveBeenCalled();
  });

  it('AI flag throws: treated as off (deterministic path, no governor)', async () => {
    const { handlers, store } = await setup();
    const governor = vi.fn(() => null);
    const throwing = createForgeActionHandlers({
      userGateways: vi.fn() as never,
      engine: ruleEngine,
      governor,
      cache: () => cache(),
      historyStore: () => store,
      now: NOW,
      aiEnabled: () => {
        throw new Error('flag read failed');
      },
      linkBase: async () => null,
    });
    const out = await throwing['explain-outcome'](
      { sessionId: SESSION },
      { accountId: OWNER.accountId, installContext: INSTALL },
    );
    expect(out).toMatchObject({ ok: true, sessionId: SESSION });
    expect(governor).not.toHaveBeenCalled();
    expect(Object.keys(handlers)).toHaveLength(4);
  });

  it('site setting off (admin kill switch): USAGE_LIMITED, spends nothing', async () => {
    const { explain, reserve, storage } = await setup({ aiSetting: false });
    const out = await explain(SESSION);
    expect(out).toMatchObject({ ok: false, code: 'USAGE_LIMITED' });
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(storage.keys().filter((k) => k.startsWith('ai-cache'))).toEqual([]);
  });
});

describe('a Session ID given to a Jira action is redirected, not answered', () => {
  it.each([
    ['find-recovery-risks', { changeKey: SESSION }],
    ['find-recovery-risks', { changeKey: `"${SESSION.toUpperCase()}"` }],
    ['get-service-readiness', { changeKey: SESSION }],
    [
      'prepare-rehearsal',
      { changeKey: SESSION, findingId: 'MC-62:98305:3:legacyauth', restoreTargetMinutes: 30 },
    ],
  ] as const)('%s with a UUID as changeKey says to use explain-outcome', async (key, input) => {
    const { handlers, userGateways, reserve } = await setup();
    const out = (await handlers[key](input, {
      accountId: OWNER.accountId,
      installContext: INSTALL,
      jira: { issueKey: 'MC-62' },
    })) as Record<string, unknown>;
    expect(out).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    expect(out.message).toBe(MESSAGES.changeKeyIsSessionId);
    expect(String(out.message)).toContain('explain-outcome');
    // Never falls back to the issue in context, never reads Jira, never spends.
    expect(userGateways).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
  });
});

describe('explain-outcome: result size against the tool output ceiling', () => {
  it('a real saved rehearsal is returned whole, well below MAX_TOOL_OUTPUT_BYTES', async () => {
    const { explain } = await setup();
    const out = await explain(SESSION);
    expect(out).toMatchObject({ ok: true, sessionId: SESSION });
    const bytes = Buffer.byteLength(JSON.stringify(out), 'utf8');
    // Not replaced by the NOT_ASSESSED fallback, with at least 4x headroom.
    expect(out.code).toBeUndefined();
    expect(bytes).toBeLessThan(MAX_TOOL_OUTPUT_BYTES / 4);
    expect(Array.isArray(out.trail) && out.trail.length).toBeGreaterThan(0);
    expect(Array.isArray(out.evidence) && out.evidence.length).toBeGreaterThan(0);
  });
});
