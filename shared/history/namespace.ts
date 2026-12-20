/**
 * Canonical installation namespace for History keys.
 *
 * One Forge installation present in Jira and Confluence is invoked with either
 * product's site ARI as `installContext` (`ari:cloud:jira::site/<cloudId>` from
 * the Jira global page, `ari:cloud:confluence::site/<cloudId>` from external
 * MCP, observed on mcp-test 2026-11-17). History was always keyed by the Jira
 * site ARI, so that stays the canonical form and existing keys are unchanged.
 *
 * Rules (fail closed: `null` means "no History"):
 * - Jira site ARI: returned unchanged. If a trusted `installation` object is
 *   given, any listed site context with a different cloud id is contradictory.
 * - Confluence site ARI: mapped to the Jira site ARI with the SAME cloud id only
 *   when the trusted `installation.contexts` lists at least one context with
 *   exactly that cloud id (as an ARI string or a plain `cloudId` field) and no
 *   context with any other cloud id. No installation object, no matching
 *   context, a different cloud id, or anything malformed: `null`. App storage is
 *   already per installation; the cloud id match ties the context to this site.
 * - A string that looks like a site ARI but is malformed: `null`.
 * - Any other non-empty string up to 128 characters: unchanged (pre-existing
 *   behaviour; no new key can collide with a canonical one).
 *
 * The caller passes only Forge-provided context, never tool inputs. The
 * accountId is not touched here; it stays in every key. Pure, never throws.
 */

export const MAX_INSTALLATION_LENGTH = 128;
const SITE_PREFIX = /^ari:cloud:(jira|confluence)::site\//;
const SITE = /^ari:cloud:(jira|confluence)::site\/([A-Za-z0-9._-]{1,100})$/;

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Bag) : undefined;

function own(o: Bag | undefined, key: string): unknown {
  try {
    return o && Object.prototype.hasOwnProperty.call(o, key) ? o[key] : undefined;
  } catch {
    return undefined;
  }
}

function textOf(value: unknown): string | undefined {
  try {
    if (typeof value === 'string') return value;
    if (typeof value !== 'object' || value === null) return undefined;
    const text = String(value);
    return text === '[object Object]' ? undefined : text;
  } catch {
    return undefined;
  }
}

interface SiteContext {
  product: 'jira' | 'confluence' | 'unknown';
  cloudId: string;
}

/** Site contexts the installation object lists; `null` when unreadable or malformed. */
function listedSites(installation: unknown): SiteContext[] | null {
  try {
    const contexts = own(bag(installation), 'contexts');
    if (!Array.isArray(contexts) || contexts.length === 0 || contexts.length > 16) return null;
    const out: SiteContext[] = [];
    for (const entry of contexts) {
      const text = textOf(entry);
      const m = text === undefined ? null : SITE.exec(text);
      const cloud = own(bag(entry), 'cloudId');
      if (text !== undefined && SITE_PREFIX.test(text) && !m) return null;
      if (m) {
        if (typeof cloud === 'string' && cloud !== m[2]) return null;
        out.push({ product: m[1] as 'jira' | 'confluence', cloudId: m[2]! });
      } else if (typeof cloud === 'string' && cloud !== '') {
        out.push({ product: 'unknown', cloudId: cloud });
      } else {
        // Neither a site ARI nor a non-empty string cloudId: unreadable, fail closed.
        return null;
      }
    }
    return out;
  } catch {
    return null;
  }
}

export function canonicalInstallation(
  installContext: unknown,
  installation?: unknown,
): string | null {
  try {
    if (typeof installContext !== 'string') return null;
    if (installContext.trim() === '' || installContext.length > MAX_INSTALLATION_LENGTH)
      return null;
    if (!SITE_PREFIX.test(installContext)) return installContext;
    const m = SITE.exec(installContext);
    if (!m) return null;
    const product = m[1]!;
    const cloudId = m[2]!;
    const jira = `ari:cloud:jira::site/${cloudId}`;
    if (product === 'jira') {
      if (installation === undefined || installation === null) return jira;
      const sites = listedSites(installation);
      if (sites === null) return installContext; // unreadable optional cross-check: unchanged behaviour
      return sites.every((s) => s.cloudId === cloudId) ? jira : null;
    }
    const sites = listedSites(installation);
    if (sites === null) return null;
    if (!sites.every((s) => s.cloudId === cloudId)) return null;
    // Every listed site context carries this same cloud id (checked above), and
    // at least one is listed: the Confluence context belongs to this installation's
    // site. Live entries are plain data with `cloudId` (mcp-test 2026-11-17).
    return sites.length > 0 ? jira : null;
  } catch {
    return null;
  }
}
