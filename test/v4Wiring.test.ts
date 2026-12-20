import { describe, expect, it, vi } from 'vitest';
import type { ChangeAnalysis } from '../shared/analysis/types';
import type { ApiResult } from '../shared/api';
import type { CompareRehearsalsResponse } from '../shared/comparison';
import { PASSPORT_NOT_ENABLED, type EvidencePassport } from '../shared/passport';
import type { GetReadinessGateResponse } from '../shared/readiness/types';
import type { RunbookDriftReport } from '../shared/runbookDrift';
import { createV4Actions } from '../src/agents/v4Actions';
import {
  createV4Readers,
  mapComparison,
  SIMULATED_NOTE,
  type V4ReaderDeps,
} from '../src/agents/v4Readers';

const NOW = new Date('2026-11-18T10:00:00.000Z');
const INSTALL = 'ari:cloud:jira::site/abc';
const CTX = { accountId: 'acc-123', installContext: INSTALL };
const RUN_A = '1459b9cf-a8b0-464a-88c1-c2737e36098e';
const RUN_B = '2459b9cf-a8b0-464a-88c1-c2737e36098f';
const PP = 'pp-0123456789abcdef01234567';

const ok = <T>(data: T): ApiResult<T> => ({ ok: true, data });
const err = (code: string): ApiResult<never> =>
  ({ ok: false, error: { code, message: 'x' } }) as ApiResult<never>;

function deps(over: Partial<V4ReaderDeps> = {}): V4ReaderDeps {
  const never = () => Promise.reject(new Error('unexpected call'));
  return {
    readinessGate: never,
    runbookDrift: never,
    analyze: never,
    getRehearsalRun: never,
    getPassport: never,
    verifyPassport: never,
    listPassports: never,
    ...over,
  };
}

const actions = (d: V4ReaderDeps) =>
  createV4Actions({
    readers: createV4Readers(d),
    now: () => NOW,
  });

const GATE: GetReadinessGateResponse = {
  issueKey: 'MC-62',
  verdict: 'NEEDS REVIEW',
  reasons: ['1 suspected finding needs review.'],
  inputs: [
    {
      id: 'analysis',
      title: 'Change analysis',
      status: 'review',
      summary: 's',
      evidence: [{ label: 'DB failover, step 3', excerpt: 'Call legacyauth.', path: '/spaces/X' }],
    },
  ],
  uncertainty: [{ input: 'ownership', title: 'Ownership', reason: 'No source.' }],
  recommendedActions: ['Review the runbook step.'],
  evaluatedAt: NOW.toISOString(),
  aiAssisted: false,
};

describe('v4 wiring: readiness gate', () => {
  it('copies the verdict unchanged and maps reasons, evidence, uncertainty and actions', async () => {
    const readinessGate = vi.fn(async () => ok(GATE));
    const out = (await actions(deps({ readinessGate }))['explain-readiness'](
      // payload.context cannot supply tenancy: only the second argument counts.
      { issueKey: 'MC-62', context: { installContext: 'ari:evil' } },
      CTX,
    )) as Record<string, unknown>;
    expect(out).toMatchObject({
      available: true,
      verdict: 'NEEDS REVIEW',
      reasons: GATE.reasons,
      uncertainty: ['Ownership: No source.'],
      actions: ['Review the runbook step.'],
      verdictsFromEngine: true,
    });
    expect((out.sources as { excerpt?: string }[])[0]?.excerpt).toBe('Call legacyauth.');
    expect(readinessGate).toHaveBeenCalledWith({
      payload: { issueKey: 'MC-62' },
      context: { accountId: 'acc-123', installContext: INSTALL },
    });
  });

  it.each(['BLOCKED', 'UNKNOWN', 'READY'] as const)('verdict %s is never changed', async (v) => {
    const out = (await actions(deps({ readinessGate: async () => ok({ ...GATE, verdict: v }) }))[
      'explain-readiness'
    ]({ issueKey: 'MC-62' }, CTX)) as { verdict: string };
    expect(out.verdict).toBe(v);
  });

  it.each([
    ['UPSTREAM_ERROR', 'reader-failed'],
    ['NOT_FOUND', 'not-found'],
    ['FORBIDDEN', 'not-found'],
  ])('error %s gives notAvailable %s', async (code, reason) => {
    const out = (await actions(deps({ readinessGate: async () => err(code) }))['explain-readiness'](
      { issueKey: 'MC-62' },
      CTX,
    )) as Record<string, unknown>;
    expect(out).toMatchObject({ ok: true, available: false, notAvailable: { reason } });
  });

  it('a throwing resolver gives reader-failed', async () => {
    const out = (await actions(deps({ readinessGate: () => Promise.reject(new Error('boom')) }))[
      'explain-readiness'
    ]({ issueKey: 'MC-62' }, CTX)) as Record<string, unknown>;
    expect(out).toMatchObject({ available: false, notAvailable: { reason: 'reader-failed' } });
  });
});

