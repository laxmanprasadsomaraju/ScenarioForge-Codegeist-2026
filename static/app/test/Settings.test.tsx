import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { rovo } from '@forge/bridge';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MANIFEST_SCOPES } from '@shared/environment';
import { SettingsPage } from '../src/pages/Settings';
import { AskRovo } from '../src/components/AskRovo';
import { renderInApp } from './helpers';
import { recordTwgCheck, resetTwgCheck } from '../src/lib/sourceChecks';

const api = vi.hoisted(() => ({
  getConnectionStatus: vi.fn(),
  listRehearsalHistory: vi.fn(),
}));
vi.mock('../src/lib/api', () => ({ api }));

beforeEach(() => {
  resetTwgCheck();
  vi.mocked(rovo.isEnabled).mockResolvedValue(false);
  api.getConnectionStatus.mockResolvedValue({
    ok: true,
    data: { connected: true, userDisplayName: 'Test user', checkedAt: new Date().toISOString() },
  });
  api.listRehearsalHistory.mockResolvedValue({
    ok: true,
    data: {
      status: 'UNAVAILABLE',
      detail: 'Rehearsal history is not enabled in this environment.',
    },
  });
});

describe('Settings', () => {
  it('lists exactly the declared scopes and claims nothing more', async () => {
    renderInApp(<SettingsPage />);
    const table = screen.getByRole('table', { name: 'Permissions' });
    const scopes = within(table)
      .getAllByRole('rowheader')
      .map((c) => c.textContent);
    expect(scopes).toEqual(MANIFEST_SCOPES.map((s) => s.scope));
    // storage:app is requested in this build (flag-gated at runtime), so it is
    // a table row and never also shown as not granted.
    expect(within(table).getByText('storage:app')).toBeInTheDocument();
    expect(screen.queryByText(/not granted, so saving rehearsal history/)).toBeNull();
  });

  it('does not claim a fixed AI state it cannot read, and reports history from the environment', async () => {
    renderInApp(<SettingsPage />);
    const ai = screen.getByRole('region', { name: 'AI availability' });
    expect(within(ai).getByText('Set by the app owner; cannot be read here')).toBeInTheDocument();
    expect(within(ai).queryByText('Not enabled in this environment')).toBeNull();
    expect(within(ai).getByText(/No AI model is called to make a finding/)).toBeInTheDocument();
    expect(within(ai).queryByRole('checkbox')).toBeNull();
    expect(within(ai).queryByRole('switch')).toBeNull();
    const history = screen.getByRole('region', { name: 'Rehearsal history and retention' });
    expect(await within(history).findByText('Not enabled in this environment')).toBeInTheDocument();
    expect(within(history).getByText('Nothing is stored, so nothing is retained.')).toBeVisible();
  });

  it('shows retention limits when history is stored', async () => {
    api.listRehearsalHistory.mockResolvedValue({
      ok: true,
      data: { status: 'OK', items: [], pruned: [] },
    });
    renderInApp(<SettingsPage />);
    const history = screen.getByRole('region', { name: 'Rehearsal history and retention' });
    expect(await within(history).findByText('Saved on this site')).toBeInTheDocument();
    expect(within(history).getByText(/kept for 90 days/)).toBeInTheDocument();
  });

  it('has no milestone codes', async () => {
    renderInApp(<SettingsPage />);
    await screen.findByText('Test user');
    expect(document.body.textContent).not.toMatch(/\bM[0-9]{1,2}\b/);
  });
});

describe('Ask the investigator', () => {
  it('renders nothing when Rovo is not enabled', async () => {
    render(<AskRovo agent="investigator" prompt="Why?" />);
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('renders nothing when the bridge rejects', async () => {
    vi.mocked(rovo.isEnabled).mockRejectedValue(new Error('no bridge'));
    render(<AskRovo agent="investigator" prompt="Why?" />);
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('opens the investigator with the prompt when Rovo is enabled', async () => {
    vi.mocked(rovo.isEnabled).mockResolvedValue(true);
    const user = userEvent.setup();
    render(<AskRovo agent="investigator" prompt="Why?" />);
    await user.click(await screen.findByRole('button', { name: 'Ask the investigator' }));
    expect(rovo.open).toHaveBeenCalledWith({
      type: 'forge',
      agentKey: 'recovery-investigator',
      agentName: 'Recovery Investigator',
      prompt: 'Why?',
    });
  });
});

describe('Settings: Teamwork Graph status follows real checks', () => {
  const sources = async () => screen.findByRole('table', { name: 'Connected sources' });
  const configured = () =>
    api.getConnectionStatus.mockResolvedValue({
      ok: true,
      data: {
        connected: true,
        userDisplayName: 'Test user',
        checkedAt: new Date().toISOString(),
        teamworkGraph: 'configured',
      },
    });

  it('configured but not used yet: Available, checked when used (never Connected)', async () => {
    configured();
    renderInApp(<SettingsPage />);
    const t = await sources();
    expect(
      await within(t).findByRole('row', { name: /^Teamwork Graph Available, checked when used/ }),
    ).toBeTruthy();
  });

  it('after the Teamwork Graph view connected in this tab: Connected', async () => {
    configured();
    recordTwgCheck({ status: 'connected', connectivity: 'ok', at: '2026-11-18T09:15:00.000Z' });
    renderInApp(<SettingsPage />);
    const t = await sources();
    expect(await within(t).findByRole('row', { name: /^Teamwork Graph Connected/ })).toBeTruthy();
    expect(within(t).getByText(/Checked in the Teamwork Graph view at 09:15 UTC/)).toBeTruthy();
  });

  it('Jira Service Management is described as a Jira field, not a connection', async () => {
    renderInApp(<SettingsPage />);
    const t = await sources();
    expect(
      within(t).getByRole('row', { name: /^Jira Service Management Read through Jira/ }),
    ).toBeTruthy();
  });

  it('the permissions section says requested, never granted', () => {
    renderInApp(<SettingsPage />);
    expect(screen.getByText(/requested is not shown as\s+granted/)).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Requested scope' })).toBeTruthy();
  });
});
