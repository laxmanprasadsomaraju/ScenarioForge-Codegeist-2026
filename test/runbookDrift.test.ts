import { describe, expect, it, vi } from 'vitest';
import { extractChangeSubjects, searchTermsForSubjects } from '../shared/analysis';
import {
  NOT_ASSESSED_NO_PAGES,
  NOT_ASSESSED_NO_STEPS,
  NOT_ASSESSED_PARTIAL,
  correctionCopyText,
  detectRunbookDrift,
} from '../shared/runbookDrift';
import type { RunbookDriftInput } from '../shared/runbookDrift';
import { getRunbookDrift } from '../src/runbookDrift/resolver';
import { RB_AUTH, RB_DB, change, runbook } from './fixtures/analysis/cases';

/** Synthetic MC-62-shaped change: LegacyAuth retired, replaced by NimbusID. */
const MC62 = change(
  'MC-62',
  'Retire LegacyAuth backup SSO tenant',
  'We will decommission the LegacyAuth tenant on 30 November. NimbusID replaces LegacyAuth as the secondary identity provider.',
);
const SUBJECTS = extractChangeSubjects(MC62);
const AT = '2026-11-18T10:00:00.000Z';

function input(extra: Partial<RunbookDriftInput>): RunbookDriftInput {
  return { change: { key: 'MC-62' }, subjects: SUBJECTS, runbooks: [], checkedAt: AT, ...extra };
}

describe('detectRunbookDrift', () => {
  it('flags MC-62 RB-AUTH-01 step 3 as an outdated dependency with quoted evidence', () => {
    const report = detectRunbookDrift(input({ runbooks: [RB_AUTH] }));
    expect(report.status).toBe('findings');
    const outdated = report.findings.find((f) => f.kind === 'outdated-dependency');
    expect(outdated).toMatchObject({
      severity: 'high',
      source: { pageId: '98305', stepOrder: 3, quote: RB_AUTH.steps[2]!.instruction },
      jira: { key: 'MC-62', quote: 'We will decommission the LegacyAuth tenant on 30 November.' },
      subject: { term: 'legacyauth', replacement: 'NimbusID' },
      aiAssisted: false,
    });
    expect(outdated!.source.quote).toContain('authctl failover --target legacyauth');
    expect(outdated!.proposedCorrection).toContain('--target nimbusid');
  });

  it('flags a missing fallback when no step covers the replacement', () => {
    const report = detectRunbookDrift(input({ runbooks: [RB_AUTH] }));
    const missing = report.findings.find((f) => f.kind === 'missing-fallback');
    expect(missing?.source.stepOrder).toBe(3);
    expect(missing?.proposedCorrection).toMatch(/If LegacyAuth is unavailable/);

    const covered = runbook('1', 'Covered', [
      'Run authctl failover --target legacyauth.',
      'If that fails, fall back to NimbusID via authctl failover --target nimbusid.',
    ]);
    const kinds = detectRunbookDrift(input({ runbooks: [covered] })).findings.map((f) => f.kind);
    expect(kinds).not.toContain('missing-fallback');
  });

  it('flags conflicting failover targets across pages', () => {
    const other = runbook('2', 'RB-AUTH-02', ['Run authctl failover --target nimbusid.']);
    const report = detectRunbookDrift(input({ runbooks: [RB_AUTH, other] }));
    const conflict = report.findings.find((f) => f.kind === 'conflicting-instruction');
    expect(conflict?.source).toMatchObject({ pageId: '98305', stepOrder: 3 });
    expect(conflict?.conflictsWith).toMatchObject({ pageId: '2', stepOrder: 1 });
    expect(conflict?.proposedCorrection).toContain('NimbusID');
  });

  it('flags stale references outside the numbered steps', () => {
    const page = {
      ...runbook('3', 'Contacts', ['Page the on-call engineer.']),
      text: 'Escalation\nSee the LegacyAuth admin guide for tenant settings.\nPage the on-call engineer.',
    };
    const report = detectRunbookDrift(input({ runbooks: [page] }));
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0]).toMatchObject({
      kind: 'stale-reference',
      severity: 'low',
      source: { stepOrder: null, quote: 'See the LegacyAuth admin guide for tenant settings.' },
      proposedCorrection: 'See the NimbusID admin guide for tenant settings.',
    });
  });

  it('reports unread and unparseable pages as not assessed, never clean', () => {
    const unread = { pageId: '9', title: 'Unread', reason: 'Could not be read.' };
    expect(detectRunbookDrift(input({ unreadPages: [unread] }))).toMatchObject({
      status: 'not-assessed',
      notAssessedReason: NOT_ASSESSED_NO_PAGES,
      notAssessed: [unread],
    });
    const noSteps = runbook('8', 'Prose only', []);
    const prose = detectRunbookDrift(input({ runbooks: [noSteps] }));
    expect(prose.status).toBe('not-assessed');
    expect(prose.notAssessed[0]).toMatchObject({ pageId: '8', reason: NOT_ASSESSED_NO_STEPS });

    const partial = detectRunbookDrift(input({ runbooks: [RB_DB], unreadPages: [unread] }));
    expect(partial).toMatchObject({
      status: 'not-assessed',
      notAssessedReason: NOT_ASSESSED_PARTIAL,
    });
    expect(detectRunbookDrift(input({ runbooks: [RB_DB] })).status).toBe('no-findings');
  });

  describe('correction provenance', () => {
    const WARNING =
      'Suggested edit, not verified: no source shows this command for NimbusID. Confirm with the service owner.';

    it('MC-62: Jira only says "replaced by NimbusID", so the substituted command is unverified', () => {
      const report = detectRunbookDrift(
        input({
          change: { key: 'MC-62', summary: MC62.summary, descriptionText: MC62.descriptionText },
          runbooks: [RB_AUTH],
        }),
      );
      const outdated = report.findings.find((f) => f.kind === 'outdated-dependency')!;
      expect(outdated.proposedCorrection).toContain('authctl failover --target nimbusid');
      expect(outdated.correctionProvenance).toEqual({
        status: 'substitution-unverified',
        checkedText: 'authctl failover --target nimbusid',
        warning: WARNING,
      });
      const missing = report.findings.find((f) => f.kind === 'missing-fallback')!;
      expect(missing.correctionProvenance.status).toBe('substitution-unverified');
      expect(correctionCopyText(outdated)).toContain(WARNING);
      expect(correctionCopyText(outdated).startsWith(WARNING)).toBe(true);
    });

    it('verifies from another runbook step that shows the replacement command, with a quote', () => {
      const other = runbook('2', 'RB-AUTH-02', [
        'If NimbusID is degraded, run authctl failover --target nimbusid and watch logins.',
      ]);
      const report = detectRunbookDrift(input({ runbooks: [RB_AUTH, other] }));
      const outdated = report.findings.find((f) => f.kind === 'outdated-dependency')!;
      expect(outdated.correctionProvenance).toEqual({
        status: 'verified-from-source',
        checkedText: 'authctl failover --target nimbusid',
        evidence: {
          origin: 'runbook',
          source: expect.objectContaining({
            pageId: '2',
            stepOrder: 1,
            quote: other.steps[0]!.instruction,
          }),
        },
      });
      const conflict = report.findings.find((f) => f.kind === 'conflicting-instruction')!;
      expect(conflict.correctionProvenance.status).toBe('verified-from-source');
      const copied = correctionCopyText(outdated);
      expect(copied).not.toContain('not verified');
      expect(copied).toContain('Verified from source (RB-AUTH-02, step 1)');
    });

    it('verifies from Jira text that states the new command', () => {
      const report = detectRunbookDrift(
        input({
          change: {
            key: 'MC-62',
            descriptionText: 'After cutover, operators run `authctl failover --target nimbusid`.',
          },
          runbooks: [RB_AUTH],
        }),
      );
      const outdated = report.findings.find((f) => f.kind === 'outdated-dependency')!;
      expect(outdated.correctionProvenance).toMatchObject({
        status: 'verified-from-source',
        evidence: {
          origin: 'jira',
          key: 'MC-62',
          quote: 'After cutover, operators run `authctl failover --target nimbusid`.',
        },
      });
    });

    it('labels corrections without a named replacement as guidance only (no command text)', () => {
      const retire = change('MC-70', 'Retire LegacyAuth', 'We will decommission LegacyAuth.');
      const report = detectRunbookDrift(
        input({
          change: { key: 'MC-70' },
          subjects: extractChangeSubjects(retire),
          runbooks: [RB_AUTH],
        }),
      );
      expect(report.findings.length).toBeGreaterThan(0);
      for (const f of report.findings) {
        expect(f.correctionProvenance.status).toBe('guidance-only');
        expect(f.proposedCorrection).not.toContain('--target');
      }
    });
  });

  it('is deterministic', () => {
    const a = detectRunbookDrift(input({ runbooks: [RB_AUTH, RB_DB] }));
    expect(detectRunbookDrift(input({ runbooks: [RB_AUTH, RB_DB] }))).toEqual(a);
  });
});

