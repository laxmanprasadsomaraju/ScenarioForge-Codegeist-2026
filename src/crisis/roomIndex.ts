import type { StorageAdapter } from '../../shared/agents/storage';
import { CRISIS_ROOM_ID } from '../../shared/crisis';
import { encodeSegment } from '../../shared/history/keys';
import { sha256Hex } from '../../shared/remediation';

/**
 * Bounded room creation: a per-person index inside the existing `crisis-room`
 * entity (no new entity, no new storage shape for rooms).
 *
 * Each person has one small record per installation,
 * `sfc1:<installation>:ridx:<hash of their account id>`, listing the ids and
 * times of the rooms THEY opened. Nothing else is in it. The same shape as the
 * approval index (src/remediation/approvalIndex.ts), with these rules, applied
 * only when that person opens another room:
 *
 * - Cap: at most MAX_OPEN_ROOMS_PER_USER rooms that are neither closed nor
 *   expired. Closed and expired rooms do not count.
 * - Rate: at most MAX_ROOMS_PER_HOUR openings in a rolling hour and
 *   MAX_ROOMS_PER_DAY in a rolling day, counted from the index even when every
 *   room was closed straight away.
 * - Pruning: a room whose expiry passed more than ROOM_RETENTION_MS ago is
 *   deleted. The retention window exists because a finished exercise can still
 *   be saved to history after the room has expired.
 * - The index is rewritten with a version check (create-only the first time),
 *   retried on a lost race, so two simultaneous openings cannot both take the
 *   last slot.
 *
 * Safety of the delete: a key is built only from an id that matches the room id
 * pattern, only under this installation's `room:` prefix, and only after the
 * stored room is read and found to have been created by the caller and to be
 * past retention by its own stored expiry. A forged or stale index entry can
 * therefore not delete another person's room, a history record, an approval or
 * anything else. A deletion that fails leaves the entry listed to be retried.
 * The index itself is capped; a store that refuses every delete costs a bounded
 * number of leftover rooms, not unbounded growth.
 *
 * What this does not do: it cannot remove rooms created before this index
 * existed (they are unlisted), and it does not limit joining. Closing a room
 * does not delete it.
 */

export const MAX_OPEN_ROOMS_PER_USER = 5;
export const MAX_ROOMS_PER_HOUR = 8;
export const MAX_ROOMS_PER_DAY = 20;
/** How long an expired room is kept, so a finished exercise can still be saved. */
export const ROOM_RETENTION_MS = 24 * 3_600_000;
/** Hard cap on index entries, including rooms whose deletion keeps failing. */
export const MAX_INDEX_ENTRIES = 40;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A listed room with no record yet is still being written for this long. */
const NEW_ROOM_GRACE_MS = 2 * 60_000;
const MAX_ATTEMPTS = 6;

export interface RoomIndexEntry {
  id: string;
  /** Server time the room was opened. */
  at: string;
  expiresAt: string;
}

export interface RoomIndex {
  schemaVersion: 1;
  entries: RoomIndexEntry[];
}

/** Opaque per-person key; the account id never appears in a storage key. */
export function roomIndexKey(installation: string, accountId: string): string {
  return `sfc1:${encodeSegment(installation)}:ridx:${sha256Hex(accountId).slice(0, 32)}`;
}

const timeOf = (iso: string): number => {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
};

/** Entries with a well-formed room id; anything else is dropped and never turned into a key. */
function readEntries(value: unknown): RoomIndexEntry[] {
  const list =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as { entries?: unknown }).entries
      : undefined;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const entries: RoomIndexEntry[] = [];
  for (const raw of list) {
    const e = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
    if (!e || typeof e.id !== 'string' || !CRISIS_ROOM_ID.test(e.id) || seen.has(e.id)) continue;
    seen.add(e.id);
    entries.push({
      id: e.id,
      at: typeof e.at === 'string' ? e.at : '',
      expiresAt: typeof e.expiresAt === 'string' ? e.expiresAt : '',
    });
  }
  return entries.sort((a, b) => timeOf(a.at) - timeOf(b.at));
}

/**
 * The caller's own index entries, newest first; `null` when storage cannot be
 * read. Read-only: it never prunes, rewrites or deletes anything.
 */
export async function readRoomIndex(
  storage: StorageAdapter,
  installation: string,
  accountId: string,
): Promise<RoomIndexEntry[] | null> {
  try {
    const stored = await storage.get<RoomIndex>(roomIndexKey(installation, accountId));
    return readEntries(stored?.value).reverse();
  } catch {
    return null;
  }
}

/** What the stored room says about itself, read without rebuilding the log. */
interface RoomFacts {
  owner: string | null;
  roomId: string | null;
  expiresAtMs: number;
  closed: boolean;
}

