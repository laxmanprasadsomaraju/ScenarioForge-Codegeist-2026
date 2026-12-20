#!/usr/bin/env node
/* global console, process, document, innerWidth, innerHeight, setTimeout */
/**
 * Captures the Help & Guides screenshots from the local dev preview.
 *
 * Real captures only: it drives the real app on the Vite dev server with the
 * synthetic preview fixtures (SF_PREVIEW=1, ?preview=fixtures). Nothing is
 * drawn. For each shot it scrolls the control for the step into view, injects
 * a temporary highlight (a 3px magenta outline and a numbered marker, plainly
 * an annotation), takes a viewport screenshot, then removes the highlight.
 *
 * puppeteer-core is NOT a dependency of this project and is not added to any
 * package.json. This script needs an existing install and a local Chrome:
 *
 *   # terminal 1 (Node 24)
 *   cd static/app && SF_PREVIEW=1 npx vite --port 4310
 *   # terminal 2
 *   PUPPETEER_CORE=/path/to/node_modules/puppeteer-core \
 *   CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
 *   node scripts/help-screenshots.mjs            # all shots
 *   node scripts/help-screenshots.mjs changes    # one shot by id
 *
 * Output: static/app/src/assets/help/<id>.webp (light theme). Review every
 * image by eye before committing: no account ids, emails, names or install ids.
 */
import { createRequire } from 'node:module';
import { mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const puppeteer = require(process.env.PUPPETEER_CORE ?? 'puppeteer-core');
const BASE = process.env.BASE_URL ?? 'http://localhost:4310';
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../static/app/src/assets/help',
);
const MAX_BYTES = 150 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function openApp(page, route = '/', extra = '') {
  await page.goto(`${BASE}/?preview=fixtures${extra}&path=${encodeURIComponent(route)}`, {
    waitUntil: 'networkidle0',
  });
  await page.waitForSelector('h1');
}

/** Clicks the first element of `selector` whose text contains `text`. */
async function clickText(page, selector, text) {
  const ok = await page.evaluate(
    (sel, t) => {
      const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.includes(t));
      if (!el) return false;
      el.click();
      return true;
    },
    selector,
    text,
  );
  if (!ok) throw new Error(`Nothing to click: ${selector} containing "${text}"`);
  await sleep(700);
}

async function waitText(page, selector, text, timeout = 15000) {
  await page.waitForFunction(
    (sel, t) => [...document.querySelectorAll(sel)].some((e) => e.textContent.includes(t)),
    { timeout },
    selector,
    text,
  );
}

async function checkAndOpenFinding(page) {
  await openApp(page, '/changes');
  await waitText(page, 'button', 'Check recovery impact');
  await clickText(page, 'button', 'Check recovery impact');
  await waitText(page, 'h2', 'may depend on');
}

async function playDecisions(page, prefer) {
  for (let i = 0; i < 12; i++) {
    const more = await page.$('.decisions .decision');
    if (!more) return;
    await page.evaluate((pref) => {
      const buttons = [...document.querySelectorAll('.decisions .decision')];
      const pick =
        (pref && buttons.find((b) => new RegExp(pref, 'i').test(b.textContent))) ?? buttons[0];
      pick.click();
    }, prefer ?? null);
    await sleep(450);
  }
}

/** Generates the rehearsal from the first finding and plays it to the report. */
async function toReport(page) {
  await checkAndOpenFinding(page);
  await page.type('input[name="restore-target"]', '30');
  await clickText(page, 'button', 'Rehearse this finding');
  await waitText(page, 'button', 'Start rehearsal');
  await clickText(page, 'button', 'Start rehearsal');
  await page.waitForSelector('.decisions .decision');
  await playDecisions(page, 'as written|check recent|status update|nimbus');
  await page.waitForSelector('#result-title');
}

async function toRetest(page) {
  await toReport(page);
  await page.evaluate(() => document.querySelector('input[name="approve-fix"]').click());
  await sleep(300);
  await clickText(page, 'button', 'Run targeted retest');
  await page.waitForSelector('.decisions .decision');
  await playDecisions(page, 'as updated|status update|nimbus');
  await page.waitForSelector('#verdict-title');
}

/**
 * Each shot: width, optional height, `go` (get the app into the state to show)
 * and `mark` (what to outline, numbered in reading order).
 */
