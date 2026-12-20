import { createHash } from 'node:crypto';

/**
 * Status-only diagnostic for the saved-rehearsal namespace (SF_IDENTITY_DIAG,
 * default off). History is stored under the pair (installation string,
 * accountId). This file lets the browser History read and the external-MCP
 * `explain-outcome` lookup report, in fixed words and small numbers, what kind
 * of pair each of them built, so the two log lines can be compared without
 * ever writing an identifier.
 *
 * What a line can contain: fixed words, a 0..15 bucket for each of the two
 * values (the first four bits of a SHA-256, so two values that differ collide
 * about one time in sixteen and nothing can be recovered from it), and a count
 * of the caller's own saved runs. Never an id, a Session ID, a URL, a token,
 * a record or any text from the invocation.
 *
 * It never throws, never changes a result, and is a no-op unless the caller
 * passes `enabled === true`. It reads nothing but the caller's own index, and
 * writes nothing.
 */

export type InstallKind =
  | 'jira-site'
  | 'confluence-site'
  | 'ecosystem-installation'
  | 'other-ari'
  | 'not-ari'
  | 'too-long'
  | 'absent';

export type AccountForm = 'colon-id' | 'hex-id' | 'other' | 'absent';
export type Tri = 'yes' | 'no' | 'n/a';
export type FieldKind = InstallKind | 'object';

export interface NamespaceShape {
  installKind: InstallKind;
  /** 0..15, or -1 when there is no usable installation string. */
  installBucket: number;
  accountForm: AccountForm;
  /** 0..15, or -1 when there is no usable account id. */
  accountBucket: number;
  /** Whether the installation string contains the context's own `cloudId`. */
  installHasCloudId: Tri;
  /** Whether a separate `installation` field exists, and what kind it is. */
  installationField: FieldKind;
  /** Whether the separate `installation` field equals `installContext`. */
  installationFieldSame: Tri;
  /**
   * Official contract: `installation` is an object `{ ari, contexts[] }`. Whether
   * `installContext` is one of its contexts (compared here, nothing logged).
   */
  installContextInContexts: Tri;
  /** Whether `installContext` equals the installation ARI inside that object. */
  installContextIsInstallationAri: Tri;
  /** How many contexts the installation lists (0..9), or -1 when it lists none. */
  installationContexts: number;
}

export type Surface = 'browser-list' | 'browser-get' | 'mcp-explain';
export type LookupOutcome = 'found' | 'not-found' | 'unavailable' | 'no-identity' | 'error';

export interface NamespaceCounter {
  /** Read-only: how many of the caller's saved runs are in the index. */
  countRuns(user: { installation: string; accountId: string }): Promise<number | null>;
}

const MAX_INSTALLATION_LENGTH = 128;
const ACCOUNT_ID = /^[A-Za-z0-9:_-]{1,128}$/;
const JIRA_SITE = /^ari:cloud:jira::site\/[^/\s]+$/;
const CONFLUENCE_SITE = /^ari:cloud:confluence::site\/[^/\s]+$/;
const ECOSYSTEM_INSTALLATION = /^ari:cloud:ecosystem::installation\/[0-9a-f-]{36}$/i;
const COLON_ID = /^[0-9]{1,12}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX_ID = /^[0-9a-f]{24}$/i;

type Bag = Record<string, unknown>;
const bag = (value: unknown): Bag | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Bag) : undefined;

/** One own, data property, read once. A throwing getter or trap reads as absent. */
function own(o: Bag | undefined, key: string): unknown {
  try {
    if (!o || !Object.prototype.hasOwnProperty.call(o, key)) return undefined;
    return o[key];
  } catch {
    return undefined;
  }
}

/** First four bits of SHA-256 over a domain-separated string: 0..15. */
export function bucketOf(value: string): number {
  return (createHash('sha256').update(`sfns1:${value}`).digest()[0] ?? 0) >> 4;
}

export function installKindOf(value: unknown): InstallKind {
  if (typeof value !== 'string' || value.trim() === '') return 'absent';
  if (value.length > MAX_INSTALLATION_LENGTH) return 'too-long';
  if (JIRA_SITE.test(value)) return 'jira-site';
  if (CONFLUENCE_SITE.test(value)) return 'confluence-site';
  if (ECOSYSTEM_INSTALLATION.test(value)) return 'ecosystem-installation';
  return value.startsWith('ari:') ? 'other-ari' : 'not-ari';
}

