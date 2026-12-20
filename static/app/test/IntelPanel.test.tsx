import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { GraphCore, GraphEdge, GraphNode } from '@shared/graph/types';
import type { IntelFinding } from '@shared/graph/twgIntel';
import type { TeamworkGraphPagesView } from '@shared/graph/twgView';
import { teamworkGraphPagesView } from '@shared/graph/twgView';
import { TeamworkGraphPanel } from '../src/components/graph/TeamworkGraphPanel';
import { filterGraph, findingsOf, sectionCounts } from '../src/components/graph/intelSections';

/** Teamwork Graph evidence sections, findings and the section control. */

const openInJira = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/site', () => ({ useSite: () => ({ openInJira }) }));

const AT = '2026-11-17T12:00:00.000Z';
const PAGE_ARI = 'ari:cloud:confluence:c:page/98305';
const AL = 'ari:cloud:identity::user/712020:al';
const call = (query: string, rows: Array<{ ari: string; name?: string }>) =>
  rows.length
    ? { status: 'ok' as const, query, retrievedAt: AT, input: PAGE_ARI, truncated: false, rows }
    : { status: 'empty' as const, query, retrievedAt: AT, input: PAGE_ARI };

/** Today's view: contributors and owners only, no linked pages. */
const baseView = (): TeamworkGraphPagesView =>
  teamworkGraphPagesView('MC-62', {
    kind: 'read',
    origin: 'live',
    pages: [
      {
        pageId: '98305',
        pageAri: PAGE_ARI,
        calls: {
          confluencePageContributors: call('confluencePageContributors', [{ ari: AL, name: 'Al' }]),
          confluencePageOwners: call('confluencePageOwners', [{ ari: AL, name: 'Al' }]),
          confluencePageLinkedConfluencePages: call('confluencePageLinkedConfluencePages', []),
        },
      },
    ],
  });

const node = (id: string, kind: GraphNode['kind'], label: string): GraphNode => ({
  id,
  kind,
  label,
  origin: 'live',
  source: 'teamwork-graph',
});
const edge = (kind: GraphEdge['kind'], from: string, to: string): GraphEdge => ({
  id: `${kind}:${from}>${to}`,
  kind,
  from,
  to,
  confidence: 'confirmed',
  basis: 'Teamwork Graph test relationship.',
  source: 'teamwork-graph',
  evidence: [],
});

/** Richer graph: adds engineering and people nodes the new queries return. */
function richGraph(): GraphCore {
  const g = baseView().graph!;
  const change = g.nodes.find((n) => n.kind === 'change')!.id;
  return {
    ...g,
    nodes: [
      ...g.nodes,
      node('pr:1', 'pull-request', 'PR 41: rotate token'),
      node('deploy:1', 'deployment', 'Deploy to prod'),
      node('team:1', 'team', 'Identity Platform'),
      node('work:1', 'work-item', 'MC-70'),
    ],
    edges: [
      ...g.edges,
      edge('change-links-pull-request', change, 'pr:1'),
      edge('change-links-deployment', change, 'deploy:1'),
      edge('person-in-team', 'person:1', 'team:1'),
      edge('person-assigned-work', 'person:1', 'work:1'),
    ],
  };
}

const ids = (g: GraphCore) => g.nodes.map((n) => n.id).sort();

