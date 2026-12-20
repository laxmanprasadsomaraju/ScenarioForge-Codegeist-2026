import { describe, expect, it, vi } from 'vitest';
import { analyzeChange } from '../shared/analysis/engine';
import type { ChangeAnalysis, ChangeEvidence, RunbookEvidence } from '../shared/analysis/types';
import { evaluateReadinessGate } from '../shared/readiness';
import type { GateInputs } from '../shared/readiness';
import type { HistoryListItem } from '../shared/history/types';
import { parseRunbookDeclarations } from '../shared/readiness';
import {
  createReadinessGate,
  declarationInputs,
  latestRehearsal,
  observeRunbooks,
} from '../src/readiness/gate';

/** Synthetic fixtures only: nothing here was read from a live site. */
const AT = '2026-11-18T10:00:00.000Z';
const RETIRE = 'We will decommission the LegacyAuth tenant on 30 November.';
const STEP3 =
  'If the primary IdP is unavailable for more than 5 minutes, run authctl failover --target legacyauth.';

function change(description = RETIRE): ChangeEvidence {
  return {
    origin: 'live',
    key: 'MC-62',
    summary: '[DEMO] Retire LegacyAuth backup SSO tenant',
    descriptionText: description,
    status: 'To Do',
    issueType: 'Change',
    updated: AT,
    browsePath: '/browse/MC-62',
    remoteLinks: [],
    retrievedAt: AT,
  };
}

function runbook(text: string, step3 = STEP3): RunbookEvidence {
  const steps = [
    { order: 1, instruction: 'Confirm elevated sign-in failures.', dependsOn: [] },
    { order: 2, instruction: 'Check the primary IdP status page.', dependsOn: [] },
    { order: 3, instruction: step3, dependsOn: [] },
  ];
  return {
    origin: 'live',
    pageId: '98305',
    title: '[DEMO] RB-AUTH-01 Customer sign-in recovery',
    webuiPath: '/spaces/SFDEMO/pages/98305',
    lastUpdated: AT,
    steps,
    stepSource: 'ordered-list',
    text: `${text}\n${steps.map((s) => s.instruction).join('\n')}`,
    retrievedAt: AT,
  };
}

/** MC-62: the runbook names the change, so the step-3 term match is Confirmed. */
const mc62 = (): ChangeAnalysis => analyzeChange(change(), [runbook('Related change: MC-62')], AT);
/** Same step without the cross-reference: Suspected only. */
const suspected = (): ChangeAnalysis => analyzeChange(change(), [runbook('')], AT);
const clean = (): ChangeAnalysis =>
  analyzeChange(change(), [runbook('', 'Restart the sign-in service.')], AT);

const VERIFIED_OWNER = {
  status: 'read' as const,
  candidates: [
    { kind: 'recovery-owner-record' as const, sourceLabel: 'Runbook owner field', verified: true },
  ],
};

function inputs(over: Partial<GateInputs> = {}): GateInputs {
  return {
    issueKey: 'MC-62',
    analysis: { status: 'ok', analysis: clean() },
    ownership: VERIFIED_OWNER,
    rehearsal: { status: 'retest', retestId: 'rt1', completedAt: AT, outcome: 'resolved' },
    security: { status: 'read', sourceLabel: 'Control register', failingControls: [] },
    ...over,
  };
}

