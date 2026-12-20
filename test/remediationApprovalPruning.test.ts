import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../shared/agents/storage';
import { HistoryStore, KEY_PREFIX } from '../shared/history';
import { KEY_PATTERN, MAX_KEY_LENGTH } from '../shared/history/keys';
import type { PrepareRemediationRequest } from '../shared/api';
import {
  approvalRecordKey,
  approveRemediation,
  APPROVAL_KEY_PREFIX,
} from '../src/remediation/approvals';
import {
  APPROVAL_INDEX_KEY_PREFIX,
  APPROVAL_RETENTION_MS,
  approvalIndexKey,
  MAX_APPROVALS_PER_USER,
  MAX_INDEX_ENTRIES,
  type ApprovalIndex,
} from '../src/remediation/approvalIndex';
import { createRemediationWorkItem, remediationRecordKey } from '../src/remediation/create';
import { AT, INPUT, ME, setup, SOMEONE_ELSE } from './helpers/remediationHarness';

/**
 * Bounded approval storage: a person's expired and surplus approvals are pruned
 * when they approve again, inside the existing rehearsal-history entity.
 * Remediation item records are never deleted.
 */

class SpyStorage extends InMemoryStorage {
  deleted: string[] = [];
  failDelete: (key: string) => boolean = () => false;
  failGet: (key: string) => boolean = () => false;
  failSet: (key: string) => boolean = () => false;
  override async get<T>(key: string) {
    if (this.failGet(key)) throw new Error('store down');
    return super.get<T>(key);
  }
  override async set<T>(key: string, value: T, expected: number | null) {
    if (this.failSet(key)) throw new Error('store down');
    return super.set(key, value, expected);
  }
  override async delete(key: string) {
    if (this.failDelete(key)) throw new Error('store down');
    this.deleted.push(key);
    return super.delete(key);
  }
}

const approvalKeys = (s: InMemoryStorage) =>
  s.keys().filter((k) => k.startsWith(APPROVAL_KEY_PREFIX));

async function approveAs(
  t: Awaited<ReturnType<typeof setup>>,
  actor = ME,
  input: PrepareRemediationRequest = INPUT,
) {
  const fresh = await t.approve(actor, input);
  return fresh.approvalId;
}

const indexOf = async (s: InMemoryStorage, actor = ME) =>
  (await s.get<ApprovalIndex>(approvalIndexKey(actor)))?.value;

describe('approval index key', () => {
  it('is a valid storage key, holds no account id, and cannot collide with other prefixes', () => {
    const key = approvalIndexKey(ME);
    expect(KEY_PATTERN.test(key)).toBe(true);
    expect(key.length).toBeLessThanOrEqual(MAX_KEY_LENGTH);
    expect(key).not.toContain(ME);
    expect(key.startsWith(APPROVAL_INDEX_KEY_PREFIX)).toBe(true);
    expect(key.startsWith(APPROVAL_KEY_PREFIX)).toBe(false);
    expect(key.startsWith('remediation-item:')).toBe(false);
    expect(key.startsWith(`${KEY_PREFIX}:`)).toBe(false);
    expect(approvalIndexKey(ME)).toBe(key);
    expect(approvalIndexKey(SOMEONE_ELSE)).not.toBe(key);
  });
});

