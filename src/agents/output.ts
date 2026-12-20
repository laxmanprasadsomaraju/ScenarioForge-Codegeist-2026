import type {
  AnalysisCoverage,
  ChangeAnalysis,
  ChangeRecoveryFinding,
  LinkBasis,
} from '../../shared/analysis/types';
import type {
  ActionEvidenceQuote,
  ActionVerdict,
  ChangeRecoveryRiskItem,
  ConfirmationHint,
  ImpactPathEdge,
  M6PayloadLimits,
} from '../../shared/agents/contracts';
import type { DataOrigin, EvidenceReference } from '../../shared/domain/types';
import type { ReadinessGraph } from '../../shared/graph/types';
import { detectSourceInstructions } from '../../shared/agents/grounding';
import type { ScannedSource, SourceWarning } from '../../shared/agents/grounding';
import { readinessLinkPath, rehearsalLinkPath } from '../../shared/links/deepLink';

/**
 * Output builders for the M6 actions (docs/M6_PLAN.md §3, §4.1). Every text
 * here is a fixed template filled with engine values; nothing is generated.
 * Source text is copied verbatim into data fields only, cut at
 * `maxExcerptChars` and marked `truncated`, never rewritten.
 */

export const PAYLOAD_LIMITS: M6PayloadLimits = {
  maxFindings: 10,
  maxEdges: 40,
  maxExcerptChars: 500,
};

/**
 * Fixed note on every M6 result. The governor limits what ScenarioForge's
 * actions add; the user's Rovo chat message is charged by Rovo before the
 * action runs, outside this guard (docs/AI_USAGE_GOVERNANCE.md §1).
 */
export const USAGE_NOTE =
  "ScenarioForge limits and counts its own usage for this action. Rovo charges credits for the user's chat message separately; that charge is outside ScenarioForge's usage limit.";

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** Cuts at a code point boundary so a cut never splits a character. */
export function capExcerpt(text: string | undefined | null): {
  excerpt: string | null;
  truncated: boolean;
} {
  if (typeof text !== 'string' || text.length === 0) return { excerpt: null, truncated: false };
  const points = Array.from(text);
  if (points.length <= PAYLOAD_LIMITS.maxExcerptChars) return { excerpt: text, truncated: false };
  return { excerpt: points.slice(0, PAYLOAD_LIMITS.maxExcerptChars).join(''), truncated: true };
}

/** Site-relative paths only (`/browse/…`, `/wiki/…`); anything else is dropped. */
export function sitePath(url: string | null | undefined): string | null {
  return typeof url === 'string' && url.startsWith('/') && !url.startsWith('//') ? url : null;
}

export function toQuote(evidence: EvidenceReference): ActionEvidenceQuote {
  const { excerpt, truncated } = capExcerpt(evidence.excerpt);
  return {
    id: evidence.id,
    kind: evidence.kind,
    title: evidence.title,
    excerpt,
    truncated,
    path: sitePath(evidence.url),
    retrievedAt: evidence.retrievedAt ?? null,
  };
}

/** `demo` when any evidence is demo data; reads through the gateways are live. */
export function originOf(evidence: readonly EvidenceReference[]): DataOrigin {
  return evidence.some((e) => e.origin === 'demo') ? 'demo' : 'live';
}

export function pagePath(webuiPath: string | null): string | null {
  return webuiPath && webuiPath.startsWith('/') && !webuiPath.startsWith('//')
    ? `/wiki${webuiPath}`
    : null;
}

// Verdicts --------------------------------------------------------------------

