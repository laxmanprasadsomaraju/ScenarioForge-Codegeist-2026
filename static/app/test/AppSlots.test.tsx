import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_SLOTS } from '../src/features/slots';
import { loneChangeGraph, mc62Graph } from './fixtures/impactGraph';

/** Orchestrator wiring: the real slot components over mocked resolvers. */

const api = vi.hoisted(() => ({
  listRehearsalHistory: vi.fn(),
  checkRehearsalDrift: vi.fn(),
  getChangeImpact: vi.fn(),
  getRehearsalRun: vi.fn(),
}));
vi.mock('../src/lib/api', () => ({ api }));

const run = (id: string, changeKey?: string) => ({
  run: {
    id,
    kind: 'run',
    completedAt: '2026-11-16T11:00:00.000Z',
    scenarioId: 's',
    scenarioVersion: 1,
    metCount: 4,
    totalCount: 4,
    digest: 'd',
    ...(changeKey ? { changeKey } : {}),
  },
  retests: [],
});

beforeEach(() => {
  api.listRehearsalHistory.mockReset();
  api.checkRehearsalDrift.mockReset();
  api.getChangeImpact.mockReset();
  api.getRehearsalRun.mockReset();
});

describe('Drift screen', () => {
  const Drift = APP_SLOTS.drift!;

  it('lists only rehearsals built from a real change and checks the chosen one on demand', async () => {
    const user = userEvent.setup();
    api.listRehearsalHistory.mockResolvedValue({
      ok: true,
      data: {
        status: 'OK',
        items: [run('session-run00001', 'MC-62'), run('session-demo0001')],
        pruned: [],
      },
    });
    api.checkRehearsalDrift.mockResolvedValue({ ok: true, data: { status: 'NOT_FOUND' } });
    render(<Drift />);
    const button = await screen.findByRole('button', { name: /MC-62, 4 of 4 met/ });
    expect(screen.queryAllByRole('button', { name: /of 4 met/ })).toHaveLength(1);
    expect(api.checkRehearsalDrift).not.toHaveBeenCalled();
    await user.click(button);
    expect(api.checkRehearsalDrift).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Check for drift' }));
    await waitFor(() =>
      expect(api.checkRehearsalDrift).toHaveBeenCalledWith({ runId: 'session-run00001' }),
    );
  });

  it('says so when History is not enabled, and never checks anything', async () => {
    api.listRehearsalHistory.mockResolvedValue({
      ok: true,
      data: {
        status: 'UNAVAILABLE',
        detail: 'Rehearsal history is not enabled in this environment.',
      },
    });
    render(<Drift />);
    expect(await screen.findByText(/not enabled in this environment/)).toBeTruthy();
    expect(api.checkRehearsalDrift).not.toHaveBeenCalled();
  });

  it('shows an empty state when no rehearsal came from a real change', async () => {
    api.listRehearsalHistory.mockResolvedValue({
      ok: true,
      data: { status: 'OK', items: [run('session-demo0001')], pruned: [] },
    });
    render(<Drift />);
    expect(await screen.findByText('No rehearsal to check yet')).toBeTruthy();
  });
});

