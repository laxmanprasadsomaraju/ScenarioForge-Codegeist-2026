/**
 * Links into Help & Guides, in the same canonical style as deepLink.ts. A link
 * names at most one guide from a fixed allow-list. Unlike a readiness or
 * rehearsal link it carries no identifiers and nothing it says is read from
 * Jira, so an unknown or malformed value is not an error: it opens the Help
 * index. Nothing from the query is ever echoed back or used as anything but a
 * lookup key into the list below.
 */

export const HELP_PATH = '/help';

/** The guides, in reading order. Content lives in static/app/src/help; the ids live here. */
export const GUIDE_IDS = [
  'getting-started',
  'readiness',
  'evidence',
  'rehearsals',
  'report',
  'fixes',
  'history',
  'rovo-agents',
  'crisis',
  'remediation',
  'settings',
] as const;

export type GuideId = (typeof GUIDE_IDS)[number];

export const MAX_HELP_QUERY_LENGTH = 64;

export function isGuideId(value: unknown): value is GuideId {
  return typeof value === 'string' && (GUIDE_IDS as readonly string[]).includes(value);
}

export type HelpLink = { kind: 'index' } | { kind: 'guide'; guide: GuideId };

/** The canonical app path for the index, or for one guide. */
export function helpPath(guide?: GuideId): string {
  if (guide === undefined) return HELP_PATH;
  if (!isGuideId(guide)) throw new TypeError('guide is not a known guide.');
  return `${HELP_PATH}?guide=${guide}`;
}

/** Reads a Help location's query. Anything but exactly `guide=<known id>` opens the index. */
export function parseHelpLink(search: string): HelpLink {
  const raw = search.startsWith('?') ? search.slice(1) : search;
  if (raw === '' || raw.length > MAX_HELP_QUERY_LENGTH) return { kind: 'index' };
  const eq = raw.indexOf('=');
  if (eq <= 0 || raw.slice(0, eq) !== 'guide') return { kind: 'index' };
  const value = raw.slice(eq + 1);
  return isGuideId(value) ? { kind: 'guide', guide: value } : { kind: 'index' };
}