export function analysisVerdict(analysis: ChangeAnalysis): ActionVerdict {
  if (analysis.status === 'not-assessed') {
    return {
      kind: 'not-assessed',
      statement: `Not assessed: ${analysis.notAssessedReason ?? 'ScenarioForge could not assess this change.'}`,
    };
  }
  if (analysis.status === 'no-findings') {
    return {
      kind: 'no-findings',
      statement: `No findings in the ${plural(analysis.coverage.pagesRead, 'page')} read. This is not a readiness pass.`,
    };
  }
  const confirmed = analysis.findings.filter((f) => f.confidence === 'confirmed').length;
  const suspected = analysis.findings.length - confirmed;
  return {
    kind: 'findings',
    statement: `${plural(analysis.findings.length, 'finding')}: ${confirmed} confirmed, ${suspected} suspected.`,
  };
}

/** Parts of the analysis that were not assessed, as fixed sentences. */
export function analysisUnknowns(analysis: ChangeAnalysis): string[] {
  const unknowns: string[] = [];
  if (analysis.status === 'not-assessed') {
    unknowns.push(
      `Not assessed: ${analysis.notAssessedReason ?? 'ScenarioForge could not assess this change.'}`,
    );
  }
  const { pagesSkipped, pagesWithoutSteps } = analysis.coverage;
  if (pagesSkipped > 0) {
    unknowns.push(`${plural(pagesSkipped, 'recovery page')} found but not read; not assessed.`);
  }
  if (pagesWithoutSteps > 0) {
    unknowns.push(
      `${plural(pagesWithoutSteps, 'page')} read without numbered steps; steps not checked.`,
    );
  }
  return unknowns;
}

/** Orders ids by length, then lexicographically: numeric page ids sort numerically, others stably. */
export function compareIds(a: string, b: string): number {
  return a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
}

/**
 * A stable, input-order-independent order for what an external client reads:
 * confirmed before suspected, then page, step and finding id. Confluence search
 * returns pages in relevance order, which can differ between two identical
 * calls; the result must not.
 */
export function orderFindings<
  T extends Pick<ChangeRecoveryFinding, 'confidence' | 'pageId' | 'stepOrder' | 'id'>,
>(findings: readonly T[]): T[] {
  const rank = (f: T) => (f.confidence === 'confirmed' ? 0 : 1);
  return [...findings].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      compareIds(a.pageId, b.pageId) ||
      a.stepOrder - b.stepOrder ||
      compareIds(a.id, b.id),
  );
}

/**
 * detectSourceInstructions reports in input order, and the inputs follow the
 * order Confluence returned pages in. Sorting the sources by evidence id first
 * keeps `sourceWarnings` identical for identical content.
 */
export function detectSourceWarnings(sources: readonly ScannedSource[]): SourceWarning[] {
  return detectSourceInstructions(
    [...sources].sort((a, b) => compareIds(a.evidenceId, b.evidenceId)),
  );
}

export function copyCoverage(coverage: AnalysisCoverage): AnalysisCoverage {
  return {
    ...coverage,
    pagesChecked: coverage.pagesChecked
      .map((p) => ({ ...p }))
      .sort((a, b) => compareIds(a.pageId, b.pageId)),
  };
}

// Findings --------------------------------------------------------------------

const CROSS_REFERENCES: Extract<LinkBasis, 'page-mentions-issue' | 'issue-links-page'>[] = [
  'issue-links-page',
  'page-mentions-issue',
];

/**
 * What would raise a suspected finding, from the engine's rule: `confirmed`
 * needs an explicit cross-reference plus a term match. When a cross-reference
 * already exists the engine kept the finding suspected for another reason
 * (stated in `explanation`), so no cross-reference is suggested.
 */
export function confirmationHint(
  finding: ChangeRecoveryFinding,
  browsePath: string,
): ConfirmationHint | null {
  if (finding.confidence !== 'suspected') return null;
  const page = pagePath(finding.pageWebuiPath);
  const checkPaths = [browsePath, ...(page ? [page] : [])];
  const missing = CROSS_REFERENCES.filter((basis) => !finding.basis.includes(basis));
  if (missing.length < CROSS_REFERENCES.length) {
    return {
      missing: [],
      checkPaths,
      statement: `A cross-reference between ${finding.changeKey} and "${finding.pageTitle}" already exists; this finding stays suspected for the reason in its explanation.`,
    };
  }
  return {
    missing,
    checkPaths,
    statement: `To confirm, add a link from ${finding.changeKey} to the page "${finding.pageTitle}", or mention ${finding.changeKey} on that page.`,
  };
}

