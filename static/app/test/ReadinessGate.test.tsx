import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GetReadinessGateResponse } from '@shared/readiness/types';
import { ReadinessGatePage, ReadinessGatePanel } from '../src/components/gate';

const api = vi.hoisted(() => ({ getReadinessGate: vi.fn() }));
vi.mock('../src/lib/api', () => ({ api }));

/** Synthetic gate result shaped like the MC-62 verdict. */
const BLOCKED: GetReadinessGateResponse = {
  issueKey: 'MC-62',
  verdict: 'BLOCKED',
  reasons: ['Runbook gaps: 1 Confirmed runbook gap.'],
  inputs: [
    {
      id: 'analysis',
      title: 'Runbook gaps',
      status: 'blocking',
      summary: '1 Confirmed runbook gap.',
      policy: 'No Confirmed or Suspected runbook gap in the runbooks read for this change.',
      evidence: [
        {
          label: '[DEMO] RB-AUTH-01 Customer sign-in recovery, step 3 (Confirmed)',
          excerpt: 'run authctl failover --target legacyauth.',
        },
      ],
    },
    {
      id: 'ownership',
      title: 'Recovery owner',
      status: 'not-assessed',
      summary: 'No verified recovery-owner source is connected.',
      policy:
        'Every runbook read declares a recovery owner. Declared in runbook, not identity-verified.',
      evidence: [],
    },
  ],
  uncertainty: [
    {
      input: 'ownership',
      title: 'Recovery owner',
      reason: 'No verified recovery-owner source is connected.',
    },
  ],
  recommendedActions: ['Update the runbook steps named by the Confirmed gaps.'],
  missingForReady: ['Recovery owner is not assessed. Required: a declared recovery owner.'],
  evaluatedAt: '2026-11-18T10:00:00.000Z',
  aiAssisted: false,
};

beforeEach(() => api.getReadinessGate.mockReset());

describe('ReadinessGatePanel', () => {
  it('shows verdict, evidence, uncertainty and actions', async () => {
    api.getReadinessGate.mockResolvedValue({ ok: true, data: BLOCKED });
    render(<ReadinessGatePanel issueKey="MC-62" />);
    expect(await screen.findByText('BLOCKED')).toBeInTheDocument();
    expect(api.getReadinessGate).toHaveBeenCalledWith({ issueKey: 'MC-62' });
    expect(screen.getByText(/RB-AUTH-01 Customer sign-in recovery, step 3/)).toBeInTheDocument();
    expect(screen.getByText('run authctl failover --target legacyauth.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Uncertainty' })).toHaveTextContent('Recovery owner');
    expect(screen.getByText(/Update the runbook steps/)).toBeInTheDocument();
    expect(screen.getAllByText('Not assessed').length).toBeGreaterThan(0);
    expect(screen.getByRole('region', { name: 'Missing for READY' })).toHaveTextContent(
      'Recovery owner is not assessed',
    );
    expect(screen.getAllByText(/Policy for clean:/).length).toBe(2);
    expect(screen.getAllByText(/not identity-verified\./).length).toBeGreaterThan(1);
  });

  it('shows the loading state, then an error with retry', async () => {
    api.getReadinessGate.mockResolvedValueOnce({
      ok: false,
      error: { code: 'UPSTREAM_ERROR', message: 'Down.' },
    });
    render(<ReadinessGatePanel issueKey="MC-62" />);
    expect(screen.getByRole('status')).toHaveTextContent('Evaluating readiness gate');
    expect(await screen.findByText('Down.')).toBeInTheDocument();
    api.getReadinessGate.mockResolvedValueOnce({ ok: true, data: BLOCKED });
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('BLOCKED')).toBeInTheDocument();
  });

  it('shows the empty state without a change and does not call the resolver', () => {
    render(<ReadinessGatePage issueKey={null} />);
    expect(screen.getByText('No change selected')).toBeInTheDocument();
    expect(api.getReadinessGate).not.toHaveBeenCalled();
  });
});
