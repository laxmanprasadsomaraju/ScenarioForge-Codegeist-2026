import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { authBackupRetiredScenario as DEMO } from '@shared/simulation/scenarios/authBackupRetired';
import { runTwin, TWIN_PRESETS } from '@shared/simulation/twin';
import { api } from '../src/lib/api';
import { TwinSetup } from '../src/components/simulation/TwinSetup';
import { SimulationsPage } from '../src/pages/Simulations';
import { renderInApp } from './helpers';

vi.mock('../src/lib/api', () => ({
  api: {
    getConnectionStatus: vi.fn(),
    listRecentChanges: vi.fn(),
    saveRehearsalRun: vi.fn(),
  },
}));

const save = vi.mocked(api.saveRehearsalRun);

afterEach(() => vi.clearAllMocks());

describe('TwinSetup', () => {
  it('is offered on the synthetic rehearsal briefing', () => {
    renderInApp(<SimulationsPage />);
    expect(screen.getByRole('region', { name: 'Recovery digital twin' })).toBeInTheDocument();
  });

  it('plays the baseline preset path, scores it and saves through the history path', async () => {
    save.mockResolvedValue({ ok: true, data: { status: 'SAVED', id: 'r1', pruned: 0 } } as never);
    const user = userEvent.setup();
    renderInApp(<TwinSetup />);
    await user.click(screen.getByRole('button', { name: 'Play preset path' }));

    const result = screen.getByRole('region', { name: 'Digital twin score' });
    expect(within(result).getByText('Objectives missed')).toBeInTheDocument();
    const preset = TWIN_PRESETS[0]!;
    const expected = runTwin({ presetId: preset.id }, preset.presetPath, preset.defaultSeed);
    expect(screen.getByTestId('twin-replay-hash')).toHaveTextContent(expected.replayHash);
    expect(await screen.findByText('Saved to your rehearsal history.')).toBeInTheDocument();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        source: {
          kind: 'demo',
          scenarioId: DEMO.id,
          twin: { presetId: preset.id, injections: preset.injections, seed: preset.defaultSeed },
        },
      }),
    );
  });

  it('the fixed-runbook preset meets every objective', async () => {
    save.mockResolvedValue({ ok: true, data: { status: 'SAVED', id: 'r2', pruned: 0 } } as never);
    const user = userEvent.setup();
    renderInApp(<TwinSetup />);
    await user.selectOptions(screen.getByLabelText('Preset'), 'mc62-fixed-runbook');
    expect(screen.getByLabelText('Security conflict')).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Play preset path' }));
    expect(screen.getByText('All objectives met')).toBeInTheDocument();
    expect(screen.getByText('Preserved')).toBeInTheDocument();
  });

  it('lets the commander make the MFA branch decision in the rehearsal', async () => {
    const user = userEvent.setup();
    renderInApp(<TwinSetup />);
    await user.selectOptions(screen.getByLabelText('Preset'), 'mc62-fixed-runbook');
    await user.click(screen.getByRole('button', { name: 'Run twin' }));
    const options = () => within(screen.getByRole('list', { name: 'Your options' }));
    await user.click(options().getByRole('button', { name: /^Follow RB-AUTH-01/ }));
    expect(options().getByRole('button', { name: /^Disable MFA enforcement/ })).toBeInTheDocument();
    expect(options().getByRole('button', { name: /^Use the break-glass MFA/ })).toBeInTheDocument();
  });
});
