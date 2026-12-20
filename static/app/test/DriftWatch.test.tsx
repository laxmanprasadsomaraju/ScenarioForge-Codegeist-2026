import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ApiResult } from '@shared/api';
import type { CheckRehearsalDriftResponse, DriftReport } from '@shared/drift/types';
import { DriftWatch } from '../src/components/drift/DriftWatch';

/** Synthetic report: shapes only, not a live result. */
const REPORT: DriftReport = {
  runId: 'session-run00001',
  changeKey: 'MC-62',
  findingId: 'MC-62:98305:3:legacyauth',
  rehearsedAt: '2026-11-10T12:00:00.000Z',
  checkedAt: '2026-11-17T09:00:00.000Z',
  overall: 'verified-drift',
  items: [
    {
      id: 'runbook-step',
      label: 'Runbook step 3',
      classification: 'verified-drift',
      explanation: 'Step 3 no longer refers to LegacyAuth, which the rehearsal assumed it did.',
      before: { text: 'run authctl failover --target legacyauth.', shortened: false },
      after: { text: 'run authctl failover --target nimbusid.', shortened: false },
      source: { product: 'confluence', title: 'RB-AUTH-01, step 3' },
    },
    {
      id: 'change-edited',
      label: 'Change edited since rehearsal',
      classification: 'unknown',
      explanation: 'Not checked: the last-edited time is missing.',
      source: { product: 'jira', title: 'MC-62' },
    },
  ],
  actions: [
    { kind: 'rerun-analysis', changeKey: 'MC-62' },
    { kind: 'prepare-retest', runId: 'session-run00001' },
  ],
};

const ok = (data: CheckRehearsalDriftResponse): ApiResult<CheckRehearsalDriftResponse> => ({
  ok: true,
  data,
});

describe('DriftWatch', () => {
  it('reads nothing until the check is requested', () => {
    const load = vi.fn();
    render(<DriftWatch load={load} onAction={vi.fn()} />);
    expect(load).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Check for drift' })).toBeInTheDocument();
  });

  it('shows each class in words with before and after quotes, and routes actions', async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    render(
      <DriftWatch load={async () => ok({ status: 'OK', report: REPORT })} onAction={onAction} />,
    );
    await user.click(screen.getByRole('button', { name: 'Check for drift' }));
    expect(await screen.findAllByText('Verified drift')).toHaveLength(2);
    expect(screen.getByText('Unknown')).toBeInTheDocument();
    expect(screen.getByText('run authctl failover --target legacyauth.')).toBeInTheDocument();
    expect(screen.getByText('run authctl failover --target nimbusid.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Prepare a retest' }));
    expect(onAction).toHaveBeenCalledWith({ kind: 'prepare-retest', runId: 'session-run00001' });
  });

  it('explains a synthetic demo run instead of comparing it', async () => {
    const user = userEvent.setup();
    render(<DriftWatch load={async () => ok({ status: 'NOT_APPLICABLE' })} onAction={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Check for drift' }));
    expect(await screen.findByText(/synthetic demo rehearsal/)).toBeInTheDocument();
  });

  it('shows an error with a retry', async () => {
    const user = userEvent.setup();
    const load = vi.fn(async (): Promise<ApiResult<CheckRehearsalDriftResponse>> => ({
      ok: false,
      error: { code: 'UPSTREAM_ERROR', message: 'Jira could not be read.' },
    }));
    render(<DriftWatch load={load} onAction={vi.fn()} />);
    await user.click(screen.getByRole('button', { name: 'Check for drift' }));
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(load).toHaveBeenCalledTimes(2);
  });
});