const ANALYSIS = {
  changeKey: 'MC-62',
  change: { key: 'MC-62', summary: 's', browsePath: '/browse/MC-62' },
  analyzedAt: NOW.toISOString(),
  status: 'findings',
  subjects: [],
  findings: [
    {
      id: 'f1',
      changeKey: 'MC-62',
      pageId: '1',
      pageTitle: 'DB failover',
      stepOrder: 3,
      pageWebuiPath: null,
      subject: { term: 'legacyauth', display: 'LegacyAuth', action: 'retire', excerpt: 'e' },
      confidence: 'confirmed',
      basis: [],
      explanation: 'x',
      evidence: [{ id: 'e1', origin: 'live', kind: 'runbook-step', title: 't', excerpt: 'q' }],
      aiAssisted: false,
    },
    {
      id: 'f2',
      changeKey: 'MC-62',
      pageId: '2',
      pageTitle: 'Cache',
      stepOrder: 1,
      pageWebuiPath: null,
      subject: { term: 'redis', display: 'Redis', action: 'retire', excerpt: 'e' },
      confidence: 'suspected',
      basis: [],
      explanation: 'x',
      evidence: [{ id: 'e2', origin: 'live', kind: 'runbook-step', title: 't', excerpt: 'q' }],
      aiAssisted: false,
    },
  ],
  coverage: {
    pagesFound: 3,
    pagesRead: 2,
    pagesWithoutSteps: 0,
    pagesSkipped: 1,
    pagesChecked: [],
  },
} as unknown as ChangeAnalysis;

const DRIFT = {
  changeKey: 'MC-62',
  checkedAt: NOW.toISOString(),
  status: 'findings',
  findings: [
    {
      id: 'd1',
      kind: 'outdated-dependency',
      severity: 'high',
      explanation: 'Step 3 still calls LegacyAuth.',
      source: {
        pageId: '1',
        pageTitle: 'DB failover',
        pageWebuiPath: null,
        stepOrder: 3,
        quote: 'Call legacyauth.',
      },
      jira: { key: 'MC-62', quote: 'Retire LegacyAuth.' },
      subject: { term: 'legacyauth', display: 'LegacyAuth', action: 'retire' },
      proposedCorrection: 'Use NimbusID.',
      aiAssisted: false,
    },
  ],
  pagesChecked: [],
  notAssessed: [{ pageId: '9', title: 'Old page', reason: 'unread' }],
} as unknown as RunbookDriftReport;

describe('v4 wiring: investigate gaps', () => {
  it('copies analysis confidences and status; drift is suspected, never confirmed', async () => {
    const out = (await actions(
      deps({ analyze: async () => ok(ANALYSIS), runbookDrift: async () => ok(DRIFT) }),
    )['investigate-gaps']({ issueKey: 'MC-62' }, CTX)) as Record<string, unknown>;
    expect(out.analysisStatus).toBe('findings');
    const findings = out.findings as { id: string; confidence: string }[];
    expect(findings.map((f) => [f.id, f.confidence])).toEqual([
      ['f1', 'confirmed'],
      ['f2', 'suspected'],
    ]);
    const drift = out.drift as { confidence: string; summary: string }[];
    expect(drift).toHaveLength(1);
    expect(drift[0]).toMatchObject({
      confidence: 'suspected',
      summary: DRIFT.findings[0]!.explanation,
    });
    expect(out.unknowns).toEqual(
      expect.arrayContaining(['Old page: unread', expect.stringContaining('not read')]),
    );
  });

  it('not-assessed analysis stays not-assessed with its reason', async () => {
    const na = {
      ...ANALYSIS,
      status: 'not-assessed',
      notAssessedReason: 'Nothing readable.',
      findings: [],
    };
    const out = (await actions(
      deps({
        analyze: async () => ok(na as ChangeAnalysis),
        runbookDrift: async () => err('UPSTREAM_ERROR'),
      }),
    )['investigate-gaps']({ issueKey: 'MC-62' }, CTX)) as Record<string, unknown>;
    expect(out.analysisStatus).toBe('not-assessed');
    expect(out.unknowns).toContain('Nothing readable.');
    expect(out.driftNotAvailable).toMatchObject({ reason: 'reader-failed' });
  });

  it('both readers failing gives notAvailable', async () => {
    const out = (await actions(
      deps({
        analyze: async () => err('UPSTREAM_ERROR'),
        runbookDrift: async () => err('UPSTREAM_ERROR'),
      }),
    )['investigate-gaps']({ issueKey: 'MC-62' }, CTX)) as Record<string, unknown>;
    expect(out).toMatchObject({ available: false });
  });
});

