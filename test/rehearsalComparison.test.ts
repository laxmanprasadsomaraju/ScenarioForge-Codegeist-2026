import { describe, expect, it } from 'vitest';
import { compareRehearsalRuns, comparisonCellText, improvementSummary } from '../shared/comparison';
import type { ComparableRun } from '../shared/comparison';
import { createCompareResolver } from '../src/history/compare';

/** Synthetic runs: shapes only, not live results. */
function run(id: string, minutes: number, met: boolean[], extra: Partial<ComparableRun> = {}) {
  return {
    runId: id,
    completedAt: '2026-11-10T12:00:00.000Z',
    evaluation: {
      sessionId: id,
      objectives: met.map((m, i) => ({
        objectiveId: `o${i}`,
        label: `Objective ${i}`,
        status: m ? 'met' : 'missed',
        explanation: '',
      })),
      metCount: met.filter(Boolean).length,
      totalCount: met.length,
      elapsedMinutes: minutes,
    },
    decisions: [{ label: 'Fail over' }],
    scenario: { id: 'scn' },
    audit: { decisions: [], scenarioFingerprint: 'fp' },
    ...extra,
  } as ComparableRun;
}

describe('compareRehearsalRuns', () => {
  it('covers every dimension', () => {
    const c = compareRehearsalRuns(run('a', 60, [false]), run('b', 30, [true]));
    expect(c.dimensions.map((d) => d.id)).toEqual([
      'decisions',
      'restorationTime',
      'notifications',
      'securityControls',
      'objectives',
      'assumptions',
      'injectedFailures',
      'outcome',
    ]);
  });

  it('marks absent fields as not recorded, never inventing data', () => {
    const c = compareRehearsalRuns(
      run('a', 60, [true], { notifications: ['Pager'] }),
      run('b', 60, [true]),
    );
    const n = c.dimensions.find((d) => d.id === 'notifications')!;
    expect(n.change).toBe('not-recorded');
    expect(comparisonCellText(n.right)).toBe('Not recorded');
    expect(n.note).toBe('Not recorded in the second run.');
    const sec = c.dimensions.find((d) => d.id === 'securityControls')!;
    expect(comparisonCellText(sec.left)).toBe('Not recorded');
    expect(c.left.replayHash).toBeNull();
  });

  it('identical runs are unchanged', () => {
    const extra = {
      notifications: ['x'],
      assumptions: ['y'],
      securityControls: ['z'],
      injectedFailures: ['f'],
    };
    const c = compareRehearsalRuns(
      run('a', 45, [true, false], extra),
      run('b', 45, [true, false], extra),
    );
    expect(c.summary.unchanged).toHaveLength(8);
    expect(c.summary.better).toHaveLength(0);
    expect(c.comparability).toEqual({ status: 'like-for-like', reasons: [] });
  });

  it('reports before/after improvement', () => {
    const c = compareRehearsalRuns(run('a', 90, [true, false]), run('b', 40, [true, true]));
    expect(c.summary.better).toEqual(['restorationTime', 'objectives', 'outcome']);
    expect(c.dimensions.find((d) => d.id === 'restorationTime')!.note).toBe(
      '50 modelled min faster.',
    );
    const worse = compareRehearsalRuns(run('b', 40, [true, true]), run('a', 90, [true, false]));
    expect(worse.summary.worse).toEqual(['restorationTime', 'objectives', 'outcome']);
  });

  it('neutral lists report added/removed as changed', () => {
    const c = compareRehearsalRuns(
      run('a', 1, [true], { assumptions: ['x'] }),
      run('b', 1, [true], { assumptions: ['x', 'y'] }),
    );
    const a = c.dimensions.find((d) => d.id === 'assumptions')!;
    expect(a.change).toBe('changed');
    expect(a.note).toBe('1 added, 0 removed in the second run.');
  });
});