function factsOf(value: unknown): RoomFacts | null {
  const record =
    typeof value === 'object' && value !== null ? (value as { events?: unknown }) : null;
  if (!record || !Array.isArray(record.events) || record.events.length === 0) return null;
  const first = record.events[0] as Record<string, unknown> | null;
  const last = record.events[record.events.length - 1] as Record<string, unknown> | null;
  return {
    owner: typeof first?.actor === 'string' ? first.actor : null,
    roomId: typeof first?.roomId === 'string' ? first.roomId : null,
    expiresAtMs: typeof first?.expiresAt === 'string' ? timeOf(first.expiresAt) : Number.NaN,
    closed: last?.type === 'room-closed',
  };
}

export type RegisterRoomResult =
  { ok: true } | { ok: false; reason: 'OPEN_LIMIT' | 'RATE_LIMIT' | 'CONFLICT' | 'UNAVAILABLE' };

export interface RegisterRoomInput {
  storage: StorageAdapter;
  installation: string;
  accountId: string;
  roomId: string;
  now: Date;
  expiresAt: string;
}

/**
 * Checks the caller's limits, prunes their own expired rooms and lists the new
 * room. Call before writing the room record: a failure after this leaves at
 * worst an index entry with no room, which never counts as open and is dropped
 * once old enough.
 */
export async function registerRoom(input: RegisterRoomInput): Promise<RegisterRoomResult> {
  const { storage, installation, accountId, roomId, now, expiresAt } = input;
  const key = roomIndexKey(installation, accountId);
  const nowMs = now.getTime();
  const roomKeyOf = (id: string) => `sfc1:${encodeSegment(installation)}:room:${id}`;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    let current: Awaited<ReturnType<StorageAdapter['get']>>;
    try {
      current = await storage.get<unknown>(key);
    } catch {
      return { ok: false, reason: 'UNAVAILABLE' };
    }
    const known = readEntries(current?.value).filter((e) => e.id !== roomId);
    // An entry with no readable expiry is treated as running for the longest room life.
    const endOf = (e: RoomIndexEntry) =>
      Number.isFinite(timeOf(e.expiresAt)) ? timeOf(e.expiresAt) : timeOf(e.at) + DAY_MS;

    // 1. Prune: delete only what the stored room itself proves is the caller's and past retention.
    const kept: RoomIndexEntry[] = [];
    for (const entry of known) {
      if (endOf(entry) + ROOM_RETENTION_MS >= nowMs) {
        kept.push(entry);
        continue;
      }
      let stored;
      try {
        stored = await storage.get<unknown>(roomKeyOf(entry.id));
      } catch {
        kept.push(entry);
        continue;
      }
      // Gone already: just forget it.
      if (!stored) continue;
      const facts = factsOf(stored.value);
      // Not provably the caller's own room: leave the room alone and forget the entry.
      if (!facts || facts.owner !== accountId || facts.roomId !== entry.id) continue;
      // No readable expiry in the room itself: nothing proves it is old, so it is left alone.
      if (!Number.isFinite(facts.expiresAtMs)) continue;
      if (!(facts.expiresAtMs + ROOM_RETENTION_MS < nowMs)) {
        // The room's own expiry says it is not old enough: trust the room, not the index.
        kept.push({ ...entry, expiresAt: new Date(facts.expiresAtMs).toISOString() });
        continue;
      }
      try {
        await storage.delete(roomKeyOf(entry.id));
      } catch {
        kept.push(entry);
      }
    }

    // 2. Rate: openings counted from the index, whatever became of the rooms.
    const since = (ms: number) => kept.filter((e) => timeOf(e.at) > nowMs - ms).length;
    if (since(HOUR_MS) >= MAX_ROOMS_PER_HOUR || since(DAY_MS) >= MAX_ROOMS_PER_DAY) {
      return { ok: false, reason: 'RATE_LIMIT' };
    }
    if (kept.length >= MAX_INDEX_ENTRIES) return { ok: false, reason: 'RATE_LIMIT' };

    // 3. Cap: rooms neither expired nor closed. Reads happen only when the cap could be reached.
    const running = kept.filter((e) => endOf(e) > nowMs);
    if (running.length >= MAX_OPEN_ROOMS_PER_USER) {
      let open = 0;
      for (const entry of running) {
        try {
          const stored = await storage.get<unknown>(roomKeyOf(entry.id));
          const facts = stored ? factsOf(stored.value) : null;
          if (!stored) {
            // Not written yet (a simultaneous opening) counts; one that never was does not.
            if (nowMs - timeOf(entry.at) < NEW_ROOM_GRACE_MS) open++;
          } else if (!(facts && facts.owner === accountId && facts.closed)) open++;
        } catch {
          return { ok: false, reason: 'UNAVAILABLE' };
        }
      }
      if (open >= MAX_OPEN_ROOMS_PER_USER) return { ok: false, reason: 'OPEN_LIMIT' };
    }

    kept.push({ id: roomId, at: now.toISOString(), expiresAt });
    try {
      const written = await storage.set<RoomIndex>(
        key,
        { schemaVersion: 1, entries: kept },
        current?.version ?? null,
      );
      if (written.ok) return { ok: true };
    } catch {
      return { ok: false, reason: 'UNAVAILABLE' };
    }
  }
  return { ok: false, reason: 'CONFLICT' };
}
