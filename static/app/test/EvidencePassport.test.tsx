import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { EvidencePassport } from '@shared/passport/types';
import {
  EvidencePassportPage,
  PassportReport,
  type PassportCall,
} from '../src/components/passport/EvidencePassport';

/** Synthetic record: shapes only, not a live result. */
const RECORD: EvidencePassport = {
  kind: 'evidence-passport',
  schemaVersion: 1,
  id: 'pp-0123456789abcdef01234567',
  origin: 'demo',
  synthetic: true,
  originLabel: 'Synthetic: includes demo content. Rehearsal outcomes are modelled, not observed.',
  change: {
    key: 'MC-62',
    summary: 'Retire LegacyAuth',
    browsePath: '/browse/MC-62',
    updated: null,
    readAt: '2026-11-10T09:30:00.000Z',
  },
  analysis: {
    status: 'findings',
    notAssessedReason: null,
    analyzedAt: '2026-11-10T09:30:00.000Z',
    pagesFound: 1,
    pagesRead: 1,
    pagesSkipped: 0,
  },
  runbookEvidence: [
    {
      pageId: '98305',
      title: 'RB-AUTH-01',
      webuiPath: null,
      stepSource: 'ordered-list',
      quotedSteps: [{ order: 3, quote: 'Fail over to LegacyAuth.' }],
    },
  ],
  findings: [
    {
      id: 'MC-62:98305:3:legacyauth',
      confidence: 'confirmed',
      pageId: '98305',
      pageTitle: 'RB-AUTH-01',
      stepOrder: 3,
      subject: 'LegacyAuth',
      explanation: 'Step 3 depends on LegacyAuth, which the change retires.',
      evidence: [],
    },
  ],
  teamworkGraph: { status: 'not-assessed', reason: 'Not read.', sections: {} },
  readiness: { status: 'not-assessed', verdict: 'NOT ASSESSED', reasons: [] },
  rehearsals: [],
  omittedRuns: [],
  timestamps: {
    createdAt: '2026-11-11T08:00:00.000Z',
    changeReadAt: '2026-11-10T09:30:00.000Z',
    analyzedAt: '2026-11-10T09:30:00.000Z',
  },
  contentHash: 'a'.repeat(64),
};

function fakeCall(responses: Record<string, unknown>) {
  return vi.fn(async (key: string) => ({
    ok: true,
    data: responses[key],
  })) as unknown as PassportCall & ReturnType<typeof vi.fn>;
}

describe('EvidencePassport', () => {
  it('report shows quoted steps, not-assessed verdict and the synthetic label', () => {
    render(<PassportReport record={RECORD} />);
    expect(screen.getByText(/Step 3: Fail over to LegacyAuth\./)).toBeInTheDocument();
    expect(screen.getAllByText('NOT ASSESSED').length).toBeGreaterThan(0);
    expect(screen.getByText('Synthetic')).toBeInTheDocument();
  });

  it('storage off: shows the not-enabled state and no create button', async () => {
    const call = fakeCall({
      listPassports: {
        status: 'UNAVAILABLE',
        detail: 'Storage is not enabled. Nothing was saved.',
      },
    });
    render(<EvidencePassportPage issueKey="MC-62" call={call} />);
    expect(
      await screen.findByText('Storage is not enabled. Nothing was saved.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create passport/ })).toBeNull();
  });

  it('empty list, create, then verify shows the server result', async () => {
    const call = fakeCall({
      listPassports: { status: 'OK', passports: [] },
      createPassport: { status: 'OK', passport: RECORD },
      verifyPassport: {
        status: 'OK',
        verification: {
          result: 'mismatch',
          hashMatches: false,
          rehearsals: [],
          problems: ['The content hash does not match the record.'],
          checkedAt: '2026-11-11T09:00:00.000Z',
        },
      },
    });
    render(<EvidencePassportPage issueKey="MC-62" call={call} />);
    expect(await screen.findByText('No passports yet')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Create passport for MC-62' }));
    expect(call).toHaveBeenCalledWith('createPassport', { issueKey: 'MC-62' });
    await userEvent.click(await screen.findByRole('button', { name: 'Verify' }));
    expect(await screen.findByText('Mismatch')).toBeInTheDocument();
    expect(screen.getByText('The content hash does not match the record.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Download JSON' })).toBeInTheDocument();
  });

  it('shows an error with retry when the list fails', async () => {
    const call = vi.fn(async () => ({
      ok: false,
      error: { code: 'UPSTREAM_ERROR', message: 'Could not reach the ScenarioForge backend.' },
    })) as unknown as PassportCall;
    render(<EvidencePassportPage issueKey={null} call={call} />);
    expect(
      await screen.findByText('Could not reach the ScenarioForge backend.'),
    ).toBeInTheDocument();
  });
});
