import type { ChangeAnalysis } from '../../shared/analysis/types';
import { FINDING_ID, MAX_FINDING_ID_LENGTH } from '../../shared/links/deepLink';
import type { CallOutcome, ReserveResult, UsageGovernor } from '../../shared/agents/budget';
import type { CacheInputValue, ResponseCache } from '../../shared/agents/cache';
import { evidenceFingerprint } from '../../shared/agents/cache';
import type {
  ActionFailure,
  ActionInvocationContext,
  ChangeRecoveryRisksOutput,
  ImpactPathOutput,
  M6ActionHandler,
  M6ActionKey,
  RehearsalOutcomeOutput,
  RehearsalPreviewOutput,
} from '../../shared/agents/contracts';
import type { ScannedSource } from '../../shared/agents/grounding';
import { detectSourceInstructions } from '../../shared/agents/grounding';
import type { EvidenceReference } from '../../shared/domain/types';
import type { ReadinessGraph } from '../../shared/graph/types';
import { generateRehearsal } from '../../shared/rehearsal/generate';
import { scenarioFingerprint } from '../../shared/simulation/replay';
import type { AnalysisEngine } from '../analysis/analyzeChange';
import { analyzeChange } from '../analysis/analyzeChange';
import type { ConfluenceGateway } from '../confluence/client';
import { getReadinessGraph } from '../graph/getReadinessGraph';
import type { JiraFieldGateway } from '../jira/affectedServices';
import type { JiraIssueGateway } from '../jira/client';
import { isIssueKey } from '../validation';
import type { HistoryReader, StoredRunOutcome } from './history';
import {
  PAYLOAD_LIMITS,
  USAGE_NOTE,
  analysisUnknowns,
  analysisVerdict,
  copyCoverage,
  detectSourceWarnings,
  graphUnknowns,
  graphVerdict,
  orderFindings,
  orderUnassessed,
  originOf,
  readinessAppPath,
  rehearsalAppPath,
  toImpactEdges,
  toQuote,
  toRiskItem,
} from './output';

/**
 * M6 Rovo action handlers (docs/M6_PLAN.md §3). Read-only, deterministic and
 * not registered in the manifest yet. Every dependency is injected so the
 * handlers run against test doubles.
 *
 * Pipeline for every action (§3.1):
 *   1. validate inputs                          → INVALID_INPUT, no spend
 *   2. identity: user accountId from context and a user-scoped (asUser)
 *      client; there is no app-level fallback  → IDENTITY_UNAVAILABLE, no spend
 *   3. permission: a single-issue read as the user (or the stored run's
 *      owner for explain-outcome)               → NOT_FOUND, no spend
 *   4. governor.checkAndReserve                  → USAGE_LIMITED (denied) or
 *                                                  GOVERNANCE_UNAVAILABLE (ledger
 *                                                  unreachable; fail closed)
 *   5. cache lookup; a hit releases the reservation
 *   6. run the engine (user-scoped reads only)
 *   7. settle: succeeded / not-called / failed-unknown; cache only fully
 *      assessed results
 *
 * A budget denial is never NOT_ASSESSED: that would read like an analysis
 * result. Source text is returned verbatim as data, with `sourceWarnings` for
 * text addressed to an AI; it is never followed.
 */

/** Jira and Confluence clients that act as one user (Forge `asUser()`). */
export interface UserScopedGateways {
  jira: JiraIssueGateway & JiraFieldGateway;
  confluence: ConfluenceGateway;
}

export interface UserIdentity {
  /** From the invocation context, never from action inputs. */
  accountId: string;
}

/**
 * Builds user-scoped gateways for `identity`. Returns null (or throws) when no
 * user-scoped client can be made. There is deliberately no app-scoped
 * (`asApp`) variant anywhere in these dependencies.
 */
export type UserGatewayFactory = (identity: UserIdentity) => UserScopedGateways | null;

export type ActionGovernor = Pick<UsageGovernor, 'checkAndReserve' | 'release' | 'settle'>;

export type ActionSuccess =
  | ({ ok: true } & ChangeRecoveryRisksOutput)
  | ({ ok: true } & ImpactPathOutput)
  | ({ ok: true } & RehearsalPreviewOutput)
  | ({ ok: true } & RehearsalOutcomeOutput);

export type ActionCache = Pick<ResponseCache<ActionSuccess>, 'get' | 'put'>;

export interface AgentActionDeps {
  /** The only route to Jira and Confluence: user-scoped, keyed by accountId. */
  userGateways: UserGatewayFactory;
  engine: AnalysisEngine;
  governor: ActionGovernor;
  cache: ActionCache;
  history: HistoryReader;
  now: () => Date;
}

/**
 * Optional, separate from `AgentActionDeps` (whose key set is pinned by a test):
 * the SF_IDENTITY_DIAG first-read line. Absent, false or unreadable: off.
 */
export interface IssueReadDiag {
  /** Write one status-only `issue-read` line per first-read check (see `noteIssueRead`). */
  enabled?: () => boolean;
  /** Milliseconds clock for that line only (default `Date.now`); injected so tests are deterministic. */
  clock?: () => number;
}

export type AgentActions = { [K in M6ActionKey]: M6ActionHandler<K> };

// Messages ---------------------------------------------------------------------

const USAGE_STILL_WORKS =
  'Readiness checks, evidence, rehearsals, History and the other parts of ScenarioForge that do not use AI still work.';
const USAGE_UNITS_SEPARATE =
  "ScenarioForge's usage units are counted separately from Atlassian Rovo credits.";

