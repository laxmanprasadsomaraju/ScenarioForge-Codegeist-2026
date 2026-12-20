import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../shared/agents/storage';
import {
  hasHiddenText,
  hasVisibleText,
  templateSummary,
  validateDraft,
  type WorkItemDraft,
} from '../shared/remediation';
import type { ChangeRecoveryFinding } from '../shared/analysis/types';
import { approvalRecordKey } from '../src/remediation/approvals';
import { createRemediationWorkItem } from '../src/remediation/create';
import { prepareRemediationRequest } from '../src/remediation/prepare';
import {
  parseApproveRemediationRequest,
  parseCreateRemediationWorkItemRequest,
  parsePrepareRemediationRequest,
} from '../src/remediation/validation';
import {
  creates,
  INPUT,
  ME,
  respond,
  setup,
  created as createdScript,
} from './helpers/remediationHarness';

/** Independent review of the lane 4 hardening: defects found by reading, each pinned by a test. */

const finding = (pageTitle: string) =>
  ({
    pageTitle,
    stepOrder: 3,
    changeKey: 'MC-62',
    subject: { display: 'LegacyAuth', action: 'retire' },
  }) as unknown as ChangeRecoveryFinding;

describe('review: template summary truncation', () => {
  it('never cuts an emoji in half, so the cut summary still passes the hidden-character check', () => {
    // Slide an emoji across the cut point; one of these positions straddles it.
    for (let pad = 200; pad < 260; pad++) {
      const summary = templateSummary(finding('a'.repeat(pad) + '😀' + 'b'.repeat(100)));
      expect(summary.length).toBeLessThanOrEqual(255);
      expect(hasHiddenText(summary), `pad ${pad}`).toBe(false);
    }
  });
});

describe('review: a summary with nothing visible', () => {
  // ZWJ and variation selectors are allowed inside emoji, so they must not be a whole summary.
  const EMPTY = ['‍', '️', ' ‍️ ', '឵', '᠋'];
  it('hasVisibleText is false for them and true for ordinary and emoji text', () => {
    for (const s of EMPTY) expect(hasVisibleText(s), JSON.stringify(s)).toBe(false);
    for (const s of ['a', '👩‍💻', '日本語', '⠀']) expect(hasVisibleText(s), s).toBe(true);
  });
  it('parse and validateDraft refuse them', async () => {
    const t = await setup();
    for (const summary of EMPTY) {
      expect(
        parsePrepareRemediationRequest({ ...INPUT, summary }).ok,
        JSON.stringify(summary),
      ).toBe(false);
      expect(
        parseApproveRemediationRequest({ ...INPUT, summary, requestHash: 'a'.repeat(64) }).ok,
      ).toBe(false);
      expect(
        parseCreateRemediationWorkItemRequest({
          ...INPUT,
          summary,
          approvalId: 'sfa-' + 'a'.repeat(32),
        }).ok,
      ).toBe(false);
      const draft: WorkItemDraft = { ...t.prepared.draft, summary };
      expect(validateDraft(draft).some((p) => p.field === 'summary')).toBe(true);
    }
  });
});

describe('review: hidden characters in the title reach no label around the quotes', () => {
  it('the finding line of the description carries the stripped title and term', async () => {
    const t = await setup();
    t.s.state.title = '[DEMO] RB‮-AUTH​-01 ⁦recovery⁩';
    const fresh = await prepareRemediationRequest(t.deps, INPUT);
    if (!fresh.ok) throw new Error(fresh.error.message);
    const lines = fresh.data.draft.description.split('\n');
    for (const line of lines) expect(hasHiddenText(line), JSON.stringify(line)).toBe(false);
    expect(fresh.data.draft.description).toContain('RB-AUTH-01');
  });
});

class FlakyStorage extends InMemoryStorage {
  fail: (n: number) => boolean = () => false;
  private n = 0;
  override async set<T>(key: string, value: T, expected: number | null) {
    if (key.startsWith('remediation-item:') && this.fail(++this.n)) {
      throw new Error('connection reset');
    }
    return super.set(key, value, expected);
  }
}

