import { describe, expect, it } from 'vitest';
import { MAX_DESCRIPTION_LENGTH } from '../shared/remediation';
import {
  createRemediationWorkItem,
  MAX_STORED_RECORD_BYTES,
  MIN_AUDIT_ENTRIES,
  remediationRecordKey,
  storedRecordBytes,
  type RemediationItemRecord,
} from '../src/remediation/create';
import { creates, ME, setup } from './helpers/remediationHarness';

describe('stored record size', () => {
  it('trims the oldest audit lines so a worst-case record stays under the budget', async () => {
    const t = await setup(async () => {
      throw new Error('timeout');
    });
    await createRemediationWorkItem(t.deps, t.request, ME);
    const key = remediationRecordKey(t.label);
    const current = await t.storage.get<RemediationItemRecord>(key);
    const record = current!.value;
    // Worst case: a maximum-length description of characters that escape twice, and a full audit trail.
    record.state.draft.description = '"'.repeat(MAX_DESCRIPTION_LENGTH);
    const heavy = record.audit.find((a) => a.transition)!;
    record.audit = Array.from({ length: 199 }, () => ({ ...heavy }));
    expect(storedRecordBytes(record)).toBeGreaterThan(MAX_STORED_RECORD_BYTES);
    expect(storedRecordBytes(record)).toBeLessThan(240 * 1024);
    await t.storage.set(key, record, current!.version);
    const again = await createRemediationWorkItem(t.deps, t.request, ME);
    expect(again).toMatchObject({ ok: true, data: { outcome: 'unknown' } });
    const after = (await t.storage.get<RemediationItemRecord>(key))!.value;
    expect(storedRecordBytes(after)).toBeLessThanOrEqual(MAX_STORED_RECORD_BYTES);
    expect(after.audit.length).toBeGreaterThanOrEqual(MIN_AUDIT_ENTRIES);
    expect(creates(t.sent)).toHaveLength(1);
  });
});