describe('comparability', () => {
  it('different scenarios: no better/worse anywhere, values still shown', () => {
    const c = compareRehearsalRuns(
      run('a', 90, [false, false]),
      run('b', 30, [true, true], { scenario: { id: 'other' } as never }),
    );
    expect(c.comparability?.status).toBe('not-comparable');
    expect(c.summary.better).toEqual([]);
    expect(c.summary.worse).toEqual([]);
    for (const id of ['restorationTime', 'objectives', 'outcome']) {
      const d = c.dimensions.find((x) => x.id === id)!;
      expect(d.change).toBe('not-comparable');
      expect(d.right.recorded).toBe(true);
    }
    expect(c.dimensions.every((d) => !['better', 'worse'].includes(d.change))).toBe(true);
    expect(improvementSummary(c)).toMatch(/not like for like/);
  });

  it('different fingerprints, injections or assumptions are not comparable', () => {
    const fp = compareRehearsalRuns(
      run('a', 90, [false]),
      run('b', 30, [true], { audit: { decisions: [], scenarioFingerprint: 'zz' } }),
    );
    expect(fp.comparability?.status).toBe('not-comparable');
    const inj = compareRehearsalRuns(
      run('a', 90, [false], { injectedFailures: ['idp'] }),
      run('b', 30, [true], { injectedFailures: ['idp', 'mfa'] }),
    );
    expect(inj.comparability?.reasons).toContain('The injected failures differ.');
    expect(inj.summary.better).toEqual([]);
    const asm = compareRehearsalRuns(
      run('a', 90, [false], { assumptions: ['x'] }),
      run('b', 30, [true]),
    );
    expect(asm.comparability?.status).toBe('not-comparable');
    expect(asm.summary.better).toEqual([]);
  });

  it('2/3 vs 3/5 objectives: compares shared objectives only, never raw counts', () => {
    // Shared o0,o1,o2: left met o0,o1 (2/3); right met o0 only of those plus o3,o4 (3/5).
    const c = compareRehearsalRuns(
      run('a', 60, [true, true, false]),
      run('b', 60, [true, false, false, true, true]),
    );
    const o = c.dimensions.find((d) => d.id === 'objectives')!;
    expect(o.left.recorded && o.left.text).toBe('2/3 met');
    expect(o.right.recorded && o.right.text).toBe('3/5 met');
    expect(o.change).toBe('worse');
    expect(o.note).toMatch(/3 objective\(s\) both runs share/);
    expect(o.note).toMatch(/1 fewer of the 3 shared/);
    expect(c.dimensions.find((d) => d.id === 'outcome')!.change).toBe('not-comparable');
  });

  it('objective sets with no shared objective are not comparable', () => {
    const b = run('b', 60, [true]);
    b.evaluation!.objectives[0]!.objectiveId = 'other';
    const c = compareRehearsalRuns(run('a', 60, [false]), b);
    expect(c.dimensions.find((d) => d.id === 'objectives')!.change).toBe('not-comparable');
  });

  it('runbook fix of the same base scenario with identical injections is a labelled before/after', () => {
    const twin = { baseScenarioId: 'mc62', injectedFailures: ['idp-failure'] };
    const c = compareRehearsalRuns(
      run('a', 90, [true, false], {
        ...twin,
        runbookFixed: false,
        scenario: { id: 'mc62-baseline-gap' } as never,
        scenarioFingerprint: 'f1',
      }),
      run('b', 40, [true, true], {
        ...twin,
        runbookFixed: true,
        scenario: { id: 'mc62-fixed-runbook' } as never,
        scenarioFingerprint: 'f2',
      }),
    );
    expect(c.comparability?.status).toBe('runbook-fix');
    expect(c.summary.better).toEqual(['restorationTime', 'objectives', 'outcome']);
    expect(improvementSummary(c)).toMatch(/^After the runbook fix/);
    // Different injections (as in the shipped presets) are not like for like.
    const diff = compareRehearsalRuns(
      run('a', 90, [true, false], { ...twin, runbookFixed: false }),
      run('b', 40, [true, true], {
        ...twin,
        runbookFixed: true,
        injectedFailures: ['idp-failure', 'security-conflict'],
      }),
    );
    expect(diff.comparability?.status).toBe('not-comparable');
    // Reversed (fixed first) is not the before/after case.
    const rev = compareRehearsalRuns(
      run('b', 40, [true, true], { ...twin, runbookFixed: true, scenarioFingerprint: 'f2' }),
      run('a', 90, [true, false], { ...twin, runbookFixed: false, scenarioFingerprint: 'f1' }),
    );
    expect(rev.comparability?.status).toBe('not-comparable');
  });

  it('unrecorded scenario identity is not comparable', () => {
    const c = compareRehearsalRuns(
      run('a', 60, [false], { scenario: undefined }),
      run('b', 30, [true], { scenario: undefined }),
    );
    expect(c.comparability?.status).toBe('not-comparable');
  });
});

describe('compareRehearsals resolver', () => {
  const reader = (runs: Record<string, ComparableRun>) => ({
    getRehearsalRun: async (req: { payload?: unknown }) => {
      const id = (req.payload as { runId: string }).runId;
      const r = runs[id];
      return { ok: true as const, data: r ? { status: 'OK', run: r } : { status: 'NOT_FOUND' } };
    },
  });

  it('compares two readable runs', async () => {
    const resolve = createCompareResolver(
      reader({ a: run('a', 60, [false]), b: run('b', 30, [true]) }) as never,
    );
    const res = await resolve({ payload: { leftRunId: 'a', rightRunId: 'b' } });
    expect(res.ok && res.data.status).toBe('OK');
  });

  it('rejects bad input, same run and missing runs', async () => {
    const resolve = createCompareResolver(reader({ a: run('a', 1, [true]) }) as never);
    expect((await resolve({ payload: {} })).ok).toBe(false);
    const same = await resolve({ payload: { leftRunId: 'a', rightRunId: 'a' } });
    expect(same.ok && same.data.status).toBe('SAME_RUN');
    const missing = await resolve({ payload: { leftRunId: 'a', rightRunId: 'z' } });
    expect(missing.ok && missing.data).toEqual({
      status: 'RUN_UNAVAILABLE',
      side: 'right',
      reason: 'NOT_FOUND',
    });
  });
});
