import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { changeNodeId } from '@shared/graph/build';
import { computeImpact, type GetChangeImpactResponse } from '@shared/graph/impact';
import type { ReadinessGraph } from '@shared/graph/types';
import { ImpactGraphView } from '../src/components/graph/ImpactGraphView';
import { mc62Graph } from './fixtures/impactGraph';

const openInJira = vi.fn();
vi.mock('../src/lib/site', () => ({ useSite: () => ({ openInJira }) }));

const impactOf = (graph: ReadinessGraph): GetChangeImpactResponse => {
  const r = computeImpact(graph, changeNodeId(graph.changeKey));
  if (r.status !== 'ok') throw new Error(r.detail);
  return r;
};
function show(graph = mc62Graph()) {
  return render(<ImpactGraphView graph={graph} impact={impactOf(graph)} />);
}
const nodeButton = (name: RegExp) => screen.getByRole('button', { name });
const details = () => within(screen.getByRole('region', { name: 'Selected node' }));
const viewBox = (c: HTMLElement) => c.querySelector('svg')!.getAttribute('viewBox');

describe('ImpactGraphView', () => {
  it('marks the selected node with aria-current, not a toggle state', async () => {
    const user = userEvent.setup();
    show();
    expect(nodeButton(/Jira change: MC-62/).getAttribute('aria-current')).toBe('true');
    await user.click(nodeButton(/Dependency: LegacyAuth/));
    expect(nodeButton(/Dependency: LegacyAuth/).getAttribute('aria-current')).toBe('true');
    expect(nodeButton(/Jira change: MC-62/).getAttribute('aria-current')).toBeNull();
    expect(screen.queryAllByRole('button', { pressed: true })).toHaveLength(0);
  });

  it('keeps one tab stop when the graph changes and the focused node is gone', async () => {
    const user = userEvent.setup();
    const graph = mc62Graph();
    const { rerender } = render(<ImpactGraphView graph={graph} impact={impactOf(graph)} />);
    await user.click(nodeButton(/Runbook step: Step 3/));
    // A newer graph without the step (e.g. the runbook was fixed).
    const fixed: ReadinessGraph = {
      ...graph,
      builtAt: '2026-11-18T10:00:00.000Z',
      nodes: graph.nodes.filter((n) => n.kind === 'change' || n.kind === 'subject'),
      edges: graph.edges.filter((e) => e.id === 'e1' || e.id === 'e2'),
      unassessed: [],
    };
    rerender(<ImpactGraphView graph={fixed} impact={impactOf(fixed)} />);
    const stops = Array.from(document.querySelectorAll('[data-node]')).filter(
      (n) => n.getAttribute('tabindex') === '0',
    );
    expect(stops).toHaveLength(1);
    expect(stops[0]!.getAttribute('data-node')).toBe('change:MC-62');
  });

  it('a runbook node keeps its own source link even when its evidence links elsewhere', async () => {
    const user = userEvent.setup();
    show();
    await user.click(nodeButton(/Runbook: RB-AUTH-01/));
    await user.click(details().getByRole('button', { name: 'Open in Confluence' }));
    expect(openInJira).toHaveBeenCalledWith('/wiki/spaces/SFDEMO/pages/98305');
  });

  it('draws every node as a labelled, keyboard-reachable button with one tab stop', () => {
    show();
    const nodes = screen.getAllByRole('button');
    const graphNodes = nodes.filter((b) => b.hasAttribute('data-node'));
    expect(graphNodes.length).toBe(7); // 6 reached + 1 not-assessed placeholder
    expect(graphNodes.filter((n) => n.getAttribute('tabindex') === '0')).toHaveLength(1);
    expect(nodeButton(/Runbook step: Step 3.*Recovery at risk/)).toBeTruthy();
    expect(nodeButton(/Not assessed: Owning team/)).toBeTruthy();
  });

  it('starts with the change selected and shows its details', () => {
    show();
    expect(details().getByRole('heading', { name: 'Jira change: MC-62' })).toBeTruthy();
    expect(details().getByText('The change every path starts from.')).toBeTruthy();
  });

  it('clicking a node shows why it is there, its provenance and quoted evidence with a source link', async () => {
    const user = userEvent.setup();
    show();
    await user.click(nodeButton(/Runbook step: Step 3/));
    const d = details();
    expect(d.getByText(/basis e3/)).toBeTruthy();
    expect(d.getByText(/Inferred\. Source: Change analysis\. Rule:/)).toBeTruthy();
    expect(d.getByText('authctl failover --target legacyauth')).toBeTruthy();
    await user.click(d.getByRole('button', { name: 'Open in Confluence' }));
    expect(openInJira).toHaveBeenCalledWith('/wiki/spaces/SFDEMO/pages/98305');
  });

  it('a Not assessed placeholder says what was not checked and why, with no evidence claimed', async () => {
    const user = userEvent.setup();
    show();
    await user.click(nodeButton(/Not assessed: Owning team/));
    expect(
      details().getByText(/No team source is connected yet\. \(source: Teamwork Graph\)/),
    ).toBeTruthy();
    expect(details().queryByRole('list')).toBeNull();
  });

  it('labels synthetic data on nodes and in the details', async () => {
    const user = userEvent.setup();
    show(mc62Graph({ demo: true }));
    expect(nodeButton(/Dependency: LegacyAuth.*synthetic/)).toBeTruthy();
    await user.click(nodeButton(/Dependency: LegacyAuth/));
    expect(details().getByText(/Synthetic demo data/)).toBeTruthy();
    expect(details().getByText(/Inferred \(synthetic\)/)).toBeTruthy();
  });

  it('a suspected finding is shown as possibly at risk, separately from its provenance', async () => {
    const user = userEvent.setup();
    show(mc62Graph({ suspected: true }));
    const step = nodeButton(/Runbook step: Step 3.*possibly at risk \(suspected\)/);
    await user.click(step);
    expect(details().getByText(/Inferred, rests on a suspected finding/)).toBeTruthy();
  });

  it('arrow keys move focus along the tree and Enter selects', async () => {
    const user = userEvent.setup();
    show();
    nodeButton(/Jira change: MC-62/).focus();
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(nodeButton(/Dependency: LegacyAuth/));
    expect(document.activeElement?.getAttribute('tabindex')).toBe('0');
    await user.keyboard('{Enter}');
    expect(details().getByRole('heading', { name: 'Dependency: LegacyAuth' })).toBeTruthy();
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(nodeButton(/Jira change: MC-62/));
  });

  it('zoom in, zoom out and fit to view change the visible area, and fit restores it', async () => {
    const user = userEvent.setup();
    const { container } = show();
    const fitted = viewBox(container);
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    const zoomed = viewBox(container);
    expect(zoomed).not.toBe(fitted);
    const w = (v: string | null) => Number(v!.split(' ')[2]);
    expect(w(zoomed)).toBeLessThan(w(fitted));
    await user.click(screen.getByRole('button', { name: 'Zoom out' }));
    await user.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(w(viewBox(container))).toBeGreaterThan(w(fitted));
    await user.click(screen.getByRole('button', { name: 'Fit to view' }));
    expect(viewBox(container)).toBe(fitted);
  });

  it('keyboard shortcuts on a node zoom and fit', async () => {
    const user = userEvent.setup();
    const { container } = show();
    const fitted = viewBox(container);
    nodeButton(/Jira change: MC-62/).focus();
    await user.keyboard('+');
    expect(viewBox(container)).not.toBe(fitted);
    await user.keyboard('0');
    expect(viewBox(container)).toBe(fitted);
  });

  it('has a legend that separates risk colours from provenance line styles', () => {
    show();
    const legend = within(screen.getByRole('list', { name: 'Legend' }));
    for (const text of [
      /Recovery at risk/,
      /Possibly at risk/,
      /Observed/,
      /Inferred/,
      /Not assessed/,
    ]) {
      expect(legend.getByText(text)).toBeTruthy();
    }
  });

  it('scales to its container (responsive): the drawing has a viewBox and no fixed pixel width', () => {
    const { container } = show();
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('viewBox')).toMatch(/^0 0 \d+(\.\d+)? \d+(\.\d+)?$/);
    expect(svg.getAttribute('width')).toBeNull();
  });
});
