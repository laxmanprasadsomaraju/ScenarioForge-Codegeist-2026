import { CACHE_INDEX_KEY, cacheEntryKey } from '../../shared/agents/cache';
import type { StorageAdapter } from '../../shared/agents/storage';
import { CRISIS_ROOM_ID } from '../../shared/crisis';
import { indexKey, retestKey, runKey, userPrefix } from '../../shared/history/keys';
import type { HistoryUser } from '../../shared/history/types';
import { isPassportId, passportIndexKey, passportKey } from '../../shared/passport/store';
import { roomKey } from '../crisis/resolvers';
import { roomIndexKey } from '../crisis/roomIndex';

/**
 * Erases what ScenarioForge stores for one Atlassian account that Atlassian
 * reported as closed. Every key is derived from the account id and the
 * installation, never read from untrusted input, so the erasure cannot reach
 * another person's records:
 *
 * - rehearsal history: the per-user index, every run and retest it lists, and
 *   pending deletes under the same user prefix;
 * - evidence passports: the per-user index and every passport it lists;
 * - Crisis Room: the account's room index, and every room it opened or acted
 *   in (from the index and the registry) whose stored record contains the
 *   account id. The whole room is deleted: rooms are short-lived exercises and
 *   redacting an append-only event log would break its replay check;
 * - Rovo response cache: entries whose cache scope is the account.
 *
 * Not covered, because nothing writes it in the judged release: the AI usage
 * ledger (written only with SF_AI=enabled) and remediation approvals (written
 * only with SF_REMEDIATION_WRITE=enabled). Enabling either requires extending
 * this function first (docs/privacy/PERSONAL_DATA_REPORTING.md).
 *
 * Throws when a store is unreachable so the caller keeps the account marked
 * for erasure and retries next cycle. Every delete is idempotent.
 */
export interface EraseStores {
  history: StorageAdapter | null;
  crisis: StorageAdapter | null;
  governance: StorageAdapter | null;
}

export interface EraseInput {
  accountId: string;
  installations: string[];
  rooms: string[];
}

export interface EraseCounts {
  historyRecords: number;
  passports: number;
  rooms: number;
  cacheEntries: number;
}

export async function eraseAccount(stores: EraseStores, input: EraseInput): Promise<EraseCounts> {
  const counts: EraseCounts = { historyRecords: 0, passports: 0, rooms: 0, cacheEntries: 0 };
  const installations = [...new Set(input.installations)].filter(Boolean);

  for (const installation of installations) {
    const user: HistoryUser = { installation, accountId: input.accountId };
    if (stores.history) {
      counts.historyRecords += await eraseHistory(stores.history, user);
      counts.passports += await erasePassports(stores.history, user);
    }
    if (stores.crisis) {
      counts.rooms += await eraseRooms(stores.crisis, user, input.rooms);
    }
  }
  if (stores.governance) {
    counts.cacheEntries += await eraseCache(stores.governance, input.accountId);
  }
  return counts;
}

async function eraseHistory(storage: StorageAdapter, user: HistoryUser): Promise<number> {
  const key = indexKey(user);
  const stored = await storage.get<{ entries?: unknown; pendingDeletes?: unknown }>(key);
  if (!stored) return 0;
  const keys = new Set<string>();
  const entries = Array.isArray(stored.value?.entries) ? stored.value.entries : [];
  for (const e of entries as Array<{ id?: unknown; kind?: unknown }>) {
    if (typeof e?.id !== 'string') continue;
    try {
      keys.add(e.kind === 'retest' ? retestKey(user, e.id) : runKey(user, e.id));
    } catch {
      // An id that cannot form a valid key was never stored under one.
    }
  }
  const prefix = `${userPrefix(user)}:`;
  const pending = Array.isArray(stored.value?.pendingDeletes) ? stored.value.pendingDeletes : [];
  for (const k of pending) if (typeof k === 'string' && k.startsWith(prefix)) keys.add(k);
  for (const k of keys) await storage.delete(k);
  await storage.delete(key);
  return keys.size + 1;
}

async function erasePassports(storage: StorageAdapter, user: HistoryUser): Promise<number> {
  const key = passportIndexKey(user);
  const stored = await storage.get<{ entries?: unknown }>(key);
  if (!stored) return 0;
  const entries = Array.isArray(stored.value?.entries) ? stored.value.entries : [];
  let n = 0;
  for (const e of entries as Array<{ id?: unknown }>) {
    if (!isPassportId(e?.id)) continue;
    await storage.delete(passportKey(user, e.id));
    n++;
  }
  await storage.delete(key);
  return n;
}

async function eraseRooms(
  storage: StorageAdapter,
  user: HistoryUser,
  registryRooms: string[],
): Promise<number> {
  const indexKey = roomIndexKey(user.installation, user.accountId);
  const index = await storage.get<{ entries?: unknown }>(indexKey);
  const ids = new Set(registryRooms.filter((r) => CRISIS_ROOM_ID.test(r)));
  const listed = Array.isArray(index?.value?.entries) ? index.value.entries : [];
  for (const e of listed as Array<{ id?: unknown }>) {
    if (typeof e?.id === 'string' && CRISIS_ROOM_ID.test(e.id)) ids.add(e.id);
  }
  let n = 0;
  for (const id of ids) {
    const key = roomKey(user.installation, id);
    const room = await storage.get<unknown>(key);
    // Delete only a room that provably holds this account's data.
    if (room && JSON.stringify(room.value).includes(JSON.stringify(user.accountId))) {
      await storage.delete(key);
      n++;
    }
  }
  if (index) await storage.delete(indexKey);
  return n;
}

async function eraseCache(storage: StorageAdapter, accountId: string): Promise<number> {
  const index = await storage.get<{ entries?: Record<string, unknown> }>(CACHE_INDEX_KEY);
  const hashes = Object.keys(index?.value?.entries ?? {});
  const removed: string[] = [];
  for (const h of hashes) {
    const entry = await storage.get<{ canonicalKey?: unknown }>(cacheEntryKey(h));
    if (!entry) continue;
    let scope: unknown;
    try {
      scope = (JSON.parse(String(entry.value?.canonicalKey)) as unknown[])[1];
    } catch {
      continue;
    }
    if (scope === accountId) {
      await storage.delete(cacheEntryKey(h));
      removed.push(h);
    }
  }
  if (removed.length > 0 && index) {
    const entries = { ...(index.value.entries ?? {}) };
    for (const h of removed) delete entries[h];
    // A lost race only leaves an index entry whose record is gone: a cache miss.
    await storage.set(CACHE_INDEX_KEY, { entries }, index.version);
  }
  return removed.length;
}