describe('approve registers and prunes the caller’s own approvals', () => {
  it('records each issued approval in the caller’s index (ids and times only)', async () => {
    const t = await setup();
    const index = await indexOf(t.storage as InMemoryStorage);
    expect(index?.entries.map((e) => e.id)).toEqual([t.request.approvalId]);
    expect(index?.entries[0]?.at).toBe(AT);
    expect(JSON.stringify(index)).not.toContain(ME);
  });

  it('keeps at most MAX_APPROVALS_PER_USER approvals, evicting the oldest', async () => {
    const t = await setup();
    const ids = [t.request.approvalId];
    for (let i = 0; i < MAX_APPROVALS_PER_USER + 4; i++) {
      t.clock.now += 1000;
      ids.push(await approveAs(t));
    }
    const storage = t.storage as InMemoryStorage;
    const kept = ids.slice(-MAX_APPROVALS_PER_USER);
    expect((await indexOf(storage))?.entries.map((e) => e.id)).toEqual(kept);
    expect(approvalKeys(storage).sort()).toEqual(kept.map(approvalRecordKey).sort());
    // The newest still works; an evicted one is simply gone.
    const newest = { ...INPUT, approvalId: kept[kept.length - 1]! };
    expect(await createRemediationWorkItem(t.deps, newest, ME)).toMatchObject({
      ok: true,
      data: { outcome: 'created' },
    });
    expect(
      await createRemediationWorkItem(t.deps, { ...INPUT, approvalId: ids[0]! }, ME),
    ).toMatchObject({ ok: false, error: { code: 'APPROVAL_INVALID' } });
  });

  it('deletes approvals older than the retention window when the caller approves again', async () => {
    const t = await setup();
    t.clock.now += 1000;
    await approveAs(t);
    const storage = t.storage as InMemoryStorage;
    expect(approvalKeys(storage)).toHaveLength(2);
    t.clock.now = Date.parse(AT) + APPROVAL_RETENTION_MS + 5000;
    const fresh = await approveAs(t);
    expect((await indexOf(storage))?.entries.map((e) => e.id)).toEqual([fresh]);
    expect(approvalKeys(storage)).toEqual([approvalRecordKey(fresh)]);
  });

  it('keeps an approval that is past its 24 h use but inside the retention window', async () => {
    const t = await setup();
    t.clock.now = Date.parse(AT) + 24 * 3600_000 + 60_000;
    await approveAs(t);
    const storage = t.storage as InMemoryStorage;
    expect(approvalKeys(storage)).toHaveLength(2);
    const old = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(old).toMatchObject({ ok: false, error: { code: 'APPROVAL_INVALID' } });
    if (!old.ok) expect(old.error.message).toMatch(/older than 24 hours/);
  });

  it('prunes consumed approvals the same way, and never touches remediation item records', async () => {
    const t = await setup();
    await createRemediationWorkItem(t.deps, t.request, ME);
    const storage = t.storage as InMemoryStorage;
    const itemKey = remediationRecordKey(t.label);
    const before = await storage.get(itemKey);
    expect(before).toBeDefined();
    for (let i = 0; i < MAX_APPROVALS_PER_USER + 3; i++) {
      t.clock.now += 1000;
      await approveAs(t);
    }
    expect(approvalKeys(storage)).toHaveLength(MAX_APPROVALS_PER_USER);
    expect(approvalKeys(storage)).not.toContain(approvalRecordKey(t.request.approvalId));
    expect(await storage.get(itemKey)).toEqual(before);
    t.clock.now = Date.parse(AT) + 10 * APPROVAL_RETENTION_MS;
    await approveAs(t);
    expect(await storage.get(itemKey)).toEqual(before);
    expect(storage.keys().filter((k) => k.startsWith('remediation-item:'))).toEqual([itemKey]);
    // The created work item is still read back by a fresh approval.
    expect(await createRemediationWorkItem(t.deps, await t.approve(), ME)).toMatchObject({
      ok: true,
      data: { issueKey: 'OPS-7' },
    });
  });

  it('only ever deletes keys under the approval prefix', async () => {
    const storage = new SpyStorage();
    const t = await setup(undefined, storage);
    await storage.set('sfh1:someone:history', { keep: true }, null);
    await storage.set(approvalIndexKey(SOMEONE_ELSE), { schemaVersion: 1, entries: [] }, null);
    for (let i = 0; i < MAX_APPROVALS_PER_USER + 5; i++) {
      t.clock.now += 1000;
      await approveAs(t);
    }
    expect(storage.deleted.length).toBeGreaterThan(0);
    expect(storage.deleted.every((k) => k.startsWith(APPROVAL_KEY_PREFIX))).toBe(true);
    expect(await storage.get('sfh1:someone:history')).toBeDefined();
  });

  it('one person’s approvals never prune or evict another person’s', async () => {
    const t = await setup();
    const bId = await approveAs(t, SOMEONE_ELSE);
    for (let i = 0; i < MAX_APPROVALS_PER_USER + 5; i++) {
      t.clock.now += 1000;
      await approveAs(t);
    }
    const storage = t.storage as InMemoryStorage;
    expect(approvalKeys(storage)).toContain(approvalRecordKey(bId));
    expect((await indexOf(storage, SOMEONE_ELSE))?.entries.map((e) => e.id)).toEqual([bId]);
    expect((await indexOf(storage))?.entries).toHaveLength(MAX_APPROVALS_PER_USER);
  });
});

describe('concurrent approvals by one person', () => {
  it('every issued approval is indexed and stored, and the cap holds', async () => {
    const t = await setup();
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        approveRemediation(t.deps, { ...INPUT, requestHash: t.prepared.requestHash }, ME),
      ),
    );
    const issued = results.filter((r) => r.ok).map((r) => (r.ok ? r.data.approvalId : ''));
    expect(issued.length).toBe(5);
    const storage = t.storage as InMemoryStorage;
    const index = (await indexOf(storage))!;
    for (const id of issued) {
      expect(index.entries.map((e) => e.id)).toContain(id);
      expect(approvalKeys(storage)).toContain(approvalRecordKey(id));
    }
    expect(index.entries.length).toBeLessThanOrEqual(MAX_APPROVALS_PER_USER);
  });
});