const COMPARISON: CompareRehearsalsResponse = {
  status: 'OK',
  comparison: {
    left: { runId: RUN_A, completedAt: 'a', title: null, replayHash: null },
    right: { runId: RUN_B, completedAt: 'b', title: null, replayHash: null },
    sameScenario: true,
    dimensions: [
      {
        id: 'restorationTime',
        label: 'Restoration time',
        left: { recorded: true, text: '40 min' },
        right: { recorded: true, text: '25 min' },
        change: 'better',
        note: '',
      },
      {
        id: 'objectives',
        label: 'Objectives met',
        left: { recorded: true, text: '2 of 3' },
        right: { recorded: true, text: '2 of 3' },
        change: 'unchanged',
        note: '',
      },
      {
        id: 'notifications',
        label: 'Notifications',
        left: { recorded: false },
        right: { recorded: false },
        change: 'not-recorded',
        note: '',
      },
    ],
    summary: {
      better: ['restorationTime'],
      worse: [],
      unchanged: ['objectives'],
      changed: [],
      'not-recorded': ['notifications'],
    },
  },
};

describe('v4 wiring: compare rehearsals', () => {
  it('maps dimensions to rows with the engine change copied', () => {
    const c = mapComparison(COMPARISON, ['live', 'live'])!;
    expect(c.origin).toBe('live');
    expect(c.rows).toEqual([
      { label: 'Restoration time', left: '40 min', right: '25 min', changed: true },
      { label: 'Objectives met', left: '2 of 3', right: '2 of 3', changed: false },
      { label: 'Notifications', left: null, right: null, changed: false },
    ]);
    expect(c.unknowns[0]).toBe(SIMULATED_NOTE);
  });

  it('reports not-comparable dimensions and comparability as unknowns', () => {
    if (COMPARISON.status !== 'OK') throw new Error('fixture');
    const base = COMPARISON.comparison;
    const notComparable: CompareRehearsalsResponse = {
      status: 'OK',
      comparison: {
        ...base,
        dimensions: [
          ...base.dimensions,
          {
            id: 'objectives',
            label: 'Objectives met',
            left: { recorded: true, text: '2 of 3' },
            right: { recorded: true, text: '3 of 3' },
            change: 'not-comparable',
            note: 'different scenarios',
          },
        ],
        comparability: {
          status: 'not-comparable',
          reasons: ['The injected failures differ.', 'The assumptions differ.'],
        },
      },
    };
    const u = mapComparison(notComparable, [])!.unknowns;
    expect(u).toContain('Objectives met: not comparable (different scenarios)');
    expect(u).toContain(
      'The runs are not like for like: The injected failures differ. The assumptions differ.',
    );

    const fix: CompareRehearsalsResponse = {
      status: 'OK',
      comparison: { ...base, comparability: { status: 'runbook-fix', reasons: [] } },
    };
    expect(mapComparison(fix, [])!.unknowns).toContain(
      'The second run used the corrected runbook. This is modelled only; it does not prove the fix works in production.',
    );
    expect(mapComparison(COMPARISON, [])!.unknowns.some((x) => x.includes('like for like'))).toBe(
      false,
    );
  });

  it('is labelled demo unless both runs are known live', () => {
    expect(mapComparison(COMPARISON, ['live', 'demo'])!.origin).toBe('demo');
    expect(mapComparison(COMPARISON, [])!.origin).toBe('demo');
  });

  it('reads both runs through getRehearsalRun with the trusted context', async () => {
    const getRehearsalRun = vi.fn(async () => ok({ status: 'NOT_FOUND' as const }));
    const out = (await actions(deps({ getRehearsalRun }))['compare-rehearsals'](
      { leftRunId: RUN_A, rightRunId: RUN_B },
      CTX,
    )) as Record<string, unknown>;
    expect(out).toMatchObject({ available: false, notAvailable: { reason: 'not-found' } });
    expect(getRehearsalRun).toHaveBeenCalledWith({
      payload: { runId: RUN_A },
      context: { accountId: 'acc-123', installContext: INSTALL },
    });
  });

  it('history storage unavailable gives reader-failed, not a comparison', async () => {
    const out = (await actions(
      deps({ getRehearsalRun: async () => ok({ status: 'UNAVAILABLE', detail: 'off' } as never) }),
    )['compare-rehearsals']({ leftRunId: RUN_A, rightRunId: RUN_B }, CTX)) as Record<
      string,
      unknown
    >;
    expect(out).toMatchObject({ available: false, notAvailable: { reason: 'reader-failed' } });
  });
});