export function toRiskItem(
  finding: ChangeRecoveryFinding,
  browsePath: string,
): ChangeRecoveryRiskItem {
  return {
    findingId: finding.id,
    confidence: finding.confidence,
    pageTitle: finding.pageTitle,
    pagePath: pagePath(finding.pageWebuiPath),
    stepOrder: finding.stepOrder,
    subject: {
      display: finding.subject.display,
      action: finding.subject.action,
      replacement: finding.subject.replacement ?? null,
    },
    basis: [...finding.basis],
    explanation: finding.explanation,
    toConfirm: confirmationHint(finding, browsePath),
    evidence: finding.evidence.map(toQuote),
  };
}

// Graph -------------------------------------------------------------------------

export function graphVerdict(graph: ReadinessGraph): ActionVerdict {
  const base = analysisVerdict(graph.analysis);
  if (base.kind !== 'findings') return base;
  return {
    kind: 'findings',
    statement: `${base.statement} ${plural(graph.edges.length, 'impact path edge')}; ${plural(graph.unassessed.length, 'link')} not assessed.`,
  };
}

/** Edges whose endpoints are both nodes of the graph; validateGraph guarantees this. */
export function toImpactEdges(graph: ReadinessGraph): ImpactPathEdge[] {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  return orderEdges(graph.edges).flatMap((edge) => {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    if (!from || !to) return [];
    return [
      {
        kind: edge.kind,
        from: { id: from.id, kind: from.kind, label: from.label },
        to: { id: to.id, kind: to.kind, label: to.label },
        confidence: edge.confidence,
        basis: edge.basis,
        source: edge.source,
        evidence: edge.evidence.map(toQuote),
      },
    ];
  });
}

/** Confirmed edges first, then by endpoint ids and kind; independent of the order pages were read. */
function orderEdges<T extends { confidence: string; from: string; to: string; kind: string }>(
  edges: readonly T[],
): T[] {
  const rank = (e: T) => (e.confidence === 'confirmed' ? 0 : 1);
  return [...edges].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      compareIds(a.from, b.from) ||
      compareIds(a.to, b.to) ||
      compareIds(a.kind, b.kind),
  );
}

/** Links not assessed, in a fixed order (by endpoint, source, expected kind, reason). */
export function orderUnassessed<
  T extends { from: string; source: string; expected: string; reason: string },
>(links: readonly T[]): T[] {
  return [...links].sort(
    (a, b) =>
      compareIds(a.from, b.from) ||
      compareIds(a.source, b.source) ||
      compareIds(a.expected, b.expected) ||
      compareIds(a.reason, b.reason),
  );
}

export function graphUnknowns(graph: ReadinessGraph): string[] {
  return [
    ...analysisUnknowns(graph.analysis),
    ...orderUnassessed(graph.unassessed).map(
      (u) => `Not assessed (${u.expected}, ${u.source}): ${u.reason}`,
    ),
  ];
}

// In-app paths --------------------------------------------------------------------

/** Readiness check for one change in the ScenarioForge global page (canonical link). */
export function readinessAppPath(changeKey: string): string {
  return readinessLinkPath(changeKey);
}

/** Simulations screen with the inputs that regenerate the same rehearsal (canonical link). */
export function rehearsalAppPath(input: {
  changeKey: string;
  findingId: string;
  restoreTargetMinutes: number;
  notifyTargetMinutes?: number;
}): string {
  return rehearsalLinkPath({
    change: input.changeKey,
    finding: input.findingId,
    restore: input.restoreTargetMinutes,
    ...(input.notifyTargetMinutes !== undefined ? { notify: input.notifyTargetMinutes } : {}),
  });
}
