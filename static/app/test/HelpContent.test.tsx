import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_RUNBOOKS_READ } from '@shared/analysis/types';
import { GUIDE_IDS } from '@shared/links/helpLink';
import { APP_GUIDE_IDS, APP_ONLY_GUIDE_IDS } from '../src/help/ids';
import { FIGURES } from '../src/help/figures';
import { getGuide, GUIDES, guideStrings, plain, searchGuides } from '../src/help/guides';
import { JOURNEY, PLACEHOLDERS } from '../src/help/journey';
import { FEATURE_BADGES } from '../src/help/types';
import { ROUTES } from '../src/lib/routes';

const APP = path.resolve(import.meta.dirname, '..');
const ROOT = path.resolve(APP, '../..');
const IMAGES = path.join(APP, 'src/assets/help');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === 'build' || name === 'assets') continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

const allText = GUIDES.flatMap((g) => guideStrings(g)).join('\n');

describe('Help guides: structure', () => {
  it('has every guide in the fixed order, each complete', () => {
    expect(GUIDES.map((g) => g.id)).toEqual([...APP_GUIDE_IDS]);
    // The shared allow-list (backend and agent links) is a subset; the rest are app-only.
    expect(new Set(APP_GUIDE_IDS)).toEqual(new Set([...GUIDE_IDS, ...APP_ONLY_GUIDE_IDS]));
    expect(APP_GUIDE_IDS.length).toBe(GUIDE_IDS.length + APP_ONLY_GUIDE_IDS.length);
    expect(GUIDES.map((g) => g.title)).toEqual([
      'Getting Started',
      'Changes & Readiness Checks',
      'Understanding Evidence & Impact Paths',
      'Runbooks',
      'Teamwork Graph',
      'Readiness Gate',
      'Runbook Drift Review',
      'Recovery Rehearsals',
      'Recovery Digital Twin',
      'After-Action Reports',
      'Fixes & Targeted Retests',
      'History & Session IDs',
      'Compare Rehearsals',
      'Drift: Is a Rehearsal Still Valid?',
      'Evidence Passport',
      'Rovo AI Agents & MCP Actions',
      'Crisis Room',
      'Jira Remediation & Approvals',
      'Settings, Permissions & Troubleshooting',
    ]);
    for (const g of GUIDES) {
      expect(g.steps.length, g.id).toBeGreaterThanOrEqual(4);
      expect(g.see.length, g.id).toBeGreaterThan(0);
      expect(g.trouble.length, g.id).toBeGreaterThanOrEqual(3);
      expect(g.badges.length, g.id).toBeGreaterThan(0);
    }
  });

  it('uses only the fixed set of feature badges', () => {
    for (const g of GUIDES) {
      for (const { badge, note } of g.badges) {
        expect(FEATURE_BADGES as readonly string[], g.id).toContain(badge);
        expect(note.length).toBeGreaterThan(10);
      }
    }
    expect([...FEATURE_BADGES]).toEqual([
      'Available',
      'Needs configuration',
      'Disabled in this build',
      'Pending, not yet tested live',
    ]);
  });

  it('walks all sixteen journey steps, each pointing at a guide that covers it', () => {
    expect(JOURNEY.map((s) => s.n)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    for (const step of JOURNEY) {
      expect(getGuide(step.guide).journey, `step ${step.n}`).toContain(step.n);
    }
    const covered = new Set(GUIDES.flatMap((g) => g.journey));
    for (let n = 1; n <= 16; n++) expect(covered.has(n), `journey ${n}`).toBe(true);
  });

  it('says the key statuses in the right guides', () => {
    expect(getGuide('history').badges.map((b) => b.badge)).toContain('Needs configuration');
    expect(getGuide('rovo-agents').badges.map((b) => b.badge)).toEqual(
      expect.arrayContaining(['Needs configuration', 'Pending, not yet tested live']),
    );
    expect(getGuide('crisis').badges.map((b) => b.badge)).toEqual(
      expect.arrayContaining(['Needs configuration', 'Pending, not yet tested live']),
    );
    expect(getGuide('remediation').badges.map((b) => b.badge)).toContain('Disabled in this build');
    expect(getGuide('readiness').badges.map((b) => b.badge)).toContain('Needs configuration');
  });

  it('documents the rovo starter prompts, the usage limit and the Session ID route', () => {
    const rovo = guideStrings(getGuide('rovo-agents')).join('\n');
    expect(rovo).toContain('What recovery risks does this change have?');
    expect(rovo).toContain('Which services does this change affect?');
    expect(rovo).toContain('Prepare a rehearsal for this change');
    expect(rovo).toContain('Explain the outcome of rehearsal');
    expect(rovo).toContain('AI features are switched off for this app');
    expect(rovo).toMatch(/no longer refuse when ScenarioForge AI is off/);
    expect(rovo).toMatch(/usage limit/i);
    expect(rovo).toMatch(/Copy/);
    expect(rovo).toMatch(/never turned into a pass|never decide/i);
  });

  it('names the app owner, not an admin, as the one who switches AI (and storage, crisis room) on', () => {
    const rovo = guideStrings(getGuide('rovo-agents')).join('\n');
    expect(rovo).toContain('switched on by the app owner (a Forge setting)');
    expect(rovo).toContain('The app owner has not enabled them');
    expect(allText).not.toMatch(/an admin has not enabled/i);
    expect(allText).not.toMatch(/switched on by an admin/);
    expect(allText).not.toMatch(/site admin has not enabled/i);
    expect(allText).not.toMatch(/an admin (switches|turns|must switch)/i);
  });

  it('cites the recorded numbers for the MC-62 example', () => {
    expect(allText).toContain('26 simulated minutes');
    expect(allText).toContain('3 of 4 objectives');
    expect(allText).toContain('11 simulated minutes');
    expect(allText).toContain('4 of 4 objectives');
    expect(allText).toContain('Gap resolved');
    expect(allText).toContain('docs/M3_LIVE_TEST.md');
    expect(allText).toContain('docs/M4_M5_LIVE_TEST.md');
    expect(allText).toContain('docs/M6_PHASE2_LIVE_TEST.md');
  });
});

describe('Help guides: accuracy against the source', () => {
  // The corpus is every source file the labels can come from, minus the help content itself.
  const sources = [
    ...walk(path.join(APP, 'src')),
    ...walk(path.join(ROOT, 'shared')),
    ...walk(path.join(ROOT, 'src')),
  ].filter((f) => !f.includes(`${path.sep}help${path.sep}`) && !f.endsWith('pages/Help.tsx'));
  const corpus = sources.map((f) => readFileSync(f, 'utf8')).join('\n');

  const labels = [
    ...new Set(
      GUIDES.flatMap((g) => [...JSON.stringify(g).matchAll(/\{\{(.+?)\}\}/g)]).map((m) =>
        m[1]!.replace(/\\u2019/g, '’'),
      ),
    ),
  ];

  it('quotes at least a hundred distinct on-screen labels', () => {
    expect(labels.length).toBeGreaterThan(100);
  });

  it('only quotes on-screen labels that exist in the source', () => {
    const missing = labels.filter((label) => !corpus.includes(label));
    expect(missing).toEqual([]);
  });

  it('names every sidebar destination as the app does', () => {
    for (const name of [
      'Command center',
      'Changes',
      'Readiness checks',
      'Runbooks',
      'Rehearsals',
      'Crisis room',
      'History',
      'Settings',
      'Help & Guides',
    ]) {
      expect(ROUTES.map((r) => r.label)).toContain(name);
    }
  });

  it('quotes the exact controls the brief names', () => {
    for (const exact of [
      'Approve for the retest',
      'Run targeted retest',
      'Check for duplicates',
      'Rehearse this finding',
      'Session ID',
      'Copy',
    ]) {
      expect(labels, exact).toContain(exact);
    }
  });

  it('never says a simulated fix or approval updates Jira or Confluence', () => {
    // Quoted on-screen labels (for example "Jira work item created") are not claims.
    const prose = [...labels]
      .sort((a, b) => b.length - a.length)
      .reduce((text, label) => text.split(label).join('LABEL'), allText);
    const sentences = prose.split(/(?<=[.!?])\s+|\n/);
    const claims = sentences.filter(
      (s) =>
        /\b(fix|fixes|approval|approve[sd]?|retest|remediation)\b/i.test(s) &&
        /\b(jira|confluence|runbook)\b/i.test(s) &&
        /\b(updates?|edits?|writes?|written|creates?|created|modifies|modified)\b/i.test(s),
    );
    const unqualified = claims.filter(
      (s) =>
        !/\b(not|never|no|nothing|only|without|disabled|refuses|cannot|until|unless|if|before|would)\b/i.test(
          s,
        ),
    );
    expect(unqualified).toEqual([]);
    expect(plain(guideStrings(getGuide('fixes')).join(' '))).toMatch(
      /does not update the real runbook/,
    );
    expect(allText).toMatch(/creates nothing in Jira/);
  });

  it('states the real limits, not the search size', () => {
    // A check searches Confluence for pages, then reads at most MAX_RUNBOOKS_READ of them.
    const readiness = guideStrings(getGuide('readiness')).join('\n');
    expect(readiness).toContain(`up to ${MAX_RUNBOOKS_READ} of them`);
    expect(allText).not.toMatch(/up to 25 (recovery )?runbooks/i);
  });

  it('never presents unrecorded or synthetic results as observed', () => {
    expect(allText).not.toMatch(/Live verified/i);
    expect(allText).not.toMatch(/two-user[^.]*(passed|verified)/i);
  });

  it('carries no external URL, installation id, account id or emoji', () => {
    expect(allText).not.toMatch(/https?:\/\//);
    expect(allText).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(allText).not.toMatch(/@[a-z0-9.-]+\.[a-z]{2,}/i);
    expect(allText).not.toMatch(/\p{Extended_Pictographic}/u);
  });
});

describe('Help screenshots and placeholders', () => {
  const referencedFigures = GUIDES.flatMap((g) =>
    g.steps.flatMap((s) => (s.figure ? [s.figure] : [])),
  );
  const referencedPlaceholders = GUIDES.flatMap((g) =>
    g.steps.flatMap((s) => (s.placeholder ? [s.placeholder] : [])),
  );

  it('every referenced figure exists with alt text, a caption and a real file', () => {
    expect(referencedFigures.length).toBeGreaterThanOrEqual(15);
    for (const id of referencedFigures) {
      const figure = FIGURES[id];
      expect(figure, id).toBeDefined();
      expect(figure!.alt.trim().length, `${id} alt`).toBeGreaterThan(20);
      expect(figure!.caption.trim().length, `${id} caption`).toBeGreaterThan(10);
      const file = path.join(IMAGES, figure!.file);
      const { size } = statSync(file);
      // Over 4096 bytes so Vite never inlines it, and within the size budget.
      expect(size, `${id} size`).toBeGreaterThan(4096);
      expect(size, `${id} size`).toBeLessThanOrEqual(150 * 1024);
      expect(figure!.width).toBeGreaterThan(0);
      expect(figure!.height).toBeGreaterThan(0);
    }
  });

  it('alt text numbers no marker the caption does not', () => {
    // Captions list markers as "1: ..."; alt text says "numbered 1" or ends a phrase with the
    // number. The highest marker must agree, so alt text never describes a control that is not in
    // the capture. A number followed by "of" or "min" is a figure on the screen, not a marker.
    const highest = (text: string, pattern: RegExp) =>
      Math.max(0, ...[...text.matchAll(pattern)].map((m) => Number(m[1])));
    for (const [id, figure] of Object.entries(FIGURES)) {
      const inCaption = highest(figure.caption, /(?:^|\. )(\d):/g);
      const inAlt = highest(figure.alt, /(?<!of )\b([1-9])\b(?! of| min)/g);
      expect(inAlt, id).toBe(inCaption);
    }
  });

  it('only says the restore-target error shows once a bad value is typed', () => {
    const text = guideStrings(getGuide('rehearsals')).join('\n');
    expect(text).not.toMatch(/until the restore target is valid/);
  });

  it('has no unused image and no figure without a file', () => {
    const onDisk = readdirSync(IMAGES)
      .filter((f) => f.endsWith('.webp'))
      .sort();
    const declared = Object.values(FIGURES)
      .map((f) => f.file)
      .sort();
    expect(onDisk).toEqual(declared);
    expect(new Set(referencedFigures)).toEqual(new Set(Object.keys(FIGURES)));
  });

  it('keeps the whole image set sensible in size', () => {
    const total = readdirSync(IMAGES)
      .filter((f) => f.endsWith('.webp'))
      .reduce((n, f) => n + statSync(path.join(IMAGES, f)).size, 0);
    expect(total).toBeLessThan(1.5 * 1024 * 1024);
  });

  it('lists every placeholder in the checklist, and nothing else', () => {
    const doc = readFileSync(path.join(ROOT, 'docs/HELP_SCREENSHOT_CHECKLIST.md'), 'utf8');
    const rows = [...doc.matchAll(/^\|\s*(SN-\d{2})\s*\|/gm)].map((m) => m[1]!);
    expect(new Set(rows).size).toBe(rows.length);
    expect(new Set(rows)).toEqual(new Set(Object.keys(PLACEHOLDERS)));
    expect(new Set(referencedPlaceholders)).toEqual(new Set(Object.keys(PLACEHOLDERS)));
    // Each row names a guide, a step and what to redact.
    for (const id of rows) {
      const row = doc.split('\n').find((l) => l.startsWith(`| ${id}`))!;
      expect(row.split('|').filter((c) => c.trim() !== '').length).toBe(7);
      expect(row).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
    }
  });
});

describe('Help search index', () => {
  it('finds guides by title and by step text, case-insensitively', () => {
    expect(searchGuides('').length).toBe(GUIDES.length);
    expect(searchGuides('session id').map((h) => h.guide.id)).toContain('history');
    expect(searchGuides('SESSION ID').map((h) => h.guide.id)).toContain('rovo-agents');
    expect(searchGuides('Approve for the retest').map((h) => h.guide.id)).toContain('fixes');
    expect(searchGuides('crisis').map((h) => h.guide.id)).toContain('crisis');
  });

  it('requires every word and returns nothing for nonsense', () => {
    expect(searchGuides('session zzzzzqqqq')).toEqual([]);
    expect(searchGuides('   ').length).toBe(GUIDES.length);
  });
});
