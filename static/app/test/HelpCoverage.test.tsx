import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { GuideView } from '../src/help/GuideView';
import { getGuide, GUIDES, guideStrings } from '../src/help/guides';
import { APP_GUIDE_IDS, appHelpPath, parseAppHelpLink, ROUTE_GUIDES } from '../src/help/ids';
import { IndexView } from '../src/help/IndexView';
import { ROUTES } from '../src/lib/routes';

vi.mock('../src/lib/api', () => ({ api: {} }));

const text = (id: Parameters<typeof getGuide>[0]) => guideStrings(getGuide(id)).join('\n');

describe('Help coverage: every guide renders and is reachable', () => {
  it.each(GUIDES.map((g) => [g.id, g] as const))('renders %s', (_id, guide) => {
    const view = render(
      <GuideView guide={guide} onOpen={() => {}} headingRef={{ current: null }} />,
    );
    expect(screen.getByRole('heading', { level: 2, name: guide.title })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Steps' })).toBeInTheDocument();
    const steps = screen.getByRole('heading', { level: 3, name: 'Steps' }).closest('section')!;
    expect(within(steps).getAllByRole('listitem').length).toBe(guide.steps.length);
    view.unmount();
  });

  it('links every guide id from the index', () => {
    const onOpen = vi.fn();
    render(<IndexView onOpen={onOpen} headingRef={{ current: null }} />);
    const all = screen.getByRole('heading', { name: 'All guides' }).closest('section')!;
    const hrefs = within(all)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'));
    expect(hrefs).toEqual(APP_GUIDE_IDS.map((id) => appHelpPath(id)));
    for (const id of APP_GUIDE_IDS) {
      expect(parseAppHelpLink(`?guide=${id}`)).toEqual({ kind: 'guide', guide: id });
    }
  });

  it('opens a guide from the index', async () => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(<IndexView onOpen={onOpen} headingRef={{ current: null }} />);
    const all = screen.getByRole('heading', { name: 'All guides' }).closest('section')!;
    await user.click(within(all).getByRole('link', { name: 'Readiness Gate' }));
    expect(onOpen).toHaveBeenCalledWith('readiness-gate');
  });
});

describe('Help coverage: every screen has a guide', () => {
  it('maps every route to a guide that names it', () => {
    for (const route of ROUTES) {
      const guide = ROUTE_GUIDES[route.id];
      expect(guide, route.id).toBeDefined();
      if (route.id === 'help') continue;
      expect(getGuide(guide).routes ?? [], route.id).toContain(route.id);
    }
  });

  it('links each guide to its screens and opens them by path', async () => {
    const user = userEvent.setup();
    for (const guide of GUIDES.filter((g) => (g.routes ?? []).length > 0)) {
      const onGo = vi.fn();
      const view = render(
        <GuideView guide={guide} onOpen={() => {}} onGo={onGo} headingRef={{ current: null }} />,
      );
      const nav = screen.getByRole('navigation', { name: 'Screens in this guide' });
      for (const id of guide.routes!) {
        const route = ROUTES.find((r) => r.id === id)!;
        const link = within(nav).getByRole('link', { name: `Open ${route.label}` });
        expect(link).toHaveAttribute('href', route.path);
        await user.click(link);
        expect(onGo).toHaveBeenLastCalledWith(route.path);
      }
      view.unmount();
    }
  });
});

describe('Help coverage: 4.0 guides say what the code does', () => {
  it('readiness gate: verdicts, declared owner, declaration lines, missing for READY', () => {
    const t = text('readiness-gate');
    for (const s of [
      'BLOCKED',
      'NEEDS REVIEW',
      'UNKNOWN',
      'READY',
      'declared in runbook, not identity-verified',
      'Recovery owner:',
      'Last reviewed:',
      'Security controls preserved:',
      'What is missing for READY',
      'last checked in this browser tab',
    ]) {
      expect(t, s).toContain(s);
    }
  });

  it('runbook drift: no writes, provenance, decisions', () => {
    const t = text('runbook-drift');
    for (const s of [
      'Nothing is written to Confluence',
      'Verified from source',
      'Suggested edit, not verified',
      'Confirm with the service owner.',
      'Approve',
      'Reject',
      'Copy correction',
    ]) {
      expect(t, s).toContain(s);
    }
  });

  it('digital twin: presets, failure modes, MFA branch, seed and replay hash', () => {
    const t = text('digital-twin');
    for (const s of [
      'mc62-baseline-gap',
      'mc62-fixed-runbook-same-failures',
      'Security conflict',
      'break-glass MFA',
      'Seed',
      'Replay hash',
      'Saved to your rehearsal history.',
    ]) {
      expect(t, s).toContain(s);
    }
  });

  it('compare, passport and Teamwork Graph keep their limits', () => {
    const c = text('compare-rehearsals');
    expect(c).toContain('Not like for like');
    expect(c).toContain('After the runbook fix');
    expect(c).toContain('Modelled, not measured');
    const p = text('evidence-passport');
    for (const s of [
      'Verified',
      'Mismatch',
      'Not replayable',
      'Download JSON',
      'Storage not enabled',
    ]) {
      expect(p, s).toContain(s);
    }
    const g = text('teamwork-graph');
    expect(g).toContain('Team membership is not ownership');
    expect(g).toMatch(/intermittent schema rejection/);
    expect(g).toMatch(/GitHub, Bitbucket or GitLab/);
    expect(g).toContain('Refresh');
  });

  it('rovo and MCP: all eight read-only actions, identity required, the MCP evidence wording', () => {
    const t = text('rovo-agents');
    for (const key of [
      'find-recovery-risks',
      'get-service-readiness',
      'prepare-rehearsal',
      'explain-outcome',
      'explain-readiness',
      'investigate-gaps',
      'compare-rehearsals',
      'get-evidence-passport',
    ]) {
      expect(t, key).toContain(key);
    }
    expect(t).toContain('owner-run, log-corroborated tests on an isolated test environment');
    expect(t).toContain('could not identify the signed-in user');
  });
});
