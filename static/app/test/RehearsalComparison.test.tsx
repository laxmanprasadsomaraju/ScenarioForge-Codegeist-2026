import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ApiResult, ListRehearsalHistoryResponse } from '@shared/api';
import type { ComparableRun, CompareRehearsalsResponse } from '@shared/comparison';
import { compareRehearsalRuns } from '@shared/comparison';
import {
  RehearsalComparisonPage,
  RehearsalComparisonView,
} from '../src/components/comparison/RehearsalComparison';

/** Synthetic runs: shapes only, not live results. */
const mk = (id: string, minutes: number, met: boolean, scenarioId = 's'): ComparableRun => ({
  runId: id,
  scenario: { id: scenarioId } as ComparableRun['scenario'],
  audit: { decisions: [], scenarioFingerprint: 'fp' },
  completedAt: '2026-11-10T12:00:00.000Z',
  evaluation: {
    sessionId: id,
    objectives: [
      { objectiveId: 'o', label: 'Restore auth', status: met ? 'met' : 'missed', explanation: '' },
    ],
    metCount: met ? 1 : 0,
    totalCount: 1,
    elapsedMinutes: minutes,
  },
});

const entry = (id: string) => ({
  run: {
    id,
    kind: 'run' as const,
    completedAt: '2026-11-10T12:00:00.000Z',
    scenarioId: 's',
    scenarioVersion: 1,
    metCount: 1,
    totalCount: 1,
    digest: 'd',
  },
  retests: [],
});

const list = (ids: string[]) => async (): Promise<ApiResult<ListRehearsalHistoryResponse>> => ({
  ok: true,
  data: { status: 'OK', items: ids.map(entry), pruned: [] },
});

describe('RehearsalComparison', () => {
  it('view shows improvements and not recorded fields', () => {
    render(<RehearsalComparisonView left={mk('a', 60, false)} right={mk('b', 30, true)} />);
    expect(screen.getByText('30 modelled min faster.')).toBeInTheDocument();
    expect(screen.getAllByText('Not recorded').length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Improvement summary')).toHaveTextContent('3 better');
  });

  it('view explains not-comparable runs and gives no direction', () => {
    render(
      <RehearsalComparisonView left={mk('a', 60, false)} right={mk('b', 30, true, 'other')} />,
    );
    expect(screen.getByRole('region', { name: 'Not like for like' })).toBeInTheDocument();
    expect(screen.getByText('The runs rehearsed different scenarios.')).toBeInTheDocument();
    expect(screen.getAllByText('Not comparable')).toHaveLength(3);
    expect(screen.queryByText('Better')).toBeNull();
    expect(screen.getByLabelText('Improvement summary')).toHaveTextContent('not like for like');
    expect(screen.getByText('30 min (modelled)')).toBeInTheDocument();
  });

  it('page shows empty state with fewer than two runs', async () => {
    render(<RehearsalComparisonPage listRuns={list(['session-a'])} compare={vi.fn()} />);
    expect(await screen.findByText('Not enough saved rehearsals to compare')).toBeInTheDocument();
  });

  it('page shows an error state when history fails', async () => {
    render(
      <RehearsalComparisonPage
        listRuns={async () => ({ ok: false, error: { code: 'UPSTREAM_ERROR', message: 'Boom' } })}
        compare={vi.fn()}
      />,
    );
    expect(await screen.findByText('Boom')).toBeInTheDocument();
  });

  it('page compares two picked runs', async () => {
    const user = userEvent.setup();
    const compare = vi.fn(async (): Promise<ApiResult<CompareRehearsalsResponse>> => ({
      ok: true,
      data: {
        status: 'OK',
        comparison: compareRehearsalRuns(mk('a', 60, false), mk('b', 30, true)),
      },
    }));
    render(
      <RehearsalComparisonPage listRuns={list(['session-b', 'session-a'])} compare={compare} />,
    );
    await user.click(await screen.findByRole('button', { name: 'Compare runs' }));
    expect(compare).toHaveBeenCalledWith({ leftRunId: 'session-a', rightRunId: 'session-b' });
    expect(await screen.findByText('30 modelled min faster.')).toBeInTheDocument();
  });
});
