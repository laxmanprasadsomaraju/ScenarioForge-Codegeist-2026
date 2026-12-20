import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { analyzeChange, searchTermsForSubjects } from '../shared/analysis';
import { RECOVERY_TERMS } from '../shared/api';
import type { ConfluenceGateway, ConfluenceResponse } from '../src/confluence/client';
import { readRunbookEvidence } from '../src/confluence/client';
import type { JiraIssueGateway, JiraResponse } from '../src/jira/client';
import { getChangeEvidence } from '../src/jira/client';

/**
 * docs/submission/DEMO_DATA_SEED.md tells a judge which pages and issues to create by hand
 * and what ScenarioForge will then show. This test feeds the exact text from that document
 * through the real mapping code and the real analysis engine, so the documented result cannot
 * drift from what the engine does.
 */

const SEED = readFileSync(resolve(__dirname, '../docs/submission/DEMO_DATA_SEED.md'), 'utf8');
const NOW = () => new Date('2026-11-16T12:00:00.000Z');
const ISSUE_A_KEY = 'ABC-1';
const ISSUE_B_KEY = 'ABC-2';

/** The blockquote that follows `marker`, as paragraphs (blank `>` line separates them). */
function quoteAfter(marker: string): string[] {
  const start = SEED.indexOf(marker);
  expect(start, `marker ${marker}`).toBeGreaterThan(-1);
  const lines = SEED.slice(start).split('\n').slice(1);
  const out: string[] = [];
  let inQuote = false;
  for (const line of lines) {
    if (line.startsWith('>')) {
      inQuote = true;
      out.push(line.replace(/^>\s?/, ''));
    } else if (inQuote && line.trim() === '') {
      break;
    } else if (inQuote) {
      break;
    }
  }
  return out;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const inline = (s: string) => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>');

/** Confluence storage HTML for a seed page: `1.` lines become a real ordered list. */
function storageHtml(quote: string[]): string {
  let html = '';
  let list: string[] = [];
  const flush = () => {
    if (list.length > 0) html += `<ol>${list.map((i) => `<li>${i}</li>`).join('')}</ol>`;
    list = [];
  };
  for (const line of quote) {
    const item = /^\d+\.\s+(.*)$/.exec(line);
    if (item) list.push(inline(item[1] ?? ''));
    else if (line.trim() !== '') {
      flush();
      html += `<p>${inline(line)}</p>`;
    }
  }
  flush();
  return html;
}

function response(body: unknown): JiraResponse & ConfluenceResponse {
  return { ok: true, status: 200, json: async () => body };
}

async function pageEvidence(id: string, title: string, quote: string[]) {
  const gw: ConfluenceGateway = {
    searchContent: vi.fn(),
    getPage: vi.fn(async () =>
      response({
        id,
        title,
        spaceId: '1',
        version: { createdAt: '2026-11-10T08:00:00.000Z' },
        body: { storage: { value: storageHtml(quote) } },
        _links: {
          webui: `/spaces/SFDEMO/pages/${id}/x`,
          base: 'https://example.atlassian.net/wiki',
        },
      }),
    ),
  };
  const r = await readRunbookEvidence(gw, id, NOW);
  if (!r.ok) throw new Error('page not readable');
  return r.data;
}

async function changeEvidence(key: string, summary: string, paragraphs: string[]) {
  const gw: JiraIssueGateway = {
    getIssue: vi.fn(async () =>
      response({
        key,
        fields: {
          summary,
          description: {
            type: 'doc',
            version: 1,
            content: paragraphs.map((text) => ({
              type: 'paragraph',
              content: [{ type: 'text', text }],
            })),
          },
          status: { name: 'To Do', statusCategory: { key: 'new' } },
          issuetype: { name: 'Task' },
          updated: '2026-11-10T09:00:00.000+0000',
        },
      }),
    ),
    getRemoteLinks: vi.fn(async () => response([])),
  };
  const r = await getChangeEvidence(gw, key, NOW);
  if (!r.ok) throw new Error('change not readable');
  return r.data;
}

const ISSUE_A_SUMMARY = '[DEMO] Retire LegacyAuth backup SSO tenant';
const ISSUE_B_SUMMARY = '[DEMO] Upgrade marketing email templates';

async function seed() {
  const page1Quote = quoteAfter('**Page 1.**');
  const page2Quote = quoteAfter('**Page 2**');
  const page3Quote = quoteAfter('**Page 3**');
  const issueAQuote = quoteAfter('**Issue A.**').filter((l) => l.trim() !== '');
  const issueBMatch = /\*\*Issue B\*\*[^\n]*Description: `([^`]+)`/.exec(SEED);
  expect(issueBMatch, 'issue B description').not.toBeNull();
  return {
    page1Quote,
    page2Quote,
    page3Quote,
    issueAQuote,
    issueBText: issueBMatch?.[1] ?? '',
    page1: await pageEvidence('1001', '[DEMO] RB-AUTH-01 Customer sign-in recovery', page1Quote),
    page2: await pageEvidence('1002', '[DEMO] RB-DB-02 Database failover runbook', page2Quote),
    page3: await pageEvidence('1003', '[DEMO] Recovery notes without steps', page3Quote),
    changeA: await changeEvidence(ISSUE_A_KEY, ISSUE_A_SUMMARY, issueAQuote),
  };
}

describe('docs/submission/DEMO_DATA_SEED.md matches the analysis engine', () => {
  it('uses the summaries the seed gives for both issues', () => {
    expect(SEED).toContain(`\`${ISSUE_A_SUMMARY}\``);
    expect(SEED).toContain(`\`${ISSUE_B_SUMMARY}\``);
  });

  it('page 1 reads as four ordered steps and step 3 carries the authctl line', async () => {
    const { page1 } = await seed();
    expect(page1.stepSource).toBe('ordered-list');
    expect(page1.steps.map((s) => s.order)).toEqual([1, 2, 3, 4]);
    expect(page1.steps[2]?.instruction).toContain('authctl failover --target legacyauth');
  });

  it('page 3 has no steps, and page 2 has four', async () => {
    const { page2, page3 } = await seed();
    expect(page3.stepSource).toBe('none');
    expect(page3.steps).toEqual([]);
    expect(page2.steps).toHaveLength(4);
  });

  it('every seed page contains a recovery search word, so the Runbooks search finds it', async () => {
    const { page1, page2, page3 } = await seed();
    for (const page of [page1, page2, page3]) {
      const text = `${page.title}\n${page.text}`.toLowerCase();
      expect(
        RECOVERY_TERMS.some((t) => text.includes(t)),
        page.title,
      ).toBe(true);
    }
  });

  it('issue A: Suspected, text match on RB-AUTH-01 step 3, coverage 1 of 1', async () => {
    const { page1, changeA } = await seed();
    const a = analyzeChange(changeA, [page1], '2026-11-16T12:00:00.000Z');
    expect(a.status).toBe('findings');
    expect(a.subjects.map((s) => [s.display, s.action, s.replacement])).toEqual([
      ['LegacyAuth', 'retire', 'NimbusID'],
    ]);
    // The seed says the exact sentence is quoted.
    expect(a.subjects[0]?.excerpt).toContain('decommission the LegacyAuth tenant');
    expect(a.findings).toHaveLength(1);
    const f = a.findings[0];
    expect(f?.pageTitle).toBe('[DEMO] RB-AUTH-01 Customer sign-in recovery');
    expect(f?.stepOrder).toBe(3);
    expect(f?.confidence).toBe('suspected');
    expect(f?.basis).toEqual(['term-match']);
    expect(a.coverage).toMatchObject({ pagesFound: 1, pagesRead: 1, pagesWithoutSteps: 0 });
  });

  it('the search terms for issue A are LegacyAuth and NimbusID, so only page 1 would be read', async () => {
    const { changeA, page1, page2, page3 } = await seed();
    const a = analyzeChange(changeA, [page1], '2026-11-16T12:00:00.000Z');
    const terms = searchTermsForSubjects(a.subjects).map((t) => t.toLowerCase());
    const mentions = (p: { title: string; text: string }) =>
      terms.some((t) => `${p.title}\n${p.text}`.toLowerCase().includes(t));
    expect(mentions(page1)).toBe(true);
    expect(mentions(page2)).toBe(false);
    expect(mentions(page3)).toBe(false);
  });

  it('adding "Related change: <ISSUE-A>" to page 1 makes the same finding Confirmed', async () => {
    expect(SEED).toContain('`Related change: <ISSUE-A>`');
    const s = await seed();
    const withLink = await pageEvidence('1001', s.page1.title, [
      ...s.page1Quote,
      '',
      `Related change: ${ISSUE_A_KEY}`,
    ]);
    const a = analyzeChange(s.changeA, [withLink], '2026-11-16T12:00:00.000Z');
    expect(a.findings).toHaveLength(1);
    expect(a.findings[0]?.stepOrder).toBe(3);
    expect(a.findings[0]?.confidence).toBe('confirmed');
    expect(a.findings[0]?.basis).toEqual(['term-match', 'page-mentions-issue']);
  });

  it('a different issue key on the page does not confirm the finding', async () => {
    const s = await seed();
    const other = await pageEvidence('1001', s.page1.title, [
      ...s.page1Quote,
      '',
      `Related change: ${ISSUE_A_KEY}0`,
    ]);
    const a = analyzeChange(s.changeA, [other], '2026-11-16T12:00:00.000Z');
    expect(a.findings[0]?.confidence).toBe('suspected');
  });

  it('issue B: Not assessed with a reason, never "no findings"', async () => {
    const s = await seed();
    const changeB = await changeEvidence(ISSUE_B_KEY, ISSUE_B_SUMMARY, [s.issueBText]);
    const b = analyzeChange(changeB, [s.page1, s.page2], '2026-11-16T12:00:00.000Z');
    expect(b.status).toBe('not-assessed');
    expect(b.notAssessedReason).toMatch(/No retirement, replacement or migration/);
    expect(b.findings).toEqual([]);
  });

  it('with only the no-steps page, issue A is Not assessed and no step is invented', async () => {
    const s = await seed();
    const a = analyzeChange(s.changeA, [s.page3], '2026-11-16T12:00:00.000Z');
    expect(a.status).toBe('not-assessed');
    expect(a.findings).toEqual([]);
    expect(a.coverage.pagesWithoutSteps).toBe(1);
  });

  it('with no Confluence pages, issue A is Not assessed, never "no conflicts"', async () => {
    const { changeA } = await seed();
    const a = analyzeChange(changeA, [], '2026-11-16T12:00:00.000Z');
    expect(a.status).toBe('not-assessed');
    expect(a.notAssessedReason).toMatch(/No recovery runbooks/);
  });

  it('contains no e-mail address, site host or installation wording from a real site', () => {
    expect(SEED).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/);
    expect(SEED).not.toMatch(/\b[a-z0-9-]+\.atlassian\.net\b/i);
    expect(SEED).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  });
});