export function accountFormOf(value: unknown): AccountForm {
  if (typeof value !== 'string' || !ACCOUNT_ID.test(value)) return 'absent';
  if (COLON_ID.test(value)) return 'colon-id';
  if (HEX_ID.test(value)) return 'hex-id';
  return 'other';
}

/** `String(x)` for an ARI-like object; never throws, `undefined` when it is not usable text. */
function textOf(value: unknown): string | undefined {
  try {
    if (typeof value === 'string') return value;
    if (value === null || (typeof value !== 'object' && typeof value !== 'function'))
      return undefined;
    const text = String(value);
    return text === '[object Object]' ? undefined : text;
  } catch {
    return undefined;
  }
}

/** Does one entry of `installation.contexts` denote `installContext`? */
function contextMatches(entry: unknown, installContext: string): boolean {
  const text = textOf(entry);
  if (text !== undefined && text === installContext) return true;
  const e = bag(entry);
  for (const key of ['cloudId', 'workspaceId']) {
    const id = own(e, key);
    if (typeof id === 'string' && id.length >= 8 && installContext.includes(id)) return true;
  }
  return false;
}

/**
 * The shape of one (installation, accountId) pair, plus the context's own
 * `cloudId` and separate `installation` field when it has them. `context` is
 * only ever read for those two names. Never throws.
 */
export function namespaceShape(
  installContext: unknown,
  accountId: unknown,
  context?: unknown,
): NamespaceShape {
  try {
    const installKind = installKindOf(installContext);
    const usableInstall = installKind !== 'absent' && installKind !== 'too-long';
    const form = accountFormOf(accountId);
    const ctx = bag(context);
    const cloudId = own(ctx, 'cloudId');
    const field = own(ctx, 'installation');
    const fieldKind: FieldKind =
      field === undefined || field === null
        ? 'absent'
        : typeof field === 'string'
          ? installKindOf(field)
          : bag(field)
            ? 'object'
            : 'absent';
    const installationObject = bag(field);
    const contexts = own(installationObject, 'contexts');
    const contextList = Array.isArray(contexts) ? contexts : undefined;
    const ariValue = own(installationObject, 'ari');
    const installationAri = textOf(ariValue);
    const installationId = own(bag(ariValue), 'installationId');
    return {
      installKind,
      installContextInContexts:
        usableInstall && typeof installContext === 'string' && contextList
          ? contextList.some((entry) => contextMatches(entry, installContext))
            ? 'yes'
            : 'no'
          : 'n/a',
      installContextIsInstallationAri:
        usableInstall &&
        typeof installContext === 'string' &&
        (installationAri !== undefined ||
          (typeof installationId === 'string' && installationId.length >= 8))
          ? installationAri === installContext ||
            (typeof installationId === 'string' &&
              installationId.length >= 8 &&
              installContext.includes(installationId))
            ? 'yes'
            : 'no'
          : 'n/a',
      installationContexts: contextList ? Math.min(contextList.length, 9) : -1,
      installBucket:
        usableInstall && typeof installContext === 'string' ? bucketOf(installContext) : -1,
      accountForm: form,
      accountBucket: form !== 'absent' && typeof accountId === 'string' ? bucketOf(accountId) : -1,
      installHasCloudId:
        usableInstall &&
        typeof installContext === 'string' &&
        typeof cloudId === 'string' &&
        cloudId.length >= 8
          ? installContext.includes(cloudId)
            ? 'yes'
            : 'no'
          : 'n/a',
      installationField: fieldKind,
      installationFieldSame:
        usableInstall && typeof field === 'string'
          ? field === installContext
            ? 'yes'
            : 'no'
          : 'n/a',
    };
  } catch {
    return {
      installKind: 'absent',
      installBucket: -1,
      accountForm: 'absent',
      accountBucket: -1,
      installHasCloudId: 'n/a',
      installationField: 'absent',
      installationFieldSame: 'n/a',
      installContextInContexts: 'n/a',
      installContextIsInstallationAri: 'n/a',
      installationContexts: -1,
    };
  }
}