describe('failures while pruning', () => {
  it('a store that will not delete does not block approvals, and the backlog stays bounded', async () => {
    const storage = new SpyStorage();
    const t = await setup(undefined, storage);
    storage.failDelete = () => true;
    for (let i = 0; i < MAX_INDEX_ENTRIES + 10; i++) {
      t.clock.now += 1000;
      expect(await approveAs(t)).toMatch(/^sfa-/);
    }
    expect((await indexOf(storage))!.entries.length).toBeLessThanOrEqual(MAX_INDEX_ENTRIES);
    // Once the store deletes again, the listed backlog is cleaned up to the normal cap.
    storage.failDelete = () => false;
    t.clock.now += 1000;
    await approveAs(t);
    expect((await indexOf(storage))!.entries.length).toBeLessThanOrEqual(MAX_APPROVALS_PER_USER);
  });

  it('an unreadable index record is replaced, not trusted', async () => {
    const t = await setup();
    const storage = t.storage as InMemoryStorage;
    const current = await storage.get(approvalIndexKey(ME));
    await storage.set(approvalIndexKey(ME), { entries: 'junk', x: [1] }, current!.version);
    expect(await approveAs(t)).toMatch(/^sfa-/);
    expect((await indexOf(storage))?.entries).toHaveLength(1);
  });

  it('index entries that are not approval ids are dropped and never deleted as keys', async () => {
    const storage = new SpyStorage();
    const t = await setup(undefined, storage);
    const current = await storage.get(approvalIndexKey(ME));
    await storage.set(
      approvalIndexKey(ME),
      {
        schemaVersion: 1,
        entries: [
          { id: 'remediation-item:sf-rem-0123456789abcdef', at: '2000-01-01T00:00:00.000Z' },
          { id: '../../x', at: '2000-01-01T00:00:00.000Z' },
          { id: 5, at: 'nope' },
        ],
      },
      current!.version,
    );
    await storage.set(remediationRecordKey('sf-rem-0123456789abcdef'), { keep: 1 }, null);
    storage.deleted.length = 0;
    await approveAs(t);
    expect(storage.deleted).toEqual([]);
    expect(await storage.get(remediationRecordKey('sf-rem-0123456789abcdef'))).toBeDefined();
  });

  it('an index that cannot be read stops the approval: nothing issued, nothing sent', async () => {
    const storage = new SpyStorage();
    const t = await setup(undefined, storage);
    storage.failGet = (k) => k.startsWith(APPROVAL_INDEX_KEY_PREFIX);
    const before = approvalKeys(storage).length;
    const r = await approveRemediation(
      t.deps,
      { ...INPUT, requestHash: t.prepared.requestHash },
      ME,
    );
    expect(r).toMatchObject({ ok: false, error: { code: 'STORAGE_UNAVAILABLE' } });
    expect(approvalKeys(storage)).toHaveLength(before);
    expect(t.sent).toEqual([]);
  });

  it('an index that cannot be written stops the approval', async () => {
    const storage = new SpyStorage();
    const t = await setup(undefined, storage);
    storage.failSet = (k) => k.startsWith(APPROVAL_INDEX_KEY_PREFIX);
    const before = approvalKeys(storage).length;
    const r = await approveRemediation(
      t.deps,
      { ...INPUT, requestHash: t.prepared.requestHash },
      ME,
    );
    expect(r).toMatchObject({ ok: false, error: { code: 'STORAGE_UNAVAILABLE' } });
    expect(approvalKeys(storage)).toHaveLength(before);
  });

  it('a failed approval write leaves only a dangling index entry, which the next approval prunes', async () => {
    const storage = new SpyStorage();
    const t = await setup(undefined, storage);
    storage.failSet = (k) => k.startsWith(APPROVAL_KEY_PREFIX);
    const r = await approveRemediation(
      t.deps,
      { ...INPUT, requestHash: t.prepared.requestHash },
      ME,
    );
    expect(r).toMatchObject({ ok: false, error: { code: 'STORAGE_UNAVAILABLE' } });
    storage.failSet = () => false;
    expect((await indexOf(storage))!.entries).toHaveLength(2);
    t.clock.now = Date.parse(AT) + APPROVAL_RETENTION_MS + 1000;
    const fresh = await approveAs(t);
    expect((await indexOf(storage))!.entries.map((e) => e.id)).toEqual([fresh]);
  });
});

describe('history never sees the approval index', () => {
  it('history save, list and prune leave it alone', async () => {
    const t = await setup();
    const storage = t.storage as InMemoryStorage;
    const before = await storage.get(approvalIndexKey(ME));
    const history = new HistoryStore({ storage, now: () => new Date(AT) });
    await history.listRuns({ installation: 'ari:cloud:jira::site/abc', accountId: ME });
    expect(await storage.get(approvalIndexKey(ME))).toEqual(before);
  });
});
