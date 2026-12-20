/**
 * Runbook declarations: explicit, human-authored lines in a recovery runbook
 * that name a recovery owner, a review date, or the security controls the
 * recovery path preserves. Pure and deterministic; no I/O, no AI.
 *
 * What counts (proposed D28, owner decision required):
 * - Only an explicit labelled line, e.g. "Recovery owner: Payments SRE" or a
 *   Page Properties-style table row whose first cell is the label. Table cells
 *   arrive as consecutive lines, so "Recovery owner" followed by a value line
 *   is read the same way.
 * - A declared owner is evidence of a *declared* owner only. It is never
 *   identity-verified and is never derived from page creator, owner,
 *   contributors, Teamwork Graph roles or team membership.
 * - A security keyword alone is never a declaration of a preserved control.
 */

/** A declared owner is current only when the runbook was reviewed within this many days. */
export const OWNER_REVIEW_WINDOW_DAYS = 180;

/** Named controls a "controls preserved" line may cite. Anything else is ignored. */
export const NAMED_CONTROLS: { name: string; pattern: RegExp }[] = [
  { name: 'MFA', pattern: /\b(mfa|multi[- ]factor|2fa|two[- ]factor)\b/i },
  { name: 'Break-glass procedure', pattern: /\bbreak[- ]glass\b/i },
  { name: 'Audit logging', pattern: /\baudit(ing| log(ging|s)?| trail)?\b/i },
  { name: 'Least privilege', pattern: /\bleast[- ]privilege\b/i },
  { name: 'SSO', pattern: /\b(sso|single sign[- ]on)\b/i },
  { name: 'Encryption', pattern: /\bencrypt(ion|ed)?\b/i },
  { name: 'Approval / change control', pattern: /\b(approval|change control|four[- ]eyes)\b/i },
  { name: 'Key rotation', pattern: /\bkey rotation\b/i },
];

export interface DeclaredValue {
  value: string;
  /** The runbook line(s), verbatim. */
  excerpt: string;
}

export interface DeclaredControls {
  controls: string[];
  excerpt: string;
}

export interface RunbookDeclarations {
  pageId: string;
  title: string;
  webuiPath: string | null;
  owner: DeclaredValue | null;
  /** `value` is the review date as YYYY-MM-DD. */
  lastReviewed: DeclaredValue | null;
  controlsPreserved: DeclaredControls[];
  controlsBypassed: DeclaredControls[];
}

const OWNER_LABEL = /^(recovery owner|runbook owner|recovery owning team)$/i;
const REVIEWED_LABEL = /^(last reviewed|reviewed on|last review date)$/i;
const PRESERVED_LABEL = /^(security controls preserved|controls preserved|preserved controls)$/i;
const BYPASSED_LABEL = /^(security controls bypassed|controls bypassed|bypassed controls)$/i;

/** Values that are a placeholder, not a declaration. */
const PLACEHOLDER = /^(tbd|tbc|todo|n\/?a|none|unknown|unassigned|-+|\?+)$/i;

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

function iso(y: number, m: number, d: number): string | null {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return date.toISOString().slice(0, 10);
}

/** Parses "2026-11-02", "2 Nov 2026" or "Nov 2, 2026". Anything else is not a date. */
export function parseDeclaredDate(raw: string): string | null {
  const s = raw.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return iso(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2}) ([a-z]+)\.? (\d{4})$/i.exec(s);
  if (m) {
    const mo = MONTHS.indexOf(m[2]!.slice(0, 3).toLowerCase());
    return mo < 0 ? null : iso(Number(m[3]), mo + 1, Number(m[1]));
  }
  m = /^([a-z]+)\.? (\d{1,2}),? (\d{4})$/i.exec(s);
  if (m) {
    const mo = MONTHS.indexOf(m[1]!.slice(0, 3).toLowerCase());
    return mo < 0 ? null : iso(Number(m[3]), mo + 1, Number(m[2]));
  }
  return null;
}

function namedControls(value: string): string[] {
  return NAMED_CONTROLS.filter((c) => c.pattern.test(value)).map((c) => c.name);
}

/** Labelled values: "Label: value" on one line, or a table row "Label" then "value". */
function labelled(lines: string[]): { label: string; value: string; excerpt: string }[] {
  const out: { label: string; value: string; excerpt: string }[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    const colon = /^([^:]{3,40}):\s*(.+)$/.exec(line);
    if (colon) {
      out.push({ label: colon[1]!.trim(), value: colon[2]!.trim(), excerpt: line });
      continue;
    }
    const next = lines[i + 1]?.trim();
    if (next && line.length <= 40 && !next.includes(':')) {
      out.push({ label: line, value: next, excerpt: `${line} | ${next}` });
    }
  }
  return out;
}

export function parseRunbookDeclarations(page: {
  pageId: string;
  title: string;
  webuiPath: string | null;
  text: string;
}): RunbookDeclarations {
  const result: RunbookDeclarations = {
    pageId: page.pageId,
    title: page.title,
    webuiPath: page.webuiPath,
    owner: null,
    lastReviewed: null,
    controlsPreserved: [],
    controlsBypassed: [],
  };
  for (const { label, value, excerpt } of labelled(page.text.split('\n'))) {
    if (OWNER_LABEL.test(label)) {
      // A team or role, not a person reference: mentions and emails are not accepted.
      if (!result.owner && !PLACEHOLDER.test(value) && !value.includes('@')) {
        result.owner = { value, excerpt };
      }
    } else if (REVIEWED_LABEL.test(label)) {
      const date = parseDeclaredDate(value);
      if (date && !result.lastReviewed) result.lastReviewed = { value: date, excerpt };
    } else if (PRESERVED_LABEL.test(label)) {
      const controls = namedControls(value);
      if (controls.length > 0) result.controlsPreserved.push({ controls, excerpt });
    } else if (BYPASSED_LABEL.test(label)) {
      if (!PLACEHOLDER.test(value)) {
        const controls = namedControls(value);
        result.controlsBypassed.push({ controls: controls.length ? controls : [value], excerpt });
      }
    }
  }
  return result;
}

/** Whole days from `date` (YYYY-MM-DD) to `at` (ISO timestamp); negative when in the future. */
export function daysSince(date: string, at: string): number {
  return Math.floor((Date.parse(at) - Date.parse(`${date}T00:00:00.000Z`)) / 86_400_000);
}