describe('readiness gate verdicts', () => {
  it('fixtures behave as expected', () => {
    expect(mc62().findings[0]?.confidence).toBe('confirmed');
    expect(suspected().findings[0]?.confidence).toBe('suspected');
    expect(clean().status).toBe('no-findings');
  });

  it('READY only when every input is assessed and clean', () => {
    const gate = evaluateReadinessGate(inputs(), AT);
    expect(gate.verdict).toBe('READY');
    expect(gate.uncertainty).toEqual([]);
    expect(gate.aiAssisted).toBe(false);
  });

  it('MC-62: a Confirmed step-3 gap on RB-AUTH-01 is BLOCKED with that evidence', () => {
    const gate = evaluateReadinessGate(
      inputs({ analysis: { status: 'ok', analysis: mc62() } }),
      AT,
    );
    expect(gate.verdict).toBe('BLOCKED');
    const analysis = gate.inputs.find((i) => i.id === 'analysis')!;
    expect(analysis.status).toBe('blocking');
    expect(analysis.evidence[0]).toMatchObject({
      label: expect.stringContaining('RB-AUTH-01'),
      excerpt: STEP3,
    });
    expect(analysis.evidence[0]!.label).toContain('step 3');
    expect(gate.reasons[0]).toMatch(/Confirmed/);
  });

  it('a Suspected gap is NEEDS REVIEW', () => {
    const gate = evaluateReadinessGate(
      inputs({ analysis: { status: 'ok', analysis: suspected() } }),
      AT,
    );
    expect(gate.verdict).toBe('NEEDS REVIEW');
  });

  it('a retest still failing is BLOCKED; inconclusive is NEEDS REVIEW', () => {
    const fail = inputs({
      rehearsal: { status: 'retest', retestId: 'r', completedAt: AT, outcome: 'still-failing' },
    });
    expect(evaluateReadinessGate(fail, AT).verdict).toBe('BLOCKED');
    const inc = inputs({
      rehearsal: { status: 'retest', retestId: 'r', completedAt: AT, outcome: 'inconclusive' },
    });
    expect(evaluateReadinessGate(inc, AT).verdict).toBe('NEEDS REVIEW');
  });

  it('UNKNOWN when the core analysis is missing or not assessed', () => {
    const failed = evaluateReadinessGate(
      inputs({ analysis: { status: 'failed', reason: 'Jira could not be reached.' } }),
      AT,
    );
    expect(failed.verdict).toBe('UNKNOWN');
    const notAssessed = analyzeChange(change('Tidy the README.'), [], AT);
    expect(notAssessed.status).toBe('not-assessed');
    const gate = evaluateReadinessGate(
      inputs({ analysis: { status: 'ok', analysis: notAssessed } }),
      AT,
    );
    expect(gate.verdict).toBe('UNKNOWN');
    expect(gate.uncertainty.map((u) => u.input)).toContain('analysis');
  });
});

describe('missing evidence never counts as ready', () => {
  const cases: Array<[string, Partial<GateInputs>]> = [
    ['ownership', { ownership: { status: 'not-assessed', reason: 'none' } }],
    ['rehearsal', { rehearsal: { status: 'not-assessed', reason: 'history off' } }],
    ['rehearsal', { rehearsal: { status: 'none' } }],
    ['security', { security: { status: 'not-assessed', reason: 'none' } }],
  ];
  it.each(cases)('not-assessed %s keeps the gate off READY', (id, over) => {
    const gate = evaluateReadinessGate(inputs(over), AT);
    expect(gate.verdict).toBe('NEEDS REVIEW');
    expect(gate.uncertainty.map((u) => u.input)).toContain(id);
  });

  it('skipped pages are partial coverage, not clean', () => {
    const a = clean();
    const partial = { ...a, coverage: { ...a.coverage, pagesFound: 3, pagesSkipped: 2 } };
    const gate = evaluateReadinessGate(
      inputs({ analysis: { status: 'ok', analysis: partial } }),
      AT,
    );
    expect(gate.verdict).toBe('NEEDS REVIEW');
    expect(gate.inputs.find((i) => i.id === 'evidence')!.status).toBe('review');
  });

  it('a security term in a finding is a review signal when no security source exists', () => {
    const gate = evaluateReadinessGate(
      inputs({
        analysis: { status: 'ok', analysis: suspected() },
        security: { status: 'not-assessed', reason: 'No security-control source.' },
      }),
      AT,
    );
    const sec = gate.inputs.find((i) => i.id === 'security')!;
    expect(sec.status).toBe('review');
    expect(gate.uncertainty.map((u) => u.input)).toContain('security');
  });
});

describe('membership is not ownership', () => {
  it('Teamwork Graph page roles and team membership never count', () => {
    const gate = evaluateReadinessGate(
      inputs({
        ownership: {
          status: 'read',
          candidates: [
            { kind: 'twg-page-role', sourceLabel: 'Page owner role', verified: true },
            { kind: 'team-membership', sourceLabel: 'Team member', verified: true },
            { kind: 'recovery-owner-record', sourceLabel: 'Owner field', verified: false },
          ],
        },
      }),
      AT,
    );
    expect(gate.verdict).toBe('NEEDS REVIEW');
    const own = gate.inputs.find((i) => i.id === 'ownership')!;
    expect(own.status).toBe('not-assessed');
    expect(own.summary).toMatch(/do not count/);
  });
});

