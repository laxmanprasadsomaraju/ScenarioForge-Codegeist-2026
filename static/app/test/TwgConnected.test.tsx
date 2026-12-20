import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { TeamworkGraphPagesView } from '@shared/graph/twgView';
import {
  DOCUMENTATION_EMPTY_TEXT,
  ENGINEERING_EMPTY_TEXT,
  TeamworkGraphPanel,
} from '../src/components/graph/TeamworkGraphPanel';
import { CONNECTED_AT, CONNECTED_TEAMS, connectedView } from './fixtures/twgConnected';

/** Fully connected MC-62 Teamwork Graph view, and the honest empty states. */

vi.mock('../src/lib/site', () => ({ useSite: () => ({ openInJira: vi.fn() }) }));

const mount = (view: TeamworkGraphPagesView) =>
  render(
    <TeamworkGraphPanel
      changeKey="MC-62"
      fetcher={() => Promise.resolve({ ok: true as const, data: view })}
      recovery={view.graph!}
      now={() => Date.parse(CONNECTED_AT) + 5 * 60000}
    />,
  );

const ENGINEERING_COPY =
  'No relationships returned. Linked pull requests, deployments and designs appear only when the site has GitHub/Bitbucket/GitLab, a deployment integration or Figma for Jira connected.';

/** The innermost list item whose text matches. */
const itemFor = (re: RegExp) =>
  screen
    .getAllByRole('listitem')
    .filter((li) => re.test(li.textContent ?? ''))
    .sort((a, b) => (a.textContent ?? '').length - (b.textContent ?? '').length)[0]!;

describe('TeamworkGraphPanel, fully connected MC-62', () => {
  it('lists PR, deployment, design, linked page, person and 5 teams with evidence', async () => {
    const { container } = mount(connectedView());
    const tabs = await screen.findByRole('tablist', { name: 'Evidence section' });
    for (const t of [/Documentation/, /Engineering work/, /People and teams/]) {
      expect(within(tabs).getByRole('tab', { name: t })).toBeInTheDocument();
    }
    expect(screen.queryByRole('list', { name: 'Sections without relationships' })).toBeNull();
    for (const text of [
      'Linked pull request: PR 41: rotate auth token',
      'Linked deployment: auth-service #7',
      'Linked design: Sign-in error states',
      'Related documentation: Auth token rotation guide',
      'Document contributor: Synthetic Person',
    ]) {
      expect(container.textContent).toContain(text);
    }
    for (const team of CONNECTED_TEAMS)
      expect(container.textContent).toContain(`Team member: ${team}`);

    const pr = itemFor(/Linked pull request/);
    const dl = within(pr).getByText('Query').parentElement!;
    expect(dl.textContent).toContain('jiraWorkItemLinkedExternalPullRequests');
    expect(dl.textContent).toContain('Input nodeMC-62');
    expect(dl.textContent).toContain('2026-11-18 10:00 UTC');
    expect(dl.textContent).toContain('RelationshipLinked pull request');
    expect(dl.textContent).toContain('SourceFrom Teamwork Graph');
    expect(dl.textContent).toContain('ProvenanceObserved');
    expect(dl.textContent).not.toContain('synthetic');
    const link = within(pr).getByRole('link', { name: /Open PR 41/ });
    expect(link).toHaveAttribute('href', 'https://example.test/pr/41');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');

    const team = itemFor(/Team member: Identity Platform/);
    expect(team.textContent).toContain('Membership is not ownership');
    expect(container.innerHTML).not.toContain('identity::user');
    expect(container.innerHTML).not.toContain('synthetic-person');
  });

  it('engineering filter chip counts the three artifacts', async () => {
    mount(connectedView());
    const kinds = await screen.findByRole('group', { name: 'Filter by relationship kind' });
    expect(within(kinds).getByRole('button', { name: /Engineering/ })).toHaveTextContent('3');
    await userEvent.click(screen.getByRole('tab', { name: /Engineering work/ }));
    expect(document.body.textContent).toContain('Linked deployment: auth-service #7');
    expect(document.body.textContent).not.toContain('Team member: Identity Platform');
  });

  it('demo origin is labelled synthetic and [DEMO], never Observed-live', async () => {
    const { container } = mount(connectedView('demo'));
    expect(await screen.findByText(/Not a live Teamwork Graph read/)).toBeInTheDocument();
    expect(container.textContent).toContain('Linked pull request: [DEMO] PR 41: rotate auth token');
    const pr = itemFor(/Linked pull request/);
    expect(pr.textContent).toContain('synthetic demo data');
  });
});

describe('TeamworkGraphPanel, empty with reason', () => {
  it('engineering and linked pages say why they are empty, never that nothing exists', async () => {
    mount(connectedView('live', false, false));
    const states = await screen.findByRole('list', { name: 'Sections without relationships' });
    expect(ENGINEERING_EMPTY_TEXT).toBe(ENGINEERING_COPY);
    expect(states.textContent).toContain(`Engineering work: ${ENGINEERING_COPY}`);
    expect(states.textContent).toContain(`Documentation: ${DOCUMENTATION_EMPTY_TEXT}`);
    expect(states.textContent).not.toMatch(/no pull requests|no deployments|no designs/i);
    // People still connected: the live chain is unchanged.
    expect(document.body.textContent).toContain('Team member: Identity Platform');
  });
});
