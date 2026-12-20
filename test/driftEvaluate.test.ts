import { describe, expect, it } from 'vitest';
import { analyzeChange } from '../shared/analysis/engine';
import type { ChangeEvidence, RunbookEvidence } from '../shared/analysis/types';
import { baselineFromRun, evaluateDrift, MAX_QUOTE_CHARS } from '../shared/drift';
import type { DriftBaseline, DriftItemId, DriftReport, SourceRead } from '../shared/drift';
import type { VerifiedRun } from '../shared/history/types';
import { generateRehearsal } from '../shared/rehearsal/generate';
import { authBackupRetiredScenario } from '../shared/simulation/scenarios/authBackupRetired';

/** Synthetic fixtures only: nothing here was read from a live site. */
const READ_AT = '2026-11-10T11:00:00.000Z';
const CHECKED_AT = '2026-11-17T09:00:00.000Z';
const RETIRE = 'We will decommission the LegacyAuth tenant on 30 November.';
const REPLACES = 'NimbusID replaces LegacyAuth as the secondary identity provider.';
const STEP3 =
  'If the primary IdP is unavailable for more than 5 minutes, run authctl failover --target legacyauth.';

function change(overrides: Partial<ChangeEvidence> = {}): ChangeEvidence {
  return {
    origin: 'live',
    key: 'MC-62',
    summary: '[DEMO] Retire LegacyAuth backup SSO tenant',
    descriptionText: `${RETIRE} ${REPLACES}`,
    status: 'To Do',
    issueType: 'Change',
    updated: '2026-11-10T09:00:00.000Z',
    browsePath: '/browse/MC-62',
    remoteLinks: [],
    retrievedAt: READ_AT,
    ...overrides,
  };
}

function runbook(step3: string | null = STEP3, overrides: Partial<RunbookEvidence> = {}) {
  const steps = [
    { order: 1, instruction: 'Confirm elevated sign-in failures.', dependsOn: [] },
    { order: 2, instruction: 'Check the primary IdP status page.', dependsOn: [] },
    ...(step3 === null ? [] : [{ order: 3, instruction: step3, dependsOn: [] }]),
  ];
  const page: RunbookEvidence = {
    origin: 'live',
    pageId: '98305',
    title: '[DEMO] RB-AUTH-01 Customer sign-in recovery',
    webuiPath: '/spaces/SFDEMO/pages/98305',
    lastUpdated: '2026-11-01T00:00:00.000Z',
    steps,
    stepSource: 'ordered-list',
    text: steps.map((s) => s.instruction).join('\n'),
    retrievedAt: READ_AT,
    ...overrides,
  };
  return page;
}

function savedRun(description = `${RETIRE} ${REPLACES}`): VerifiedRun {
  const analysis = analyzeChange(change({ descriptionText: description }), [runbook()], READ_AT);
  const finding = analysis.findings[0]!;
  const generated = generateRehearsal({
    analysis,
    findingId: finding.id,
    restoreTargetMinutes: 30,
  });
  if (!generated.ok) throw new Error(generated.message);
  const { scenario, remediation, provenance } = generated.rehearsal;
  return {
    runId: 'session-run00001',
    scenario,
    remediation,
    provenance,
    completedAt: '2026-11-10T12:00:00.000Z',
  } as unknown as VerifiedRun;
}

function baseline(run = savedRun()): DriftBaseline {
  const result = baselineFromRun(run);
  if (!result.ok) throw new Error(result.reason);
  return result.baseline;
}

const ok = <T>(value: T, truncated = false): SourceRead<T> => ({
  status: 'ok',
  value,
  truncated,
});

function check(
  current: { change?: SourceRead<ChangeEvidence>; runbook?: SourceRead<RunbookEvidence> },
  b = baseline(),
): DriftReport {
  return evaluateDrift(
    {
      baseline: b,
      change: current.change ?? ok(change()),
      runbook: current.runbook ?? ok(runbook()),
      checkedAt: CHECKED_AT,
    },
    { canRetest: true },
  );
}

