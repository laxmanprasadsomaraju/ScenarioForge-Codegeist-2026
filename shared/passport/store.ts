import type { StorageAdapter } from '../agents/storage';
import { MAX_VALUE_BYTES, storedBytes, validateKey } from '../history/keys';
import type { HistoryUser } from '../history/types';
import { sha256Hex } from '../remediation/sha256';
import { summarizePassport } from './build';
import type { EvidencePassport, PassportSummary } from './types';

/**
 * Passports live in the existing `rehearsal-history` entity (no new entity,
 * no manifest change) under their own key prefix, disjoint from History
 * (`sfh1:`) and remediation (`remediation-item:`):
 *
 *   sf-passport:<owner>:index      per-user index (summaries)
 *   sf-passport:<owner>:p:<id>     one passport
 *
 * `<owner>` is an opaque SHA-256 of (installation, accountId): the account id
 * is never written into a key or a record.
 */
export const PASSPORT_KEY_PREFIX = 'sf-passport';
export const MAX_PASSPORTS_PER_USER = 50;
const MAX_WRITE_ATTEMPTS = 3;
const PASSPORT_ID = /^pp-[0-9a-f]{24}$/;

export function isPassportId(value: unknown): value is string {
  return typeof value === 'string' && PASSPORT_ID.test(value);
}

export function passportOwner(user: HistoryUser): string {
  return sha256Hex(`${user.installation}\u0000${user.accountId}`).slice(0, 32);
}

export function passportIndexKey(user: HistoryUser): string {
  return validateKey(`${PASSPORT_KEY_PREFIX}:${passportOwner(user)}:index`);
}

export function passportKey(user: HistoryUser, id: string): string {
  if (!isPassportId(id)) throw new Error('Invalid passport id.');
  return validateKey(`${PASSPORT_KEY_PREFIX}:${passportOwner(user)}:p:${id}`);
}

interface PassportIndex {
  schemaVersion: 1;
  entries: PassportSummary[];
}

export type SavePassportResult =
  { status: 'OK' } | { status: 'TOO_LARGE' } | { status: 'CONFLICT' };

export class PassportStore {
  constructor(private readonly storage: StorageAdapter) {}

  /** Fits the per-value budget used by History. */
  static fits(passport: EvidencePassport): boolean {
    return storedBytes(passport) <= MAX_VALUE_BYTES;
  }

  async save(user: HistoryUser, passport: EvidencePassport): Promise<SavePassportResult> {
    if (!PassportStore.fits(passport)) return { status: 'TOO_LARGE' };
    const key = passportKey(user, passport.id);
    const existing = await this.storage.get<EvidencePassport>(key);
    const written = await this.storage.set(key, passport, existing?.version ?? null);
    if (!written.ok) return { status: 'CONFLICT' };
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt++) {
      const current = await this.storage.get<PassportIndex>(passportIndexKey(user));
      const entries = (current?.value.entries ?? []).filter((e) => e.id !== passport.id);
      entries.unshift(summarizePassport(passport));
      const pruned = entries.splice(MAX_PASSPORTS_PER_USER);
      const result = await this.storage.set<PassportIndex>(
        passportIndexKey(user),
        { schemaVersion: 1, entries },
        current?.version ?? null,
      );
      if (result.ok) {
        for (const p of pruned) await this.storage.delete(passportKey(user, p.id));
        return { status: 'OK' };
      }
    }
    return { status: 'CONFLICT' };
  }

  async list(user: HistoryUser): Promise<PassportSummary[]> {
    const current = await this.storage.get<PassportIndex>(passportIndexKey(user));
    return current?.value.entries ?? [];
  }

  async get(user: HistoryUser, id: string): Promise<EvidencePassport | undefined> {
    if (!isPassportId(id)) return undefined;
    return (await this.storage.get<EvidencePassport>(passportKey(user, id)))?.value;
  }
}
