import type { StorageAdapter } from '../../shared/agents/storage';
import { CRISIS_ROOM_ID } from '../../shared/crisis';

/**
 * Personal-data account registry (docs/privacy/PERSONAL_DATA_REPORTING.md).
 *
 * Forge storage cannot be listed without custom indexes, so the accounts this
 * installation stores data for are recorded here at every resolver that writes
 * personal data. The weekly reporter (src/privacy/report.ts) reads this record,
 * reports the accounts with the Forge Privacy API and erases closed ones.
 *
 * One value in the existing `rehearsal-history` entity (no new entity). It
 * holds account ids only, never names or emails.
 */
export const REGISTRY_KEY = 'sf-privacy:v1:accounts';
/** Keeps the record well under the 200 KiB per-value budget (~150 bytes per account). */
export const MAX_REGISTRY_ACCOUNTS = 1000;
export const MAX_ROOMS_PER_ACCOUNT = 20;
export const MAX_INSTALLATIONS_PER_ACCOUNT = 3;
/** A known account is rewritten at most once a day unless a new room or installation appears. */
export const REFRESH_MS = 24 * 3_600_000;
const MAX_ATTEMPTS = 3;
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;

export interface RegistryEntry {
  /** Last time personal data was stored for this account (RFC 3339). */
  updatedAt: string;
  installations: string[];
  /** Crisis rooms the account opened or acted in, newest last. */
  rooms: string[];
  /** Set when Atlassian reported the account closed and erasure is not yet complete. */
  closed?: true;
}

export interface Registry {
  schemaVersion: 1;
  accounts: Record<string, RegistryEntry>;
  lastReportAt?: string;
}

export const emptyRegistry = (): Registry => ({ schemaVersion: 1, accounts: {} });

export function isAccountId(value: unknown): value is string {
  return typeof value === 'string' && ACCOUNT_ID.test(value) && value !== 'unknown';
}

export function readRegistry(value: unknown): Registry {
  const r = value as Partial<Registry> | undefined;
  if (!r || r.schemaVersion !== 1 || typeof r.accounts !== 'object' || r.accounts === null) {
    return emptyRegistry();
  }
  const accounts: Record<string, RegistryEntry> = {};
  for (const [id, e] of Object.entries(r.accounts)) {
    if (!isAccountId(id) || !e || typeof e.updatedAt !== 'string') continue;
    accounts[id] = {
      updatedAt: e.updatedAt,
      installations: Array.isArray(e.installations)
        ? e.installations.filter((i) => typeof i === 'string')
        : [],
      rooms: Array.isArray(e.rooms) ? e.rooms.filter((x) => CRISIS_ROOM_ID.test(String(x))) : [],
      ...(e.closed ? { closed: true as const } : {}),
    };
  }
  return {
    schemaVersion: 1,
    accounts,
    ...(typeof r.lastReportAt === 'string' ? { lastReportAt: r.lastReportAt } : {}),
  };
}

export interface NoteInput {
  installation: string;
  accountId: string;
  roomId?: string | null;
}

export type NoteResult = 'NOTED' | 'FRESH' | 'SKIPPED' | 'FULL' | 'FAILED';

/**
 * Records that personal data was stored for an account. Never throws: a failed
 * note must not fail the user's save. Returns a status for tests and the
 * status-only log line; the account id is never logged.
 */
export async function noteAccount(
  storage: StorageAdapter | null,
  input: NoteInput | null,
  now: Date = new Date(),
): Promise<NoteResult> {
  if (!storage || !input || !isAccountId(input.accountId) || !input.installation) return 'SKIPPED';
  const roomId = input.roomId && CRISIS_ROOM_ID.test(input.roomId) ? input.roomId : null;
  try {
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      const stored = await storage.get<unknown>(REGISTRY_KEY);
      const registry = readRegistry(stored?.value);
      const prev = registry.accounts[input.accountId];
      const knownRoom = !roomId || prev?.rooms.includes(roomId);
      const knownInstallation = prev?.installations.includes(input.installation);
      if (
        prev &&
        !prev.closed &&
        knownRoom &&
        knownInstallation &&
        now.getTime() - Date.parse(prev.updatedAt) < REFRESH_MS
      ) {
        return 'FRESH';
      }
      if (!prev && Object.keys(registry.accounts).length >= MAX_REGISTRY_ACCOUNTS) return 'FULL';
      const rooms = [
        ...(prev?.rooms ?? []).filter((r) => r !== roomId),
        ...(roomId ? [roomId] : []),
      ];
      const installations = [
        ...(prev?.installations ?? []).filter((i) => i !== input.installation),
        input.installation,
      ];
      registry.accounts[input.accountId] = {
        updatedAt: now.toISOString(),
        installations: installations.slice(-MAX_INSTALLATIONS_PER_ACCOUNT),
        rooms: rooms.slice(-MAX_ROOMS_PER_ACCOUNT),
        // New data for an account reported closed still gets erased next cycle.
        ...(prev?.closed ? { closed: true as const } : {}),
      };
      const written = await storage.set(REGISTRY_KEY, registry, stored?.version ?? null);
      if (written.ok) return 'NOTED';
    }
    return 'FAILED';
  } catch {
    return 'FAILED';
  }
}

/** Crisis room id from a resolver payload or response, when it is well formed. */
export function roomIdOf(payload: unknown, response: unknown): string | null {
  const pick = (v: unknown): string | null => {
    if (!v || typeof v !== 'object') return null;
    const o = v as Record<string, unknown>;
    for (const c of [o.roomId, (o.view as Record<string, unknown> | undefined)?.roomId]) {
      if (typeof c === 'string' && CRISIS_ROOM_ID.test(c)) return c;
    }
    return null;
  };
  return pick(payload) ?? pick((response as { data?: unknown } | undefined)?.data);
}
