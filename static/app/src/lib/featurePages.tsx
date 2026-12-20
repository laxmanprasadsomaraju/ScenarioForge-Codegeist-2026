import {
  createElement,
  lazy,
  type ComponentProps,
  type ComponentType,
  type LazyExoticComponent,
} from 'react';
import { PageHeader } from '../components/PageHeader';
import { useChangeSelection } from './changeSelection';
import type { RouteId } from './routes';

/**
 * Registry of feature screens built in other lanes. Each entry maps a route id
 * to a lazily imported page component (its own chunk). The page renders the
 * whole screen under the shell: its own h1 (PageHeader), plus its loading,
 * empty and error states. Pages take no props; they read links through
 * `useRouter()` and data through their own resolvers.
 *
 * Contract for each module: a named export with the component name below, at
 * the path below. Replacing a module needs no change here.
 */
export type FeaturePageId = Extract<RouteId, 'gate' | 'runbook-drift' | 'compare' | 'passport'>;

const RAW_PAGES: Record<FeaturePageId, LazyExoticComponent<ComponentType>> = {
  gate: lazy(() =>
    import('../components/gate/ReadinessGate').then((m) => ({ default: m.ReadinessGatePage })),
  ),
  'runbook-drift': lazy(() =>
    import('../components/runbookDrift/RunbookDriftReview').then((m) => ({
      default: m.RunbookDriftPage,
    })),
  ),
  compare: lazy(() =>
    import('../components/comparison/RehearsalComparison').then((m) => ({
      default: m.RehearsalComparisonPage,
    })),
  ),
  passport: lazy(() =>
    import('../components/passport/EvidencePassport').then((m) => ({
      default: m.EvidencePassportPage,
    })),
  ),
};

/** Each page receives the change selected elsewhere in the app (null when none). */
type IssuePage = ComponentType<{ issueKey?: string | null }>;
/** Pages that do not render their own h1 get the shared header here. */
const HEADERS: Partial<Record<FeaturePageId, ComponentProps<typeof PageHeader>>> = {
  compare: {
    title: 'Compare rehearsals',
    lead: 'Two saved runs side by side. Times are modelled on a simulated clock, not measured.',
    help: { guide: 'compare-rehearsals', label: 'Help for Compare rehearsals' },
  },
  passport: {
    title: 'Evidence passport',
    lead: 'A versioned, hash-checked record of what was read, decided and rehearsed for one change.',
    help: { guide: 'evidence-passport', label: 'Help for the Evidence passport' },
  },
};

function withSelectedChange(
  id: FeaturePageId,
  Page: LazyExoticComponent<ComponentType>,
): ComponentType {
  return function SelectedChangePage() {
    const { selected, lastChecked } = useChangeSelection();
    const page = createElement(Page as unknown as IssuePage, {
      issueKey: selected?.key ?? lastChecked,
    });
    const header = HEADERS[id];
    return header ? createElement('div', null, createElement(PageHeader, header), page) : page;
  };
}

export const FEATURE_PAGES: Record<FeaturePageId, ComponentType> = Object.fromEntries(
  Object.entries(RAW_PAGES).map(([id, page]) => [
    id,
    withSelectedChange(id as FeaturePageId, page),
  ]),
) as Record<FeaturePageId, ComponentType>;

export function isFeaturePage(id: RouteId): id is FeaturePageId {
  return id in FEATURE_PAGES;
}
