import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { PageEnrichment, TwgCall } from '@shared/graph/twg';
import { composeIntelView } from '@shared/graph/twgIntelView';
import { teamworkGraphPagesView } from '@shared/graph/twgView';
import { peopleFindings, peopleGraph } from '@shared/graph/twgPeople';
import { TeamworkGraphPanel } from '../src/components/graph/TeamworkGraphPanel';

/** Teamwork Graph exploration: filter chips, bounded team lists, evidence details, freshness. */

vi.mock('../src/lib/site', () => ({ useSite: () => ({ openInJira: vi.fn() }) }));

const AT = '2026-11-18T10:00:00.000Z';
const PAGE = 'ari:cloud:confluence:c1:page/98305';
const AL = 'ari:cloud:identity::user/712020:al';
const team = (i: number) => ({ ari: `ari:cloud:identity::team/t-${i}`, name: `Team ${i}` });
const ok = (
  query: string,
  input: string,
  rows: Array<{ ari: string; name?: string }>,
  truncated = false,
): TwgCall => ({ status: 'ok', query, retrievedAt: AT, input, origin: 'live', truncated, rows });
const empty = (query: string, input: string): TwgCall => ({
  status: 'empty',
  query,
  retrievedAt: AT,
  input,
  origin: 'live',
});

/** The live-verified shape: runbook → 1 person → N teams (first bounded page, more exist). */
function liveShape(teams = 5) {
  const opaque = new Map<string, string>();
  const person = ok('confluencePageContributors', PAGE, [{ ari: AL, name: 'Al' }]);
  const pages: PageEnrichment = {
    kind: 'read',
    origin: 'live',
    pages: [
      {
        pageId: '98305',
        pageAri: PAGE,
        calls: {
          confluencePageContributors: person,
          confluencePageOwners: empty('confluencePageOwners', PAGE),
          confluencePageLinkedConfluencePages: empty('confluencePageLinkedConfluencePages', PAGE),
        },
      },
    ],
  };
  const base = teamworkGraphPagesView('MC-62', pages, null, opaque);
  const people = peopleGraph(
    {
      origin: 'live',
      pages: [
        {
          pageId: '98305',
          pageAri: PAGE,
          calls: {
            confluencePageCreator: empty('confluencePageCreator', PAGE),
            confluencePageOwners: empty('confluencePageOwners', PAGE),
            confluencePageContributors: person,
          },
        },
      ],
      people: [
        {
          ari: AL,
          teams: ok(
            'atlassianUserInTeams',
            AL,
            Array.from({ length: teams }, (_, i) => team(i + 1)),
            true,
          ),
        },
      ],
      notFollowed: 0,
    },
    opaque,
  );
  return composeIntelView(base, [people], peopleFindings(people), {
    baseCalls: { documentation: [empty('confluencePageLinkedConfluencePages', PAGE)] },
  });
}

const mount = (teams = 5, minutesLater = 2) => {
  const view = liveShape(teams);
  const fetcher = vi.fn(() => Promise.resolve({ ok: true as const, data: view }));
  const utils = render(
    <TeamworkGraphPanel
      changeKey="MC-62"
      fetcher={fetcher}
      recovery={view.graph!}
      now={() => Date.parse(AT) + minutesLater * 60_000}
    />,
  );
  return { ...utils, fetcher };
};
const textList = () =>
  screen.getByText('The same relationships as text').nextElementSibling as HTMLElement;
const memberships = () => within(textList()).queryAllByText(/^Team member:/);

describe('TeamworkGraphPanel exploration', () => {
  it('renders the live-verified shape: 1 person, 5 teams as membership, partial note, no ids', async () => {
    const { container } = mount();
    await screen.findByRole('group', { name: 'Filter by relationship kind' });
    expect(memberships()).toHaveLength(5);
    expect(screen.getByText(/People and teams: connected with partial results/)).toBeTruthy();
    expect(screen.getByText(/does not fetch the rest/)).toBeTruthy();
    expect(screen.queryByLabelText('Teams per person')).toBeNull();
    expect(container.textContent).not.toMatch(/Owning team/);
    expect(container.innerHTML).not.toMatch(/identity::user|712020/);
  });

  it('filter chips are toggle buttons that keep the text list in sync and never hide notes', async () => {
    const user = userEvent.setup();
    mount();
    const kinds = await screen.findByRole('group', { name: 'Filter by relationship kind' });
    const teams = within(kinds).getByRole('button', { name: /Teams/ });
    expect(teams).toHaveAttribute('aria-pressed', 'true');
    teams.focus();
    await user.keyboard(' ');
    expect(teams).toHaveAttribute('aria-pressed', 'false');
    expect(memberships()).toHaveLength(0);
    expect(screen.getByText(/People and teams: connected with partial results/)).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(memberships()).toHaveLength(5);

    const prov = screen.getByRole('group', { name: 'Filter by provenance' });
    await user.click(within(prov).getByRole('button', { name: /Not assessed/ }));
    expect(within(textList()).queryByText(/^Not assessed:/)).toBeNull();
    const hidden = screen.getByRole('list', { name: 'Not assessed notes hidden by filters' });
    expect(hidden).toHaveTextContent(/Linked pages not assessed/);
  });

  it('collapses a long team list per person and expands without fetching', async () => {
    const user = userEvent.setup();
    const { fetcher } = mount(8);
    const bounds = await screen.findByRole('list', { name: 'Teams per person' });
    expect(bounds).toHaveTextContent(
      'Al: 5 shown of 8 teams returned. ScenarioForge does not fetch more.',
    );
    expect(memberships()).toHaveLength(5);
    const more = within(bounds).getByRole('button', { name: 'Show 3 more teams' });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await user.click(more);
    expect(memberships()).toHaveLength(8);
    expect(within(bounds).getByRole('button', { name: 'Show first 5 teams' })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('evidence details list query, input node, time, provenance and membership is not ownership', async () => {
    mount();
    await screen.findByRole('group', { name: 'Filter by provenance' });
    const item = memberships()[0]!;
    const details = within(item).getByText('Evidence').closest('details')!;
    expect(details).toHaveTextContent('QueryatlassianUserInTeams');
    expect(details).toHaveTextContent('Input nodeAl');
    expect(details).toHaveTextContent('Retrieved at2026-11-18 10:00 UTC');
    expect(details).toHaveTextContent('ProvenanceObserved');
    expect(details).toHaveTextContent('Membership is not ownership of any service or recovery.');
  });

  it('shows retrieved-at per section with an age, and Refresh re-reads once', async () => {
    const user = userEvent.setup();
    const { fetcher } = mount(5, 45);
    const fresh = await screen.findByRole('list', { name: 'Retrieved at per section' });
    expect(fresh).toHaveTextContent(
      'People and teams: retrieved 2026-11-18 10:00 UTC (45 min ago)',
    );
    expect(fresh).toHaveTextContent(/may be out of date/);
    expect(screen.getByText(/Retrieved 45 min ago; this may be out of date/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Refresh Teamwork Graph' }));
    await screen.findByRole('list', { name: 'Retrieved at per section' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
