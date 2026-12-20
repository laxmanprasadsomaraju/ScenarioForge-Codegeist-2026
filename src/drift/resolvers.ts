import type { ChangeEvidence, RunbookEvidence } from '../../shared/analysis/types';
import type { ApiResult, HistoryGate } from '../../shared/api';
import { HISTORY_NOT_ENABLED } from '../../shared/api';
import type { StorageAdapter } from '../../shared/agents/storage';
import { baselineFromRun, evaluateDrift } from '../../shared/drift';
import type { CheckRehearsalDriftResponse, SourceFailure, SourceRead } from '../../shared/drift';
import { HistoryStore } from '../../shared/history';
import type { ConfluenceGateway } from '../confluence/client';
import { extractOrderedSteps, htmlToText, mapPage, MAX_BODY_CHARS } from '../confluence/mapping';
import { MAX_DEPTH, MAX_NODES, MAX_TEXT_CHARS } from '../jira/adf';
import type { JiraIssueGateway } from '../jira/client';
import { ISSUE_DETAIL_FIELDS } from '../jira/client';
import { mapIssueDetail, mapRemoteLinks } from '../jira/mapping';
import { HISTORY_MESSAGES, historyUserOf } from '../history/resolvers';
import type { ResolverRequest } from '../history/resolvers';

/**
 * Recovery Drift Watch resolver (on demand; there is no scheduled trigger).
 *
 * Trust model, same as the History resolvers:
 * - The user comes from the Forge context only (historyUserOf); the run is read
 *   through HistoryStore under that user, so only the caller's own runs are
 *   reachable, and every read re-verifies the stored record.
 * - Jira and Confluence are read as the caller (the gateways passed in are the
 *   asUser ones). If the caller can no longer view the change (403/404) the
 *   answer is NOT_FOUND, as for History reads, and nothing quoted is returned.
 * - Read-only: nothing is written to Jira, Confluence or storage.
 * - Logging: none. Identifiers and content are never logged.
 */

export interface DriftResolverDeps {
  historyStorage: () => StorageAdapter | null;
  /** Jira and Confluence as the calling user (Forge `asUser()`). */
  jira: JiraIssueGateway;
  confluence: ConfluenceGateway;
  now?: () => Date;
}

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;
const NUMERIC_ID = /^\d{1,19}$/;

const data = <T>(value: T): ApiResult<T> => ({ ok: true, data: value });

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function failureOf(status: number): SourceFailure {
  if (status === 403 || status === 401) return 'forbidden';
  if (status === 404) return 'not-found';
  return 'error';
}

async function readJson(response: { json(): Promise<unknown> }): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** One runbook page as the caller, with a truncation flag the shared reader does not expose. */
export async function readRunbookForDrift(
  gateway: ConfluenceGateway,
  pageId: string,
  now: () => Date,
): Promise<SourceRead<RunbookEvidence>> {
  if (!NUMERIC_ID.test(pageId)) return { status: 'failed', reason: 'not-found' };
  let response;
  try {
    response = await gateway.getPage(pageId, new URLSearchParams({ 'body-format': 'storage' }));
  } catch {
    return { status: 'failed', reason: 'error' };
  }
  if (!response.ok) return { status: 'failed', reason: failureOf(response.status) };
  const page = mapPage(await readJson(response));
  if (!page || page.id !== pageId) return { status: 'failed', reason: 'unreadable' };
  const steps = extractOrderedSteps(page.storage);
  return {
    status: 'ok',
    truncated: page.storage.length > MAX_BODY_CHARS,
    value: {
      origin: 'live',
      pageId: page.id,
      title: page.title,
      webuiPath: page.webuiPath,
      lastUpdated: page.lastUpdated,
      steps,
      stepSource: steps.length > 0 ? 'ordered-list' : 'none',
      text: htmlToText(page.storage),
      retrievedAt: now().toISOString(),
    },
  };
}

/**
 * True when the ADF walk in src/jira/adf.ts would stop early (node count,
 * depth or text length). Errs on the side of "cut short": a margin below each
 * limit counts, because whitespace collapsing can hide how much was read.
 */