const PASSPORT = {
  id: PP,
  origin: 'live',
  synthetic: false,
  originLabel: 'Live',
  change: { key: 'MC-62' },
  analysis: { status: 'findings' },
  findings: [
    {
      id: 'f1',
      evidence: [{ kind: 'runbook-step', title: 'Step 3', excerpt: 'Call legacyauth.' }],
    },
  ],
  readiness: { status: 'assessed', verdict: 'BLOCKED', reasons: [] },
  rehearsals: [],
  omittedRuns: [],
  timestamps: { createdAt: NOW.toISOString() },
  contentHash: 'abc',
} as unknown as EvidencePassport;

describe('v4 wiring: evidence passport', () => {
  it('reports verify only when recomputed, with the stored verdict copied', async () => {
    const out = (await actions(
      deps({
        getPassport: async () => ok({ status: 'OK' as const, passport: PASSPORT }),
        verifyPassport: async () =>
          ok({
            status: 'OK' as const,
            verification: {
              result: 'verified',
              hashMatches: true,
              rehearsals: [],
              problems: [],
              checkedAt: 'x',
            },
          }),
      }),
    )['get-evidence-passport']({ passportId: PP }, CTX)) as {
      passport: { verify?: unknown; entries: { label: string; value: string }[] };
    };
    expect(out.passport.verify).toEqual({ recomputed: true, status: 'match' });
    expect(out.passport.entries).toContainEqual({ label: 'Readiness verdict', value: 'BLOCKED' });
  });

  it('a failed verify gives no verify status', async () => {
    const out = (await actions(
      deps({
        getPassport: async () => ok({ status: 'OK' as const, passport: PASSPORT }),
        verifyPassport: () => Promise.reject(new Error('x')),
      }),
    )['get-evidence-passport']({ passportId: PP }, CTX)) as {
      passport: { verify?: unknown };
      unknowns: string[];
    };
    expect(out.passport.verify).toBeUndefined();
    expect(out.unknowns.length).toBeGreaterThan(0);
  });

  it('synthetic passports are labelled demo', async () => {
    const out = (await actions(
      deps({
        getPassport: async () =>
          ok({ status: 'OK' as const, passport: { ...PASSPORT, synthetic: true } }),
        verifyPassport: async () => err('UPSTREAM_ERROR'),
      }),
    )['get-evidence-passport']({ passportId: PP }, CTX)) as { origin: string };
    expect(out.origin).toBe('demo');
  });

  it.each([
    [ok({ status: 'NOT_FOUND' as const }), 'not-found'],
    [ok({ status: 'UNAVAILABLE' as const, detail: 'off' }), 'reader-failed'],
    [err('UPSTREAM_ERROR'), 'reader-failed'],
  ])('get failure gives notAvailable', async (res, reason) => {
    const out = (await actions(deps({ getPassport: async () => res as never }))[
      'get-evidence-passport'
    ]({ passportId: PP }, CTX)) as Record<string, unknown>;
    expect(out).toMatchObject({ available: false, notAvailable: { reason } });
  });

  it('lists passports for the issue, gate statuses fail', async () => {
    const listPassports = vi.fn(async () =>
      ok({
        status: 'OK' as const,
        passports: [
          {
            id: PP,
            changeKey: 'MC-62',
            createdAt: 'c',
            origin: 'live' as const,
            synthetic: false,
            findingCount: 1,
            rehearsalCount: 0,
            readiness: 'BLOCKED' as const,
            contentHash: 'h',
          },
        ],
      }),
    );
    const out = (await actions(deps({ listPassports }))['get-evidence-passport'](
      { issueKey: 'MC-62' },
      CTX,
    )) as { passports: unknown[] };
    expect(out.passports).toEqual([{ id: PP, issueKey: 'MC-62', origin: 'live', createdAt: 'c' }]);
    const failed = (await actions(
      deps({
        listPassports: async () => ok({ status: 'IDENTITY_UNAVAILABLE' as const, detail: 'x' }),
      }),
    )['get-evidence-passport']({ issueKey: 'MC-62' }, CTX)) as Record<string, unknown>;
    expect(failed).toMatchObject({ available: false, notAvailable: { reason: 'reader-failed' } });
  });

  it('passport storage off: storage-not-enabled with "Storage not enabled", not reader-failed', async () => {
    const off = async () => ok({ status: 'UNAVAILABLE' as const, detail: PASSPORT_NOT_ENABLED });
    const a = actions(deps({ listPassports: off, getPassport: off }));
    for (const out of [
      await a['get-evidence-passport']({ issueKey: 'MC-62' }, CTX),
      await a['get-evidence-passport']({ passportId: PP }, CTX),
    ]) {
      expect(out).toMatchObject({
        available: false,
        notAvailable: { reason: 'storage-not-enabled', message: 'Storage not enabled' },
      });
    }
  });
});
