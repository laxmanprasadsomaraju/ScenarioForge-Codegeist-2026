import type { ChangeAnalysis } from '../../shared/analysis/types';
import type { ApiResult } from '../../shared/api';
import type { StorageAdapter } from '../../shared/agents/storage';
import { HistoryStore } from '../../shared/history';
import type { HistoryUser } from '../../shared/history';
import {
  buildPassport,
  MAX_PASSPORT_LIST_CHECKS,
  MAX_PASSPORT_RUNS,
  PASSPORT_NOT_ENABLED,
  passportsWithheldMessage,
  PassportStore,
  verifyPassport,
} from '../../shared/passport';
import type {
  CreatePassportResponse,
  EvidencePassport,
  GetPassportResponse,
  ListPassportsResponse,
  PassportGate,
  PassportOmittedRun,
  PassportRunInput,
  ReadinessVerdictInput,
  VerifyPassportResponse,
} from '../../shared/passport';
import { HISTORY_MESSAGES, historyUserOf } from '../history/resolvers';
import type { ResolverRequest } from '../history/resolvers';
import type { GetReadinessGateResponse } from '../../shared/readiness/types';
import { isIssueKey } from '../validation';

/**
 * Recovery Evidence Passport resolvers.
 *
 * - The user comes from the Forge context only (historyUserOf); passports are
 *   keyed by an opaque owner hash, never by the account id.
 * - Storage is the existing `rehearsal-history` entity, present only when
 *   SF_STORAGE=enabled. Without it every resolver answers UNAVAILABLE with
 *   PASSPORT_NOT_ENABLED before any Atlassian call: nothing is faked.
 * - Read-only on Atlassian: the change and runbooks are read with the existing
 *   analysis path as the caller; runs come from the caller's verified History.
 * - Reads re-check that the caller can still view the change (403/404 hides
 *   the passport, as for History).
 * - No logging of identifiers or content.
 */

export interface PassportResolverDeps {
  historyStorage: () => StorageAdapter | null;
  /** The existing analysis path as the caller (analyzeChange). */
  analyze: (issueKey: string) => Promise<ApiResult<ChangeAnalysis>>;
  /** HTTP status of reading the issue as the caller; null on a network error. */
  issueStatus: (issueKey: string) => Promise<number | null>;
  /** Optional readiness gate verdict; absent => "not assessed". */
  readiness?: (issueKey: string, context: unknown) => Promise<ReadinessVerdictInput | null>;
  /** Optional Teamwork Graph section states; absent => "not assessed". */
  teamworkGraph?: (
    issueKey: string,
    context: unknown,
  ) => Promise<Record<string, { state: string; reason: string }> | null>;
  now?: () => Date;
}

/**
 * The one composition of the deterministic Readiness Gate into a passport's
 * readiness input, shared by the UI resolvers (src/index.ts) and the agent
 * path (src/agents/forge.ts) so both record the same verdict for the same
 * inputs. A failed gate is null ("not assessed"), never a pass.
 */
export function readinessFromGate(
  getReadinessGate: (request: ResolverRequest) => Promise<ApiResult<GetReadinessGateResponse>>,
): NonNullable<PassportResolverDeps['readiness']> {
  return async (issueKey, context) => {
    const r = await getReadinessGate({ payload: { issueKey }, context });
    return r.ok ? { verdict: r.data.verdict, reasons: [...r.data.reasons] } : null;
  };
}

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
const data = <T>(value: T): ApiResult<T> => ({ ok: true, data: value });
const invalid = <T>(message: string): ApiResult<T> => ({
  ok: false,
  error: { code: 'INVALID_REQUEST', message },
});
const notEnabled: PassportGate = { status: 'UNAVAILABLE', detail: PASSPORT_NOT_ENABLED };
const unreachable: PassportGate = {
  status: 'UNAVAILABLE',
  detail: HISTORY_MESSAGES.storageUnreachable,
};

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

type Gated =
  | { ok: true; user: HistoryUser; storage: StorageAdapter; store: PassportStore }
  | { ok: false; gate: PassportGate };