export const MESSAGES = {
  changeKey: 'changeKey must be a Jira issue key such as MC-62.',
  changeKeyIsSessionId:
    'changeKey must be a Jira issue key such as MC-62, but this looks like a rehearsal Session ID. This action cannot explain a saved rehearsal. Use the explain-outcome action with that Session ID instead.',
  findingId:
    'findingId must be a finding id returned by find-recovery-risks for the same change, such as MC-62:98305:3:legacyauth.',
  restoreTarget:
    'restoreTargetMinutes is required: a whole number of minutes from 5 to 1440. It is never assumed.',
  notifyTarget: 'notifyTargetMinutes must be a whole number of minutes from 1 to 240.',
  twinPresetId:
    'twinPresetId must be a twin preset id: letters, digits and hyphens, at most 64 characters.',
  sessionId:
    'sessionId is required: the Session ID shown in ScenarioForge History for a saved rehearsal (a UUID such as 1459b9cf-a8b0-464a-88c1-c2737e36098e). Ask the user for it; do not guess one.',
  sessionIdIsIssueKey:
    'sessionId must be the Session ID shown in ScenarioForge History for a saved rehearsal (a UUID such as 1459b9cf-a8b0-464a-88c1-c2737e36098e), but this looks like a Jira issue key. Ask the user for the Session ID; do not guess one and do not answer with Jira readiness findings instead.',
  noIdentity:
    'ScenarioForge could not identify the signed-in user, so it read nothing. It never falls back to app-level access.',
  noUserClient:
    'ScenarioForge could not act as the signed-in user, so it read nothing. It never falls back to app-level access.',
  notFound: (key: string) =>
    `Issue ${key} was not found, or you do not have permission to view it.`,
  sessionNotFound: 'That rehearsal was not found, or you do not have access to it.',
  jiraUnreachable: 'ScenarioForge could not reach Jira. Try again shortly.',
  historyUnreachable:
    'Rehearsal history is unavailable, so ScenarioForge could not read that rehearsal. Nothing was assessed. Try again shortly.',
  historyUnscoped:
    'Not assessed: ScenarioForge could not confirm which site this request belongs to, so it did not read rehearsal history. Trying again will not change this; open the rehearsal from History in ScenarioForge instead.',
  auditFailed:
    'Not assessed: the stored rehearsal did not pass its audit check, so its outcome is not reported.',
  trailUngrounded:
    'Not assessed: the stored rehearsal cites evidence that was not stored with it, so its outcome is not reported.',
  dailyLimit: (reset: string) =>
    `You have reached your daily ScenarioForge AI allowance, so nothing was assessed. ${reset} ${USAGE_STILL_WORKS} ${USAGE_UNITS_SEPARATE}`,
  monthlyLimit: (reset: string) =>
    `This site has reached its monthly ScenarioForge AI allowance, so nothing was assessed. ${reset} ${USAGE_STILL_WORKS} ${USAGE_UNITS_SEPARATE}`,
  unknownAllowance: (reset: string) =>
    `ScenarioForge's AI usage allowance was reached, so nothing was assessed. The report did not say whether it is the daily or the monthly allowance. ${reset} ${USAGE_STILL_WORKS} ${USAGE_UNITS_SEPARATE}`,
  rateLimited: (wait: string) =>
    `Too many ScenarioForge AI requests in a short time, so nothing was assessed. ${wait} This is a short pause, not your daily or monthly allowance. ${USAGE_STILL_WORKS}`,
  aiOff: (detail: string) =>
    `${detail} Nothing was assessed, and no usage allowance was used up. ${USAGE_STILL_WORKS}`,
  governanceUnavailable:
    'ScenarioForge could not check its usage limits, so it did not run this action and nothing was assessed. This is not a usage limit; try again later.',
  failedUnknown:
    'Not assessed: ScenarioForge could not complete the check, so no result is reported.',
  unexpected: 'ScenarioForge could not complete this action. Try again shortly.',
} as const;

function fail(
  code: ActionFailure['code'],
  message: string,
  retryAfterSeconds?: number,
): ActionFailure {
  return {
    ok: false,
    code,
    message,
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
    usageNote: USAGE_NOTE,
  };
}

// Input validation --------------------------------------------------------------

type Parsed<T> = { ok: true; value: T } | { ok: false; failure: ActionFailure };

/** Fixed unknown for a twin preset that this build does not apply. */
export const MESSAGES_TWIN_NOT_APPLIED = (id: string): string =>
  `Twin preset ${id} was not applied: twin presets are not available in this build, so the rehearsal uses the finding only.`;

export const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
/** `{changeKey}:{pageId}:{stepOrder}:{term}` as built by shared/analysis/engine.ts. */
/** Opaque run id: a UUID or `session-…`; never interpreted. */
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
/** A whole value that is a Jira key (upper-case project, digits): never a session id. */
const ISSUE_KEY_ONLY = /^[A-Z][A-Z0-9]*-\d+$/;

function asRecord(payload: unknown): Record<string, unknown> {
  return typeof payload === 'object' && payload !== null && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : {};
}

function contextOf(record: Record<string, unknown>): ActionInvocationContext {
  return asRecord(record.context) as ActionInvocationContext;
}

function invalid<T>(message: string): Parsed<T> {
  return { ok: false, failure: fail('INVALID_INPUT', message) };
}

/** Characters that render as nothing (zero-width, soft hyphen, BOM) and no-break spaces. */
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF\u180E\u00AD\u00A0]/g;
/** A canonical UUID standing alone, not inside a longer id such as `session-<uuid>`. */
const UUID_STANDALONE =
  /(?<![0-9A-Za-z_-])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9A-Za-z_-])/gi;
