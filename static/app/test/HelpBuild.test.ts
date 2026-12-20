import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/**
 * Builds the app the way Forge receives it (into a temp folder) and checks how
 * the Help screenshots are emitted: as same-origin files fetched lazily, never
 * as data: URIs or external URLs, and with no dev-preview code in the bundle.
 * This proves the build output only. Whether Forge's Custom UI CSP serves them
 * must still be checked in Jira (see docs/HELP_SCREENSHOT_CHECKLIST.md).
 */
const APP = path.resolve(import.meta.dirname, '..');
let out = '';
const read = (name: string) => readFileSync(path.join(out, name), 'utf8');
let assets: string[] = [];
let files: Record<string, string> = {};

beforeAll(async () => {
  out = mkdtempSync(path.join(os.tmpdir(), 'sf-help-build-'));
  // A real production build in a child process: under Vitest, NODE_ENV is "test", which would
  // keep the dev-preview code (import.meta.env.DEV) in the bundle.
  execFileSync(
    process.execPath,
    [path.join(APP, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', out, '--emptyOutDir'],
    { cwd: APP, env: { ...process.env, NODE_ENV: 'production' }, stdio: 'pipe' },
  );
  assets = readdirSync(path.join(out, 'assets'));
  files = Object.fromEntries(
    ['index.html', ...assets.filter((a) => /\.(js|css)$/.test(a)).map((a) => `assets/${a}`)].map(
      (f) => [f, read(f)],
    ),
  );
}, 120_000);

afterAll(() => {
  if (out) rmSync(out, { recursive: true, force: true });
});

describe('Help build output', () => {
  it('emits every screenshot as a separate .webp file', () => {
    const images = assets.filter((a) => a.endsWith('.webp'));
    expect(images.length).toBeGreaterThanOrEqual(20);
  });

  it('inlines no image or font as a data: URI', () => {
    for (const [name, text] of Object.entries(files)) {
      expect(/data:image\//.test(text), name).toBe(false);
      expect(text, name).not.toMatch(/url\(\s*["']?data:/);
    }
  });

  it('references no external image or stylesheet URL', () => {
    for (const [name, text] of Object.entries(files)) {
      expect(text, name).not.toMatch(/https?:\/\/[^\s"'`)]*\.(webp|png|jpe?g|gif|svg|ico)\b/i);
      expect(text, name).not.toMatch(/url\(\s*["']?https?:/);
    }
    expect(files['index.html']).not.toMatch(/<img[^>]+src=["']https?:/);
  });

  it('loads the images from the Help chunk only, by a path relative to the chunk', () => {
    const help = Object.entries(files).find(([n]) => /assets\/Help-.*\.js$/.test(n));
    expect(help).toBeDefined();
    const [, text] = help!;
    const refs = [
      ...text.matchAll(/new URL\(`([a-z-]+-[A-Za-z0-9_-]+\.webp)`,\s*import\.meta\.url\)/g),
    ];
    expect(refs.length).toBeGreaterThanOrEqual(20);
    for (const m of refs) expect(assets).toContain(m[1]);
    // Neither the page that loads first nor the entry chunk names an image.
    for (const [name, other] of Object.entries(files)) {
      if (name === help![0]) continue;
      expect(other, name).not.toMatch(/\.webp/);
    }
  });

  it('keeps the dev preview out of the bundle', () => {
    for (const [name, text] of Object.entries(files)) {
      expect(/previewFixtures|PREVIEW-14|bridgeStub|crisisPreview/.test(text), name).toBe(false);
    }
  });
});