export function createPassportResolvers(deps: PassportResolverDeps) {
  const now = deps.now ?? (() => new Date());

  function gate(context: unknown): Gated {
    const user = historyUserOf(context);
    if (!user) {
      return {
        ok: false,
        gate: { status: 'IDENTITY_UNAVAILABLE', detail: HISTORY_MESSAGES.noIdentity },
      };
    }
    let storage: StorageAdapter | null;
    try {
      storage = deps.historyStorage();
    } catch {
      storage = null;
    }
    if (!storage) return { ok: false, gate: notEnabled };
    return { ok: true, user, storage, store: new PassportStore(storage) };
  }

  async function optional<T>(fn: (() => Promise<T>) | undefined): Promise<T | null> {
    if (!fn) return null;
    try {
      return await fn();
    } catch {
      return null; // a failed check is "not assessed", never a pass
    }
  }

  async function createPassport(
    request: ResolverRequest,
  ): Promise<ApiResult<CreatePassportResponse>> {
    const payload = asRecord(request.payload);
    const issueKey = payload.issueKey;
    if (typeof issueKey !== 'string' || !isIssueKey(issueKey)) {
      return invalid('issueKey must be a Jira issue key.');
    }
    const rawRuns = payload.runIds ?? [];
    if (
      !Array.isArray(rawRuns) ||
      rawRuns.length > MAX_PASSPORT_RUNS ||
      !rawRuns.every((id) => typeof id === 'string' && SESSION_ID.test(id)) ||
      new Set(rawRuns).size !== rawRuns.length
    ) {
      return invalid(`runIds must hold at most ${MAX_PASSPORT_RUNS} distinct rehearsal ids.`);
    }
    const g = gate(request.context);
    if (!g.ok) return data(g.gate);

    const analysis = await deps.analyze(issueKey);
    if (!analysis.ok) return analysis;

    const history = new HistoryStore({ storage: g.storage, now });
    const runs: PassportRunInput[] = [];
    const omittedRuns: PassportOmittedRun[] = [];
    for (const runId of rawRuns as string[]) {
      let stored;
      try {
        stored = await history.getRun(g.user, runId);
      } catch {
        omittedRuns.push({ runId, reason: 'unavailable' });
        continue;
      }
      if (stored.status !== 'OK') {
        omittedRuns.push({
          runId,
          reason:
            stored.status === 'NOT_FOUND'
              ? 'not-found'
              : stored.status === 'UNAVAILABLE'
                ? 'unavailable'
                : 'unverifiable',
        });
        continue;
      }
      const run = stored.run;
      // Generated runs must belong to this change; demo runs are kept, labelled synthetic.
      if (run.provenance && run.provenance.changeKey !== analysis.data.changeKey) {
        omittedRuns.push({ runId, reason: 'different-change' });
        continue;
      }
      runs.push(run);
    }

    const [readiness, teamworkGraph] = await Promise.all([
      optional(deps.readiness && (() => deps.readiness!(issueKey, request.context))),
      optional(deps.teamworkGraph && (() => deps.teamworkGraph!(issueKey, request.context))),
    ]);
    const input = {
      origin: 'live' as const,
      analysis: analysis.data,
      runs,
      omittedRuns,
      readiness,
      teamworkGraph,
      createdAt: now().toISOString(),
    };
    let passport = buildPassport(input);
    if (!PassportStore.fits(passport)) {
      passport = buildPassport({ ...input, keepReplayInputs: false });
    }
    try {
      const saved = await g.store.save(g.user, passport);
      if (saved.status === 'TOO_LARGE') {
        return invalid('This passport is too large to store. Include fewer rehearsals.');
      }
      if (saved.status !== 'OK') return data(unreachable);
    } catch {
      return data(unreachable);
    }
    return data({ status: 'OK', passport });
  }

  async function listPassports(
    request: ResolverRequest,
  ): Promise<ApiResult<ListPassportsResponse>> {
    const issueKey = asRecord(request.payload).issueKey;
    if (issueKey !== undefined && (typeof issueKey !== 'string' || !isIssueKey(issueKey))) {
      return invalid('issueKey must be a Jira issue key.');
    }
    const g = gate(request.context);
    if (!g.ok) return data(g.gate);
    let listed;
    try {
      const all = await g.store.list(g.user);
      listed = issueKey ? all.filter((p) => p.changeKey === issueKey) : all;
    } catch {
      return data(unreachable);
    }
    // Same rule as getPassport: a live passport is returned only while the
    // caller (asUser) can still view its change. One check per distinct key,
    // at most MAX_PASSPORT_LIST_CHECKS keys; 403/404 omits silently, anything
    // else (or a key beyond the bound) omits and is counted, never named.
    const keys = [...new Set(listed.filter((p) => p.origin === 'live').map((p) => p.changeKey))];
    const checked = keys.slice(0, MAX_PASSPORT_LIST_CHECKS);
    const access = new Map<string, 'ok' | 'hidden' | 'unknown'>();
    await Promise.all(
      checked.map(async (key) => {
        const status = await deps.issueStatus(key).catch(() => null);
        access.set(
          key,
          status === 403 || status === 404
            ? 'hidden'
            : status !== null && status >= 200 && status < 300
              ? 'ok'
              : 'unknown',
        );
      }),
    );
    let withheld = 0;
    const passports = listed.filter((p) => {
      if (p.origin !== 'live') return true;
      const a = access.get(p.changeKey) ?? 'unknown';
      if (a === 'unknown') withheld += 1;
      return a === 'ok';
    });
    return data({
      status: 'OK',
      passports,
      ...(withheld > 0
        ? { withheld: { count: withheld, message: passportsWithheldMessage(withheld) } }
        : {}),
    });
  }

  type Loaded =
    | { kind: 'ok'; passport: EvidencePassport }
    | { kind: 'not-found' }
    | { kind: 'gate'; gate: PassportGate }
    | { kind: 'error'; result: ApiResult<never> };

  async function load(request: ResolverRequest): Promise<Loaded> {
    const id = asRecord(request.payload).id;
    if (typeof id !== 'string' || !/^pp-[0-9a-f]{24}$/.test(id)) {
      return { kind: 'error', result: invalid('id must be a passport id.') };
    }
    const g = gate(request.context);
    if (!g.ok) return { kind: 'gate', gate: g.gate };
    let passport: EvidencePassport | undefined;
    try {
      passport = await g.store.get(g.user, id);
    } catch {
      return { kind: 'gate', gate: unreachable };
    }
    if (!passport || passport.id !== id) return { kind: 'not-found' };
    // Quoted Jira and Confluence text: only while the caller can still view the change.
    if (passport.origin === 'live') {
      const status = await deps.issueStatus(passport.change.key).catch(() => null);
      if (status === 403 || status === 404) return { kind: 'not-found' };
      if (status === null || status < 200 || status >= 300) {
        return {
          kind: 'error',
          result: {
            ok: false,
            error: {
              code: status === 401 ? 'UNAUTHENTICATED' : 'UPSTREAM_ERROR',
              message: 'ScenarioForge could not confirm you can still view this change in Jira.',
              ...(status ? { upstreamStatus: status } : {}),
            },
          },
        };
      }
    }
    return { kind: 'ok', passport };
  }

  async function getPassport(request: ResolverRequest): Promise<ApiResult<GetPassportResponse>> {
    const loaded = await load(request);
    if (loaded.kind === 'error') return loaded.result;
    if (loaded.kind === 'gate') return data(loaded.gate);
    if (loaded.kind === 'not-found') return data({ status: 'NOT_FOUND' });
    return data({ status: 'OK', passport: loaded.passport });
  }

  async function verifyPassportResolver(
    request: ResolverRequest,
  ): Promise<ApiResult<VerifyPassportResponse>> {
    const loaded = await load(request);
    if (loaded.kind === 'error') return loaded.result;
    if (loaded.kind === 'gate') return data(loaded.gate);
    if (loaded.kind === 'not-found') return data({ status: 'NOT_FOUND' });
    return data({
      status: 'OK',
      verification: verifyPassport(loaded.passport, now().toISOString()),
    });
  }

  return {
    createPassport,
    listPassports,
    getPassport,
    verifyPassport: verifyPassportResolver,
  };
}

export type PassportResolvers = ReturnType<typeof createPassportResolvers>;
