import type { StorageAdapter } from '../../shared/agents/storage';
import type { EraseStores } from './erase';
import { eraseAccount } from './erase';
import type { Registry } from './registry';
import { readRegistry, REGISTRY_KEY } from './registry';

/**
 * Weekly personal-data cycle (Atlassian user privacy guide: report every
 * account at most once per 7-day cycle; erase data of closed accounts).
 *
 * 1. Erase accounts already marked closed (a retry of an earlier failure).
 * 2. Report every other registered account with `updatedAt` = when data was
 *    last stored for it.
 * 3. `closed`: mark, erase, then drop from the registry. `updated`: no action,
 *    because ScenarioForge stores no profile data (names, emails, avatars) to
 *    refresh; only account ids.
 *
 * A failed report leaves the registry unchanged and is retried next week. A
 * failed erasure leaves the account marked `closed` and is retried. Logs carry
 * counts only, never an account id.
 */
export type SubmitAccountsFn = (
  accounts: Array<{ accountId: string; updatedAt: string }>,
) => Promise<Array<{ accountId: string; status: 'updated' | 'closed' }>>;

export interface CycleDeps {
  stores: EraseStores;
  /** privacy.reportPersonalData in production. */
  submitAccounts: SubmitAccountsFn;
  now?: () => Date;
}

export interface CycleResult {
  status: 'OK' | 'NO_STORAGE' | 'TOO_SOON' | 'REPORT_FAILED' | 'PARTIAL';
  reported: number;
  closed: number;
  erased: number;
  eraseFailed: number;
}

/** Atlassian's default cycle period; a second run inside it does not report again. */
export const CYCLE_MS = 7 * 24 * 3_600_000;
/** Scheduled triggers are not exact; allow a run up to a day early. */
const EARLY_SLACK_MS = 24 * 3_600_000;
const MAX_ATTEMPTS = 3;

export async function runPrivacyCycle(deps: CycleDeps): Promise<CycleResult> {
  const now = deps.now ?? (() => new Date());
  const registryStore = deps.stores.history;
  const result: CycleResult = { status: 'OK', reported: 0, closed: 0, erased: 0, eraseFailed: 0 };
  if (!registryStore) return { ...result, status: 'NO_STORAGE' };

  const stored = await registryStore.get<unknown>(REGISTRY_KEY);
  const registry = readRegistry(stored?.value);
  const last = registry.lastReportAt ? Date.parse(registry.lastReportAt) : NaN;
  const tooSoon = Number.isFinite(last) && now().getTime() - last < CYCLE_MS - EARLY_SLACK_MS;

  const open = Object.entries(registry.accounts).filter(([, e]) => !e.closed);
  const closedIds = new Set(
    Object.entries(registry.accounts)
      .filter(([, e]) => e.closed)
      .map(([id]) => id),
  );

  if (!tooSoon && open.length > 0) {
    let updates;
    try {
      updates = await deps.submitAccounts(
        open.map(([accountId, e]) => ({ accountId, updatedAt: e.updatedAt })),
      );
    } catch (error) {
      console.error('Privacy report failed', error instanceof Error ? error.name : 'unknown');
      return { ...result, status: 'REPORT_FAILED' };
    }
    result.reported = open.length;
    for (const u of updates ?? []) {
      if (u?.status === 'closed' && registry.accounts[u.accountId]) closedIds.add(u.accountId);
    }
    result.closed = [...closedIds].filter((id) => !registry.accounts[id]?.closed).length;
  }

  // Mark first, so a crash during erasure is retried rather than forgotten.
  const marked = await update(registryStore, (r) => {
    for (const id of closedIds)
      if (r.accounts[id]) r.accounts[id] = { ...r.accounts[id]!, closed: true };
    if (!tooSoon && open.length > 0) r.lastReportAt = now().toISOString();
  });
  if (!marked) {
    console.error('Privacy report', 'registry update failed');
    return { ...result, status: 'PARTIAL' };
  }

  const done: string[] = [];
  for (const id of closedIds) {
    const entry = marked.accounts[id];
    if (!entry) continue;
    try {
      await eraseAccount(deps.stores, {
        accountId: id,
        installations: entry.installations,
        rooms: entry.rooms,
      });
      done.push(id);
    } catch {
      result.eraseFailed++;
    }
  }
  result.erased = done.length;
  if (done.length > 0) {
    // If this write is lost, the data stays erased and the entry is retried (idempotently) next cycle.
    await update(registryStore, (r) => {
      for (const id of done) delete r.accounts[id];
    });
  }
  if (result.eraseFailed > 0) result.status = 'PARTIAL';
  console.info(
    'Privacy report',
    result.status === 'OK' ? 'OK' : 'PARTIAL',
    Number(result.reported),
    Number(result.closed),
    Number(result.erased),
    Number(result.eraseFailed),
  );
  return result;
}

async function update(
  storage: StorageAdapter,
  change: (r: Registry) => void,
): Promise<Registry | null> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const stored = await storage.get<unknown>(REGISTRY_KEY);
    const registry = readRegistry(stored?.value);
    change(registry);
    if (!stored && Object.keys(registry.accounts).length === 0 && !registry.lastReportAt) {
      return registry;
    }
    const written = await storage.set(REGISTRY_KEY, registry, stored?.version ?? null);
    if (written.ok) return registry;
  }
  return null;
}
