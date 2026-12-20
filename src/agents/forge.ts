import api, { getAppContext, route } from '@forge/api';
import { buildAppUrl } from '../../shared/links/absoluteLink';
import { readTrustedSite, trustedSiteUrl } from '../remediation/site';
import { forgeRemediationJira } from '../remediation/forge';
import type { ActionFailure, M6ActionKey } from '../../shared/agents/contracts';
import type { HistoryStore, HistoryUser, VerifiedRun } from '../../shared/history';
import { canonicalInstallation } from '../../shared/history';
import { noteAccount } from '../privacy/registry';
import { decisionTrail } from '../../shared/simulation/engine';
import { ruleEngine } from '../analysis/ruleEngine';
import type { AnalysisEngine } from '../analysis/analyzeChange';
import { analyzeChange } from '../analysis/analyzeChange';
import { createHistoryResolvers } from '../history/resolvers';
import { createPassportResolvers, readinessFromGate } from '../passport/resolver';
import { createReadinessGate, observeRunbooks } from '../readiness/gate';
import { getRunbookDrift } from '../runbookDrift/resolver';
import {
  historyStore as platformHistoryStore,
  historyStorage as platformHistoryStorage,
  identityDeriveEnabled,
  identityDiagEnabled,
  identityPrincipalEnabled,
  identityVerifyEnabled,
  siteAiEnabled,
  responseCache as platformResponseCache,
  usageGovernor as platformUsageGovernor,
} from '../platform/storageFactory';
import type {
  ActionCache,
  ActionGovernor,
  ActionSuccess,
  AgentActions,
  UserGatewayFactory,
  UserScopedGateways,
} from './actions';
import { ACCOUNT_ID, MESSAGES, createAgentActions } from './actions';
import type { HistoryLookup, HistoryReader, StoredRunOutcome } from './history';
import type { LookupOutcome } from '../history/namespaceDiag';
import { countOwnRuns, namespaceShape, noteHistoryNamespace } from '../history/namespaceDiag';
import { USAGE_NOTE } from './output';
import { createV4Actions, type V4Handler } from './v4Actions';
import { createV4Readers } from './v4Readers';

/**
 * Forge entry points for the Phase 2 `rovo-test` agents (docs/M6_PLAN.md,
 * docs/M6_ROVO_TEST_RUNBOOK.md §Phase 2). Each manifest `function` maps to one
 * adapter below.
 *
 * Arguments: the Action page says "The `payload` and `context` are passed into
 * the function as arguments", but its payload examples nest `context` inside
 * `payload`. Identity comes only from the second argument: its `accountId`,
 * else its `principal.accountId`. `payload.context` may add harmless keys
 * (cloudId, moduleKey, jira/confluence) but never accountId, installContext,
 * installation or principal. The accountId is never read from action inputs.
 *
 * Jira and Confluence are only reached with `api.asUser()`. There is no
 * app-identity path in this module.
 */