describe('getRunbookDrift resolver', () => {
  const issueJson = {
    key: 'MC-62',
    fields: {
      summary: MC62.summary,
      description: {
        type: 'doc',
        version: 1,
        content: [{ type: 'paragraph', content: [{ type: 'text', text: MC62.descriptionText }] }],
      },
      status: { name: 'To Do' },
      issuetype: { name: 'Change' },
      updated: '2026-11-17T10:00:00.000Z',
    },
  };
  const respond = (status: number, body: unknown) => ({
    ok: status < 400,
    status,
    json: async () => body,
  });
  const jira = {
    getIssue: vi.fn(async () => respond(200, issueJson)),
    getRemoteLinks: vi.fn(async () => respond(200, [])),
  };

  it('rejects an invalid key and reads only (no write methods exist on the gateways)', async () => {
    const confluence = { searchContent: vi.fn(), getPage: vi.fn() };
    const engine = { extractChangeSubjects, searchTermsForSubjects };
    const bad = await getRunbookDrift({ jira, confluence, engine } as never, { issueKey: 'x' });
    expect(bad.ok).toBe(false);
    expect(confluence.searchContent).not.toHaveBeenCalled();
  });

  it('marks a page that fails to read as not assessed', async () => {
    const confluence = {
      searchContent: vi.fn(async () =>
        respond(200, {
          results: [{ content: { id: '98305', title: 'RB-AUTH-01', type: 'page' } }],
        }),
      ),
      getPage: vi.fn(async () => respond(500, {})),
    };
    const engine = { extractChangeSubjects, searchTermsForSubjects };
    const result = await getRunbookDrift({ jira, confluence, engine } as never, {
      issueKey: 'MC-62',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.data.status).toBe('not-assessed');
    expect(result.data.findings).toEqual([]);
  });
});
