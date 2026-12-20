import type { StorageAdapter } from '../../shared/agents/storage';
import { sha256Hex } from '../../shared/remediation';
import { approvalRecordKey } from './approvalKeys';
import { APPROVAL_ID_PATTERN } from './validation';

/**
 * Bounded approval storage.
 *
 * Every approval is a stored record (about 1 KB, `remediation-approval:<id>`).
 * Nothing used to delete them, so a person could grow the store without limit
 * just by approving. Each person now has one small index record in the same
 * `rehearsal-history` entity, `remediation-aidx:<hash of their account id>`,
 * listing the ids and times of their own approvals only. When they approve
 * again, in this order:
 *
 * 1. entries older than the retention window (24 h use window plus one hour)
 *    are deleted, then the oldest entries beyond the per-person cap;
 * 2. the index is rewritten with a version check (create-only the first time),
 *    retried a few times on a lost race;
 * 3. the caller then writes the new approval record.
 *
 * Deleting before the index is rewritten means a crash leaves at worst an index
 * entry whose record is already gone (deleting a missing key is not an error),
 * never an unindexed record. Only keys under `remediation-approval:` are ever
 * deleted, and only ids matching the approval id pattern are used to build
 * them, so remediation item records and history are out of reach by
 * construction. A record whose deletion fails stays in the index and is retried
 * next time; the index itself is capped, so a store that refuses every delete
 * costs a bounded number of orphaned records, not unbounded growth.
 *
 * Pruning is per person and happens only on that person's own approve call, so
 * nobody can evict or delete another person's approvals.
 */

export const APPROVAL_INDEX_KEY_PREFIX = 'remediation-aidx:';
/** Live approvals kept per person; the oldest are evicted first. */
export const MAX_APPROVALS_PER_USER = 20;
/** An approval is usable for 24 h; it is kept one hour longer so a late "too old" message can be exact. */
export const APPROVAL_RETENTION_MS = 25 * 60 * 60 * 1000;
/** Hard cap on index entries, including records whose deletion keeps failing. */
export const MAX_INDEX_ENTRIES = 2 * MAX_APPROVALS_PER_USER;
const MAX_ATTEMPTS = 6;

export interface ApprovalIndexEntry {
  id: string;
  /** Server time the approval was issued (ISO 8601). */
  at: string;
}

export interface ApprovalIndex {
  schemaVersion: 1;
  entries: ApprovalIndexEntry[];
}

/** Opaque per-person key; the account id itself never appears in a storage key. */
export function approvalIndexKey(accountId: string): string {
  return `${APPROVAL_INDEX_KEY_PREFIX}${sha256Hex(accountId).slice(0, 32)}`;
}

const timeOf = (entry: ApprovalIndexEntry): number => {
  const t = Date.parse(entry.at);
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
};

/** Entries with a well-formed approval id; anything else is dropped and never turned into a key. */
function readEntries(value: unknown): ApprovalIndexEntry[] {
  const list =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as { entries?: unknown }).entries
      : undefined;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const entries: ApprovalIndexEntry[] = [];
  for (const raw of list) {
    const e = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
    if (!e || typeof e.id !== 'string' || !APPROVAL_ID_PATTERN.test(e.id) || seen.has(e.id)) {
      continue;
    }
    seen.add(e.id);
    entries.push({ id: e.id, at: typeof e.at === 'string' ? e.at : '' });
  }
  return entries.sort((a, b) => timeOf(a) - timeOf(b));
}

export type RegisterResult = { ok: true } | { ok: false; reason: 'CONFLICT' | 'UNAVAILABLE' };

/**
 * Adds `approvalId` to the person's index and prunes their expired and surplus
 * approvals. Call before writing the approval record. See the module comment
 * for the order and its crash behaviour.
 */
export async function registerApproval(
  storage: StorageAdapter,
  accountId: string,
  approvalId: string,
  now: Date,
): Promise<RegisterResult> {
  const key = approvalIndexKey(accountId);
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let current: Awaited<ReturnType<StorageAdapter['get']>>;
    try {
      current = await storage.get<unknown>(key);
    } catch {
      return { ok: false, reason: 'UNAVAILABLE' };
    }
    const cutoff = now.getTime() - APPROVAL_RETENTION_MS;
    const known = readEntries(current?.value).filter((e) => e.id !== approvalId);
    const expired = known.filter((e) => timeOf(e) < cutoff);
    const live = known.filter((e) => timeOf(e) >= cutoff);
    // Room for the new approval: evict the oldest live ones beyond the cap.
    const evicted = live.splice(0, Math.max(0, live.length - (MAX_APPROVALS_PER_USER - 1)));

    const stuck: ApprovalIndexEntry[] = [];
    for (const entry of [...expired, ...evicted]) {
      try {
        await storage.delete(approvalRecordKey(entry.id));
      } catch {
        stuck.push(entry);
      }
    }
    // Entries whose record could not be deleted stay listed so the next approve retries them.
    const entries = [...stuck, ...live].sort((a, b) => timeOf(a) - timeOf(b));
    entries.push({ id: approvalId, at: now.toISOString() });
    const bounded = entries.slice(Math.max(0, entries.length - MAX_INDEX_ENTRIES));

    try {
      const written = await storage.set<ApprovalIndex>(
        key,
        { schemaVersion: 1, entries: bounded },
        current?.version ?? null,
      );
      if (written.ok) return { ok: true };
    } catch {
      return { ok: false, reason: 'UNAVAILABLE' };
    }
  }
  return { ok: false, reason: 'CONFLICT' };
}