describe('review: STORAGE_UNAVAILABLE wording', () => {
  it('never says nothing was sent when the create request already went out', async () => {
    const storage = new FlakyStorage();
    // The create times out (outcome unknown); the store then stops answering on the item record.
    const t = await setup(async () => {
      throw new Error('timeout');
    }, storage);
    storage.fail = (n) => n >= 2;
    const r = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(creates(t.sent)).toHaveLength(1);
    expect(r).toMatchObject({ ok: false, error: { code: 'STORAGE_UNAVAILABLE' } });
    if (!r.ok) {
      expect(r.error.message).not.toMatch(/Nothing was sent to Jira/);
      expect(r.error.message).toContain(t.label);
    }
  });

  it('a later poll of an unknown create does not claim nothing was sent either', async () => {
    const storage = new FlakyStorage();
    const t = await setup(async () => {
      throw new Error('timeout');
    }, storage);
    await createRemediationWorkItem(t.deps, t.request, ME);
    storage.fail = () => true;
    const again = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(again).toMatchObject({ ok: false, error: { code: 'STORAGE_UNAVAILABLE' } });
    if (!again.ok) expect(again.error.message).not.toMatch(/Nothing was sent to Jira/);
    expect(creates(t.sent)).toHaveLength(1);
  });

  it('keeps the true statement when the lock write fails before anything is sent', async () => {
    const storage = new FlakyStorage();
    const t = await setup(undefined, storage);
    storage.fail = () => true;
    const r = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(r).toMatchObject({ ok: false, error: { code: 'STORAGE_UNAVAILABLE' } });
    if (!r.ok) expect(r.error.message).toMatch(/Nothing was sent to Jira/);
    expect(t.sent).toEqual([]);
  });
});

/** Deletes one key the first time the item record is read: models a prune landing mid-create. */
class PruneMidCreateStorage extends InMemoryStorage {
  victim: string | null = null;
  override async get<T>(key: string) {
    if (this.victim && key.startsWith('remediation-item:')) {
      const victim = this.victim;
      this.victim = null;
      await this.delete(victim);
    }
    return super.get<T>(key);
  }
}

describe('review: an approval pruned while it is being used', () => {
  it('is never spent or recreated: nothing is sent, and the person is told to approve again', async () => {
    const storage = new PruneMidCreateStorage();
    const t = await setup(undefined, storage);
    storage.victim = approvalRecordKey(t.request.approvalId);
    const r = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(t.sent).toEqual([]);
    expect(r).toMatchObject({ ok: false, error: { code: 'APPROVAL_INVALID' } });
    expect(await t.approvalOf()).toBeUndefined();
    expect(await t.record()).toBeUndefined();
    const fresh = await createRemediationWorkItem(t.deps, await t.approve(), ME);
    expect(fresh).toMatchObject({ ok: true, data: { issueKey: 'OPS-7' } });
    expect(creates(t.sent)).toHaveLength(1);
  });
});

describe('review: created but the record could not be saved', () => {
  it('does not claim a link request was sent or may exist when none was sent', async () => {
    const storage = new FlakyStorage();
    const t = await setup(undefined, storage);
    // Writes to the item record: 1 lock, 2 created. Fail the second.
    storage.fail = (n) => n === 2;
    const r = await createRemediationWorkItem(t.deps, t.request, ME);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.issueKey).toBe('OPS-7');
    expect(t.sent.map((c) => c.path)).toEqual(['/rest/api/3/issue']);
    expect(r.data.message).toContain('OPS-7');
    expect(r.data.message).toContain(t.label);
    expect(r.data.message).not.toMatch(/did not answer|may already exist/);
  });
});

describe('review: link outcome wording', () => {
  it('a 5xx on a link is recorded on the link itself as possibly applied', async () => {
    const t = await setup(async (call) => {
      if (call.path === '/rest/api/3/issue') return createdScript('OPS-8')(call);
      if (call.path === '/rest/api/3/issueLink') return respond(503);
      return respond(201);
    });
    const r = await createRemediationWorkItem(t.deps, t.request, ME);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.data.issueLink).toMatchObject({ status: 'failed' });
    expect(JSON.stringify(r.data.issueLink)).toContain('may already exist');
  });
});
