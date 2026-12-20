import { describe, expect, it } from 'vitest';
import { InMemoryStorage } from '../shared/agents/storage';
import type { StorageAdapter } from '../shared/agents/storage';
import { analyzeChange } from '../shared/analysis';
import type { RunbookEvidence } from '../shared/analysis/types';
import { HistoryStore, KEY_PREFIX, MAX_RUNS_PER_USER, runKey } from '../shared/history';
import type { HistoryUser, TrustedScenario } from '../shared/history';
import { encodeSegment } from '../shared/history/keys';
import { generateRehearsal } from '../shared/rehearsal/generate';
import { evaluateSession } from '../shared/simulation/engine';
import { replaySession, scenarioFingerprint } from '../shared/simulation/replay';
import { APPROVAL_KEY_PREFIX, approvalRecordKey } from '../src/remediation/approvals';
import { APPROVAL_INDEX_KEY_PREFIX, approvalIndexKey } from '../src/remediation/approvalIndex';
import { remediationRecordKey } from '../src/remediation/create';
import { change, RB_AUTH_STEPS, runbook } from './fixtures/analysis/cases';

/**
 * Cross-lane check: remediation records live in the same `rehearsal-history`
 * entity as history, under `remediation-item:<label>`. History must never
 * read, list, prune, overwrite or delete them, and key spaces must not meet.
 */

const T0 = Date.parse('2026-11-10T12:00:00.000Z');
const START = '2026-11-10T10:00:00.000Z';
const USER: HistoryUser = {
  installation: 'ari:cloud:jira::site/abc',
  accountId: '5b10ac8d82e05b22',
};
const LABEL = 'sf-rem-0123456789abcdef';
const COSTLY = ['follow-step', 'retry-step', 'notify-now', 'investigate-step', 'use-replacement'];

function rehearsal(): TrustedScenario {
  const live: RunbookEvidence = { ...runbook('98305', 'RB', RB_AUTH_STEPS), origin: 'live' };
  const analysis = analyzeChange(
    change(
      'MC-62',
      '[DEMO] Retire LegacyAuth backup SSO tenant',
      'We will decommission the LegacyAuth tenant on 30 November. NimbusID replaces LegacyAuth as the secondary identity provider.',
      { origin: 'live' },
    ),
    [live],
    '2026-11-10T09:30:00.000Z',
  );
  const result = generateRehearsal({
    analysis,
    findingId: analysis.findings[0]!.id,
    restoreTargetMinutes: 30,
  });
  if (!result.ok) throw new Error(result.message);
  return result.rehearsal;
}

function submission(r: TrustedScenario, id: string) {
  const session = replaySession(r.scenario, COSTLY, id, START);
  return {
    sessionId: id,
    startedAt: START,
    decisionIds: COSTLY,
    scenarioFingerprint: scenarioFingerprint(r.scenario),
    evaluation: evaluateSession(r.scenario, session),
    flags: session.flags,
  };
}