const item = (report: DriftReport, id: DriftItemId) => report.items.find((i) => i.id === id)!;

describe('drift baseline', () => {
  it('recovers the recorded assumptions from a generated run', () => {
    const b = baseline();
    expect(b).toMatchObject({
      changeKey: 'MC-62',
      pageId: '98305',
      stepOrder: 3,
      term: 'legacyauth',
      stepText: STEP3,
      action: 'retire',
      display: 'LegacyAuth',
      replacement: { known: true, value: 'NimbusID' },
      changeRetrievedAt: READ_AT,
    });
    expect(b.changeExcerpt).toBe(RETIRE);
  });

  it('records "no replacement" when the change named none', () => {
    expect(baseline(savedRun(RETIRE)).replacement).toEqual({ known: true, value: null });
  });

  it('refuses a synthetic demo run and a run missing its evidence', () => {
    const demo = { ...savedRun(), provenance: null, scenario: authBackupRetiredScenario };
    expect(baselineFromRun(demo as VerifiedRun)).toEqual({ ok: false, reason: 'demo' });
    const bare = savedRun();
    const stripped = { ...bare, scenario: { ...bare.scenario, evidence: [] } };
    expect(baselineFromRun(stripped as VerifiedRun)).toEqual({ ok: false, reason: 'incomplete' });
  });
});

describe('drift evaluation: classes', () => {
  it('NO DRIFT when every source reads as rehearsed', () => {
    const report = check({});
    expect(report.overall).toBe('no-drift');
    expect(report.items.map((i) => i.classification)).toEqual(Array(6).fill('no-drift'));
    expect(report.actions.map((a) => a.kind)).toEqual([
      'rerun-analysis',
      'open-change',
      'open-runbook',
    ]);
  });

  it('VERIFIED DRIFT when the runbook step no longer refers to the subject (before and after quoted)', () => {
    const fixed =
      'If the primary IdP is unavailable for more than 5 minutes, run authctl failover --target nimbusid.';
    const report = check({ runbook: ok(runbook(fixed)) });
    const step = item(report, 'runbook-step');
    expect(step.classification).toBe('verified-drift');
    expect(step.before?.text).toBe(STEP3);
    expect(step.after?.text).toBe(fixed);
    expect(step.source.product).toBe('confluence');
    expect(item(report, 'finding').classification).toBe('verified-drift');
    expect(report.overall).toBe('verified-drift');
    expect(report.actions.map((a) => a.kind)).toContain('prepare-retest');
  });

  it('VERIFIED DRIFT when the change names a different replacement', () => {
    const report = check({
      change: ok(
        change({
          descriptionText: `${RETIRE} OrbitID replaces LegacyAuth as the secondary identity provider.`,
        }),
      ),
    });
    const rep = item(report, 'replacement');
    expect(rep.classification).toBe('verified-drift');
    expect(rep.before?.text).toBe('NimbusID');
    expect(rep.after?.text).toBe('OrbitID');
  });

  it('VERIFIED DRIFT when the change no longer names the subject at all', () => {
    const report = check({
      change: ok(change({ summary: 'Tidy SSO docs', descriptionText: 'Update the SSO diagrams.' })),
    });
    expect(item(report, 'change-statement').classification).toBe('verified-drift');
    expect(item(report, 'finding').classification).toBe('verified-drift');
    expect(item(report, 'replacement').classification).toBe('unknown');
  });

  it('POTENTIAL DRIFT when the step is reworded but still names the subject', () => {
    const edited =
      'If the primary IdP is down for 10 minutes, run authctl failover --target legacyauth.';
    const report = check({ runbook: ok(runbook(edited)) });
    expect(item(report, 'runbook-step').classification).toBe('potential-drift');
    expect(item(report, 'finding').classification).toBe('no-drift');
    expect(report.overall).toBe('potential-drift');
  });

  it('POTENTIAL DRIFT when the change was edited after the rehearsal read it', () => {
    const report = check({ change: ok(change({ updated: '2026-11-12T08:00:00.000Z' })) });
    expect(item(report, 'change-edited').classification).toBe('potential-drift');
    expect(item(report, 'change-statement').classification).toBe('no-drift');
  });

  it('POTENTIAL DRIFT when a replacement is newly named', () => {
    const report = check({}, baseline(savedRun(RETIRE)));
    expect(item(report, 'replacement')).toMatchObject({
      classification: 'potential-drift',
      after: { text: 'NimbusID' },
    });
  });
});