const SHOTS = [
  {
    id: 'command-center',
    go: (p) => openApp(p, '/'),
    mark: [
      { sel: '.conn', n: 1 },
      { sel: '.journey', n: 2 },
      { sel: 'a.nav-link[href="/help"]', n: 3 },
    ],
  },
  {
    id: 'mobile-menu',
    width: 390,
    height: 760,
    go: async (p) => {
      await openApp(p, '/');
      await clickText(p, 'button.menu-toggle', 'Menu');
    },
    mark: [{ sel: 'a.nav-link[href="/help"]', n: 1 }],
  },
  {
    id: 'changes',
    go: async (p) => {
      await openApp(p, '/changes');
      await waitText(p, 'button', 'Check recovery impact');
    },
    mark: [
      { sel: '.toolbar', n: 1 },
      { sel: 'tbody button', text: 'Check recovery impact', n: 2 },
    ],
  },
  {
    id: 'readiness-answer',
    height: 800,
    go: checkAndOpenFinding,
    mark: [
      { sel: '.analysis-statement', n: 1 },
      { sel: '.verdict-facts', n: 2 },
    ],
  },
  {
    id: 'finding-evidence',
    height: 900,
    go: checkAndOpenFinding,
    mark: [
      { sel: '.finding .finding-sources', n: 1 },
      { sel: '.finding .finding-basis', n: 2 },
    ],
  },
  {
    id: 'not-checked',
    go: checkAndOpenFinding,
    mark: [{ sel: '.not-checked', n: 1 }],
  },
  {
    id: 'impact-path',
    height: 900,
    go: async (p) => {
      await checkAndOpenFinding(p);
      await waitText(p, 'h3', 'Sources');
    },
    mark: [
      { sel: '.sources-strip', n: 1 },
      { sel: '.impact-groups', n: 2 },
    ],
  },
  {
    id: 'rehearse-form',
    go: async (p) => {
      await checkAndOpenFinding(p);
      await p.type('input[name="restore-target"]', '30');
    },
    mark: [
      { sel: 'input[name="restore-target"]', n: 1 },
      { sel: 'input[name="notify-target"]', n: 2 },
      { sel: 'button', text: 'Rehearse this finding', n: 3 },
    ],
  },
  {
    id: 'briefing',
    height: 900,
    go: async (p) => {
      await checkAndOpenFinding(p);
      await p.type('input[name="restore-target"]', '30');
      await clickText(p, 'button', 'Rehearse this finding');
      await waitText(p, 'button', 'Start rehearsal');
    },
    mark: [
      { sel: 'button', text: 'Start rehearsal', n: 1 },
      { sel: '.briefing-quotes', n: 2 },
      { sel: '.objective-brief', n: 3 },
    ],
  },
  {
    id: 'rehearsal-running',
    height: 900,
    go: async (p) => {
      await checkAndOpenFinding(p);
      await p.type('input[name="restore-target"]', '30');
      await clickText(p, 'button', 'Rehearse this finding');
      await waitText(p, 'button', 'Start rehearsal');
      await clickText(p, 'button', 'Start rehearsal');
      await p.waitForSelector('.decisions .decision');
      await p.evaluate(() => document.querySelector('.decisions .decision').click());
      await sleep(600);
    },
    mark: [
      { sel: '.clock', n: 1 },
      { sel: '.consequence', n: 2 },
    ],
  },
  {
    id: 'report',
    height: 900,
    go: toReport,
    mark: [
      { sel: '#result-title', n: 1 },
      { sel: '.report-stats', n: 2 },
      { sel: '.report-objectives', n: 3 },
    ],
  },
  {
    id: 'fixes',
    height: 900,
    go: async (p) => {
      await toReport(p);
      await p.evaluate(() => document.querySelector('input[name="approve-fix"]').click());
      await sleep(300);
    },
    mark: [
      { sel: '.fix-approve', n: 1 },
      { sel: '.fix-states', n: 2 },
      { sel: 'button', text: 'Run targeted retest', n: 3 },
    ],
  },
  {
    id: 'remediation',
    height: 900,
    go: toReport,
    mark: [
      { sel: '.remediation .review-strip', n: 1 },
      { sel: '.remediation-body > summary', n: 2 },
    ],
  },
  {
    id: 'retest-verdict',
    height: 900,
    go: toRetest,
    mark: [
      { sel: '#verdict-title', n: 1 },
      { sel: '.verdict-scope', n: 2 },
    ],
  },
  {
    id: 'history-list',
    go: async (p) => {
      await openApp(p, '/reports');
      await waitText(p, 'button', 'Open report');
    },
    mark: [
      { sel: 'tbody tr:first-child button', text: 'Open report', n: 1 },
      { sel: 'tbody tr:first-child .history-status', n: 2 },
    ],
  },
  {
    id: 'history-detail',
    go: async (p) => {
      await openApp(p, '/reports');
      await waitText(p, 'button', 'Open report');
      await clickText(p, 'button', 'Open report');
      await p.waitForSelector('.session-id');
    },
    mark: [
      { sel: '.session-id-row', n: 1 },
      { sel: '.history-integrity', n: 2 },
    ],
  },
  {
    id: 'crisis-unavailable',
    go: async (p) => {
      await openApp(p, '/crisis-room', '&crisis=unavailable');
      await waitText(p, 'h2', 'Team rooms are not available here');
    },
    mark: [{ sel: '.crisis-unavailable', n: 1 }],
  },
  {
    id: 'crisis-start',
    height: 900,
    go: async (p) => {
      await openApp(p, '/crisis-room');
      await waitText(p, 'h2', 'Open a team room');
    },
    mark: [
      { sel: '.crisis-options', n: 1 },
      { sel: 'button', text: 'Open room', n: 2 },
    ],
  },
  {
    id: 'crisis-lobby',
    height: 900,
    go: async (p) => {
      await openApp(p, '/crisis-room');
      await waitText(p, 'h2', 'Open a team room');
      await p.evaluate(() => document.querySelector('input[value="demo"]').click());
      await clickText(p, 'button', 'Open room');
      await waitText(p, 'h2', 'Invite people');
      await clickText(p, 'button', 'Create invite link');
      await p.waitForSelector('.crisis-invite-link');
    },
    mark: [
      { sel: '#lobby-people', n: 1 },
      { sel: '.crisis-invite-link', n: 2 },
      { sel: 'button', text: 'Start exercise', n: 3 },
    ],
  },
  {
    id: 'settings',
    height: 900,
    go: async (p) => {
      await openApp(p, '/settings');
      await waitText(p, 'h2', 'AI availability');
    },
    mark: [{ sel: '[aria-labelledby="sources-title"]', n: 1 }],
  },
];