describe('history and remediation records share an entity safely', () => {
  it('key spaces are disjoint, even for adversarial ids', () => {
    const rem = remediationRecordKey(LABEL);
    expect(rem.startsWith(`${KEY_PREFIX}:`)).toBe(false);
    for (const id of [rem, 'remediation-item:' + LABEL, 'remediation-item', ':', 'sfh1']) {
      expect(runKey(USER, id).startsWith(`${KEY_PREFIX}:`)).toBe(true);
      expect(runKey(USER, id)).not.toBe(rem);
      expect(encodeSegment(id)).not.toContain(':');
    }
  });

  it('history save, list, get and prune never touch remediation records', async () => {
    const storage = new InMemoryStorage();
    const key = remediationRecordKey(LABEL);
    const record = { schemaVersion: 1, state: 'APPROVED', audit: [] };
    expect((await storage.set(key, record, null)).ok).toBe(true);
    const clock = { now: T0 };
    const store = new HistoryStore({ storage, now: () => new Date(clock.now) });
    const r = rehearsal();
    for (let i = 0; i < MAX_RUNS_PER_USER + 3; i++) {
      clock.now = T0 + i * 60_000;
      await store.saveRun(USER, r, submission(r, `run-${i}`));
    }
    const list = await store.listRuns(USER);
    expect(list.status === 'OK' && list.items.length).toBe(MAX_RUNS_PER_USER);
    expect(JSON.stringify(list)).not.toContain('remediation-item');
    for (const id of [key, LABEL, 'remediation-item:' + LABEL]) {
      expect(await store.getRun(USER, id)).toEqual({ status: 'NOT_FOUND' });
      expect(await store.getComparison(USER, id)).toEqual({ status: 'NOT_FOUND' });
    }
    // Age everything out: retention prunes history but not the remediation record.
    clock.now = T0 + 400 * 24 * 3600 * 1000;
    await store.listRuns(USER);
    const stored = await storage.get(key);
    expect(stored?.value).toEqual(record);
    expect(stored?.version).toBe(1);
    expect(storage.keys().filter((k) => !k.startsWith(`${KEY_PREFIX}:`))).toEqual([key]);
  });
});

/** Storage wrapper that records every key the caller touches and how. */
function recording(inner: InMemoryStorage) {
  const touched: Array<{ op: 'get' | 'set' | 'delete'; key: string }> = [];
  const adapter: StorageAdapter = {
    get: (key) => (touched.push({ op: 'get', key }), inner.get(key)),
    set: (key, value, v) => (touched.push({ op: 'set', key }), inner.set(key, value, v)),
    delete: (key) => (touched.push({ op: 'delete', key }), inner.delete(key)),
  };
  return { adapter, touched };
}

describe('remediation audit and approval records stay out of history', () => {
  const MARK = 'AUDIT-MARKER-5b10ac8d82e05b22';
  const approval = {
    schemaVersion: 1,
    state: 'APPROVED',
    requestHash: MARK,
    issueLink: { state: 'PENDING' },
    remoteLink: { state: 'PENDING' },
    audit: [{ at: START, actor: MARK, action: 'approve', note: MARK }],
  };

  it('history list, get, comparison and retention never read, return, change or delete them', async () => {
    const inner = new InMemoryStorage();
    const labels = [LABEL, 'sf-rem-fedcba9876543210', runKey(USER, 'run-0')];
    for (const l of labels) {
      expect((await inner.set(remediationRecordKey(l), approval, null)).ok).toBe(true);
    }
    const before = JSON.stringify(
      await Promise.all(labels.map((l) => inner.get(remediationRecordKey(l)))),
    );
    const { adapter, touched } = recording(inner);
    const clock = { now: T0 };
    const store = new HistoryStore({ storage: adapter, now: () => new Date(clock.now) });
    const r = rehearsal();
    for (let i = 0; i < MAX_RUNS_PER_USER + 2; i++) {
      clock.now = T0 + i * 60_000;
      await store.saveRun(USER, r, submission(r, `run-${i}`));
    }
    const outputs: unknown[] = [await store.listRuns(USER)];
    for (const id of [`run-${MAX_RUNS_PER_USER}`, ...labels.map(remediationRecordKey), ...labels]) {
      outputs.push(await store.getRun(USER, id), await store.getComparison(USER, id));
    }
    clock.now = T0 + 400 * 24 * 3600 * 1000; // retention pass
    outputs.push(await store.listRuns(USER));
    const text = JSON.stringify(outputs);
    expect(text).not.toContain(MARK);
    expect(text).not.toContain('remediation-item');
    // Every storage operation history made stayed inside its own key space.
    expect(touched.length).toBeGreaterThan(0);
    for (const t of touched) expect(t.key.startsWith(`${KEY_PREFIX}:`), t.key).toBe(true);
    // The records are byte-for-byte unchanged, versions included.
    const after = JSON.stringify(
      await Promise.all(labels.map((l) => inner.get(remediationRecordKey(l)))),
    );
    expect(after).toBe(before);
  });

  it('no history key can equal or reach a remediation key, for hostile ids', () => {
    const hostile = [
      remediationRecordKey(LABEL),
      LABEL,
      'remediation-item:' + LABEL,
      '../remediation-item',
      '%3A',
      ':remediation-item:',
      '\u0000',
      'ünï',
      'a'.repeat(128),
    ];
    for (const id of hostile) {
      for (const user of [USER, { ...USER, accountId: id }, { ...USER, installation: id }]) {
        const key = runKey(user, id);
        expect(key.startsWith(`${KEY_PREFIX}:`)).toBe(true);
        expect(key.startsWith('remediation-item')).toBe(false);
        // A hostile id can never add a separator, so it stays one encoded segment.
        expect(key.split(':')).toHaveLength(runKey(USER, 'plain').split(':').length);
      }
    }
  });

  it('no remediation key can land inside the history key space, for hostile labels', () => {
    for (const label of [runKey(USER, 'run-1'), `${KEY_PREFIX}:x`, '', ':', LABEL]) {
      const key = remediationRecordKey(label);
      expect(key.startsWith('remediation-item:')).toBe(true);
      expect(key.startsWith(`${KEY_PREFIX}:`)).toBe(false);
    }
  });
});

