import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HelpPage } from '../src/pages/Help';

// The dev preview answers from fixtures, so the Help page must say that its
// environment lines are not a real site.
vi.mock('../src/lib/preview', () => ({
  previewMode: 'fixtures',
  bridgeCall: <T,>(fn: () => Promise<T>) => Promise.resolve().then(fn),
}));
vi.mock('../src/lib/api', () => ({
  api: {
    getConnectionStatus: vi.fn(() =>
      Promise.resolve({
        ok: true,
        data: { connected: true, userDisplayName: null, checkedAt: '' },
      }),
    ),
    listRehearsalHistory: vi.fn(() =>
      Promise.resolve({ ok: true, data: { status: 'OK', items: [], pruned: [] } }),
    ),
    crisisStatus: vi.fn(() => Promise.resolve({ ok: true, data: { status: 'AVAILABLE' } })),
    listRecoveryPages: vi.fn(),
  },
}));
vi.mock('../src/lib/router', () => ({
  useRouter: () => ({
    route: { id: 'help', path: '/help', label: 'Help & Guides', group: 'footer' },
    link: { kind: 'none' },
    search: '?guide=history',
    navigate: vi.fn(),
    navigatePath: vi.fn(),
  }),
}));

describe('Help in the dev preview', () => {
  it('labels the environment status as fixture state', async () => {
    render(<HelpPage />);
    const region = await screen.findByRole('region', { name: 'Status in this environment' });
    expect(
      within(region).getByText('Dev preview: fixture state, not a real site'),
    ).toBeInTheDocument();
    expect(await within(region).findByText('Enabled in this environment')).toBeInTheDocument();
  });
});