describe('filterGraph', () => {
  it('never adds nodes or edges, and keeps the change and runbook pages', () => {
    const g = richGraph();
    const all = new Set(g.nodes.map((n) => n.id));
    const edgeIds = new Set(g.edges.map((e) => e.id));
    for (const s of ['documentation', 'engineering', 'people'] as const) {
      const f = filterGraph(g, s);
      for (const n of f.nodes) expect(all.has(n.id)).toBe(true);
      for (const e of f.edges) expect(edgeIds.has(e.id)).toBe(true);
      expect(f.nodes.some((n) => n.kind === 'change')).toBe(true);
      expect(f.nodes.some((n) => n.kind === 'runbook-page')).toBe(true);
    }
    expect(filterGraph(g, 'all')).toBe(g);
  });

  it('keeps only the section kinds', () => {
    const g = richGraph();
    expect(ids(filterGraph(g, 'engineering'))).toEqual(
      ['change:MC-62', 'deploy:1', 'page:98305', 'pr:1'].sort(),
    );
    const people = filterGraph(g, 'people');
    expect(people.nodes.map((n) => n.kind).sort()).toEqual(
      ['change', 'person', 'runbook-page', 'team', 'work-item'].sort(),
    );
    expect(people.edges.every((e) => e.kind !== 'change-links-pull-request')).toBe(true);
  });

  it('keeps the unassessed links that belong to kept nodes in the section', () => {
    const g = richGraph();
    expect(g.unassessed.some((u) => u.expected === 'linked-page')).toBe(true);
    const doc = filterGraph(g, 'documentation');
    expect(doc.unassessed.length).toBe(1);
    expect(doc.unassessed[0]!.expected).toBe('linked-page');
    expect(filterGraph(g, 'people').unassessed).toEqual([]);
  });

  it('counts nodes per section', () => {
    expect(sectionCounts(richGraph())).toEqual({ documentation: 0, engineering: 2, people: 3 });
    expect(sectionCounts(baseView().graph!)).toEqual({
      documentation: 0,
      engineering: 0,
      people: 1,
    });
  });

  it('reads only well-formed findings', () => {
    expect(findingsOf(baseView())).toEqual([]);
    expect(findingsOf({ findings: [{ text: 'x' }, 3] })).toEqual([]);
  });
});

const FINDINGS: IntelFinding[] = [
  {
    kind: 'engineering-work',
    text: 'One pull request is linked to MC-62.',
    basedOn: ['jiraIssueLinkedPullRequests'],
    observed: true,
    action: { label: 'Open MC-62', path: '/browse/MC-62' },
  },
  {
    kind: 'ownership-not-established',
    text: 'No recovery owner is established by these relationships.',
    basedOn: ['scenarioforge'],
    observed: false,
  },
];

const mount = (view: TeamworkGraphPagesView) =>
  render(
    <TeamworkGraphPanel
      changeKey="MC-62"
      fetcher={() => Promise.resolve({ ok: true as const, data: view })}
      recovery={view.graph!}
    />,
  );