/** Outlines each target, numbers it, and scrolls the first one to the middle of the view. */
async function annotate(page, marks) {
  await page.evaluate((items) => {
    const found = items.map((it) => {
      const els = [...document.querySelectorAll(it.sel)];
      const el = it.text ? els.find((e) => e.textContent.includes(it.text)) : els[0];
      if (!el) throw new Error(`Highlight target missing: ${it.sel} ${it.text ?? ''}`);
      return { el, n: it.n };
    });
    found[0].el.scrollIntoView({ block: 'center' });
    for (const { el } of found) {
      el.style.outline = '3px solid #d6336c';
      el.style.outlineOffset = '3px';
      el.dataset.helpMark = '1';
    }
  }, marks);
  await sleep(150);
  await page.evaluate((items) => {
    for (const it of items) {
      const els = [...document.querySelectorAll(it.sel)];
      const el = it.text ? els.find((e) => e.textContent.includes(it.text)) : els[0];
      const r = el.getBoundingClientRect();
      const tag = document.createElement('span');
      tag.dataset.helpTag = '1';
      tag.textContent = String(it.n);
      Object.assign(tag.style, {
        position: 'fixed',
        left: `${Math.max(2, r.left - 16)}px`,
        top: `${Math.max(2, r.top - 16)}px`,
        width: '24px',
        height: '24px',
        borderRadius: '999px',
        background: '#d6336c',
        color: '#fff',
        font: '700 13px system-ui, sans-serif',
        display: 'grid',
        placeItems: 'center',
        zIndex: '99999',
        pointerEvents: 'none',
      });
      document.body.append(tag);
    }
  }, marks);
  await sleep(100);
}

async function clean(page) {
  await page.evaluate(() => {
    document.querySelectorAll('[data-help-tag]').forEach((e) => e.remove());
    document.querySelectorAll('[data-help-mark]').forEach((e) => {
      e.style.outline = '';
      e.style.outlineOffset = '';
      delete e.dataset.helpMark;
    });
  });
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const only = process.argv.slice(2);
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true });
  const failed = [];
  try {
    for (const shot of SHOTS) {
      if (only.length && !only.includes(shot.id)) continue;
      const page = await browser.newPage();
      await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
      await page.setViewport({ width: shot.width ?? 1280, height: shot.height ?? 760 });
      try {
        await shot.go(page);
        await annotate(page, shot.mark);
        const file = path.join(OUT, `${shot.id}.webp`);
        let quality = 82;
        for (;;) {
          await page.screenshot({ path: file, type: 'webp', quality });
          const { size } = await stat(file);
          if (size <= MAX_BYTES || quality <= 40) {
            const dims = await page.evaluate(() => [innerWidth, innerHeight]);
            console.log(
              `${shot.id}\t${dims.join('x')}\t${Math.round(size / 1024)} KB\tq${quality}`,
            );
            break;
          }
          quality -= 10;
        }
        await clean(page);
      } catch (error) {
        failed.push(shot.id);
        console.error(`FAILED ${shot.id}: ${error.message}`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  if (failed.length) process.exitCode = 1;
}

await main();