describe('drift evaluation: incomplete evidence is never drift and never a pass', () => {
  it.each(['forbidden', 'not-found', 'error', 'unreadable'] as const)(
    'UNKNOWN for every runbook item when the page read failed (%s)',
    (reason) => {
      const report = check({ runbook: { status: 'failed', reason } });
      for (const id of ['runbook-step', 'finding', 'runbook-edited'] as const) {
        expect(item(report, id).classification).toBe('unknown');
        expect(item(report, id).explanation).toContain('This is not a pass.');
      }
      expect(item(report, 'change-statement').classification).toBe('no-drift');
      expect(report.overall).toBe('unknown');
    },
  );

  it('UNKNOWN for every change item when the change read failed', () => {
    const report = check({ change: { status: 'failed', reason: 'unreadable' } });
    for (const id of ['change-statement', 'replacement', 'finding', 'change-edited'] as const) {
      expect(item(report, id).classification).toBe('unknown');
    }
  });

  it('a truncated runbook without the recorded step is UNKNOWN, not drift', () => {
    const report = check({ runbook: ok(runbook(null), true) });
    expect(item(report, 'runbook-step').classification).toBe('unknown');
    expect(item(report, 'finding').classification).toBe('unknown');
    expect(report.overall).toBe('unknown');
    expect(report.actions.map((a) => a.kind)).not.toContain('prepare-retest');
  });

  it('the same page read in full without the step IS verified drift', () => {
    expect(item(check({ runbook: ok(runbook(null)) }), 'runbook-step').classification).toBe(
      'verified-drift',
    );
  });

  it('a truncated change without the recorded sentence is UNKNOWN, not drift', () => {
    const report = check({
      change: ok(change({ summary: 'Tidy SSO docs', descriptionText: 'Update diagrams.' }), true),
    });
    expect(item(report, 'change-statement').classification).toBe('unknown');
    expect(item(report, 'finding').classification).toBe('unknown');
    expect(report.items.some((i) => i.classification === 'verified-drift')).toBe(false);
  });

  it('a truncated read that still contains the recorded text is NO DRIFT for that item', () => {
    const report = check({ runbook: ok(runbook(), true), change: ok(change(), true) });
    expect(item(report, 'runbook-step').classification).toBe('no-drift');
    expect(item(report, 'change-statement').classification).toBe('no-drift');
  });

  it('a page without numbered steps leaves the finding UNKNOWN', () => {
    const report = check({ runbook: ok(runbook(null, { steps: [], stepSource: 'none' })) });
    expect(item(report, 'finding').classification).toBe('unknown');
    expect(item(report, 'runbook-step').classification).toBe('potential-drift');
  });

  it('a missing edit time is UNKNOWN', () => {
    expect(
      item(check({ change: ok(change({ updated: null })) }), 'change-edited').classification,
    ).toBe('unknown');
  });
});

describe('drift evaluation: quotes are bounded', () => {
  it(`shortens quotes to ${MAX_QUOTE_CHARS} characters and says so`, () => {
    const long = `run authctl failover --target nimbusid ${'and wait '.repeat(80)}`;
    const step = item(check({ runbook: ok(runbook(long)) }), 'runbook-step');
    expect(step.after!.text.length).toBeLessThanOrEqual(MAX_QUOTE_CHARS);
    expect(step.after!.shortened).toBe(true);
    expect(step.before!.shortened).toBe(false);
  });
});