export function adfMayBeTruncated(value: unknown): boolean {
  let nodes = 0;
  let chars = 0;
  let tooDeep = false;
  const walk = (node: unknown, depth: number): void => {
    if (tooDeep || nodes >= MAX_NODES) return;
    if (depth >= MAX_DEPTH) {
      tooDeep = true;
      return;
    }
    if (Array.isArray(node)) {
      for (const child of node) walk(child, depth + 1);
      return;
    }
    if (typeof node === 'string') {
      chars += node.length;
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    nodes += 1;
    const record = node as Record<string, unknown>;
    if (typeof record.text === 'string') chars += record.text.length;
    if (Array.isArray(record.content)) walk(record.content, depth);
  };
  walk(value, 0);
  return tooDeep || nodes >= MAX_NODES || chars >= MAX_TEXT_CHARS;
}

type ChangeForDrift =
  | { kind: 'hidden' }
  | { kind: 'error'; status: number | null }
  | { kind: 'visible'; change: SourceRead<ChangeEvidence> };

/**
 * The change as the caller, like getChangeEvidence, but the visibility
 * decision is taken from the issue's own HTTP status and the description is
 * flagged when the ADF limits may have cut it short.
 */
export async function readChangeForDrift(
  jira: JiraIssueGateway,
  changeKey: string,
  now: () => Date,
): Promise<ChangeForDrift> {
  let issue;
  try {
    issue = await jira.getIssue(changeKey, new URLSearchParams({ fields: ISSUE_DETAIL_FIELDS }));
  } catch {
    return { kind: 'error', status: null };
  }
  if (issue.status === 403 || issue.status === 404) return { kind: 'hidden' };
  if (!issue.ok) return { kind: 'error', status: issue.status };
  // From here the caller can view the change.
  const body = await readJson(issue);
  const detail = mapIssueDetail(body);
  if (!detail) return { kind: 'visible', change: { status: 'failed', reason: 'unreadable' } };
  const rawDescription = (body as { fields?: { description?: unknown } }).fields?.description;
  if (
    rawDescription != null &&
    typeof rawDescription !== 'object' &&
    typeof rawDescription !== 'string'
  ) {
    // A description in a shape the flattener cannot read: not usable evidence.
    return { kind: 'visible', change: { status: 'failed', reason: 'unreadable' } };
  }
  let remoteLinks: ChangeEvidence['remoteLinks'] = [];
  try {
    const links = await jira.getRemoteLinks(detail.key);
    if (links.ok) {
      const mapped = mapRemoteLinks(await readJson(links));
      if (!mapped) return { kind: 'visible', change: { status: 'failed', reason: 'unreadable' } };
      remoteLinks = mapped;
    } else if (links.status !== 404) {
      return { kind: 'visible', change: { status: 'failed', reason: failureOf(links.status) } };
    }
  } catch {
    return { kind: 'visible', change: { status: 'failed', reason: 'error' } };
  }
  return {
    kind: 'visible',
    change: {
      status: 'ok',
      truncated: adfMayBeTruncated(rawDescription),
      value: { ...detail, remoteLinks, retrievedAt: now().toISOString() },
    },
  };
}

export function createDriftResolvers(deps: DriftResolverDeps) {
  const now = deps.now ?? (() => new Date());

  async function checkRehearsalDrift(
    request: ResolverRequest,
  ): Promise<ApiResult<CheckRehearsalDriftResponse>> {
    const runId = asRecord(request.payload)?.runId;
    if (typeof runId !== 'string' || !SESSION_ID.test(runId)) {
      return {
        ok: false,
        error: { code: 'INVALID_REQUEST', message: 'runId must be a rehearsal session id.' },
      };
    }
    const user = historyUserOf(request.context);
    if (!user) {
      return data({ status: 'IDENTITY_UNAVAILABLE', detail: HISTORY_MESSAGES.noIdentity });
    }
    let storage: StorageAdapter | null;
    try {
      storage = deps.historyStorage();
    } catch {
      storage = null;
    }
    const notEnabled: HistoryGate = { status: 'UNAVAILABLE', detail: HISTORY_NOT_ENABLED };
    if (!storage) return data(notEnabled);

    const stored = await new HistoryStore({ storage, now }).getRun(user, runId);
    switch (stored.status) {
      case 'OK':
        break;
      case 'NOT_FOUND':
        return data({ status: 'NOT_FOUND' });
      case 'TAMPERED':
        return data({ status: 'TAMPERED' });
      case 'UNVERIFIABLE':
        return data({ status: 'UNVERIFIABLE' });
      default:
        return data({ status: 'UNAVAILABLE', detail: HISTORY_MESSAGES.storageUnreachable });
    }
    const run = stored.run;
    const baseline = baselineFromRun(run);
    if (!baseline.ok) {
      // A demo run quotes no live source; an incomplete record cannot be compared.
      return data(
        baseline.reason === 'demo' ? { status: 'NOT_APPLICABLE' } : { status: 'UNVERIFIABLE' },
      );
    }
    const b = baseline.baseline;

    // Visibility first (History rule §6.3): 403/404 hides the record.
    const read = await readChangeForDrift(deps.jira, b.changeKey, now);
    if (read.kind === 'hidden') return data({ status: 'NOT_FOUND' });
    if (read.kind === 'error') {
      // Visibility could not be confirmed, so nothing quoted is returned.
      return {
        ok: false,
        error: {
          code: read.status === 401 ? 'UNAUTHENTICATED' : 'UPSTREAM_ERROR',
          message: 'ScenarioForge could not re-read the change in Jira. Try again shortly.',
          ...(read.status ? { upstreamStatus: read.status } : {}),
        },
      };
    }
    const change = read.change;

    const runbook = await readRunbookForDrift(deps.confluence, b.pageId, now);
    const report = evaluateDrift(
      { baseline: b, change, runbook, checkedAt: now().toISOString() },
      { canRetest: run.remediation !== null },
    );
    return data({ status: 'OK', report });
  }

  return { checkRehearsalDrift };
}

export type DriftResolvers = ReturnType<typeof createDriftResolvers>;