/** A Jira issue key standing alone in text (upper case, as Jira keys are). */
const ISSUE_KEY_IN_TEXT = /(?<![0-9A-Za-z_-])[A-Z][A-Z0-9]*-\d+(?![0-9A-Za-z_-])/;
const WRAP_LEADING = /^[\s"'`\u2018\u2019\u201C\u201D<>(){}[\]]+/;
const WRAP_TRAILING = /[\s"'`\u2018\u2019\u201C\u201D<>(){}[\]]+[.,;:!?]*$|[.,;:!?]+$/;

/**
 * What a model may hand over for an id it copied from chat: quotes, braces,
 * backticks, a trailing full stop, upper case, a "Session ID:" label or a whole
 * sentence. Returns the one canonical (lower-case) UUID when the text holds exactly
 * one distinct UUID; otherwise the trimmed text. The lookup stays scoped to the
 * caller, so a lenient parse cannot reach anyone else's run.
 */
export function normaliseIdInput(raw: string): string {
  const text = raw.replace(INVISIBLE, ' ').trim();
  const found = [...new Set((text.match(UUID_STANDALONE) ?? []).map((u) => u.toLowerCase()))];
  if (found.length === 1) return found[0]!;
  return text.replace(WRAP_LEADING, '').replace(WRAP_TRAILING, '');
}

const UUID_FULL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** True when the text carries a rehearsal Session ID (one UUID): not a Jira key. */
const looksLikeSessionUuid = (value: unknown): boolean =>
  typeof value === 'string' && value.length <= 1000 && UUID_FULL.test(normaliseIdInput(value));

/** `changeKey` from inputs, else (when allowed) the issue in context. */
function parseChangeKey(record: Record<string, unknown>, useContext: boolean): Parsed<string> {
  const given = record.changeKey;
  const value =
    (given === undefined || given === null || given === '') && useContext
      ? contextOf(record).jira?.issueKey
      : given;
  if (isIssueKey(value)) return { ok: true, value };
  return invalid(looksLikeSessionUuid(value) ? MESSAGES.changeKeyIsSessionId : MESSAGES.changeKey);
}

function parseInteger(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
    ? value
    : null;
}

interface RehearsalInputs {
  changeKey: string;
  findingId: string;
  restoreTargetMinutes: number;
  notifyTargetMinutes?: number;
  twinPresetId?: string;
}

/** Twin preset ids are opaque slugs; never interpreted beyond this shape. */
const TWIN_PRESET_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

function parseRehearsalInputs(record: Record<string, unknown>): Parsed<RehearsalInputs> {
  const changeKey = parseChangeKey(record, false);
  if (!changeKey.ok) return changeKey;
  const findingId = record.findingId;
  const match =
    typeof findingId === 'string' && findingId.length <= MAX_FINDING_ID_LENGTH
      ? FINDING_ID.exec(findingId)
      : null;
  if (!match || match[1] !== changeKey.value) return invalid(MESSAGES.findingId);
  const restore = parseInteger(record.restoreTargetMinutes, 5, 1440);
  if (restore === null) return invalid(MESSAGES.restoreTarget);
  let notify: number | undefined;
  if (record.notifyTargetMinutes !== undefined && record.notifyTargetMinutes !== null) {
    const parsed = parseInteger(record.notifyTargetMinutes, 1, 240);
    if (parsed === null) return invalid(MESSAGES.notifyTarget);
    notify = parsed;
  }
  let twin: string | undefined;
  if (
    record.twinPresetId !== undefined &&
    record.twinPresetId !== null &&
    record.twinPresetId !== ''
  ) {
    const raw = record.twinPresetId;
    if (typeof raw !== 'string' || !TWIN_PRESET_ID.test(raw.trim())) {
      return invalid(MESSAGES.twinPresetId);
    }
    twin = raw.trim();
  }
  return {
    ok: true,
    value: {
      changeKey: changeKey.value,
      findingId: match[0],
      restoreTargetMinutes: restore,
      ...(notify !== undefined ? { notifyTargetMinutes: notify } : {}),
      ...(twin !== undefined ? { twinPresetId: twin } : {}),
    },
  };
}

function parseSessionId(record: Record<string, unknown>): Parsed<string> {
  const raw = record.sessionId;
  if (typeof raw !== 'string' || raw.length > 1000) return invalid(MESSAGES.sessionId);
  const value = normaliseIdInput(raw);
  if (SESSION_ID.test(value) && !ISSUE_KEY_ONLY.test(value)) return { ok: true, value };
  // A Jira key is the wrong kind of id: say so, so the agent does not fall back to Jira findings.
  return invalid(ISSUE_KEY_IN_TEXT.test(value) ? MESSAGES.sessionIdIsIssueKey : MESSAGES.sessionId);
}

// Identity and permission -------------------------------------------------------

/** accountId comes only from the invocation context, never from inputs. */
function identityOf(record: Record<string, unknown>): Parsed<UserIdentity> {
  const accountId = contextOf(record).accountId;
  return typeof accountId === 'string' && ACCOUNT_ID.test(accountId)
    ? { ok: true, value: { accountId } }
    : { ok: false, failure: fail('IDENTITY_UNAVAILABLE', MESSAGES.noIdentity) };
}

function userGatewaysFor(
  deps: AgentActionDeps,
  identity: UserIdentity,
): Parsed<UserScopedGateways> {
  let gateways: UserScopedGateways | null;
  try {
    gateways = deps.userGateways({ accountId: identity.accountId });
  } catch {
    gateways = null;
  }
  return gateways
    ? { ok: true, value: gateways }
    : { ok: false, failure: fail('IDENTITY_UNAVAILABLE', MESSAGES.noUserClient) };
}

/**
 * What the diagnostic needs to know about one first read, recorded by
 * `checkIssueAccess` only when a trace is passed. Nothing here is ever logged
 * as is: `noteIssueReadFrom` turns it into fixed words and two numbers.
 */
interface IssueReadTrace {
  response?: unknown;
  bodyFailed: boolean;
  threw: boolean;
  error?: unknown;
}

/**
 * One free single-issue read as the user (`read:jira-work`), before any spend.
 * Also returns `updated` for the cache fingerprint.
 */
async function checkIssueAccess(
  gateways: UserScopedGateways,
  changeKey: string,
  trace?: IssueReadTrace,
): Promise<Parsed<{ updated: string }>> {
  try {
    const response = await gateways.jira.getIssue(
      changeKey,
      new URLSearchParams({ fields: 'summary,updated' }),
    );
    if (trace) trace.response = response;
    if (response.status === 401) {
      return { ok: false, failure: fail('IDENTITY_UNAVAILABLE', MESSAGES.noUserClient) };
    }
    if (response.status === 403 || response.status === 404) {
      return { ok: false, failure: fail('NOT_FOUND', MESSAGES.notFound(changeKey)) };
    }
    if (!response.ok) {
      return { ok: false, failure: fail('UPSTREAM_ERROR', MESSAGES.jiraUnreachable) };
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      if (trace) trace.bodyFailed = true;
      body = undefined;
    }
    const updated = asRecord(asRecord(body).fields).updated;
    return { ok: true, value: { updated: typeof updated === 'string' ? updated : '' } };
  } catch (error) {
    if (trace) {
      trace.threw = true;
      trace.error = error;
    }
    return { ok: false, failure: fail('UPSTREAM_ERROR', MESSAGES.jiraUnreachable) };
  }
}

// First-read diagnostic (SF_IDENTITY_DIAG) ----------------------------------------------

export type IssueReadOutcome = 'ok' | 'http' | 'threw' | 'body';

const MAX_READ_MS = 120_000;

/** A flag that cannot be read is off: a diagnostic only ever adds a line. */
function issueReadDiagOn(diag: IssueReadDiag): boolean {
  try {
    return diag.enabled?.() === true;
  } catch {
    return false;
  }
}

function issueReadClock(diag: IssueReadDiag): number {
  try {
    const value = (diag.clock ?? Date.now)();
    return typeof value === 'number' ? value : 0;
  } catch {
    return 0;
  }
}

/** A whole HTTP status from 100 to 599, else 0. */
function wholeHttpStatus(value: unknown): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599
    ? value
    : 0;
}

/** A whole number of milliseconds from 0 to 120000; anything else is 0 (NaN) or the nearest end. */
function clampedMs(value: unknown): number {
  if (typeof value !== 'number' || Number.isNaN(value)) return 0;
  return Math.min(MAX_READ_MS, Math.max(0, Math.trunc(value)));
}

function responseStatus(response: unknown): number {
  try {
    return wholeHttpStatus((response as { status?: unknown } | null | undefined)?.status);
  } catch {
    return 0;
  }
}

function constructorNameOf(error: unknown): string {
  try {
    const name = (error as { constructor?: { name?: unknown } } | null | undefined)?.constructor
      ?.name;
    return typeof name === 'string' ? name : '';
  } catch {
    return '';
  }
}

/**
 * ONE status-only line per first read (SF_IDENTITY_DIAG, default off). Fixed
 * words and two whole numbers: the outcome class, the HTTP status (0 if none),
 * an error class from a short allow-list (anything else is `other`), and the
 * elapsed milliseconds. Never an id, URL, header, token, body, message or stack.
 * The arguments below are only compared and counted, never copied into the line:
 * every logged value is a literal or `Number(...)`, which is what the log
 * checker (test/helpers/logCheck.ts) accepts. Never throws.
 */
export function noteIssueRead(
  outcome: IssueReadOutcome,
  httpStatus: number,
  errorName: string,
  durationMs: number,
): void {
  try {
    console.info(
      JSON.stringify({
        event: 'issue-read',
        stage: 'issue-access',
        outcome:
          outcome === 'ok'
            ? 'ok'
            : outcome === 'http'
              ? 'http'
              : outcome === 'body'
                ? 'body'
                : 'threw',
        httpStatus: Number(wholeHttpStatus(httpStatus)),
        errorName:
          outcome !== 'threw'
            ? 'none'
            : errorName === 'Error'
              ? 'Error'
              : errorName === 'TypeError'
                ? 'TypeError'
                : errorName === 'RangeError'
                  ? 'RangeError'
                  : errorName === 'SyntaxError'
                    ? 'SyntaxError'
                    : errorName === 'ReferenceError'
                      ? 'ReferenceError'
                      : errorName === 'AggregateError'
                        ? 'AggregateError'
                        : errorName === 'AbortError'
                          ? 'AbortError'
                          : errorName === 'TimeoutError'
                            ? 'TimeoutError'
                            : errorName === 'FetchError'
                              ? 'FetchError'
                              : errorName === 'DOMException'
                                ? 'DOMException'
                                : 'other',
        durationMs: Number(clampedMs(durationMs)),
      }),
    );
  } catch {
    // A diagnostic must never affect the invocation.
  }
}

/** Classifies one finished first read from its trace and writes its line. Never throws. */
function noteIssueReadFrom(trace: IssueReadTrace, succeeded: boolean, elapsedMs: number): void {
  try {
    if (trace.threw) {
      noteIssueRead('threw', 0, constructorNameOf(trace.error), elapsedMs);
      return;
    }
    const status = responseStatus(trace.response);
    noteIssueRead(succeeded ? (trace.bodyFailed ? 'body' : 'ok') : 'http', status, '', elapsedMs);
  } catch {
    // A diagnostic must never affect the invocation.
  }
}

/**
 * `checkIssueAccess`, plus (only when SF_IDENTITY_DIAG is on) the measurement
 * around it. Off, it is exactly one call to `checkIssueAccess`.
 */
async function measuredIssueAccess(
  diag: IssueReadDiag,
  gateways: UserScopedGateways,
  changeKey: string,
): Promise<Parsed<{ updated: string }>> {
  if (!issueReadDiagOn(diag)) return checkIssueAccess(gateways, changeKey);
  const trace: IssueReadTrace = { bodyFailed: false, threw: false };
  const started = issueReadClock(diag);
  const result = await checkIssueAccess(gateways, changeKey, trace);
  noteIssueReadFrom(trace, result.ok, issueReadClock(diag) - started);
  return result;
}

// Governed execution --------------------------------------------------------------

type RunResult<T extends ActionSuccess> =
  | { kind: 'output'; output: T; cacheable: boolean }
  | { kind: 'failure'; failure: ActionFailure; outcome: CallOutcome };

interface GovernedCall<T extends ActionSuccess> {
  operation: M6ActionKey;
  accountId: string;
  cacheInputs: Record<string, CacheInputValue>;
  evidenceVersions: { id: string; version?: string | number }[];
  run: () => Promise<RunResult<T>>;
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

/**
 * Renders a governor reset instant in plain words, in UTC. It uses only the
 * ISO string the governor derived from its injected clock, never the client
 * clock. Anything that is not a valid instant at exactly 00:00:00 UTC (and the
 * 1st of a month when `monthly`) is treated as unknown, not guessed.
 */
export function formatUtcReset(resetsAt: unknown, monthly: boolean): string | null {
  // Only the governor's own shape (`toISOString()` at midnight). Date.parse alone also reads
  // "2026" or "Nov 5" (in the process time zone), which would invent a date.
  if (typeof resetsAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T00:00:00(\.000)?Z$/.test(resetsAt)) {
    return null;
  }
  const ms = Date.parse(resetsAt);
  if (!Number.isFinite(ms) || ms % 86_400_000 !== 0) return null;
  // Rejects impossible dates such as 2026-02-30 that some engines roll forward.
  if (new Date(ms).toISOString().slice(0, 10) !== resetsAt.slice(0, 10)) return null;
  const at = new Date(ms);
  if (monthly && at.getUTCDate() !== 1) return null;
  return `${at.getUTCDate()} ${MONTH_NAMES[at.getUTCMonth()]} ${at.getUTCFullYear()} at 00:00 UTC`;
}

function resetSentence(
  denial: Extract<ReserveResult, { ok: false }>,
  scope: 'user' | 'installation' | undefined,
): string {
  const monthly = scope === 'installation';
  const when = formatUtcReset(denial.resetsAt, monthly);
  if (when) return `It resets on ${when}.`;
  if (scope === undefined) {
    return 'The reset time was not reported. Daily allowances reset at 00:00 UTC and monthly ones on the 1st of the month at 00:00 UTC.';
  }
  return monthly
    ? 'It resets on the 1st of next month at 00:00 UTC; the exact date was not reported.'
    : 'It resets at 00:00 UTC; the exact date was not reported.';
}

function waitSentence(seconds: number | undefined): string {
  return seconds === undefined
    ? 'Try again later; the exact wait time was not reported.'
    : `Try again in ${seconds} second${seconds === 1 ? '' : 's'}.`;
}

/**
 * Maps a governor denial to plain wording that says which limit applied
 * (daily, monthly, short-term rate, or AI off) and when it ends. Only a
 * reliable time from the governor becomes `retryAfterSeconds` (rate-limit
 * window, or the calendar reset of a cap); DISABLED never has one.
 * UNAVAILABLE is a distinct failure (fail closed), not a usage limit.
 */
export function denialToFailure(denial: Extract<ReserveResult, { ok: false }>): ActionFailure {
  switch (denial.reason) {
    case 'UNAVAILABLE':
      return fail('GOVERNANCE_UNAVAILABLE', MESSAGES.governanceUnavailable);
    case 'INVALID':
      return fail('INVALID_INPUT', denial.message);
    case 'DISABLED':
      return fail('USAGE_LIMITED', MESSAGES.aiOff(denial.message));
    case 'BUDGET_EXHAUSTED':
    case 'RATE_LIMITED': {
      const retry = denial.retryAfterSeconds;
      const seconds =
        typeof retry === 'number' && Number.isInteger(retry) && retry > 0 ? retry : undefined;
      let message: string;
      if (denial.reason === 'RATE_LIMITED') {
        message = MESSAGES.rateLimited(waitSentence(seconds));
      } else if (denial.scope === 'user') {
        message = MESSAGES.dailyLimit(resetSentence(denial, 'user'));
      } else if (denial.scope === 'installation') {
        message = MESSAGES.monthlyLimit(resetSentence(denial, 'installation'));
      } else {
        message = MESSAGES.unknownAllowance(resetSentence(denial, undefined));
      }
      return fail('USAGE_LIMITED', message, seconds);
    }
  }
}

// Ids and text stay out of logs; an unsettled reservation is charged at its estimate.

async function governed<T extends ActionSuccess>(
  deps: AgentActionDeps,
  call: GovernedCall<T>,
): Promise<T | ActionFailure> {
  let reservation: ReserveResult;
  try {
    reservation = await deps.governor.checkAndReserve({
      operation: call.operation,
      accountId: call.accountId,
    });
  } catch {
    return fail('GOVERNANCE_UNAVAILABLE', MESSAGES.governanceUnavailable);
  }
  if (!reservation.ok) return denialToFailure(reservation);
  const { reservationId } = reservation;

  const settle = async (outcome: CallOutcome) => {
    try {
      const settled = await deps.governor.settle(reservationId, outcome);
      if (!settled.ok) console.error('Usage governor', 'settle failed');
    } catch {
      console.error('Usage governor', 'settle threw');
    }
  };

  const cacheKey = {
    operation: call.operation,
    scope: call.accountId,
    inputs: call.cacheInputs,
    evidenceFingerprint: evidenceFingerprint(call.evidenceVersions),
  };
  try {
    const cached = await deps.cache.get(cacheKey);
    if (cached.hit) {
      try {
        const released = await deps.governor.release(reservationId);
        if (!released.ok) console.error('Usage governor', 'release failed');
      } catch {
        console.error('Usage governor', 'release threw');
      }
      return cached.value as T;
    }
  } catch {
    // A cache error is a miss; the reservation stands for the real call.
  }

  let result: RunResult<T>;
  try {
    result = await call.run();
  } catch (error) {
    console.error('Action failed', error instanceof Error ? error.name : 'unknown');
    await settle({ kind: 'failed-unknown' });
    return fail('NOT_ASSESSED', MESSAGES.failedUnknown);
  }

  if (result.kind === 'failure') {
    await settle(result.outcome);
    return result.failure;
  }
  await settle({ kind: 'succeeded' });
  if (result.cacheable) {
    try {
      await deps.cache.put(cacheKey, result.output, [...evidenceIdsOf(result.output)]);
    } catch {
      // Not caching only costs a repeat call later.
    }
  }
  return result.output;
}

function evidenceIdsOf(output: ActionSuccess): Set<string> {
  const ids = new Set<string>();
  if ('findings' in output) {
    output.findings.forEach((f) => f.evidence.forEach((e) => ids.add(e.id)));
  }
  if ('edges' in output) output.edges.forEach((e) => e.evidence.forEach((q) => ids.add(q.id)));
  if ('evidence' in output) output.evidence.forEach((e) => ids.add(e.id));
  return ids;
}

/** Source text that is returned: evidence titles and full excerpts (before any cut). */
function evidenceSources(evidence: readonly EvidenceReference[]): ScannedSource[] {
  return evidence.map((e) => ({ evidenceId: e.id, texts: [e.title, e.excerpt] }));
}

/** Not found, not permitted, or not assessable after the call: never a guess. */
function upstreamToFailure(error: { code: string; message: string }): ActionFailure {
  if (error.code === 'NOT_FOUND' || error.code === 'FORBIDDEN') {
    return fail('NOT_FOUND', error.message);
  }
  if (error.code === 'UNAUTHENTICATED') {
    return fail('IDENTITY_UNAVAILABLE', MESSAGES.noUserClient);
  }
  return fail('NOT_ASSESSED', `Not assessed: ${error.message}`);
}

// Output builders ------------------------------------------------------------------

function risksOutput(
  analysis: ChangeAnalysis,
  now: Date,
): { ok: true } & ChangeRecoveryRisksOutput {
  const shown = orderFindings(analysis.findings).slice(0, PAYLOAD_LIMITS.maxFindings);
  const evidence = shown.flatMap((f) => f.evidence);
  const unknowns = analysisUnknowns(analysis);
  return {
    ok: true,
    origin: originOf(evidence),
    generatedAt: now.toISOString(),
    unknowns,
    sourceWarnings: detectSourceWarnings([
      { evidenceId: `jira-issue:${analysis.change.key}`, texts: [analysis.change.summary] },
      ...analysis.coverage.pagesChecked.map((p) => ({
        evidenceId: `confluence-page:${p.pageId}`,
        texts: [p.title],
      })),
      ...evidenceSources(evidence),
    ]),
    usageNote: USAGE_NOTE,
    changeKey: analysis.changeKey,
    change: { ...analysis.change },
    analyzedAt: analysis.analyzedAt,
    status: analysis.status,
    verdict: analysisVerdict(analysis),
    notAssessedReason:
      analysis.status === 'not-assessed' ? (analysis.notAssessedReason ?? null) : null,
    findings: shown.map((f) => toRiskItem(f, analysis.change.browsePath)),
    findingsOmitted: analysis.findings.length - shown.length,
    coverage: copyCoverage(analysis.coverage),
    appPath: readinessAppPath(analysis.changeKey),
    appUrl: null,
  };
}

function impactOutput(graph: ReadinessGraph, now: Date): { ok: true } & ImpactPathOutput {
  const all = toImpactEdges(graph);
  const edges = all.slice(0, PAYLOAD_LIMITS.maxEdges);
  const shownIds = new Set(edges.flatMap((e) => e.evidence.map((q) => q.id)));
  const rawEvidence = graph.edges.flatMap((e) => e.evidence).filter((e) => shownIds.has(e.id));
  const labelled = new Map<string, string>();
  edges.forEach((e) => {
    labelled.set(e.from.id, e.from.label);
    labelled.set(e.to.id, e.to.label);
  });
  return {
    ok: true,
    origin: originOf(rawEvidence),
    generatedAt: now.toISOString(),
    unknowns: graphUnknowns(graph),
    sourceWarnings: detectSourceWarnings([
      ...[...labelled].map(([id, label]) => ({ evidenceId: id, texts: [label] })),
      ...evidenceSources(rawEvidence),
    ]),
    usageNote: USAGE_NOTE,
    changeKey: graph.changeKey,
    builtAt: graph.builtAt,
    analysisStatus: graph.analysis.status,
    verdict: graphVerdict(graph),
    edges,
    edgesOmitted: all.length - edges.length,
    unassessed: orderUnassessed(graph.unassessed).map((u) => ({ ...u })),
    sources: graph.sources.map((s) => ({ ...s })),
    appPath: readinessAppPath(graph.changeKey),
    appUrl: null,
  };
}

function outcomeOutput(run: StoredRunOutcome, now: Date): { ok: true } & RehearsalOutcomeOutput {
  const unknowns =
    run.status === 'in-progress'
      ? ['The rehearsal is still in progress; objectives are not assessed.']
      : [];
  return {
    ok: true,
    origin: originOf(run.evidence),
    generatedAt: now.toISOString(),
    unknowns,
    sourceWarnings: detectSourceInstructions([
      ...run.trail.map((t, index) => ({
        evidenceId: t.evidenceIds[0] ?? `trail:${index}`,
        texts: [t.stepTitle, t.decisionLabel, t.narrative],
      })),
      ...evidenceSources(run.evidence),
    ]),
    usageNote: USAGE_NOTE,
    sessionId: run.sessionId,
    scenarioId: run.scenarioId,
    auditVerified: true,
    status: run.status,
    objectives:
      run.status === 'completed' ? (run.objectives?.map((o) => ({ ...o })) ?? null) : null,
    metCount: run.status === 'completed' ? run.metCount : null,
    totalCount: run.status === 'completed' ? run.totalCount : null,
    elapsedMinutes: run.elapsedMinutes,
    trail: run.trail.map((t) => ({ ...t, evidenceIds: [...t.evidenceIds] })),
    retest: run.retest ? { ...run.retest, gaps: run.retest.gaps.map((g) => ({ ...g })) } : null,
    consequencesModelled: true,
    evidence: run.evidence.map(toQuote),
  };
}

// Handlers ---------------------------------------------------------------------------

type Payload<K extends M6ActionKey> = Parameters<M6ActionHandler<K>>[0];
type Result<K extends M6ActionKey> = Awaited<ReturnType<M6ActionHandler<K>>>;

/** Never throws: an unexpected error becomes a failure result. */
function safely<K extends M6ActionKey>(
  work: (record: Record<string, unknown>) => Promise<Result<K>>,
): M6ActionHandler<K> {
  return async (payload: Payload<K>) => {
    try {
      return await work(asRecord(payload));
    } catch (error) {
      console.error('Action handler failed', error instanceof Error ? error.name : 'unknown');
      return fail('UPSTREAM_ERROR', MESSAGES.unexpected);
    }
  };
}

/** Steps 2–3 for actions that read Jira and Confluence. */
async function userAccess(
  deps: AgentActionDeps,
  diag: IssueReadDiag,
  record: Record<string, unknown>,
  changeKey: string,
): Promise<Parsed<{ accountId: string; gateways: UserScopedGateways; updated: string }>> {
  const identity = identityOf(record);
  if (!identity.ok) return identity;
  const gateways = userGatewaysFor(deps, identity.value);
  if (!gateways.ok) return gateways;
  const access = await measuredIssueAccess(diag, gateways.value, changeKey);
  if (!access.ok) return access;
  return {
    ok: true,
    value: {
      accountId: identity.value.accountId,
      gateways: gateways.value,
      updated: access.value.updated,
    },
  };
}

export function createAgentActions(deps: AgentActionDeps, diag: IssueReadDiag = {}): AgentActions {
  const engineDeps = (gateways: UserScopedGateways) => ({
    jira: gateways.jira,
    confluence: gateways.confluence,
    engine: deps.engine,
    now: deps.now,
  });

  const findRecoveryRisks = safely<'find-recovery-risks'>(async (record) => {
    const changeKey = parseChangeKey(record, true);
    if (!changeKey.ok) return changeKey.failure;
    const access = await userAccess(deps, diag, record, changeKey.value);
    if (!access.ok) return access.failure;
    const { accountId, gateways, updated } = access.value;

    return governed(deps, {
      operation: 'find-recovery-risks',
      accountId,
      cacheInputs: { changeKey: changeKey.value },
      evidenceVersions: [{ id: changeKey.value, version: updated }],
      run: async () => {
        const analysis = await analyzeChange(engineDeps(gateways), {
          issueKey: changeKey.value,
        });
        if (!analysis.ok) {
          return {
            kind: 'failure',
            failure: upstreamToFailure(analysis.error),
            outcome: { kind: 'failed-unknown' },
          };
        }
        const output = risksOutput(analysis.data, deps.now());
        return {
          kind: 'output',
          output,
          cacheable: output.status !== 'not-assessed' && output.unknowns.length === 0,
        };
      },
    });
  });

  const getServiceReadiness = safely<'get-service-readiness'>(async (record) => {
    const changeKey = parseChangeKey(record, true);
    if (!changeKey.ok) return changeKey.failure;
    const access = await userAccess(deps, diag, record, changeKey.value);
    if (!access.ok) return access.failure;
    const { accountId, gateways, updated } = access.value;

    return governed(deps, {
      operation: 'get-service-readiness',
      accountId,
      cacheInputs: { changeKey: changeKey.value },
      evidenceVersions: [{ id: changeKey.value, version: updated }],
      run: async () => {
        const graph = await getReadinessGraph(engineDeps(gateways), {
          issueKey: changeKey.value,
        });
        if (!graph.ok) {
          return {
            kind: 'failure',
            failure: upstreamToFailure(graph.error),
            outcome: { kind: 'failed-unknown' },
          };
        }
        const output = impactOutput(graph.data, deps.now());
        return {
          kind: 'output',
          output,
          cacheable: output.analysisStatus !== 'not-assessed' && output.unknowns.length === 0,
        };
      },
    });
  });

  /** Preview only: nothing is stored, and the same inputs give the same scenario. */
  const prepareRehearsal = safely<'prepare-rehearsal'>(async (record) => {
    const inputs = parseRehearsalInputs(record);
    if (!inputs.ok) return inputs.failure;
    const { changeKey, findingId, restoreTargetMinutes, notifyTargetMinutes, twinPresetId } =
      inputs.value;
    const access = await userAccess(deps, diag, record, changeKey);
    if (!access.ok) return access.failure;
    const { accountId, gateways, updated } = access.value;

    return governed(deps, {
      operation: 'prepare-rehearsal',
      accountId,
      cacheInputs: {
        changeKey,
        findingId,
        restoreTargetMinutes,
        notifyTargetMinutes,
        ...(twinPresetId !== undefined ? { twinPresetId } : {}),
      },
      evidenceVersions: [{ id: changeKey, version: updated }],
      run: async () => {
        const analysis = await analyzeChange(engineDeps(gateways), { issueKey: changeKey });
        if (!analysis.ok) {
          return {
            kind: 'failure',
            failure: upstreamToFailure(analysis.error),
            outcome: { kind: 'failed-unknown' },
          };
        }
        // The analysis completed; any outcome from here is definite, so it is charged.
        const done: CallOutcome = { kind: 'succeeded' };
        if (analysis.data.status === 'not-assessed') {
          return {
            kind: 'failure',
            failure: fail(
              'NOT_ASSESSED',
              `Not assessed: ${analysis.data.notAssessedReason ?? 'the change could not be assessed.'}`,
            ),
            outcome: done,
          };
        }
        const generated = generateRehearsal({
          analysis: analysis.data,
          findingId,
          restoreTargetMinutes,
          ...(notifyTargetMinutes !== undefined ? { notifyTargetMinutes } : {}),
        });
        if (!generated.ok) {
          const code =
            generated.error === 'FINDING_NOT_FOUND'
              ? 'NOT_FOUND'
              : generated.error === 'INVALID_TARGET'
                ? 'INVALID_INPUT'
                : 'NOT_ASSESSED';
          const message =
            code === 'NOT_ASSESSED' ? `Not assessed: ${generated.message}` : generated.message;
          return { kind: 'failure', failure: fail(code, message), outcome: done };
        }
        const { scenario, provenance } = generated.rehearsal;
        const unknowns = analysisUnknowns(analysis.data);
        // v4: a twin preset is recorded but not applied until the twin engine is wired.
        // Said as an unknown, never silently dropped and never presented as applied.
        if (twinPresetId !== undefined) unknowns.push(MESSAGES_TWIN_NOT_APPLIED(twinPresetId));
        const output: { ok: true } & RehearsalPreviewOutput = {
          ok: true,
          origin: scenario.origin,
          generatedAt: deps.now().toISOString(),
          unknowns,
          sourceWarnings: detectSourceInstructions([
            { evidenceId: scenario.id, texts: [scenario.title, scenario.summary] },
            ...evidenceSources(scenario.evidence),
          ]),
          usageNote: USAGE_NOTE,
          changeKey: provenance.changeKey,
          findingId: provenance.findingId,
          findingConfidence: provenance.confidence,
          scenarioId: scenario.id,
          scenarioVersion: scenario.version,
          scenarioFingerprint: scenarioFingerprint(scenario),
          title: scenario.title,
          briefing: scenario.summary,
          objectives: scenario.objectives.map((o) => ({ id: o.id, label: o.label })),
          consequencesModelled: true,
          decisionsInAppOnly: true,
          evidence: scenario.evidence.map(toQuote),
          rehearsalPath: rehearsalAppPath(inputs.value),
          appUrl: null,
          ...(twinPresetId !== undefined
            ? { twinPresetId, twinPresetApplied: false as const }
            : {}),
        };
        return { kind: 'output', output, cacheable: unknowns.length === 0 };
      },
    });
  });

  const explainOutcome = safely<'explain-outcome'>(async (record) => {
    const sessionId = parseSessionId(record);
    if (!sessionId.ok) return sessionId.failure;
    const identity = identityOf(record);
    if (!identity.ok) return identity.failure;
    const { accountId } = identity.value;

    let lookup: Awaited<ReturnType<HistoryReader['getRun']>>;
    try {
      lookup = await deps.history.getRun(accountId, sessionId.value);
    } catch {
      lookup = { status: 'unavailable' };
    }
    if (lookup.status === 'unavailable') return fail('UPSTREAM_ERROR', MESSAGES.historyUnreachable);
    if (lookup.status === 'unscoped') return fail('NOT_ASSESSED', MESSAGES.historyUnscoped);
    // Someone else's run looks exactly like a missing one: no existence leak.
    if (
      lookup.status === 'not-found' ||
      lookup.run.ownerAccountId !== accountId ||
      lookup.run.sessionId !== sessionId.value
    ) {
      return fail('NOT_FOUND', MESSAGES.sessionNotFound);
    }
    const run = lookup.run;
    if (run.auditVerified !== true) return fail('NOT_ASSESSED', MESSAGES.auditFailed);
    const stored = new Set(run.evidence.map((e) => e.id));
    if (!run.trail.every((t) => t.evidenceIds.every((id) => stored.has(id)))) {
      return fail('NOT_ASSESSED', MESSAGES.trailUngrounded);
    }

    return governed(deps, {
      operation: 'explain-outcome',
      accountId,
      cacheInputs: { sessionId: sessionId.value },
      evidenceVersions: [{ id: `run:${run.sessionId}`, version: run.version }],
      run: async () => {
        const output = outcomeOutput(run, deps.now());
        return { kind: 'output', output, cacheable: output.unknowns.length === 0 };
      },
    });
  });

  return {
    'find-recovery-risks': findRecoveryRisks,
    'get-service-readiness': getServiceReadiness,
    'prepare-rehearsal': prepareRehearsal,
    'explain-outcome': explainOutcome,
  };
}