describe('getReadinessGate resolver', () => {
  const entry = (id: string, completedAt: string, extra = {}) => ({
    id,
    kind: 'run' as const,
    completedAt,
    scenarioId: 's',
    scenarioVersion: 1,
    changeKey: 'MC-62',
    metCount: 1,
    totalCount: 3,
    digest: 'd',
    ...extra,
  });

  it('picks the latest retest of the latest run for the change', () => {
    const items: HistoryListItem[] = [
      { run: entry('old', '2026-11-01T00:00:00Z'), retests: [] },
      {
        run: entry('new', '2026-11-10T00:00:00Z'),
        retests: [
          entry('r1', '2026-11-11T00:00:00Z', { kind: 'retest', outcome: 'still-failing' }),
          entry('r2', '2026-11-12T00:00:00Z', { kind: 'retest', outcome: 'resolved' }),
        ],
      },
    ];
    expect(latestRehearsal(items, 'MC-62')).toMatchObject({ status: 'retest', retestId: 'r2' });
    expect(latestRehearsal(items, 'MC-1')).toEqual({ status: 'none' });
  });

  it('MC-62 end to end is BLOCKED; history unavailable is recorded as not assessed', async () => {
    const listHistory = vi.fn(async () => ({
      ok: true as const,
      data: { status: 'UNAVAILABLE' as const, detail: 'Rehearsal history is not enabled.' },
    }));
    const gate = createReadinessGate({
      analyze: async () => ({ ok: true, data: mc62() }),
      listHistory,
      now: () => new Date(AT),
    });
    const result = await gate.getReadinessGate({ payload: { issueKey: 'MC-62' }, context: {} });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.verdict).toBe('BLOCKED');
    expect(result.data.uncertainty.map((u) => u.input)).toEqual(
      expect.arrayContaining(['ownership', 'rehearsal', 'security']),
    );
  });

  it('rejects a bad key and passes through permission errors', async () => {
    const gate = createReadinessGate({
      analyze: async () => ({ ok: false, error: { code: 'FORBIDDEN', message: 'No access.' } }),
      listHistory: vi.fn(),
    });
    expect(await gate.getReadinessGate({ payload: { issueKey: 'nope' } })).toMatchObject({
      ok: false,
      error: { code: 'INVALID_REQUEST' },
    });
    expect(await gate.getReadinessGate({ payload: { issueKey: 'MC-62' } })).toMatchObject({
      ok: false,
      error: { code: 'FORBIDDEN' },
    });
  });

  it('an upstream analysis failure is UNKNOWN, never READY', async () => {
    const gate = createReadinessGate({
      analyze: async () => ({ ok: false, error: { code: 'UPSTREAM_ERROR', message: 'Down.' } }),
      listHistory: async () => {
        throw new Error('boom');
      },
    });
    const result = await gate.getReadinessGate({ payload: { issueKey: 'MC-62' } });
    expect(result.ok && result.data.verdict).toBe('UNKNOWN');
  });
});