describe('TeamworkGraphPanel sections', () => {
  it('today’s view: All evidence default, empty sections said, notes kept, no account ids', async () => {
    const { container } = mount(baseView());
    const tabs = await screen.findByRole('tablist', { name: 'Evidence section' });
    const all = within(tabs).getByRole('tab', { name: /All evidence/ });
    expect(all).toHaveAttribute('aria-selected', 'true');
    expect(within(tabs).getByRole('tab', { name: /People and teams/ })).toHaveTextContent('1');
    expect(within(tabs).queryByRole('tab', { name: /Engineering work/ })).toBeNull();
    expect(
      screen.getByText(
        /Linked pull requests, deployments and designs appear only when the site has GitHub\/Bitbucket\/GitLab/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/not verified recovery owners/)).toBeInTheDocument();
    expect(screen.getByText(/Connectivity check \(echo\) passed/)).toBeInTheDocument();
    expect(screen.getByText('The same relationships as text')).toBeInTheDocument();
    expect(screen.queryByLabelText('Teamwork Graph findings')).toBeNull();
    expect(container.innerHTML).not.toContain('identity::user');
    expect(container.innerHTML).not.toContain('712020');
  });

  it('switches sections with click and arrow keys (roving tab stop)', async () => {
    const view = { ...baseView(), graph: richGraph() };
    mount(view);
    const tabs = await screen.findByRole('tablist', { name: 'Evidence section' });
    const eng = within(tabs).getByRole('tab', { name: /Engineering work/ });
    expect(eng).toHaveTextContent('2');
    expect(eng).toHaveAttribute('tabIndex', '-1');
    await userEvent.click(eng);
    expect(eng).toHaveAttribute('aria-selected', 'true');
    expect(eng).toHaveFocus();
    expect(screen.getByText(/Linked pull request: PR 41/)).toBeInTheDocument();
    expect(screen.queryByText(/Document contributor/)).toBeNull();
    await userEvent.keyboard('{ArrowRight}');
    const people = within(tabs).getByRole('tab', { name: /People and teams/ });
    expect(people).toHaveAttribute('aria-selected', 'true');
    expect(people).toHaveFocus();
    await userEvent.keyboard('{Home}');
    expect(within(tabs).getByRole('tab', { name: /All evidence/ })).toHaveFocus();
    await userEvent.keyboard('{ArrowLeft}');
    expect(people).toHaveFocus();
    expect(screen.getByRole('tabpanel')).toHaveAttribute('aria-labelledby', people.id);
  });

  it('renders findings with provenance, basis and an action', async () => {
    const view = { ...baseView(), findings: FINDINGS } as TeamworkGraphPagesView;
    mount(view);
    const list = await screen.findByLabelText('Teamwork Graph findings');
    const items = within(list).getAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent('Observed');
    expect(items[0]).toHaveTextContent('Based on: jiraIssueLinkedPullRequests');
    expect(items[1]).toHaveTextContent('ScenarioForge');
    await userEvent.click(within(items[0]!).getByRole('button', { name: 'Open MC-62' }));
    await waitFor(() => expect(openInJira).toHaveBeenCalledWith('/browse/MC-62'));
    expect(within(items[1]!).queryByRole('button')).toBeNull();
  });
});

describe('section states from the server', () => {
  it('an engineering section that was not queried says so, with the reason, never "returned"', async () => {
    const { render, screen } = await import('@testing-library/react');
    const { TeamworkGraphPanel } = await import('../src/components/graph/TeamworkGraphPanel');
    const { teamworkGraphPagesView } = await import('@shared/graph/twgView');
    const AT = '2026-11-18T10:00:00.000Z';
    const PAGE = 'ari:cloud:confluence:c:page/98305';
    const view = {
      ...teamworkGraphPagesView('MC-62', {
        kind: 'read',
        origin: 'live',
        pages: [
          {
            pageId: '98305',
            pageAri: PAGE,
            calls: {
              confluencePageContributors: {
                status: 'ok',
                query: 'confluencePageContributors',
                retrievedAt: AT,
                input: PAGE,
                truncated: false,
                rows: [{ ari: 'ari:cloud:identity::user/712020:al', name: 'Al' }],
              },
              confluencePageOwners: {
                status: 'empty',
                query: 'confluencePageOwners',
                retrievedAt: AT,
                input: PAGE,
              },
              confluencePageLinkedConfluencePages: {
                status: 'empty',
                query: 'confluencePageLinkedConfluencePages',
                retrievedAt: AT,
                input: PAGE,
              },
            },
          },
        ],
      }),
      findings: [],
      sectionStatus: [],
      sectionStates: {
        documentation: {
          state: 'no-results',
          reason: 'Teamwork Graph answered with no relationships.',
        },
        engineering: { state: 'not-queried', reason: 'Not queried: needs scopes not granted.' },
        people: { state: 'results', reason: 'Teamwork Graph returned relationships.' },
      },
    };
    render(
      <TeamworkGraphPanel
        changeKey="MC-62"
        recovery={{
          changeKey: 'MC-62',
          builtAt: AT,
          nodes: [],
          edges: [],
          unassessed: [],
          sources: [],
        }}
        fetcher={async () => ({ ok: true, data: view as never })}
      />,
    );
    const states = await screen.findByRole('list', { name: 'Sections without relationships' });
    expect(states.textContent).toMatch(
      /Engineering work: Not queried\. Not queried: needs scopes not granted\./,
    );
    expect(states.textContent).not.toMatch(/No engineering artifacts returned/);
  });
});
