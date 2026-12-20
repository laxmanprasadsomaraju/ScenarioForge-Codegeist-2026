import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReadinessGraph } from '@shared/graph/types';
import { App } from '../src/App';
import { NotAvailableYet } from '../src/components/NotAvailableYet';
import { FeatureSlotsProvider, type ImpactGraphSlotProps } from '../src/lib/features';
import { ImpactGraphSlot } from '../src/pages/Readiness';
import { changes, issue } from './helpers';

const api = vi.hoisted(() => ({
  listRehearsalHistory: vi.fn(() =>
    Promise.resolve({
      ok: true,
      data: {
        status: 'UNAVAILABLE',
        detail: 'Rehearsal history is not enabled in this environment.',
      },
    }),
  ),
  getConnectionStatus: vi.fn(),
  listRecentChanges: vi.fn(),
}));
vi.mock('../src/lib/api', () => ({ api }));

beforeEach(() => {
  window.localStorage.clear();
  api.getConnectionStatus.mockResolvedValue({
    ok: true,
    data: { connected: true, userDisplayName: 'Test user', checkedAt: new Date().toISOString() },
  });
  api.listRecentChanges.mockResolvedValue(changes([issue()]));
});

const nav = () => screen.getByRole('navigation', { name: 'ScenarioForge' });

describe('Drift mount point', () => {
  it('is marked coming later and shows only a placeholder while no feature is mounted', async () => {
    const user = userEvent.setup();
    render(<App hostTheming={Promise.resolve(true)} />);
    const link = within(nav()).getByRole('link', { name: /Drift/ });
    expect(link).toHaveTextContent('Drift, coming later');
    await user.click(link);
    expect(await screen.findByRole('heading', { level: 1, name: 'Drift' })).toBeInTheDocument();
    const region = screen.getByRole('region', { name: 'Drift monitoring is not in this version' });
    expect(within(region).getByText('Not available yet')).toBeInTheDocument();
    // No invented figures: nothing numeric is shown in the placeholder.
    expect(region.textContent).not.toMatch(/\d/);
    await user.click(within(region).getByRole('button', { name: 'Run a readiness check' }));
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Readiness checks' }),
    ).toBeInTheDocument();
  });

  it('renders the mounted component and drops "coming later" once a feature is supplied', async () => {
    const user = userEvent.setup();
    const Drift = () => <p>Mounted drift view</p>;
    render(<App hostTheming={Promise.resolve(true)} slots={{ drift: Drift }} />);
    const link = within(nav()).getByRole('link', { name: 'Drift' });
    expect(link).not.toHaveTextContent('coming later');
    await user.click(link);
    expect(await screen.findByText('Mounted drift view')).toBeInTheDocument();
    expect(screen.queryByText('Not available yet')).toBeNull();
  });

  it('adds a Monitor step to the Command center journey that says it is not available', async () => {
    const user = userEvent.setup();
    render(<App hostTheming={Promise.resolve(true)} />);
    const journey = screen.getByRole('list', { name: 'Recovery journey' });
    expect(within(journey).getAllByRole('listitem')).toHaveLength(6);
    expect(within(journey).getByText('Not available yet')).toBeInTheDocument();
    await user.click(
      within(journey).getByRole('button', { name: 'Monitor: open Drift (not available yet)' }),
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Drift' })).toBeInTheDocument();
  });
});

describe('Impact graph mount point', () => {
  const graph = { changeKey: 'MC-62', nodes: [], edges: [] } as unknown as ReadinessGraph;

  it('says the graph is not available when nothing is mounted', () => {
    render(<ImpactGraphSlot changeKey="MC-62" graph={graph} />);
    const note = screen.getByRole('note');
    expect(within(note).getByText('Not available yet')).toBeInTheDocument();
    expect(note).toHaveTextContent('impact path above lists every link');
  });

  it('hands the loaded graph and change key to the mounted component', () => {
    const View = vi.fn((props: ImpactGraphSlotProps) => (
      <p>
        Graph for {props.changeKey}, same object: {String(props.graph === graph)}
      </p>
    ));
    render(
      <FeatureSlotsProvider slots={{ impactGraph: View }}>
        <ImpactGraphSlot changeKey="MC-62" graph={graph} />
      </FeatureSlotsProvider>,
    );
    expect(screen.getByText('Graph for MC-62, same object: true')).toBeInTheDocument();
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('NotAvailableYet', () => {
  it('is a named region with a word-bearing badge and no action unless given one', () => {
    render(
      <NotAvailableYet id="x-title" title="Feature X">
        <p>Not in this version.</p>
      </NotAvailableYet>,
    );
    const region = screen.getByRole('region', { name: 'Feature X' });
    expect(within(region).getByText('Not available yet')).toBeInTheDocument();
    expect(within(region).queryByRole('button')).toBeNull();
  });
});
