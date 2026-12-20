import type { FeatureSlotId } from './features';

export type RouteId =
  | 'overview'
  | 'changes'
  | 'plans'
  | 'readiness'
  | 'simulations'
  | 'crisis-room'
  | 'reports'
  | 'drift'
  | 'gate'
  | 'runbook-drift'
  | 'compare'
  | 'passport'
  | 'help'
  | 'settings';

/** Where a destination sits in the journey: Detect, Understand, Rehearse, Verify. */
export type NavGroup = 'home' | 'detect' | 'understand' | 'rehearse' | 'verify' | 'footer';

export interface RouteDef {
  id: RouteId;
  path: string;
  /** The destination's name in the navigation. Plain words, no milestone codes. */
  label: string;
  group: NavGroup;
  /** Shown but not working yet; the nav says "coming later" instead of a milestone. */
  upcoming?: boolean;
  /**
   * A feature slot that supplies the screen. While no component is mounted in
   * the slot, the nav marks the destination "coming later" (see lib/features).
   */
  slot?: Exclude<FeatureSlotId, 'impactGraph'>;
}

// Paths never change, so existing Jira URLs and deep links stay valid; only labels do.
export const ROUTES: RouteDef[] = [
  { id: 'overview', path: '/', label: 'Command center', group: 'home' },
  { id: 'changes', path: '/changes', label: 'Changes', group: 'detect' },
  { id: 'readiness', path: '/readiness-checks', label: 'Readiness checks', group: 'understand' },
  { id: 'plans', path: '/recovery-plans', label: 'Runbooks', group: 'understand' },
  { id: 'gate', path: '/readiness-gate', label: 'Readiness gate', group: 'understand' },
  { id: 'runbook-drift', path: '/runbook-drift', label: 'Runbook drift', group: 'understand' },
  { id: 'simulations', path: '/simulations', label: 'Rehearsals', group: 'rehearse' },
  { id: 'crisis-room', path: '/crisis-room', label: 'Crisis room', group: 'rehearse' },
  { id: 'compare', path: '/compare-rehearsals', label: 'Compare rehearsals', group: 'rehearse' },
  { id: 'reports', path: '/reports', label: 'History', group: 'verify' },
  { id: 'drift', path: '/drift', label: 'Drift', group: 'verify', slot: 'drift' },
  { id: 'passport', path: '/evidence-passport', label: 'Evidence passport', group: 'verify' },
  { id: 'help', path: '/help', label: 'Help & Guides', group: 'footer' },
  { id: 'settings', path: '/settings', label: 'Settings', group: 'footer' },
];

export function routeForPath(pathname: string): RouteDef {
  const clean = pathname.replace(/\/+$/, '') || '/';
  return ROUTES.find((r) => r.path === clean) ?? ROUTES[0]!;
}
