import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App';
import { BookWithBookmarkIcon, OpenBookIcon } from '../src/components/icons';
import { GUIDES } from '../src/help/guides';
import { ROUTES, routeForPath } from '../src/lib/routes';
import { changes, issue } from './helpers';

const api = vi.hoisted(() => ({
  listRehearsalHistory: vi.fn(),
  getConnectionStatus: vi.fn(),
  listRecentChanges: vi.fn(),
  crisisStatus: vi.fn(),
  listRecoveryPages: vi.fn(),
}));
vi.mock('../src/lib/api', () => ({ api }));

function mockNarrowScreen() {
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query: string) =>
      ({
        matches: query.includes('max-width'),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList,
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  api.getConnectionStatus.mockResolvedValue({
    ok: true,
    data: { connected: true, userDisplayName: 'Test user', checkedAt: new Date().toISOString() },
  });
  api.listRecentChanges.mockResolvedValue(changes([issue()]));
  api.listRehearsalHistory.mockResolvedValue({
    ok: true,
    data: {
      status: 'UNAVAILABLE',
      detail: 'Rehearsal history is not enabled in this environment.',
    },
  });
  api.crisisStatus.mockResolvedValue({
    ok: true,
    data: {
      status: 'UNAVAILABLE',
      detail: 'Team rooms need storage that is not enabled in this environment.',
    },
  });
  api.listRecoveryPages.mockResolvedValue({
    ok: false,
    error: { code: 'UPSTREAM_ERROR', message: 'x' },
  });
});

const nav = () => screen.getByRole('navigation', { name: 'ScenarioForge' });
const helpLink = () => within(nav()).getByRole('link', { name: 'Help & Guides' });

describe('Help & Guides in the navigation', () => {
  it('is a route at /help, labelled Help & Guides, in the footer group', () => {
    const route = ROUTES.find((r) => r.id === 'help');
    expect(route).toMatchObject({ path: '/help', label: 'Help & Guides', group: 'footer' });
    expect(routeForPath('/help').id).toBe('help');
    expect(routeForPath('/help/').id).toBe('help');
  });

  it('shows a book icon that differs from the Runbooks icon', () => {
    render(
      <div>
        <span data-testid="help">
          <OpenBookIcon label="" />
        </span>
        <span data-testid="runbooks">
          <BookWithBookmarkIcon label="" />
        </span>
      </div>,
    );
    const help = screen.getByTestId('help').innerHTML;
    const runbooks = screen.getByTestId('runbooks').innerHTML;
    expect(help).toContain('svg');
    expect(help).not.toEqual(runbooks);
    render(<App hostTheming={Promise.resolve(true)} />);
    expect(within(helpLink()).queryByRole('img')).toBeNull();
    expect(helpLink().querySelector('svg')).not.toBeNull();
    const runbookIcon = within(nav()).getByRole('link', { name: 'Runbooks' }).querySelector('svg');
    expect(helpLink().querySelector('svg')!.innerHTML).not.toEqual(runbookIcon!.innerHTML);
  });

  it('opens Help, is the current page, has one h1 and moves focus to main', async () => {
    const user = userEvent.setup();
    render(<App hostTheming={Promise.resolve(true)} />);
    expect(helpLink()).not.toHaveAttribute('aria-current');
    await user.click(helpLink());
    expect(await screen.findByRole('heading', { level: 1, name: 'Help & Guides' })).toBeVisible();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(helpLink()).toHaveAttribute('aria-current', 'page');
    expect(within(nav()).getByRole('link', { current: 'page' })).toHaveTextContent('Help & Guides');
    expect(within(nav()).getByRole('link', { name: 'Settings' })).not.toHaveAttribute(
      'aria-current',
    );
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('is reachable and operable from the keyboard, after the journey and before Settings', async () => {
    const user = userEvent.setup();
    render(<App hostTheming={Promise.resolve(true)} />);
    const links = within(nav()).getAllByRole('link');
    const names = links.map((l) => l.textContent);
    expect(names.slice(-4)).toEqual([
      'Drift, coming later',
      'Evidence passport',
      'Help & Guides',
      'Settings',
    ]);
    helpLink().focus();
    expect(helpLink()).toHaveFocus();
    await user.tab();
    expect(within(nav()).getByRole('link', { name: 'Settings' })).toHaveFocus();
    await user.tab({ shift: true });
    await user.keyboard('{Enter}');
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Help & Guides' }),
    ).toBeInTheDocument();
  });

  it('keeps its name in the collapsed rail', async () => {
    const user = userEvent.setup();
    render(<App hostTheming={Promise.resolve(true)} />);
    await user.click(within(nav()).getByRole('button', { name: 'Collapse navigation' }));
    expect(document.querySelector('.shell')).toHaveAttribute('data-rail', 'true');
    expect(helpLink()).toHaveAttribute('title', 'Help & Guides');
    expect(helpLink()).toHaveAccessibleName('Help & Guides');
  });

  it('is in the mobile drawer, closes it and lands on Help', async () => {
    mockNarrowScreen();
    const user = userEvent.setup();
    render(<App hostTheming={Promise.resolve(true)} />);
    await user.click(screen.getByRole('button', { name: 'Menu' }));
    expect(nav()).toHaveAttribute('data-open', 'true');
    await user.click(helpLink());
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Help & Guides' }),
    ).toBeInTheDocument();
    expect(nav()).toHaveAttribute('data-open', 'false');
  });
});

