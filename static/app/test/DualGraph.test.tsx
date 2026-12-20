import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TeamworkGraphPagesView, TwgViewStatus } from '@shared/graph/twgView';
import { teamworkGraphPagesView } from '@shared/graph/twgView';
import { APP_SLOTS } from '../src/features/slots';
import { mc62Graph } from './fixtures/impactGraph';

/** Recovery Impact | Teamwork Graph views, with the Teamwork Graph resolver mocked. */

const api = vi.hoisted(() => ({
  getTeamworkGraph: vi.fn(),
  getChangeImpact: vi.fn(),
  listRehearsalHistory: vi.fn(),
  checkRehearsalDrift: vi.fn(),
  getRehearsalRun: vi.fn(),
}));
vi.mock('../src/lib/api', () => ({ api }));
vi.mock('../src/lib/site', () => ({ useSite: () => ({ openInJira: vi.fn() }) }));

const Slot = APP_SLOTS.impactGraph!;
const AT = '2026-11-17T12:00:00.000Z';
const COMP = 'ari:cloud:compass:c:component/x/a';
const TEAM = 'ari:cloud:identity::team/t1';

const PAGE_ARI = 'ari:cloud:confluence:c:page/98305';
const AL = 'ari:cloud:identity::user/712020:al';
const pageCall = (query: string, rows: Array<{ ari: string; name?: string }>) =>
  rows.length
    ? { status: 'ok' as const, query, retrievedAt: AT, input: PAGE_ARI, truncated: false, rows }
    : { status: 'empty' as const, query, retrievedAt: AT, input: PAGE_ARI };
const connected = (origin: 'live' | 'demo' = 'live'): TeamworkGraphPagesView =>
  teamworkGraphPagesView(
    'MC-62',
    {
      kind: 'read',
      origin,
      pages: [
        {
          pageId: '98305',
          pageAri: PAGE_ARI,
          calls: {
            confluencePageContributors: pageCall('confluencePageContributors', [
              { ari: AL, name: 'Al' },
            ]),
            confluencePageOwners: pageCall('confluencePageOwners', [{ ari: AL, name: 'Al' }]),
            confluencePageLinkedConfluencePages: pageCall(
              'confluencePageLinkedConfluencePages',
              [],
            ),
          },
        },
      ],
    },
    {
      kind: 'read',
      origin,
      issueKey: 'MC-62',
      issueAri: 'ari:cloud:jira:c:issue/1',
      impacts: {
        status: 'ok',
        query: 'scenarioforge_changeImpacts',
        retrievedAt: AT,
        input: 'ari:cloud:jira:c:issue/1',
        truncated: false,
        rows: [{ ari: COMP, name: 'Customer sign-in' }],
      },
      owners: [
        {
          serviceAri: COMP,
          call: {
            status: 'ok',
            query: 'scenarioforge_componentOwners',
            retrievedAt: AT,
            input: COMP,
            truncated: false,
            rows: [{ ari: TEAM, name: 'Identity Platform' }],
          },
        },
      ],
    },
  );
const simple = (status: TwgViewStatus, detail: string): TeamworkGraphPagesView => ({
  connectivity: status === 'not-connected' ? 'not-run' : 'ok',
  people: 0,
  documents: 0,
  incomplete: false,
  status,
  detail,
  changeKey: 'MC-62',
  origin: 'live',
  graph: null,
  components: 0,
  teams: 0,
});

beforeEach(() => {
  api.getTeamworkGraph.mockReset();
  api.getChangeImpact.mockReset();
});

const show = () => render(<Slot changeKey="MC-62" graph={mc62Graph()} />);
const openTwg = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('tab', { name: 'Teamwork Graph' }));

