import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { APP_GUIDE_IDS as GUIDE_IDS } from '../src/help/ids';
import { rovo } from '@forge/bridge';
import { HelpPage } from '../src/pages/Help';
import { GUIDES } from '../src/help/guides';

const api = vi.hoisted(() => ({
  listRehearsalHistory: vi.fn(),
  getConnectionStatus: vi.fn(),
  crisisStatus: vi.fn(),
  listRecoveryPages: vi.fn(),
}));
vi.mock('../src/lib/api', () => ({ api }));

const router = vi.hoisted(() => ({ search: '', navigatePath: vi.fn() }));
vi.mock('../src/lib/router', () => ({
  useRouter: () => ({
    route: { id: 'help', path: '/help', label: 'Help & Guides', group: 'footer' },
    link: { kind: 'none' },
    search: router.search,
    navigate: vi.fn(),
    navigatePath: router.navigatePath,
  }),
}));

const GATE = 'Rehearsal history is not enabled in this environment.';
const CRISIS_GATE = 'Team rooms need storage that is not enabled in this environment.';

beforeEach(() => {
  vi.clearAllMocks();
  router.search = '';
  api.getConnectionStatus.mockResolvedValue({
    ok: true,
    data: { connected: true, userDisplayName: 'Test user', checkedAt: new Date().toISOString() },
  });
  api.listRehearsalHistory.mockResolvedValue({
    ok: true,
    data: { status: 'UNAVAILABLE', detail: GATE },
  });
  api.crisisStatus.mockResolvedValue({
    ok: true,
    data: { status: 'UNAVAILABLE', detail: CRISIS_GATE },
  });
  api.listRecoveryPages.mockResolvedValue({ ok: true, data: { pages: [] } });
});

const heading = (name: string) => screen.findByRole('heading', { level: 2, name });
const env = () => screen.getByRole('region', { name: 'Status in this environment' });
const row = (name: string) =>
  within(within(env()).getByText(name, { selector: 'dt' }).parentElement!);