describe('approval records (remediation-approval:) stay out of history', () => {
  const MARK = 'APPROVER-MARKER-5b10ac8d82e05b22';
  const IDS = [`sfa-${'a'.repeat(32)}`, `sfa-${'b'.repeat(32)}`];
  const record = {
    schemaVersion: 1,
    approvalId: IDS[0],
    approverAccountId: MARK,
    status: 'active',
    audit: [{ step: 'approve', outcome: 'issued', at: START, actorAccountId: MARK }],
  };

  it('key space is disjoint from history and remediation-item keys, for hostile ids', () => {
    for (const id of [...IDS, 'x', ':', '../x', '%3A', approvalRecordKey(IDS[0]!)]) {
      const key = approvalRecordKey(id);
      expect(key.startsWith(APPROVAL_KEY_PREFIX)).toBe(true);
      expect(key.startsWith(`${KEY_PREFIX}:`)).toBe(false);
      expect(key.startsWith('remediation-item:')).toBe(false);
      for (const user of [USER, { ...USER, accountId: id }, { ...USER, installation: id }]) {
        const hk = runKey(user, id);
        expect(hk.startsWith(`${KEY_PREFIX}:`)).toBe(true);
        expect(hk.startsWith('remediation-approval')).toBe(false);
        expect(hk).not.toBe(key);
      }
    }
  });

  it('history list, get, comparison and retention never read, leak, change or delete approvals', async () => {
    const inner = new InMemoryStorage();
    for (const id of IDS) {
      expect((await inner.set(approvalRecordKey(id), record, null)).ok).toBe(true);
    }
    const snap = async () =>
      JSON.stringify(await Promise.all(IDS.map((i) => inner.get(approvalRecordKey(i)))));
    const before = await snap();
    const { adapter, touched } = recording(inner);
    const clock = { now: T0 };
    const store = new HistoryStore({ storage: adapter, now: () => new Date(clock.now) });
    const r = rehearsal();
    for (let i = 0; i < MAX_RUNS_PER_USER + 2; i++) {
      clock.now = T0 + i * 60_000;
      await store.saveRun(USER, r, submission(r, `run-${i}`));
    }
    const outputs: unknown[] = [await store.listRuns(USER)];
    for (const id of [...IDS, ...IDS.map(approvalRecordKey)]) {
      outputs.push(await store.getRun(USER, id), await store.getComparison(USER, id));
    }
    clock.now = T0 + 400 * 24 * 3600 * 1000;
    outputs.push(await store.listRuns(USER));
    const text = JSON.stringify(outputs);
    expect(text).not.toContain(MARK);
    expect(text).not.toContain('remediation-approval');
    expect(touched.length).toBeGreaterThan(0);
    for (const t of touched) expect(t.key.startsWith(`${KEY_PREFIX}:`), t.key).toBe(true);
    expect(await snap()).toBe(before);
  });
});

