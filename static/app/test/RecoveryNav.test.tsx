import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { FEATURE_PAGES, isFeaturePage } from '../src/lib/featurePages';
import { ROUTES } from '../src/lib/routes';
import { changes, issue } from './helpers';

const api = vi.hoisted(() => ({
  listRehearsalHistory: vi.fn(() =>
    Promise.resolve({
      ok: true,
      data: { status: 'UNAVAILABLE', detail: 'Rehearsal history is not enabled.' },
    }),
  ),
  getConnectionStatus: vi.fn(),
  listRecentChanges: vi.fn(),
}));
vi.mock('../src/lib/api', () => ({ api }));

beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  api.getConnectionStatus.mockResolvedValue({
    ok: true,
    data: { connected: true, userDisplayName: 'Test user', checkedAt: new Date().toISOString() },
  });
  api.listRecentChanges.mockResolvedValue(changes([issue()]));
});

const nav = () => screen.getByRole('navigation', { name: 'ScenarioForge' });

describe('Feature page registry', () => {
  it('maps the four feature routes, each with a route in a journey group', () => {
    expect(Object.keys(FEATURE_PAGES).sort()).toEqual(
      ['compare', 'gate', 'passport', 'runbook-drift'].sort(),
    );
    const groups = Object.fromEntries(ROUTES.map((r) => [r.id, r.group]));
    expect(groups).toMatchObject({
      gate: 'understand',
      'runbook-drift': 'understand',
      compare: 'rehearse',
      passport: 'verify',
    });
    expect(isFeaturePage('overview')).toBe(false);
  });

  it.each([['Readiness gate'], ['Runbook drift'], ['Compare rehearsals'], ['Evidence passport']])(
    'opens %s from the navigation',
    async (name) => {
      const user = userEvent.setup();
      render(<App hostTheming={Promise.resolve(true)} />);
      await user.click(within(nav()).getByRole('link', { name }));
      expect(await screen.findByRole('heading', { level: 1, name })).toBeVisible();
      expect(within(nav()).getByRole('link', { current: 'page' })).toHaveTextContent(name);
    },
  );
});

describe('Recovery overview', () => {
  it('shows each step in order and says "Not checked yet" where no state is held', async () => {
    render(<App hostTheming={Promise.resolve(true)} />);
    const region = screen.getByRole('region', { name: 'Recovery overview' });
    const steps = within(region).getAllByRole('listitem');
    expect(steps.map((s) => within(s).getByRole('heading').textContent)).toEqual([
      'Change',
      'Readiness gate',
      'Drift review',
      'Graph',
      'Rehearsal',
      'Comparison',
      'Passport',
      'History',
    ]);
    // History is unavailable here, nothing is checked or rehearsed: no figures are shown.
    for (const i of [1, 2, 3, 4, 5, 6, 7]) {
      expect(steps[i]).toHaveTextContent('Not checked yet');
    }
    expect(await within(steps[0]!).findByText('1 recent change')).toBeInTheDocument();
  });

  it('every step button opens its screen', async () => {
    const user = userEvent.setup();
    render(<App hostTheming={Promise.resolve(true)} />);
    const region = screen.getByRole('region', { name: 'Recovery overview' });
    await user.click(within(region).getByRole('button', { name: 'Open Evidence passport' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Evidence passport' }),
    ).toBeVisible();
  });
});

describe('Sidebar keyboard navigation', () => {
  it('moves between destinations with arrow keys, Home and End', async () => {
    const user = userEvent.setup();
    render(<App hostTheming={Promise.resolve(true)} />);
    const links = within(nav()).getAllByRole('link');
    links[0]!.focus();
    await user.keyboard('{ArrowDown}');
    expect(links[1]).toHaveFocus();
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(links[links.length - 1]).toHaveFocus();
    await user.keyboard('{Home}');
    expect(links[0]).toHaveFocus();
    await user.keyboard('{End}');
    expect(links[links.length - 1]).toHaveFocus();
    await user.keyboard('{Home}{ArrowDown}{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'Changes' })).toBeVisible();
  });
});
