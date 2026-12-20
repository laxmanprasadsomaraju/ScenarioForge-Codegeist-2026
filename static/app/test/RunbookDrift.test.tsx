import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { invoke } from '@forge/bridge';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '@shared/api';
import type { RunbookDriftReport } from '@shared/runbookDrift/types';
import {
  RunbookDriftPage,
  RunbookDriftPanel,
} from '../src/components/runbookDrift/RunbookDriftReview';

/** Synthetic report: shapes only, not a live result. */
const REPORT: RunbookDriftReport = {
  changeKey: 'MC-62',
  checkedAt: '2026-11-18T10:00:00.000Z',
  status: 'findings',
  pagesChecked: [{ pageId: '98305', title: 'RB-AUTH-01' }],
  notAssessed: [{ pageId: '9', title: 'RB-AUTH-02', reason: 'Could not be read.' }],
  findings: [
    {
      id: 'f1',
      kind: 'outdated-dependency',
      severity: 'high',
      explanation: 'Step 3 names LegacyAuth, which MC-62 will retire.',
      source: {
        pageId: '98305',
        pageTitle: 'RB-AUTH-01',
        pageWebuiPath: null,
        stepOrder: 3,
        quote: 'run authctl failover --target legacyauth',
      },
      jira: { key: 'MC-62', quote: 'We will decommission the LegacyAuth tenant.' },
      subject: { term: 'legacyauth', display: 'LegacyAuth', action: 'retire' },
      proposedCorrection: 'run authctl failover --target nimbusid',
      correctionProvenance: {
        status: 'substitution-unverified',
        checkedText: 'authctl failover --target nimbusid',
        warning:
          'Suggested edit, not verified: no source shows this command for NimbusID. Confirm with the service owner.',
      },
      aiAssisted: false,
    },
  ],
};

const WARNING =
  'Suggested edit, not verified: no source shows this command for NimbusID. Confirm with the service owner.';

const load = vi.fn(async (): Promise<ApiResult<RunbookDriftReport>> => ({
  ok: true,
  data: REPORT,
}));

afterEach(() => {
  window.sessionStorage.clear();
  vi.clearAllMocks();
});

describe('RunbookDriftPanel', () => {
  it('shows evidence, the correction and the no-write label', async () => {
    render(<RunbookDriftPanel issueKey="MC-62" load={load} />);
    expect(await screen.findByText('run authctl failover --target legacyauth')).toBeInTheDocument();
    expect(screen.getByText('run authctl failover --target nimbusid')).toBeInTheDocument();
    expect(screen.getByText('We will decommission the LegacyAuth tenant.')).toBeInTheDocument();
    expect(screen.getByText('Nothing is written to Confluence')).toBeInTheDocument();
    expect(screen.getByText(/RB-AUTH-02: Could not be read/)).toBeInTheDocument();
    expect(load).toHaveBeenCalledWith('MC-62');
  });

  it('records approve/reject locally, copies the correction, and makes no write call', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<RunbookDriftPanel issueKey="MC-62" load={load} />);
    const approve = await screen.findByRole('button', { name: 'Approve' });
    await user.click(approve);
    expect(approve).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText(/Decision recorded locally: approved/)).toBeInTheDocument();
    expect(window.sessionStorage.getItem('sf.runbookDrift.decisions.MC-62')).toContain('approved');

    await user.click(screen.getByRole('button', { name: 'Reject' }));
    expect(screen.getByText(/Decision recorded locally: rejected/)).toBeInTheDocument();
    expect(approve).toHaveAttribute('aria-pressed', 'false');

    await user.click(screen.getByRole('button', { name: 'Copy correction' }));
    expect(writeText).toHaveBeenCalledWith(`${WARNING}\nrun authctl failover --target nimbusid`);
    expect(load).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('labels an unverified substitution with a badge and warning', async () => {
    render(<RunbookDriftPanel issueKey="MC-62" load={load} />);
    expect(await screen.findByText('Suggested edit, not verified')).toBeInTheDocument();
    expect(screen.getByText(WARNING)).toBeInTheDocument();
  });

  it('shows the quoted verifying evidence for a verified correction', async () => {
    const verified = vi.fn(async (): Promise<ApiResult<RunbookDriftReport>> => ({
      ok: true,
      data: {
        ...REPORT,
        findings: [
          {
            ...REPORT.findings[0]!,
            correctionProvenance: {
              status: 'verified-from-source',
              checkedText: 'authctl failover --target nimbusid',
              evidence: {
                origin: 'runbook',
                source: {
                  pageId: '2',
                  pageTitle: 'RB-AUTH-02',
                  pageWebuiPath: null,
                  stepOrder: 1,
                  quote: 'Run authctl failover --target nimbusid.',
                },
              },
            },
          },
        ],
      },
    }));
    render(<RunbookDriftPanel issueKey="MC-62" load={verified} />);
    expect(await screen.findByText('Verified from source')).toBeInTheDocument();
    expect(screen.getByText(/Verifying evidence: RB-AUTH-02, step 1/)).toBeInTheDocument();
    expect(screen.getByText('Run authctl failover --target nimbusid.')).toBeInTheDocument();
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it('shows not assessed with the reason', async () => {
    const notAssessed = vi.fn(async (): Promise<ApiResult<RunbookDriftReport>> => ({
      ok: true,
      data: {
        ...REPORT,
        status: 'not-assessed',
        notAssessedReason: 'No runbook page could be read.',
        findings: [],
      },
    }));
    render(<RunbookDriftPanel issueKey="MC-62" load={notAssessed} />);
    expect(await screen.findByText('No runbook page could be read.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });
});

describe('RunbookDriftPage', () => {
  it('loads the entered change key', async () => {
    const user = userEvent.setup();
    render(<RunbookDriftPage load={load} />);
    await user.type(screen.getByLabelText(/Jira change key/), 'mc-62');
    await user.click(screen.getByRole('button', { name: 'Check runbooks' }));
    expect(await screen.findByText('Outdated dependency')).toBeInTheDocument();
    expect(load).toHaveBeenCalledWith('MC-62');
  });
});