describe('Impact graph slot', () => {
  const Impact = APP_SLOTS.impactGraph!;

  it('computes the impact from the page graph: no second server call', async () => {
    render(<Impact changeKey="MC-62" graph={mc62Graph()} />);
    expect(
      await screen.findByRole('heading', { name: 'Recovery paths this change reaches' }),
    ).toBeTruthy();
    expect(api.getChangeImpact).not.toHaveBeenCalled();
  });

  it('keeps the text paths, Not assessed reasons and Teamwork Graph status as the accessible fallback', () => {
    render(<Impact changeKey="MC-62" graph={mc62Graph({ demo: true })} />);
    expect(screen.getByRole('heading', { name: 'The same paths as text' })).toBeTruthy();
    expect(screen.getAllByText(/Inferred \(synthetic\)/).length).toBeGreaterThan(0);
    expect(screen.getByText(/basis e3/, { selector: 'li' })).toBeTruthy();
    expect(screen.getByText('No team source is connected yet.', { selector: 'li' })).toBeTruthy();
    expect(
      screen.getByText('Teamwork Graph: not used in Recovery Impact. See the Teamwork Graph tab.'),
    ).toBeTruthy();
  });

  it('says so instead of drawing an empty graph when nothing is reached', () => {
    render(<Impact changeKey="MC-62" graph={loneChangeGraph()} />);
    expect(screen.getByText(/Nothing to draw/)).toBeTruthy();
    expect(
      screen.getByText('No recovery path is reached from MC-62 in the evidence read.'),
    ).toBeTruthy();
  });

  it('shows an error, never an empty graph, when the change is not on the graph', () => {
    const graph = { ...mc62Graph(), changeKey: 'MC-99' };
    render(<Impact changeKey="MC-99" graph={graph} />);
    expect(screen.getByText(/could not be traced/)).toBeTruthy();
    expect(screen.queryByRole('group', { name: /Impact graph/ })).toBeNull();
  });
});

describe('integration review fixes', () => {
  const Drift = APP_SLOTS.drift!;
  const report = {
    runId: 'session-run00001',
    changeKey: 'MC-62',
    findingId: 'MC-62:98305:3:legacyauth',
    rehearsedAt: '2026-11-10T12:00:00.000Z',
    checkedAt: '2026-11-17T09:00:00.000Z',
    overall: 'verified-drift',
    items: [],
    actions: [{ kind: 'prepare-retest', runId: 'session-run00001' }],
  };

  it('never offers or sends a run id that does not have the Session ID shape', async () => {
    api.listRehearsalHistory.mockResolvedValue({
      ok: true,
      data: {
        status: 'OK',
        items: [run('bad id/../x', 'MC-62'), run('short', 'MC-62')],
        pruned: [],
      },
    });
    render(<Drift />);
    expect(await screen.findByText('No rehearsal to check yet')).toBeTruthy();
    expect(api.checkRehearsalDrift).not.toHaveBeenCalled();
  });

  it("prepare-retest opens the same run's saved report, where its retest starts", async () => {
    const user = userEvent.setup();
    api.listRehearsalHistory.mockResolvedValue({
      ok: true,
      data: { status: 'OK', items: [run('session-run00001', 'MC-62')], pruned: [] },
    });
    api.checkRehearsalDrift.mockResolvedValue({ ok: true, data: { status: 'OK', report } });
    api.getRehearsalRun.mockResolvedValue({ ok: true, data: { status: 'NOT_FOUND' } });
    render(<Drift />);
    await user.click(await screen.findByRole('button', { name: /MC-62, 4 of 4 met/ }));
    await user.click(await screen.findByRole('button', { name: 'Check for drift' }));
    await user.click(await screen.findByRole('button', { name: 'Prepare a retest' }));
    await waitFor(() =>
      expect(api.getRehearsalRun).toHaveBeenCalledWith({ runId: 'session-run00001' }),
    );
    // Back returns to the run list with focus on its heading.
    await user.click(await screen.findByRole('button', { name: /back/i }));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('heading', { name: 'Choose a saved rehearsal' }),
      ),
    );
  });

  it('a retest action for another run is ignored', async () => {
    const user = userEvent.setup();
    api.listRehearsalHistory.mockResolvedValue({
      ok: true,
      data: { status: 'OK', items: [run('session-run00001', 'MC-62')], pruned: [] },
    });
    api.checkRehearsalDrift.mockResolvedValue({
      ok: true,
      data: {
        status: 'OK',
        report: { ...report, actions: [{ kind: 'prepare-retest', runId: 'session-other001' }] },
      },
    });
    render(<Drift />);
    await user.click(await screen.findByRole('button', { name: /MC-62, 4 of 4 met/ }));
    await user.click(await screen.findByRole('button', { name: 'Check for drift' }));
    await user.click(await screen.findByRole('button', { name: 'Prepare a retest' }));
    expect(api.getRehearsalRun).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Check again' })).toBeTruthy();
  });
});