describe('Help page behaviour inside the app', () => {
  async function openHelp() {
    const user = userEvent.setup();
    render(<App hostTheming={Promise.resolve(true)} />);
    await user.click(helpLink());
    await screen.findByRole('heading', { level: 1, name: 'Help & Guides' });
    return user;
  }

  it('opens on the index with the 16-step journey and every guide', async () => {
    await openHelp();
    expect(screen.getByRole('heading', { level: 2, name: 'Start here' })).toBeInTheDocument();
    const journey = screen
      .getByRole('heading', { name: 'The 16-step journey' })
      .closest('section')!;
    expect(within(journey).getAllByRole('listitem')).toHaveLength(16);
    const guides = within(screen.getByRole('navigation', { name: 'Guides' }));
    expect(guides.getAllByRole('link')).toHaveLength(GUIDES.length + 1); // Start here + guides
    expect(guides.getByRole('link', { current: 'page' })).toHaveTextContent('Start here');
  });

  it('opens a guide from the list, marks it current and focuses its heading', async () => {
    const user = await openHelp();
    const guides = within(screen.getByRole('navigation', { name: 'Guides' }));
    await user.click(guides.getByRole('link', { name: 'Recovery Rehearsals' }));
    const heading = await screen.findByRole('heading', { level: 2, name: 'Recovery Rehearsals' });
    expect(heading).toHaveFocus();
    expect(guides.getByRole('link', { name: 'Recovery Rehearsals' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getByRole('heading', { level: 3, name: 'Steps' })).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 3, name: 'What you should see' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 3, name: 'If something goes wrong' }),
    ).toBeInTheDocument();
    // Walk forward and back with the pager.
    await user.click(screen.getByRole('link', { name: /^Next: Recovery Digital Twin/ }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Recovery Digital Twin' }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: /^Previous: Recovery Rehearsals/ }));
    expect(
      await screen.findByRole('heading', { level: 2, name: 'Recovery Rehearsals' }),
    ).toBeInTheDocument();
  });

  it('filters guides while typing, announces the count, and clears', async () => {
    const user = await openHelp();
    const guides = within(screen.getByRole('navigation', { name: 'Guides' }));
    const search = screen.getByRole('searchbox', { name: 'Search the guides' });
    const status = () => document.querySelector('.help-count')!;
    expect(status()).toHaveAttribute('role', 'status');
    expect(status()).toHaveTextContent('');

    await user.type(search, 'Session ID');
    expect(status().textContent).toMatch(new RegExp(`^\\d+ of ${GUIDES.length} guides match`));
    expect(guides.getByRole('link', { name: 'History & Session IDs' })).toBeInTheDocument();
    expect(
      guides.queryByRole('link', { name: 'Settings, Permissions & Troubleshooting' }),
    ).toBeNull();
    expect(guides.queryByRole('link', { name: 'Start here' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(search).toHaveValue('');
    expect(guides.getAllByRole('link')).toHaveLength(GUIDES.length + 1);
  });

  it('shows an empty state with a clear button and clears with Escape', async () => {
    const user = await openHelp();
    const search = screen.getByRole('searchbox', { name: 'Search the guides' });
    await user.type(search, 'zzzzqqqq');
    expect(document.querySelector('.help-count')).toHaveTextContent('No guides match');
    expect(screen.getByText(/No guide mentions that/)).toBeInTheDocument();
    expect(
      within(screen.getByRole('navigation', { name: 'Guides' })).queryAllByRole('link'),
    ).toHaveLength(0);
    await user.keyboard('{Escape}');
    expect(search).toHaveValue('');
    expect(screen.queryByText(/No guide mentions that/)).toBeNull();
  });

  it('uses a labelled picker instead of the list on a narrow screen', async () => {
    mockNarrowScreen();
    const user = userEvent.setup();
    render(<App hostTheming={Promise.resolve(true)} />);
    await user.click(screen.getByRole('button', { name: 'Menu' }));
    await user.click(helpLink());
    await screen.findByRole('heading', { level: 1, name: 'Help & Guides' });
    expect(screen.queryByRole('navigation', { name: 'Guides' })).toBeNull();
    const picker = screen.getByRole('combobox', { name: 'Guide' });
    expect(within(picker).getAllByRole('option')).toHaveLength(GUIDES.length + 1);
    await user.selectOptions(picker, 'history');
    expect(
      await screen.findByRole('heading', { level: 2, name: 'History & Session IDs' }),
    ).toBeInTheDocument();
    expect(picker).toHaveValue('history');
  });
});