describe('?guide= links', () => {
  it('opens each allow-listed guide', async () => {
    for (const id of GUIDE_IDS) {
      router.search = `?guide=${id}`;
      const view = render(<HelpPage />);
      const title = GUIDES.find((g) => g.id === id)!.title;
      expect(await heading(title)).toBeInTheDocument();
      view.unmount();
    }
  });

  it.each([
    '?guide=nope',
    '?guide=',
    '?x=readiness',
    '?guide=readiness&x=1',
    '?guide=__proto__',
    '?guide=%00',
  ])('falls back to the index for %s', async (search) => {
    router.search = search;
    render(<HelpPage />);
    expect(await heading('Start here')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('routes a guide link through the allow-listed canonical path', async () => {
    const user = userEvent.setup();
    render(<HelpPage />);
    await user.click(
      within(screen.getByRole('navigation', { name: 'Guides' })).getByRole('link', {
        name: 'Crisis Room',
      }),
    );
    expect(router.navigatePath).toHaveBeenCalledWith('/help?guide=crisis');
    await user.click(
      within(screen.getByRole('navigation', { name: 'Guides' })).getByRole('link', {
        name: 'Start here',
      }),
    );
    expect(router.navigatePath).toHaveBeenLastCalledWith('/help');
  });
});

describe('screenshots in a guide', () => {
  it('renders each figure with alt text and the dev preview caption', async () => {
    router.search = '?guide=readiness';
    render(<HelpPage />);
    await heading('Changes & Readiness Checks');
    const images = screen.getAllByRole('img');
    expect(images.length).toBeGreaterThanOrEqual(2);
    for (const img of images) {
      expect((img.getAttribute('alt') ?? '').trim().length).toBeGreaterThan(20);
      expect(img).toHaveAttribute('loading', 'lazy');
      const src = img.getAttribute('src') ?? '';
      expect(src).toMatch(/\.webp$/);
      expect(src).not.toMatch(/^(https?:|data:)/);
      const caption = img.closest('figure')!.querySelector('figcaption')!;
      expect(caption.textContent).toContain('Dev preview, synthetic data.');
      expect(caption.textContent).toContain('stands in for MC-62');
    }
  });

  it('shows "Screenshot needed" as one small line with its checklist id, and keeps the text', async () => {
    router.search = '?guide=rovo-agents';
    render(<HelpPage />);
    await heading('Rovo AI Agents & MCP Actions');
    const notes = document.querySelectorAll('.help-shot-needed');
    expect(notes).toHaveLength(3);
    for (const note of notes) {
      expect(note.tagName).toBe('P');
      expect(note.textContent).toMatch(
        /Screenshot needed: .+ Listed as SN-0\d in docs\/HELP_SCREENSHOT_CHECKLIST\.md/,
      );
      expect((note.textContent ?? '').length).toBeLessThan(200);
    }
    // The guide is complete without any image.
    expect(screen.queryAllByRole('img')).toHaveLength(0);
    expect(screen.getAllByText(/AI features are switched off for this app/).length).toBeGreaterThan(
      0,
    );
    expect(screen.getAllByRole('listitem').length).toBeGreaterThan(10);
  });

  it('labels real evidence and modelled outcomes in the rehearsal guide', async () => {
    router.search = '?guide=rehearsals';
    render(<HelpPage />);
    await heading('Recovery Rehearsals');
    expect(screen.getAllByText('Real evidence: quoted text').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Modelled outcome: simulated').length).toBeGreaterThan(0);
    expect(screen.getByText(/26 simulated minutes, 3 of 4 objectives met/)).toBeInTheDocument();
    expect(screen.getByText(/docs\/M4_M5_LIVE_TEST\.md, M5 run 1/)).toBeInTheDocument();
  });
});

describe('Status in this environment', () => {
  it('History: not enabled, with the environment’s own sentence', async () => {
    router.search = '?guide=history';
    render(<HelpPage />);
    expect(within(env()).getByText('Checking')).toBeInTheDocument();
    expect(await within(env()).findByText('Not enabled in this environment')).toBeInTheDocument();
    expect(within(env()).getByText(GATE)).toBeInTheDocument();
    expect(within(env()).queryByText(/^Enabled/)).toBeNull();
  });

  it('History: enabled when storage answers', async () => {
    api.listRehearsalHistory.mockResolvedValue({
      ok: true,
      data: { status: 'OK', items: [], pruned: [] },
    });
    router.search = '?guide=history';
    render(<HelpPage />);
    expect(await within(env()).findByText('Enabled in this environment')).toBeInTheDocument();
  });

  it('History: could not be checked is never shown as enabled', async () => {
    api.listRehearsalHistory.mockResolvedValue({
      ok: false,
      error: { code: 'UPSTREAM_ERROR', message: 'Could not reach the ScenarioForge backend.' },
    });
    router.search = '?guide=history';
    render(<HelpPage />);
    expect(await within(env()).findByText('Could not be checked')).toBeInTheDocument();
    expect(within(env()).queryByText(/Enabled/)).toBeNull();
  });

  it('History: storage that is enabled but unreachable is could not be checked, not "not enabled"', async () => {
    // The resolver answers UNAVAILABLE for both "no storage here" and "storage failed just now".
    api.listRehearsalHistory.mockResolvedValue({
      ok: true,
      data: {
        status: 'UNAVAILABLE',
        detail: 'History storage could not be reached. Try again shortly.',
      },
    });
    router.search = '?guide=history';
    render(<HelpPage />);
    expect(await within(env()).findByText('Could not be checked')).toBeInTheDocument();
    expect(within(env()).queryByText('Not enabled in this environment')).toBeNull();
    expect(within(env()).queryByText(/^Enabled/)).toBeNull();
  });

  it('History: an unidentifiable account is could not be checked', async () => {
    api.listRehearsalHistory.mockResolvedValue({
      ok: true,
      data: {
        status: 'IDENTITY_UNAVAILABLE',
        detail: 'Your Atlassian account could not be identified, so history is not available.',
      },
    });
    router.search = '?guide=history';
    render(<HelpPage />);
    expect(await within(env()).findByText('Could not be checked')).toBeInTheDocument();
  });

  it('Crisis room: not enabled, enabled, and could not be checked', async () => {
    router.search = '?guide=crisis';
    const off = render(<HelpPage />);
    expect(await within(env()).findByText('Not enabled in this environment')).toBeInTheDocument();
    expect(within(env()).getByText(CRISIS_GATE)).toBeInTheDocument();
    off.unmount();

    api.crisisStatus.mockResolvedValue({ ok: true, data: { status: 'AVAILABLE' } });
    const on = render(<HelpPage />);
    expect(await within(env()).findByText('Enabled in this environment')).toBeInTheDocument();
    expect(within(env()).getByText(/not yet tested live/)).toBeInTheDocument();
    on.unmount();

    api.crisisStatus.mockResolvedValue({
      ok: false,
      error: { code: 'UPSTREAM_ERROR', message: 'Could not reach the ScenarioForge backend.' },
    });
    render(<HelpPage />);
    expect(await within(env()).findByText('Could not be checked')).toBeInTheDocument();
  });

  it('Jira: connected, not connected and could not be checked', async () => {
    router.search = '?guide=remediation';
    const ok = render(<HelpPage />);
    expect(await within(env()).findByText('Connected')).toBeInTheDocument();
    ok.unmount();

    api.getConnectionStatus.mockResolvedValue({
      ok: true,
      data: { connected: false, userDisplayName: null, checkedAt: '' },
    });
    const off = render(<HelpPage />);
    expect(await within(env()).findByText('Not connected')).toBeInTheDocument();
    off.unmount();

    api.getConnectionStatus.mockResolvedValue({
      ok: false,
      error: { code: 'UPSTREAM_ERROR', message: 'nope' },
    });
    render(<HelpPage />);
    expect(await within(env()).findByText('Could not be checked')).toBeInTheDocument();
  });

  it('Create in Jira is always Disabled in this build, here and in the fixes guide', async () => {
    router.search = '?guide=remediation';
    const a = render(<HelpPage />);
    expect(
      within(env()).getByText('Disabled in this build', { selector: '.badge span' }),
    ).toBeInTheDocument();
    expect(within(env()).getByText(/nothing is ever created in Jira/)).toBeInTheDocument();
    a.unmount();
    router.search = '?guide=fixes';
    render(<HelpPage />);
    expect(
      within(env()).getByText('Disabled in this build', { selector: '.badge span' }),
    ).toBeInTheDocument();
  });

  it('Confluence is read only when asked, and never shown as connected before', async () => {
    const user = userEvent.setup();
    router.search = '?guide=readiness';
    render(<HelpPage />);
    expect(row('Confluence').getByText('Not checked yet')).toBeInTheDocument();
    expect(api.listRecoveryPages).not.toHaveBeenCalled();
    await user.click(row('Confluence').getByRole('button', { name: 'Check now' }));
    expect(await row('Confluence').findByText('Connected')).toBeInTheDocument();
    expect(api.listRecoveryPages).toHaveBeenCalledTimes(1);
  });

  it('Confluence: a failed read says not connected or not readable', async () => {
    api.listRecoveryPages.mockResolvedValue({
      ok: false,
      error: { code: 'FORBIDDEN', message: 'Confluence is not available on this site.' },
    });
    const user = userEvent.setup();
    router.search = '?guide=evidence';
    render(<HelpPage />);
    await user.click(within(env()).getByRole('button', { name: 'Check now' }));
    expect(await within(env()).findByText('Not connected or not readable')).toBeInTheDocument();
    expect(
      within(env()).getByText('Confluence is not available on this site.'),
    ).toBeInTheDocument();
  });

  it('Rovo agents: depends on configuration, with the Rovo detection beside it', async () => {
    router.search = '?guide=rovo-agents';
    const off = render(<HelpPage />);
    expect(
      await within(env()).findByText('Depends on configuration: check Settings'),
    ).toBeInTheDocument();
    expect(await within(env()).findByText(/Rovo on this site: Not detected/)).toBeInTheDocument();
    expect(within(env()).queryByText(/^Enabled/)).toBeNull();
    off.unmount();

    vi.mocked(rovo.isEnabled).mockResolvedValueOnce(true);
    render(<HelpPage />);
    expect(await within(env()).findByText(/Rovo on this site: Detected/)).toBeInTheDocument();
    expect(within(env()).getByText(/switch cannot be read from this page/)).toBeInTheDocument();
  });

  it('Rovo agents: a failed Rovo check says it could not be checked', async () => {
    vi.mocked(rovo.isEnabled).mockRejectedValueOnce(new Error('no rovo'));
    router.search = '?guide=rovo-agents';
    render(<HelpPage />);
    expect(
      await within(env()).findByText(/Rovo on this site: Could not be checked/),
    ).toBeInTheDocument();
  });

  it('reads nothing for a guide with no environment line, and nothing on the index', async () => {
    router.search = '?guide=rehearsals';
    const a = render(<HelpPage />);
    await heading('Recovery Rehearsals');
    expect(screen.queryByRole('region', { name: 'Status in this environment' })).toBeNull();
    a.unmount();
    router.search = '';
    render(<HelpPage />);
    await heading('Start here');
    await waitFor(() => expect(api.getConnectionStatus).not.toHaveBeenCalled());
    expect(api.listRehearsalHistory).not.toHaveBeenCalled();
    expect(api.crisisStatus).not.toHaveBeenCalled();
    expect(api.listRecoveryPages).not.toHaveBeenCalled();
  });
});