/** User-scoped gateways. `asUser()` acts as the user who invoked the action. */
export const forgeUserGateways: UserGatewayFactory = () => {
  const jira: UserScopedGateways['jira'] = {
    getIssue: (issueKey, params) =>
      api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?${params}`),
    getRemoteLinks: (issueKey) =>
      api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`),
    listFields: () => api.asUser().requestJira(route`/rest/api/3/field`),
  };
  const confluence: UserScopedGateways['confluence'] = {
    searchContent: (params) =>
      api.asUser().requestConfluence(route`/wiki/rest/api/search?${params}`),
    getPage: (pageId, params) =>
      api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}?${params}`),
  };
  return { jira, confluence };
};

type Bag = Record<string, unknown>;
const bag = (value: unknown): Bag | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Bag) : undefined;

/**
 * Identity and tenancy keys that only the platform-supplied second argument may
 * provide. `payload.context` can be written by the caller (an external MCP
 * client controls the tool payload), so these keys are dropped from it.
 */
export const SECOND_ARGUMENT_ONLY_KEYS: readonly string[] = [
  'accountId',
  'installContext',
  'installation',
  'principal',
];

/**
 * The invocation context: payload.context fields without the identity and
 * tenancy keys (SECOND_ARGUMENT_ONLY_KEYS), overlaid by the second argument's
 * fields. Inputs never contribute. A payload.context accountId is never used.
 */
export function invocationContext(payload: unknown, context: unknown): Bag {
  const nested: Bag = { ...(bag(bag(payload)?.context) ?? {}) };
  for (const key of SECOND_ARGUMENT_ONLY_KEYS) delete nested[key];
  return { ...nested, ...(bag(context) ?? {}) };
}

/** Maps a verified stored run to what `explain-outcome` reports. */
export function toStoredOutcome(user: HistoryUser, run: VerifiedRun): StoredRunOutcome {
  const { audit, scenario, evaluation } = run;
  const trail = decisionTrail(scenario, {
    id: audit.sessionId,
    scenarioId: audit.scenarioId,
    scenarioVersion: audit.scenarioVersion,
    origin: audit.origin,
    startedAt: audit.startedAt,
    status: audit.status,
    currentStepId: null,
    elapsedMinutes: audit.elapsedMinutes,
    flags: audit.flags,
    decisions: audit.decisions,
  }).map(({ record, step, decision }) => ({
    stepTitle: step.title,
    decisionLabel: decision.label,
    atMinute: record.atMinute,
    assessment: decision.consequence.assessment,
    narrative: decision.consequence.narrative,
    evidenceIds: [...decision.consequence.evidenceIds],
  }));
  return {
    sessionId: run.runId,
    // The store reads only under the caller's own prefix and verifies owner.
    ownerAccountId: user.accountId,
    scenarioId: scenario.id,
    // HistoryStore.getRun returns OK only after replay + fingerprint checks.
    auditVerified: true,
    status: audit.status,
    objectives: evaluation.objectives,
    metCount: evaluation.metCount,
    totalCount: evaluation.totalCount,
    elapsedMinutes: evaluation.elapsedMinutes,
    trail,
    retest: null,
    evidence: scenario.evidence,
    version: `${run.runId}:${run.completedAt}`,
  };
}

/**
 * The Forge-supplied `installation` object for the History namespace, or
 * undefined. Taken from the already-built invocation context, and only when
 * `payload.context` carries neither `installContext` nor `installation`, so
 * both values came from the second argument (Forge), never from the payload.
 */
export function trustedInstallationOf(payload: unknown, ctx: Bag): unknown {
  try {
    const nested = bag(bag(payload)?.context);
    if (nested && (hasOwn(nested, 'installContext') || hasOwn(nested, 'installation'))) {
      return undefined;
    }
    return ctx.installation;
  } catch {
    return undefined;
  }
}

/**
 * Optional status-only namespace probe (SF_IDENTITY_DIAG). Present only while
 * the diagnostic is on; it never changes what the reader returns.
 */
export interface NamespaceProbe {
  enabled: boolean;
  /** The invocation context: only its `cloudId` and `installation` names are read. */
  context: unknown;
}

/**
 * HistoryReader over the durable history store. `installation` comes from the
 * invocation context; without it (or without storage) history is unavailable.
 */
export function historyReaderFor(
  store: Pick<HistoryStore, 'getRun'> | null,
  installation: unknown,
  probe?: NamespaceProbe,
  trustedInstallation?: unknown,
): HistoryReader {
  // Canonical History namespace (shared/history/namespace.ts). The Confluence
  // to Jira mapping needs the Forge-supplied installation object; without it,
  // or on any doubt, history is unavailable (fail closed).
  const canonical = canonicalInstallation(installation, trustedInstallation);
  const lookupRun = async (accountId: string, sessionId: string): Promise<HistoryLookup> => {
    if (!store) return { status: 'unavailable' };
    // The namespace could not be established (fail closed). Retrying cannot fix
    // it, so it is reported apart from a storage outage.
    if (canonical === null) return { status: 'unscoped' };
    const user: HistoryUser = { installation: canonical, accountId };
    const result = await store.getRun(user, sessionId);
    switch (result.status) {
      case 'OK':
        return { status: 'found', run: toStoredOutcome(user, result.run) };
      case 'NOT_FOUND':
        return { status: 'not-found' };
      case 'TAMPERED':
      case 'UNVERIFIABLE':
        // Reported as an audit failure (NOT_ASSESSED), never explained.
        return {
          status: 'found',
          run: {
            sessionId,
            ownerAccountId: accountId,
            scenarioId: '',
            auditVerified: false,
            status: 'completed',
            objectives: null,
            metCount: null,
            totalCount: null,
            elapsedMinutes: 0,
            trail: [],
            retest: null,
            evidence: [],
            version: 'unverified',
          },
        };
      default:
        return { status: 'unavailable' };
    }
  };
  return {
    async getRun(accountId, sessionId): Promise<HistoryLookup> {
      if (probe?.enabled !== true) return lookupRun(accountId, sessionId);
      let outcome: LookupOutcome = 'error';
      try {
        const lookup = await lookupRun(accountId, sessionId);
        // 'unscoped' keeps the existing log word 'unavailable' (installKind says why).
        outcome =
          lookup.status === 'found'
            ? 'found'
            : lookup.status === 'not-found'
              ? 'not-found'
              : 'unavailable';
        return lookup;
      } finally {
        // One extra read of the caller's own index, only while the diagnostic is on.
        const runs = await countOwnRuns(store, canonical ?? installation, accountId);
        noteHistoryNamespace(
          true,
          'mcp-explain',
          outcome,
          namespaceShape(installation, accountId, probe.context),
          runs,
        );
      }
    },
  };
}

const hasOwn = (o: Bag | undefined, k: string): boolean => {
  try {
    return o !== undefined && Object.prototype.hasOwnProperty.call(o, k);
  } catch {
    return false;
  }
};
/** An own property's value, read once. A throwing getter or trap reads as absent. */
const ownValue = (o: Bag | undefined, k: string): unknown => {
  try {
    return o && hasOwn(o, k) ? o[k] : undefined;
  } catch {
    return undefined;
  }
};
/** "Present" for the shape diagnostic: any non-empty value. Its type and content are never logged. */
const isPresent = (v: unknown): boolean => v !== undefined && v !== null && v !== '';

const ACTION_MODULE_KEYS: ReadonlySet<string> = new Set([
  'find-recovery-risks',
  'get-service-readiness',
  'prepare-rehearsal',
  'explain-outcome',
]);

/** Classifies a module key by name only, so the key itself is never logged. */
export function moduleKeyKind(key: unknown): 'action' | 'mcp' | 'other' | 'absent' {
  if (typeof key !== 'string' || key === '') return 'absent';
  if (/mcp/i.test(key)) return 'mcp';
  if (ACTION_MODULE_KEYS.has(key) || /^fn-|action/i.test(key)) return 'action';
  return 'other';
}

/**
 * Key names the status diagnostic may report. Only Forge-documented names:
 * anything else is counted, never named, so a tool argument cannot put text in
 * the log by choosing a key.
 */
export const DIAG_KEY_ALLOW_LIST = [
  'accountId',
  'agentId',
  'cloudId',
  'confluence',
  'installContext',
  'installation',
  'jira',
  'license',
  'moduleKey',
  'principal',
  'product',
  'userAccess',
  'workspaceId',
] as const;
const DIAG_KEY_SET: ReadonlySet<string> = new Set(DIAG_KEY_ALLOW_LIST);

interface KeyShape {
  names: ReadonlySet<string>;
  other: number;
}
const NO_KEYS: KeyShape = { names: new Set(), other: 0 };

/** Own enumerable key NAMES only (never values, never getters). Never throws. */
function keyShape(o: Bag | undefined): KeyShape {
  try {
    if (!o) return NO_KEYS;
    const names = new Set<string>();
    let other = 0;
    for (const key of Object.keys(o)) {
      if (DIAG_KEY_SET.has(key)) names.add(key);
      else other += 1;
    }
    return { names, other };
  } catch {
    return NO_KEYS;
  }
}

/** The second argument's own `principal`, when it is an object. Read once; never throws. */
function principalOf(context: unknown): Bag | undefined {
  return bag(ownValue(bag(context), 'principal'));
}

/**
 * Default second-argument source (SF_IDENTITY_PRINCIPAL no longer gates it): the second argument's own `principal.accountId`,
 * valid against ACCOUNT_ID, else undefined. The tool inputs, the top-level
 * payload and `payload.context` are never read here. Never throws.
 */
export function principalAccountId(context: unknown): string | undefined {
  const id = ownValue(principalOf(context), 'accountId');
  return typeof id === 'string' && ACCOUNT_ID.test(id) ? id : undefined;
}

/**
 * Status-only diagnostic (SF_IDENTITY_DIAG, default off): ONE line per
 * invocation with fixed words only: whether each identity-bearing key is
 * present, whether the two accountIds agree (never the ids), the module key
 * class, whether the second argument carries a `principal` with an accountId,
 * which allow-listed (Forge-documented) key names each object has, and how many
 * other keys it has. Never a value, never a non-allow-listed name. Never throws
 * and never changes a result.
 *
 * The key-name sets are fixed-key objects, not arrays: the log checker
 * (test/helpers/logCheck.ts) accepts only fixed words, literals and
 * conditionals of those, and an array of computed names cannot be proven safe.
 */
export function noteIdentityShape(payload: unknown, context: unknown): void {
  try {
    const top = bag(payload);
    const nested = bag(ownValue(top, 'context'));
    const second = bag(context);
    const secondId = ownValue(second, 'accountId');
    const nestedId = ownValue(nested, 'accountId');
    const bothStrings =
      isPresent(secondId) &&
      isPresent(nestedId) &&
      typeof secondId === 'string' &&
      typeof nestedId === 'string';
    const sameAccount = bothStrings && secondId === nestedId;
    const kind = moduleKeyKind(ownValue(nested, 'moduleKey'));
    const principal = principalOf(context);
    const principalId = ownValue(principal, 'accountId');
    const s = keyShape(second);
    const n = keyShape(nested);
    console.info(
      JSON.stringify({
        event: 'identity-shape',
        secondArgAccountId: isPresent(secondId) ? 'present' : 'absent',
        payloadContextAccountId: isPresent(nestedId) ? 'present' : 'absent',
        secondArgInstallContext: isPresent(ownValue(second, 'installContext'))
          ? 'present'
          : 'absent',
        payloadContextInstallContext: isPresent(ownValue(nested, 'installContext'))
          ? 'present'
          : 'absent',
        sameAccount: !bothStrings ? 'n/a' : sameAccount ? 'yes' : 'no',
        moduleKeyKind:
          kind === 'action'
            ? 'action'
            : kind === 'mcp'
              ? 'mcp'
              : kind === 'other'
                ? 'other'
                : 'absent',
        topLevelAccountIdKey: hasOwn(top, 'accountId') ? 'present' : 'absent',
        secondArgPrincipal: principal ? 'present' : 'absent',
        secondArgPrincipalAccountId:
          typeof principalId === 'string' && principalId !== '' ? 'present' : 'absent',
        secondArgKeys: {
          accountId: s.names.has('accountId') ? 'present' : 'absent',
          agentId: s.names.has('agentId') ? 'present' : 'absent',
          cloudId: s.names.has('cloudId') ? 'present' : 'absent',
          confluence: s.names.has('confluence') ? 'present' : 'absent',
          installContext: s.names.has('installContext') ? 'present' : 'absent',
          installation: s.names.has('installation') ? 'present' : 'absent',
          jira: s.names.has('jira') ? 'present' : 'absent',
          license: s.names.has('license') ? 'present' : 'absent',
          moduleKey: s.names.has('moduleKey') ? 'present' : 'absent',
          principal: s.names.has('principal') ? 'present' : 'absent',
          product: s.names.has('product') ? 'present' : 'absent',
          userAccess: s.names.has('userAccess') ? 'present' : 'absent',
          workspaceId: s.names.has('workspaceId') ? 'present' : 'absent',
        },
        payloadContextKeys: {
          accountId: n.names.has('accountId') ? 'present' : 'absent',
          agentId: n.names.has('agentId') ? 'present' : 'absent',
          cloudId: n.names.has('cloudId') ? 'present' : 'absent',
          confluence: n.names.has('confluence') ? 'present' : 'absent',
          installContext: n.names.has('installContext') ? 'present' : 'absent',
          installation: n.names.has('installation') ? 'present' : 'absent',
          jira: n.names.has('jira') ? 'present' : 'absent',
          license: n.names.has('license') ? 'present' : 'absent',
          moduleKey: n.names.has('moduleKey') ? 'present' : 'absent',
          principal: n.names.has('principal') ? 'present' : 'absent',
          product: n.names.has('product') ? 'present' : 'absent',
          userAccess: n.names.has('userAccess') ? 'present' : 'absent',
          workspaceId: n.names.has('workspaceId') ? 'present' : 'absent',
        },
        secondArgOtherKeyCount: Number(s.other),
        payloadContextOtherKeyCount: Number(n.other),
      }),
    );
  } catch {
    // A diagnostic must never affect the invocation.
  }
}

/** True when the accountId came from the second argument (the Rovo agent shape). */
export function accountIdFromSecondArgument(context: unknown): boolean {
  const id = invocationContext(undefined, context).accountId;
  return typeof id === 'string' && id !== '';
}

export const IDENTITY_VERIFY_TIMEOUT_MS = 5_000;

export interface SelfResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

/**
 * SF_IDENTITY_VERIFY: true only when ONE read as the real user
 * (`/rest/api/3/myself`) returns 200 with exactly the claimed accountId within
 * the timeout. A mismatch, error, non-200, malformed body or timeout is false.
 * The read runs as the invoking user, so the answer is the platform's.
 */
export async function confirmAccount(
  claimed: string,
  read: () => Promise<SelfResponse>,
  timeoutMs: number = IDENTITY_VERIFY_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs);
  });
  const check = (async (): Promise<boolean> => {
    const response = await read();
    if (!response || response.ok !== true || response.status !== 200) return false;
    const accountId = bag(await response.json())?.accountId;
    return typeof accountId === 'string' && accountId === claimed;
  })().catch(() => false);
  try {
    return await Promise.race([check, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export type DeriveOutcome =
  'ok' | 'http' | 'timeout' | 'threw' | 'malformed' | 'invalid-id' | 'account-type';

export interface DerivedIdentity {
  /** Set only when outcome is `ok`: a string that matches ACCOUNT_ID. */
  accountId: string | null;
  outcome: DeriveOutcome;
  /** HTTP status when one was read, else 0. */
  status: number;
}

const derivedFailure = (outcome: DeriveOutcome, status = 0): DerivedIdentity => ({
  accountId: null,
  outcome,
  status,
});

/**
 * SF_IDENTITY_DERIVE: establishes the caller with ONE read as the invoking user
 * (`/rest/api/3/myself`). Accepted only for HTTP 200, an `accountId` string that
 * matches ACCOUNT_ID and `accountType` exactly `atlassian`, all within the
 * timeout (request and body share one bound). Every other outcome is a failure
 * with a fixed outcome word; nothing about the response is returned.
 * `read` must call Jira as the user (`api.asUser()`); there is no app fallback.
 */
export async function deriveAccount(
  read: () => Promise<SelfResponse>,
  timeoutMs: number = IDENTITY_VERIFY_TIMEOUT_MS,
): Promise<DerivedIdentity> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<DerivedIdentity>((resolve) => {
    timer = setTimeout(() => resolve(derivedFailure('timeout')), timeoutMs);
  });
  const check = (async (): Promise<DerivedIdentity> => {
    const response = await read();
    if (!response || typeof response !== 'object') return derivedFailure('malformed');
    const status =
      typeof response.status === 'number' && response.status >= 100 && response.status <= 599
        ? Math.trunc(response.status)
        : 0;
    if (response.ok !== true || status !== 200) return derivedFailure('http', status);
    const body = bag(await response.json());
    if (!body) return derivedFailure('malformed', status);
    const accountId = body.accountId;
    if (typeof accountId !== 'string' || !ACCOUNT_ID.test(accountId))
      return derivedFailure('invalid-id', status);
    if (body.accountType !== 'atlassian') return derivedFailure('account-type', status);
    return { accountId, outcome: 'ok', status };
  })().catch(() => derivedFailure('threw'));
  try {
    return await Promise.race([check, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Status-only line for a derive attempt (SF_IDENTITY_DIAG): fixed words and one HTTP status number. */
export function noteIdentityDerive(outcome: DeriveOutcome, status: number): void {
  try {
    const httpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : 0;
    console.info(
      JSON.stringify({
        event: 'identity-derive',
        outcome:
          outcome === 'ok'
            ? 'ok'
            : outcome === 'http'
              ? 'http'
              : outcome === 'timeout'
                ? 'timeout'
                : outcome === 'malformed'
                  ? 'malformed'
                  : outcome === 'invalid-id'
                    ? 'invalid-id'
                    : outcome === 'account-type'
                      ? 'account-type'
                      : 'threw',
        httpStatus: Number(httpStatus),
      }),
    );
  } catch {
    // A diagnostic must never affect the invocation.
  }
}

export interface ForgeActionDeps {
  userGateways: UserGatewayFactory;
  engine: AnalysisEngine;
  governor: () => ActionGovernor | null;
  cache: () => ActionCache | null;
  historyStore: () => Pick<HistoryStore, 'getRun'> | null;
  now: () => Date;
  /** Site AI opt-in (SF_AI=enabled). On: the usage governor meters calls. Off: deterministic, ungoverned. */
  aiEnabled: () => boolean;
  /** Personal-data registry note after a cache write keyed by the caller (src/privacy/registry.ts). */
  notePersonalData?: (input: { installation: string; accountId: string }) => Promise<unknown>;
  /** Trusted base for absolute links, or null (no link). Never throws. */
  linkBase: () => Promise<LinkBase | null>;
  /** SF_IDENTITY_DIAG: log the context shape (status words only). Absent: off. */
  identityDiag?: () => boolean;
  /** SF_IDENTITY_VERIFY: confirm a payload.context-only accountId. Absent: off. */
  identityVerify?: () => boolean;
  /** Confirms the claimed accountId with one read as the user. Absent: nothing is confirmed. */
  confirmAccount?: (claimed: string) => Promise<boolean>;
  /** SF_IDENTITY_PRINCIPAL: no longer consulted; second-argument `principal.accountId` is the default source. Kept so wiring and variables stay unchanged. */
  identityPrincipal?: () => boolean;
  /** SF_IDENTITY_DERIVE: establish the caller with one read as the user when nothing else did. Absent: off. */
  identityDerive?: () => boolean;
  /** One read as the invoking user. Absent: nothing is derived. */
  deriveAccount?: () => Promise<DerivedIdentity>;
}

export interface LinkBase {
  siteUrl: string;
  installationId: string;
}

export const LINK_BASE_TTL_MS = 10 * 60_000;
export const LINK_BASE_FAILURE_TTL_MS = 5_000;
export const LINK_BASE_MAX_ENTRIES = 32;

export interface LinkBaseResolverDeps {
  installationId: () => string;
  /** The trusted site (serverInfo read as the user). Throwing or !ok is a failure. */
  readSite: () => Promise<{ ok: true; data: string } | { ok: false }>;
  now: () => number;
}

/**
 * Link base with a small per-installation cache so a successful action does not
 * pay a serverInfo round trip every time. The site is per installation, not per
 * user. Only a validated https `*.atlassian.net` origin is cached (10 min);
 * failures are remembered for 5 s only, so an outage cannot suppress links for
 * long. Bounded to 32 installations (oldest evicted); concurrent misses share
 * one request. Never throws.
 */
export function createLinkBaseResolver(deps: LinkBaseResolverDeps): () => Promise<LinkBase | null> {
  type Entry = { value: LinkBase | null; until: number };
  const cache = new Map<string, Entry>();
  const inflight = new Map<string, Promise<LinkBase | null>>();
  const remember = (key: string, value: LinkBase | null) => {
    cache.delete(key);
    cache.set(key, {
      value,
      until: deps.now() + (value ? LINK_BASE_TTL_MS : LINK_BASE_FAILURE_TTL_MS),
    });
    while (cache.size > LINK_BASE_MAX_ENTRIES) {
      cache.delete(cache.keys().next().value as string);
    }
  };
  return async () => {
    let installationId: string;
    try {
      installationId = deps.installationId();
    } catch {
      return null;
    }
    if (typeof installationId !== 'string' || !INSTALLATION_ID.test(installationId)) return null;
    const hit = cache.get(installationId);
    if (hit && hit.until > deps.now()) return hit.value;
    const pending = inflight.get(installationId);
    if (pending) return pending;
    const load = (async (): Promise<LinkBase | null> => {
      let value: LinkBase | null = null;
      try {
        const site = await deps.readSite();
        // Re-validate whatever the gateway returned before it can be cached.
        const trusted = site.ok ? trustedSiteUrl({ baseUrl: site.data }) : null;
        if (site.ok && trusted && trusted === site.data)
          value = { siteUrl: trusted, installationId };
      } catch {
        value = null;
      }
      remember(installationId, value);
      return value;
    })().finally(() => inflight.delete(installationId));
    inflight.set(installationId, load);
    return load;
  };
}

const INSTALLATION_ID = /^[A-Za-z0-9-]{8,64}$/;

/**
 * Site from serverInfo (read as the user, same trust rule as remediation) and
 * the installation id from the Forge runtime app context. Any failure: null.
 */
export const forgeLinkBase: () => Promise<LinkBase | null> = createLinkBaseResolver({
  installationId: () => getAppContext().installationAri.installationId,
  readSite: () => readTrustedSite(forgeRemediationJira),
  now: () => Date.now(),
});

/** Adds `appUrl` to a successful output that carries an in-app path; otherwise leaves it null. */
export async function withAppUrl(
  result: unknown,
  linkBase: () => Promise<LinkBase | null>,
): Promise<unknown> {
  const out = bag(result);
  if (!out || out.ok !== true) return result;
  const appPath = typeof out.appPath === 'string' ? out.appPath : out.rehearsalPath;
  if (typeof appPath !== 'string') return result;
  let base: LinkBase | null;
  try {
    base = await linkBase();
  } catch {
    base = null;
  }
  const appUrl = base ? buildAppUrl({ ...base, appPath }) : null;
  return { ...out, appUrl };
}

const defaultDeps: ForgeActionDeps = {
  userGateways: forgeUserGateways,
  engine: ruleEngine,
  governor: () => platformUsageGovernor(),
  cache: () => platformResponseCache<ActionSuccess>(),
  historyStore: () => platformHistoryStore(),
  now: () => new Date(),
  aiEnabled: () => siteAiEnabled(),
  notePersonalData: (input) => noteAccount(platformHistoryStorage(), input),
  linkBase: forgeLinkBase,
  identityDiag: () => identityDiagEnabled(),
  identityVerify: () => identityVerifyEnabled(),
  confirmAccount: (claimed) =>
    confirmAccount(claimed, () => api.asUser().requestJira(route`/rest/api/3/myself`)),
  identityPrincipal: () => identityPrincipalEnabled(),
  identityDerive: () => identityDeriveEnabled(),
  deriveAccount: () => deriveAccount(() => api.asUser().requestJira(route`/rest/api/3/myself`)),
};

const governanceUnavailable = (): ActionFailure => ({
  ok: false,
  code: 'GOVERNANCE_UNAVAILABLE',
  message: MESSAGES.governanceUnavailable,
  usageNote: USAGE_NOTE,
});

/**
 * Hard ceiling on one serialised tool result. The platform caps action data at
 * 5 MB (rovo-action module page); an external MCP client puts the result in a
 * model context, so ScenarioForge keeps well below that. The engine already
 * caps findings (10), edges (40) and excerpts (500 characters), so this only
 * trips on an unexpectedly large stored run; it then fails closed.
 */
export const MAX_TOOL_OUTPUT_BYTES = 200_000;

export const OUTPUT_TOO_LARGE_MESSAGE =
  'Not assessed: the result was too large to return safely, so nothing is reported. Try again shortly or open the item in ScenarioForge.';

/** A result over the ceiling, or one that cannot be serialised, becomes NOT_ASSESSED. */
export function boundOutput(result: unknown): unknown {
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(result) ?? '', 'utf8');
  } catch {
    size = Number.POSITIVE_INFINITY;
  }
  if (size <= MAX_TOOL_OUTPUT_BYTES) return result;
  return {
    ok: false,
    code: 'NOT_ASSESSED',
    message: OUTPUT_TOO_LARGE_MESSAGE,
    usageNote: USAGE_NOTE,
  } satisfies ActionFailure;
}

export const AI_OFF_MESSAGE =
  'AI features are switched off for this app. The app owner has not enabled them.';

/** A flag that cannot be read counts as ON here: the cross-check then fails closed. */
function identityVerifyRequired(deps: ForgeActionDeps): boolean {
  try {
    return deps.identityVerify?.() === true;
  } catch {
    return true;
  }
}

/** A new-source flag that cannot be read is OFF: it can only ever add acceptance, so unreadable must not. */
function flagOn(read: (() => boolean) | undefined): boolean {
  try {
    return read?.() === true;
  } catch {
    return false;
  }
}

const hasIdentity = (ctx: Bag): boolean =>
  typeof ctx.accountId === 'string' && ctx.accountId !== '';

export type ForgeActionHandler = (payload: unknown, context?: unknown) => Promise<unknown>;

/**
 * Governor used when the site AI opt-in is off. Why these four actions
 * (find-recovery-risks, get-service-readiness, prepare-rehearsal,
 * explain-outcome) no longer refuse without SF_AI: a Forge `action` is invoked
 * by Rovo (or an MCP client); any model call happens on the platform side,
 * before the app is called. These handlers make no LLM or Rovo call of their
 * own: they run the deterministic rule engine and copy its output (same
 * reasoning as src/agents/v4Actions.ts). The usage governor
 * (shared/agents/budget.ts) meters estimated Rovo credits; its rate limit lives
 * in the same AI-governance ledger and reports DISABLED without the opt-in, so
 * it is not an AI-independent abuse control. No separate app rate limit is
 * added: every read is made as the invoking user (`asUser`, their Jira and
 * Confluence permissions), nothing is written, output is bounded, and the
 * platform meters invocations. With SF_AI on, the real governor still applies.
 */
/**
 * The response cache scopes entries by the caller's account id, so a stored
 * entry is personal data: record the account in the registry after a write.
 * The note never affects the action's result.
 */
export function withPersonalDataNote(
  cache: ActionCache | null,
  installation: string | null,
  note: ForgeActionDeps['notePersonalData'],
): ActionCache | null {
  if (!cache || !note || !installation) return cache;
  return {
    get: (parts) => cache.get(parts),
    put: async (parts, value, evidenceIds) => {
      const put = await cache.put(parts, value, evidenceIds);
      if (put.stored) {
        try {
          await note({ installation, accountId: parts.scope });
        } catch {
          // The registry note is best effort; the reporter retries on the next write.
        }
      }
      return put;
    },
  };
}

export const DETERMINISTIC_GOVERNOR: ActionGovernor = {
  checkAndReserve: async () => ({ ok: true, reservationId: 'deterministic', units: 0 }),
  release: async () => ({ ok: true, chargedUnits: 0 }),
  settle: async () => ({ ok: true, chargedUnits: 0 }),
};

/**
 * Builds the four Forge handlers. Order: identity (fail closed), then a missing
 * cache (storage not enabled) or, with SF_AI on, a missing governor fails
 * closed with GOVERNANCE_UNAVAILABLE before anything is read.
 */
export function createForgeActionHandlers(
  deps: ForgeActionDeps = defaultDeps,
): Record<M6ActionKey, ForgeActionHandler> {
  const make =
    (key: M6ActionKey): ForgeActionHandler =>
    async (payload, context) => {
      let diag: boolean;
      try {
        diag = deps.identityDiag?.() === true;
      } catch {
        diag = false;
      }
      if (diag) noteIdentityShape(payload, context);
      let ctx = invocationContext(payload, context);
      // Inputs only (minus any `context` key), then the trusted context.
      const inputs = { ...(bag(payload) ?? {}) };
      delete inputs.context;
      // Where the accountId came from: 'context' is the second argument's own
      // accountId only (payload.context never supplies one); the others are
      // consulted only when it supplied nothing.
      let source: 'context' | 'principal' | 'derived' = 'context';
      // The second argument's principal.accountId only (SF_IDENTITY_PRINCIPAL is now moot).
      // No call, no cost; tool inputs, payload and payload.context are never read.
      // Default since the identity fail-closed fix (docs/lanes/AGENT1_MCP_SECURITY.md):
      // the flag no longer gates it, because payload.context can no longer supply one.
      if (!hasIdentity(ctx)) {
        const principal = principalAccountId(context);
        if (principal !== undefined) {
          ctx = { ...ctx, accountId: principal };
          source = 'principal';
        }
      }
      const deriveOn = !hasIdentity(ctx) && flagOn(deps.identityDerive);
      // Identity first: nothing (not even the usage ledger) is touched without a user.
      // With SF_IDENTITY_DERIVE on, the one remaining source (a Jira read) runs below,
      // still before the governor, the cache, history and any issue read.
      if (!hasIdentity(ctx) && !deriveOn) {
        return {
          ok: false,
          code: 'IDENTITY_UNAVAILABLE',
          message: MESSAGES.noIdentity,
          usageNote: USAGE_NOTE,
        } satisfies ActionFailure;
      }
      // The AI opt-in (SF_AI) no longer refuses these four: they make no model
      // call (see DETERMINISTIC_GOVERNOR below). It only picks the governor.
      let aiOn: boolean;
      try {
        aiOn = deps.aiEnabled();
      } catch {
        aiOn = false;
      }
      // SF_IDENTITY_DERIVE: one read as the invoking user establishes the caller.
      // Only a 200 with an `atlassian` account is accepted. The answer is the
      // platform's own, so VERIFY below does not read it a second time. Runs
      // before the governor, the cache, history and any issue read.
      if (deriveOn) {
        let derived: DerivedIdentity;
        try {
          derived = (await deps.deriveAccount?.()) ?? derivedFailure('threw');
        } catch {
          derived = derivedFailure('threw');
        }
        const derivedId =
          derived && derived.outcome === 'ok' && typeof derived.accountId === 'string'
            ? derived.accountId
            : undefined;
        if (diag) noteIdentityDerive(derived?.outcome ?? 'threw', derived?.status ?? 0);
        if (derivedId === undefined || !ACCOUNT_ID.test(derivedId)) {
          return {
            ok: false,
            code: 'IDENTITY_UNAVAILABLE',
            message: MESSAGES.noIdentity,
            usageNote: USAGE_NOTE,
          } satisfies ActionFailure;
        }
        ctx = { ...ctx, accountId: derivedId };
        source = 'derived';
      }
      const request = { ...inputs, context: ctx };
      // Legacy cross-check (SF_IDENTITY_VERIFY). Since the fail-closed fix a
      // payload.context accountId is never used, so with source 'context' the id
      // always came from the second argument and this block is unreachable. Kept
      // as defence in depth: it can only ever add a refusal.
      // The flag is tested first so that, off, the second argument is not read again.
      if (
        source === 'context' &&
        identityVerifyRequired(deps) &&
        !accountIdFromSecondArgument(context)
      ) {
        let confirmed: boolean;
        try {
          confirmed = (await deps.confirmAccount?.(ctx.accountId as string)) === true;
        } catch {
          confirmed = false;
        }
        if (!confirmed) {
          return {
            ok: false,
            code: 'IDENTITY_UNAVAILABLE',
            message: MESSAGES.noIdentity,
            usageNote: USAGE_NOTE,
          } satisfies ActionFailure;
        }
      }
      let governor: ActionGovernor | null;
      let cache: ActionCache | null;
      try {
        governor = aiOn ? deps.governor() : DETERMINISTIC_GOVERNOR;
        cache = withPersonalDataNote(
          deps.cache(),
          canonicalInstallation(ctx.installContext, trustedInstallationOf(payload, ctx)),
          deps.notePersonalData,
        );
      } catch {
        return governanceUnavailable();
      }
      if (!governor || !cache) return governanceUnavailable();
      let store: Pick<HistoryStore, 'getRun'> | null;
      try {
        store = deps.historyStore();
      } catch {
        store = null;
      }
      // SF_IDENTITY_DIAG (read once above, unreadable = off) also gates the first-read line.
      const actions: AgentActions = createAgentActions(
        {
          userGateways: deps.userGateways,
          engine: deps.engine,
          governor,
          cache,
          history: historyReaderFor(
            store,
            ctx.installContext,
            diag ? { enabled: true, context: ctx } : undefined,
            trustedInstallationOf(payload, ctx),
          ),
          now: deps.now,
        },
        { enabled: () => diag },
      );
      const result = await (actions[key] as (p: unknown) => Promise<unknown>)(request);
      return boundOutput(await withAppUrl(result, deps.linkBase));
    };
  return {
    'find-recovery-risks': make('find-recovery-risks'),
    'get-service-readiness': make('get-service-readiness'),
    'prepare-rehearsal': make('prepare-rehearsal'),
    'explain-outcome': make('explain-outcome'),
  };
}

const handlers = createForgeActionHandlers();

export const findRecoveryRisks = handlers['find-recovery-risks'];
export const getServiceReadiness = handlers['get-service-readiness'];
export const prepareRehearsal = handlers['prepare-rehearsal'];
export const explainOutcome = handlers['explain-outcome'];

/*
 * v4 read-only actions (src/agents/v4Actions.ts). Readers call the existing
 * deterministic resolvers as the invoking user (`api.asUser()` gateways, the
 * rule engine, the caller's own History and passports). The handler builds the
 * reader context from the trusted second argument only. Nothing is written.
 */
const v4UserDeps = () => {
  // asUser() acts as the invoking user; the identity argument is not consulted.
  const gateways = forgeUserGateways({ accountId: '' });
  if (!gateways) throw new Error('user client unavailable'); // reported as reader-failed
  return { jira: gateways.jira, confluence: gateways.confluence, engine: ruleEngine };
};
const v4History = () =>
  createHistoryResolvers({
    historyStorage: () => platformHistoryStorage(),
    ...v4UserDeps(),
  });
/** Same composition as src/index.ts: analyzeChange + the caller's History, as the user. */
const v4ReadinessGate = () =>
  createReadinessGate({
    analyze: (r, onRunbooks) => {
      const deps = v4UserDeps();
      return analyzeChange({ ...deps, engine: observeRunbooks(deps.engine, onRunbooks) }, r);
    },
    listHistory: (r) => v4History().listRehearsalHistory(r),
  });
/**
 * The agents only read passports (get/list/verify); a stored passport shows the
 * verdict recorded when it was created. The readiness gate is still wired so
 * that any agent-path build records the same deterministic verdict as the UI.
 */
const v4Passports = () => {
  const { jira } = v4UserDeps();
  return createPassportResolvers({
    historyStorage: () => platformHistoryStorage(),
    analyze: (issueKey) => analyzeChange(v4UserDeps(), { issueKey }),
    issueStatus: async (issueKey) =>
      (await jira.getIssue(issueKey, new URLSearchParams({ fields: 'summary' }))).status,
    readiness: readinessFromGate((request) => v4ReadinessGate().getReadinessGate(request)),
  });
};
export const v4Readers = createV4Readers({
  readinessGate: (request) => v4ReadinessGate().getReadinessGate(request),
  runbookDrift: (issueKey) => getRunbookDrift(v4UserDeps(), { issueKey }),
  analyze: (issueKey) => analyzeChange(v4UserDeps(), { issueKey }),
  getRehearsalRun: (request) => v4History().getRehearsalRun(request),
  getPassport: (request) => v4Passports().getPassport(request),
  verifyPassport: (request) => v4Passports().verifyPassport(request),
  listPassports: (request) => v4Passports().listPassports(request),
});
const v4Handlers = createV4Actions({
  readers: v4Readers,
  // No AI opt-in: these four make no model call (see src/agents/v4Actions.ts).
  storageEnabled: () => platformHistoryStorage() !== null,
  now: () => new Date(),
});
const boundV4 =
  (h: V4Handler): ForgeActionHandler =>
  async (payload, context) =>
    boundOutput(await h(payload, context));

export const explainReadiness = boundV4(v4Handlers['explain-readiness']);
export const investigateGaps = boundV4(v4Handlers['investigate-gaps']);
export const compareRehearsals = boundV4(v4Handlers['compare-rehearsals']);
export const getEvidencePassport = boundV4(v4Handlers['get-evidence-passport']);