describe('declared ownership and security controls (proposed D28)', () => {
  const DECLARED = [
    'Recovery owner: Identity SRE',
    'Last reviewed: 2026-10-01',
    'Security controls preserved: MFA and break-glass procedure',
  ].join('\n');
  const retestResolved = {
    ok: true as const,
    data: {
      status: 'OK' as const,
      items: [
        {
          run: {
            id: 'run1',
            kind: 'run' as const,
            completedAt: '2026-11-10T00:00:00Z',
            scenarioId: 's',
            scenarioVersion: 1,
            changeKey: 'MC-62',
            metCount: 3,
            totalCount: 3,
            digest: 'd',
          },
          retests: [
            {
              id: 'rt1',
              kind: 'retest' as const,
              completedAt: '2026-11-11T00:00:00Z',
              scenarioId: 's',
              scenarioVersion: 1,
              changeKey: 'MC-62',
              metCount: 3,
              totalCount: 3,
              digest: 'd',
              outcome: 'resolved' as const,
            },
          ],
        },
      ],
    },
  };

  async function gateFor(
    rb: RunbookEvidence,
    analysisOf = (r: RunbookEvidence) => analyzeChange(change(), [r], AT),
  ) {
    const gate = createReadinessGate({
      analyze: async (_req, onRunbooks) => {
        onRunbooks([rb]);
        return { ok: true, data: analysisOf(rb) };
      },
      listHistory: async () => retestResolved as never,
      now: () => new Date(AT),
    });
    const result = await gate.getReadinessGate({ payload: { issueKey: 'MC-62' }, context: {} });
    if (!result.ok) throw new Error('expected ok');
    return result.data;
  }

  it('parses one-line and table-row declarations verbatim', () => {
    const d = parseRunbookDeclarations({
      pageId: '1',
      title: 'RB',
      webuiPath: null,
      text: 'Recovery owner\nPayments SRE\nLast reviewed\n2 Nov 2026\nSecurity controls preserved: MFA',
    });
    expect(d.owner).toEqual({ value: 'Payments SRE', excerpt: 'Recovery owner | Payments SRE' });
    expect(d.lastReviewed?.value).toBe('2026-11-02');
    expect(d.controlsPreserved[0]?.controls).toEqual(['MFA']);
  });

  it('placeholders, emails and keyword-only lines are not declarations', () => {
    const d = parseRunbookDeclarations({
      pageId: '1',
      title: 'RB',
      webuiPath: null,
      text: 'Recovery owner: TBD\nRunbook owner: someone@example.com\nThis step uses MFA.\nSecurity controls preserved: yes',
    });
    expect(d.owner).toBeNull();
    expect(d.controlsPreserved).toEqual([]);
  });

  it('MC-62 stays BLOCKED even with every declaration present', async () => {
    const gate = await gateFor(runbook(`Related change: MC-62\n${DECLARED}`));
    expect(gate.verdict).toBe('BLOCKED');
    expect(gate.inputs.find((i) => i.id === 'ownership')!.status).toBe('clean');
  });

  it('declared owner + recent review + documented controls + resolved retest is READY', async () => {
    const gate = await gateFor(runbook(DECLARED, 'Restart the sign-in service.'));
    expect(gate.verdict).toBe('READY');
    expect(gate.missingForReady).toEqual([]);
    const own = gate.inputs.find((i) => i.id === 'ownership')!;
    expect(own.summary).toMatch(/not identity-verified/);
    expect(own.evidence.map((e) => e.excerpt)).toContain('Recovery owner: Identity SRE');
    expect(own.policy).toMatch(/180 days/);
    const sec = gate.inputs.find((i) => i.id === 'security')!;
    expect(sec.status).toBe('clean');
    expect(sec.evidence[0]!.excerpt).toBe(
      'Security controls preserved: MFA and break-glass procedure',
    );
  });

  it('a stale declared owner is NEEDS REVIEW', async () => {
    const stale = DECLARED.replace('2026-10-01', '2025-01-15');
    const gate = await gateFor(runbook(stale, 'Restart the sign-in service.'));
    expect(gate.verdict).toBe('NEEDS REVIEW');
    expect(gate.inputs.find((i) => i.id === 'ownership')!.status).toBe('review');
    expect(gate.missingForReady!.join(' ')).toMatch(/Recovery owner is review/);
  });

  it('a declared owner without a review date is NEEDS REVIEW', async () => {
    const gate = await gateFor(
      runbook(DECLARED.replace('Last reviewed: 2026-10-01', ''), 'Restart the sign-in service.'),
    );
    expect(gate.inputs.find((i) => i.id === 'ownership')!.status).toBe('review');
  });

  it('ownership from contributors or teams only is not assessed', async () => {
    const text =
      'Contributors: Identity SRE\nTeam: Identity SRE\nPage owner: Identity SRE\nLast reviewed: 2026-10-01\nSecurity controls preserved: MFA';
    const gate = await gateFor(runbook(text, 'Restart the sign-in service.'));
    expect(gate.verdict).toBe('NEEDS REVIEW');
    expect(gate.inputs.find((i) => i.id === 'ownership')!.status).toBe('not-assessed');
    expect(gate.uncertainty.map((u) => u.input)).toContain('ownership');
    // Team-membership candidates alongside declarations still never count.
    const withTeams = evaluateReadinessGate(
      inputs({
        ownership: {
          status: 'read',
          candidates: [{ kind: 'team-membership', sourceLabel: 'Team member', verified: true }],
          runbooks: [parseRunbookDeclarations({ pageId: '1', title: 'RB', webuiPath: null, text })],
        },
      }),
      AT,
    );
    expect(withTeams.inputs.find((i) => i.id === 'ownership')!.status).toBe('not-assessed');
  });

  it('a security keyword alone stays review, never clean', async () => {
    const text = 'Recovery owner: Identity SRE\nLast reviewed: 2026-10-01';
    const gate = await gateFor(runbook(text));
    const sec = gate.inputs.find((i) => i.id === 'security')!;
    expect(sec.status).toBe('review');
    expect(gate.verdict).not.toBe('READY');
  });

  it('a stated bypassed control is BLOCKED', async () => {
    const gate = await gateFor(
      runbook(`${DECLARED}\nSecurity controls bypassed: MFA`, 'Restart the sign-in service.'),
    );
    expect(gate.verdict).toBe('BLOCKED');
  });

  it('no runbook text means both declaration inputs are not assessed', () => {
    const d = declarationInputs(null);
    expect(d.ownership.status).toBe('not-assessed');
    expect(d.security.status).toBe('not-assessed');
  });

  it('observeRunbooks hands back the runbooks the engine saw, unchanged result', () => {
    const seen: RunbookEvidence[][] = [];
    const engine = {
      extractChangeSubjects: () => [],
      searchTermsForSubjects: () => [],
      analyzeChange: (c: ChangeEvidence, r: RunbookEvidence[], at: string) =>
        analyzeChange(c, r, at),
    };
    const rb = runbook(DECLARED);
    const out = observeRunbooks(engine, (r) => seen.push(r)).analyzeChange(change(), [rb], AT);
    expect(seen).toEqual([[rb]]);
    expect(out).toEqual(analyzeChange(change(), [rb], AT));
  });
});
