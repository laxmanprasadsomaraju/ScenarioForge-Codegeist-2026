import { APP_GUIDE_IDS, type AppGuideId as GuideId } from './ids';
import { RECOVERY_GUIDES } from './guidesRecovery';
import { DETECT_GUIDES } from './guidesDetect';
import { REHEARSE_GUIDES } from './guidesRehearse';
import { TEAM_GUIDES } from './guidesTeam';
import type { Guide } from './types';

const ALL: Guide[] = [...DETECT_GUIDES, ...RECOVERY_GUIDES, ...REHEARSE_GUIDES, ...TEAM_GUIDES];

/** The guides in reading order, matching the allow-list in ./ids.ts. */
export const GUIDES: Guide[] = APP_GUIDE_IDS.map((id) => {
  const guide = ALL.find((g) => g.id === id);
  if (!guide) throw new Error(`Guide ${id} has no content.`);
  return guide;
});

export function getGuide(id: GuideId): Guide {
  return GUIDES.find((g) => g.id === id)!;
}

/** Plain text of a guide string: the inline markup removed. */
export function plain(text: string): string {
  return text.replace(/\{\{(.+?)\}\}/g, '$1').replace(/`([^`]+)`/g, '$1');
}

/** Every string of a guide in reading order, markup removed. Used by search and tests. */
export function guideStrings(guide: Guide): string[] {
  return [
    guide.title,
    guide.summary,
    ...guide.badges.flatMap((b) => [b.badge, b.note]),
    ...(guide.before ?? []),
    ...guide.steps.flatMap((s) => [s.text, ...(s.see ? [s.see] : [])]),
    ...guide.see,
    ...guide.trouble.flatMap((t) => [t.problem, t.fix]),
    ...(guide.example ?? []).flatMap((e) => [e.text, e.source]),
  ].map(plain);
}

export interface SearchHit {
  guide: Guide;
  /** The first line that matched, for context under the title. */
  snippet: string;
}

/**
 * Case-insensitive filter over guide titles and text. Every word must appear
 * somewhere in the guide. An empty query returns every guide.
 */
export function searchGuides(query: string): SearchHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return GUIDES.map((guide) => ({ guide, snippet: guide.summary }));
  const hits: SearchHit[] = [];
  for (const guide of GUIDES) {
    const lines = guideStrings(guide);
    const all = lines.join('\n').toLowerCase();
    if (!words.every((w) => all.includes(w))) continue;
    const line = lines.find((l) => words.some((w) => l.toLowerCase().includes(w))) ?? guide.summary;
    hits.push({ guide, snippet: line.length > 140 ? `${line.slice(0, 137)}...` : line });
  }
  return hits;
}
