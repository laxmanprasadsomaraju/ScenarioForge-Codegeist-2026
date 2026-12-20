import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GUIDE_IDS } from '@shared/links/helpLink';
import { isAppGuideId as isGuideId } from '../src/help/ids';
import { App } from '../src/App';
import { changes, issue } from './helpers';

const api = vi.hoisted(() => ({
  listRehearsalHistory: vi.fn(),
  getConnectionStatus: vi.fn(),
  listRecentChanges: vi.fn(),
  crisisStatus: vi.fn(),
  listRecoveryPages: vi.fn(),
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
  api.listRehearsalHistory.mockResolvedValue({
    ok: true,
    data: { status: 'OK', items: [], pruned: [] },
  });
  api.crisisStatus.mockResolvedValue({
    ok: true,
    data: {
      status: 'UNAVAILABLE',
      detail: 'Team rooms need storage that is not enabled in this environment.',
    },
  });
  api.listRecoveryPages.mockResolvedValue({ ok: true, data: { pages: [] } });
});

const SRC = path.resolve(import.meta.dirname, '../src');
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx$/.test(name)) out.push(full);
  }
  return out;
}

describe('contextual Help links: targets', () => {
  const files = walk(SRC).filter((f) => !f.endsWith('components/HelpLink.tsx'));
  const used = files.flatMap((file) => {
    const text = readFileSync(file, 'utf8');
    const ids = [
      ...text.matchAll(/guide:\s*'([a-z-]+)'/g),
      ...text.matchAll(/<HelpLink\s+guide="([a-z-]+)"/g),
      ...text.matchAll(/const HELP = \{ guide: '([a-z-]+)'/g),
    ].map((m) => ({ file: path.relative(SRC, file), id: m[1]! }));
    return ids;
  });

  it('every link targets an existing guide', () => {
    expect(used.length).toBeGreaterThanOrEqual(9);
    for (const { file, id } of used) {
      expect(isGuideId(id), `${file}: ${id}`).toBe(true);
    }
  });

  it('is on each screen the owner named', () => {
    const where = (frag: string) => used.filter((u) => u.file.includes(frag)).map((u) => u.id);
    expect(where('pages/Changes')).toContain('readiness');
    expect(where('pages/Readiness')).toEqual(expect.arrayContaining(['readiness', 'evidence']));
    expect(where('pages/Simulations')).toEqual(
      expect.arrayContaining(['rehearsals', 'report', 'fixes']),
    );
    expect(where('pages/Reports')).toEqual(expect.arrayContaining(['history', 'report']));
    expect(where('history/HistoryDetail')).toContain('history');
    expect(where('pages/CrisisRoom')).toContain('crisis');
    expect(where('pages/Settings')).toContain('settings');
    expect(where('simulation/RemediationPreview')).toContain('remediation');
  });

  it('only ever names ids from the allow-list', () => {
    expect(GUIDE_IDS.length).toBe(11);
  });
});

describe('contextual Help links: behaviour', () => {
  const nav = () => screen.getByRole('navigation', { name: 'ScenarioForge' });

  const CASES: [string, string, string, string][] = [
    ['Changes', 'Help for Changes', 'readiness', 'Changes & Readiness Checks'],
    ['Readiness checks', 'Help for Readiness checks', 'readiness', 'Changes & Readiness Checks'],
    ['Rehearsals', 'Help for Rehearsals', 'rehearsals', 'Recovery Rehearsals'],
    ['History', 'Help for History', 'history', 'History & Session IDs'],
    ['Crisis room', 'Help for the Crisis room', 'crisis', 'Crisis Room'],
    ['Settings', 'Help for Settings', 'settings', 'Settings, Permissions & Troubleshooting'],
  ];

  it.each(CASES)('%s has a Help link to its guide', async (navName, linkName, guide, title) => {
    const user = userEvent.setup();
    render(<App hostTheming={Promise.resolve(true)} />);
    await user.click(within(nav()).getByRole('link', { name: navName }));
    const link = await screen.findByRole('link', { name: linkName });
    expect(link).toHaveAttribute('href', `/help?guide=${guide}`);
    expect(link).toHaveTextContent('Help');
    // A link in the page header, keyboard focusable, named from its visible word.
    expect(link.closest('header.page-header')).not.toBeNull();
    link.focus();
    expect(link).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { level: 2, name: title })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Help & Guides' })).toBeInTheDocument();
  });

  it('does not change what a screen shows beyond the one link', async () => {
    const user = userEvent.setup();
    render(<App hostTheming={Promise.resolve(true)} />);
    await user.click(within(nav()).getByRole('link', { name: 'Changes' }));
    await screen.findByRole('heading', { level: 1, name: 'Changes' });
    expect(screen.getAllByRole('link', { name: /^Help for / })).toHaveLength(1);
    expect(screen.getByText('Live Jira data')).toBeInTheDocument();
  });
});