/**
 * The caller's own saved-run count, read only when the diagnostic is on and a
 * usable namespace exists. Null when it cannot be read. Never throws.
 */
export async function countOwnRuns(
  store: unknown,
  installContext: unknown,
  accountId: unknown,
): Promise<number | null> {
  try {
    if (
      typeof installContext !== 'string' ||
      installContext.trim() === '' ||
      installContext.length > MAX_INSTALLATION_LENGTH ||
      typeof accountId !== 'string' ||
      !ACCOUNT_ID.test(accountId)
    ) {
      return null;
    }
    const counter = store as Partial<NamespaceCounter> | null;
    if (!counter || typeof counter.countRuns !== 'function') return null;
    const n = await counter.countRuns({ installation: installContext, accountId });
    return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? Math.min(n, 999) : null;
  } catch {
    return null;
  }
}

const SURFACE_WORDS = ['browser-list', 'browser-get', 'mcp-explain'] as const;

/**
 * ONE line, fixed words and small numbers only (see the file comment). The
 * `surface` and `outcome` are chosen from closed sets. `runs` is -1 when it
 * could not be counted. Never throws. Does nothing unless `enabled === true`.
 */
export function noteHistoryNamespace(
  enabled: boolean,
  surface: Surface,
  outcome: LookupOutcome,
  shape: NamespaceShape,
  runs: number | null,
): void {
  if (enabled !== true) return;
  try {
    const s = shape;
    console.info(
      JSON.stringify({
        event: 'history-namespace',
        surface:
          surface === SURFACE_WORDS[0]
            ? 'browser-list'
            : surface === SURFACE_WORDS[1]
              ? 'browser-get'
              : 'mcp-explain',
        outcome:
          outcome === 'found'
            ? 'found'
            : outcome === 'not-found'
              ? 'not-found'
              : outcome === 'unavailable'
                ? 'unavailable'
                : outcome === 'no-identity'
                  ? 'no-identity'
                  : 'error',
        installKind:
          s.installKind === 'jira-site'
            ? 'jira-site'
            : s.installKind === 'confluence-site'
              ? 'confluence-site'
              : s.installKind === 'ecosystem-installation'
                ? 'ecosystem-installation'
                : s.installKind === 'other-ari'
                  ? 'other-ari'
                  : s.installKind === 'not-ari'
                    ? 'not-ari'
                    : s.installKind === 'too-long'
                      ? 'too-long'
                      : 'absent',
        installBucket: Number(s.installBucket),
        accountForm:
          s.accountForm === 'colon-id'
            ? 'colon-id'
            : s.accountForm === 'hex-id'
              ? 'hex-id'
              : s.accountForm === 'other'
                ? 'other'
                : 'absent',
        accountBucket: Number(s.accountBucket),
        installHasCloudId:
          s.installHasCloudId === 'yes' ? 'yes' : s.installHasCloudId === 'no' ? 'no' : 'n/a',
        installationField:
          s.installationField === 'jira-site'
            ? 'jira-site'
            : s.installationField === 'confluence-site'
              ? 'confluence-site'
              : s.installationField === 'ecosystem-installation'
                ? 'ecosystem-installation'
                : s.installationField === 'other-ari'
                  ? 'other-ari'
                  : s.installationField === 'not-ari'
                    ? 'not-ari'
                    : s.installationField === 'too-long'
                      ? 'too-long'
                      : s.installationField === 'object'
                        ? 'object'
                        : 'absent',
        installationFieldSame:
          s.installationFieldSame === 'yes'
            ? 'yes'
            : s.installationFieldSame === 'no'
              ? 'no'
              : 'n/a',
        installContextInContexts:
          s.installContextInContexts === 'yes'
            ? 'yes'
            : s.installContextInContexts === 'no'
              ? 'no'
              : 'n/a',
        installContextIsInstallationAri:
          s.installContextIsInstallationAri === 'yes'
            ? 'yes'
            : s.installContextIsInstallationAri === 'no'
              ? 'no'
              : 'n/a',
        installationContexts: Number(s.installationContexts),
        ownRuns: Number(runs === null ? -1 : runs),
      }),
    );
  } catch {
    // A diagnostic must never affect the invocation.
  }
}