describe('approval index records (remediation-aidx:) stay out of history', () => {
  const MARK = 'INDEX-MARKER-5b10ac8d82e05b22';
  const HOSTILE = [
    USER.accountId,
    approvalIndexKey(USER.accountId),
    'x',
    ':',
    '../x',
    '%3A',
    'a'.repeat(128),
  ];
  const index = {
    schemaVersion: 1,
    entries: [{ id: `sfa-${'a'.repeat(32)}`, at: START, note: MARK }],
  };

  it('key space is disjoint from history, remediation-item, approval and crisis keys, for hostile ids', () => {
    for (const id of HOSTILE) {
      for (const accountId of [id, USER.accountId]) {
        const key = approvalIndexKey(accountId);
        expect(key.startsWith(APPROVAL_INDEX_KEY_PREFIX)).toBe(true);
        expect(key.startsWith(`${KEY_PREFIX}:`)).toBe(false);
        expect(key.startsWith('sfc1:')).toBe(false);
        expect(key.startsWith('remediation-item:')).toBe(false);
        expect(key.startsWith(APPROVAL_KEY_PREFIX)).toBe(false);
        // The hash segment never embeds the id (short ids are checked on that segment only).
        expect(key.slice(APPROVAL_INDEX_KEY_PREFIX.length)).not.toContain(accountId);
        // One hashed segment after the prefix: no separator can be smuggled in.
        expect(key.slice(APPROVAL_INDEX_KEY_PREFIX.length)).toMatch(/^[0-9a-f]{32}$/);
      }
      for (const user of [USER, { ...USER, accountId: id }, { ...USER, installation: id }]) {
        const hk = runKey(user, id);
        expect(hk.startsWith(`${KEY_PREFIX}:`)).toBe(true);
        expect(hk.startsWith('remediation-aidx')).toBe(false);
        expect(hk).not.toBe(approvalIndexKey(user.accountId));
      }
      expect(remediationRecordKey(id).startsWith(APPROVAL_INDEX_KEY_PREFIX)).toBe(false);
      expect(approvalRecordKey(id).startsWith(APPROVAL_INDEX_KEY_PREFIX)).toBe(false);
    }
  });

  it('history save, list, get, comparison and retention never read, leak, change or delete the index', async () => {
    const inner = new InMemoryStorage();
    const key = approvalIndexKey(USER.accountId);
    expect((await inner.set(key, index, null)).ok).toBe(true);
    const before = JSON.stringify(await inner.get(key));
    const { adapter, touched } = recording(inner);
    const clock = { now: T0 };
    const store = new HistoryStore({ storage: adapter, now: () => new Date(clock.now) });
    const r = rehearsal();
    for (let i = 0; i < MAX_RUNS_PER_USER + 2; i++) {
      clock.now = T0 + i * 60_000;
      await store.saveRun(USER, r, submission(r, `run-${i}`));
    }
    const outputs: unknown[] = [await store.listRuns(USER)];
    for (const id of [key, ...HOSTILE]) {
      outputs.push(await store.getRun(USER, id), await store.getComparison(USER, id));
    }
    clock.now = T0 + 400 * 24 * 3600 * 1000; // retention pass
    outputs.push(await store.listRuns(USER));
    const text = JSON.stringify(outputs);
    expect(text).not.toContain(MARK);
    expect(text).not.toContain('remediation-aidx');
    expect(touched.length).toBeGreaterThan(0);
    for (const t of touched) expect(t.key.startsWith(`${KEY_PREFIX}:`), t.key).toBe(true);
    expect(JSON.stringify(await inner.get(key))).toBe(before);
  });
});
