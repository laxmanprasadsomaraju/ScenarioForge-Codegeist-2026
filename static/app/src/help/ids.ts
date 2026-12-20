import { HELP_PATH, MAX_HELP_QUERY_LENGTH, type GUIDE_IDS } from '@shared/links/helpLink';
import type { RouteId } from '../lib/routes';

/**
 * Guide ids known to the app. The shared allow-list (shared/links/helpLink.ts)
 * holds the ids the backend and agents may link to; the guides for the 4.0
 * screens are app-only, so they live here and are linked only from inside the
 * app. The same rules apply: a link names at most one id from this fixed list,
 * and anything else opens the index.
 */
export const APP_ONLY_GUIDE_IDS = [
  'runbooks',
  'teamwork-graph',
  'readiness-gate',
  'runbook-drift',
  'digital-twin',
  'compare-rehearsals',
  'rehearsal-drift',
  'evidence-passport',
] as const;

/** Every guide, in reading order. */
export const APP_GUIDE_IDS = [
  'getting-started',
  'readiness',
  'evidence',
  'runbooks',
  'teamwork-graph',
  'readiness-gate',
  'runbook-drift',
  'rehearsals',
  'digital-twin',
  'report',
  'fixes',
  'history',
  'compare-rehearsals',
  'rehearsal-drift',
  'evidence-passport',
  'rovo-agents',
  'crisis',
  'remediation',
  'settings',
] as const satisfies readonly ((typeof GUIDE_IDS)[number] | (typeof APP_ONLY_GUIDE_IDS)[number])[];

export type AppGuideId = (typeof APP_GUIDE_IDS)[number];

export function isAppGuideId(value: unknown): value is AppGuideId {
  return typeof value === 'string' && (APP_GUIDE_IDS as readonly string[]).includes(value);
}

/** The canonical app path for the index, or for one guide. */
export function appHelpPath(guide?: AppGuideId): string {
  if (guide === undefined) return HELP_PATH;
  if (!isAppGuideId(guide)) throw new TypeError('guide is not a known guide.');
  return `${HELP_PATH}?guide=${guide}`;
}

export type AppHelpLink = { kind: 'index' } | { kind: 'guide'; guide: AppGuideId };

/** Reads a Help location's query. Anything but exactly `guide=<known id>` opens the index. */
export function parseAppHelpLink(search: string): AppHelpLink {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  if (raw === '' || raw.length > MAX_HELP_QUERY_LENGTH) return { kind: 'index' };
  const eq = raw.indexOf('=');
  if (eq <= 0 || raw.slice(0, eq) !== 'guide') return { kind: 'index' };
  const value = raw.slice(eq + 1);
  return isAppGuideId(value) ? { kind: 'guide', guide: value } : { kind: 'index' };
}

/** The guide that teaches each navigable screen. Every route has one. */
export const ROUTE_GUIDES: Record<RouteId, AppGuideId> = {
  overview: 'getting-started',
  changes: 'readiness',
  readiness: 'readiness',
  plans: 'runbooks',
  gate: 'readiness-gate',
  'runbook-drift': 'runbook-drift',
  simulations: 'rehearsals',
  'crisis-room': 'crisis',
  compare: 'compare-rehearsals',
  reports: 'history',
  drift: 'rehearsal-drift',
  passport: 'evidence-passport',
  help: 'getting-started',
  settings: 'settings',
};