describe('graph views', () => {
  it('opens on Recovery Impact, and does not call Teamwork Graph', () => {
    show();
    expect(screen.getByRole('tab', { name: 'Recovery Impact' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(screen.getByRole('tab', { name: 'Teamwork Graph' }).getAttribute('aria-selected')).toBe(
      'false',
    );
    expect(
      screen.getByRole('heading', { name: 'Recovery paths this change reaches' }),
    ).toBeTruthy();
    expect(api.getTeamworkGraph).not.toHaveBeenCalled();
    expect(api.getChangeImpact).not.toHaveBeenCalled();
  });

  it('reads Teamwork Graph only when its tab is opened, once, and keeps it when switching back', async () => {
    const user = userEvent.setup();
    api.getTeamworkGraph.mockResolvedValue({ ok: true, data: connected() });
    show();
    await openTwg(user);
    expect(await screen.findByText('Connected')).toBeTruthy();
    await user.click(screen.getByRole('tab', { name: 'Recovery Impact' }));
    await openTwg(user);
    expect(api.getTeamworkGraph).toHaveBeenCalledTimes(1);
    // Asks only about the runbook page the readiness check reached.
    expect(api.getTeamworkGraph).toHaveBeenCalledWith({ issueKey: 'MC-62', pageIds: ['98305'] });
  });

  it('Recovery Impact is unchanged by the Teamwork Graph view and says where Teamwork Graph is', () => {
    show();
    expect(
      screen.getByText('Teamwork Graph: not used in Recovery Impact. See the Teamwork Graph tab.'),
    ).toBeTruthy();
    expect(screen.getByText('No team source is connected yet.', { selector: 'li' })).toBeTruthy();
  });

  it('arrow keys move between the tabs (roving tab stop)', async () => {
    const user = userEvent.setup();
    api.getTeamworkGraph.mockResolvedValue({ ok: true, data: simple('not-connected', 'x') });
    show();
    screen.getByRole('tab', { name: 'Recovery Impact' }).focus();
    await user.keyboard('{ArrowRight}');
    const twg = screen.getByRole('tab', { name: 'Teamwork Graph' });
    expect(document.activeElement).toBe(twg);
    expect(twg.getAttribute('aria-selected')).toBe('true');
    expect(twg.getAttribute('tabindex')).toBe('0');
    await user.keyboard('{Home}');
    expect(screen.getByRole('tab', { name: 'Recovery Impact' }).getAttribute('aria-selected')).toBe(
      'true',
    );
  });
});

describe('Teamwork Graph view states', () => {
  it.each<[TwgViewStatus, string]>([
    ['not-connected', 'Not connected'],
    ['permission-required', 'Permission required'],
    ['unavailable', 'Temporarily unavailable'],
    ['connected-empty', 'Connected, no relationships found'],
  ])('%s: plain status, no graph drawn', async (status, label) => {
    const user = userEvent.setup();
    api.getTeamworkGraph.mockResolvedValue({
      ok: true,
      data: simple(status, `detail for ${status}`),
    });
    show();
    await openTwg(user);
    expect(await screen.findByText(label)).toBeTruthy();
    expect(screen.getByText(`detail for ${status}`, { exact: false })).toBeTruthy();
    const panel = screen.getByRole('tabpanel', { name: 'Teamwork Graph' });
    expect(within(panel).queryByRole('group', { name: /Teamwork Graph of/ })).toBeNull();
  });

  it('connected: draws only returned relationships, with a text alternative and attribution', async () => {
    const user = userEvent.setup();
    api.getTeamworkGraph.mockResolvedValue({ ok: true, data: connected() });
    show();
    await openTwg(user);
    const panel = await screen.findByRole('tabpanel', { name: 'Teamwork Graph' });
    await within(panel).findByText('Connected');
    expect(within(panel).getByRole('group', { name: /Teamwork Graph of MC-62/ })).toBeTruthy();
    expect(
      within(panel).getByRole('button', { name: /Compass component: Customer sign-in/ }),
    ).toBeTruthy();
    expect(
      within(panel).getByRole('button', { name: /Owning team: Identity Platform/ }),
    ).toBeTruthy();
    // Text alternative: relationships by kind, runbook named from the readiness check.
    const runbook = within(panel).getAllByText('RB-AUTH-01 Customer sign-in recovery', {
      selector: 'strong',
    })[0]!;
    const list = runbook.closest('li')!;
    expect(list).toHaveTextContent('Document contributor: Al');
    expect(list).toHaveTextContent('Confluence page owner: Al');
    expect(list).toHaveTextContent(/Not assessed: Teamwork Graph returned no linked pages/);
    expect(within(panel).getByText(/They are not verified recovery owners/)).toBeTruthy();
    expect(within(panel).getByText('Connectivity check (echo) passed.')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: /Person: Al/ })).toBeTruthy();
    expect(within(panel).getByText(/Source: Atlassian Teamwork Graph, read as you/)).toBeTruthy();
    // No recovery-risk claim in this view.
    expect(within(panel).queryByText(/Recovery at risk/)).toBeNull();
  });

  it('a fixture is never shown as a live connection', async () => {
    const user = userEvent.setup();
    api.getTeamworkGraph.mockResolvedValue({ ok: true, data: connected('demo') });
    show();
    await openTwg(user);
    expect(await screen.findByText('Synthetic preview: Connected')).toBeTruthy();
    expect(screen.getByText('Not a live Teamwork Graph read')).toBeTruthy();
    expect(screen.queryByText('Connected', { exact: true })).toBeNull();
  });

  it('a failed call shows the error and Check again reads once more', async () => {
    const user = userEvent.setup();
    api.getTeamworkGraph
      .mockResolvedValueOnce({
        ok: false,
        error: { code: 'UPSTREAM_ERROR', message: 'Could not reach.' },
      })
      .mockResolvedValueOnce({ ok: true, data: simple('not-connected', 'x') });
    show();
    await openTwg(user);
    expect(await screen.findByText('Could not reach.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByText('Not connected')).toBeTruthy();
    await waitFor(() => expect(api.getTeamworkGraph).toHaveBeenCalledTimes(2));
  });
});
