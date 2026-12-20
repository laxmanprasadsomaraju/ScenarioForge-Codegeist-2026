/**
 * Recovery Readiness Gate: a pure, deterministic verdict for one Jira change.
 *
 * Verdict order (most severe wins):
 * 1. BLOCKED: any blocking input (a Confirmed runbook gap, a retest still
 *    failing, a failing security control from a security source).
 * 2. UNKNOWN: the core evidence is missing (the analysis failed or could not
 *    assess the change), so nothing can be said about recovery.
 * 3. NEEDS REVIEW: a Suspected gap, partial coverage, a security signal, or
 *    any input not assessed.
 * 4. READY: every input assessed and clean. Missing evidence never counts.
 *
 * No AI, no I/O, no clock: `evaluatedAt` is passed in.
 */
import type { ChangeAnalysis } from '../analysis/types';
import { daysSince, OWNER_REVIEW_WINDOW_DAYS } from './declarations';
import type { RunbookDeclarations } from './declarations';
import type {
  GateEvidenceRef,
  GateInputId,
  GateInputResult,
  GateInputs,
  GateVerdict,
  ReadinessGateResult,
} from './types';

const TITLES: Record<GateInputId, string> = {
  analysis: 'Runbook gaps',
  evidence: 'Evidence completeness',
  ownership: 'Recovery owner',
  rehearsal: 'Latest rehearsal',
  security: 'Security controls',
};

/**
 * READY policy (proposed D28, owner decision required). Each input is clean
 * only on the evidence named here; anything less keeps the verdict off READY.
 */
export const READY_POLICY: Record<GateInputId, string> = {
  analysis: 'No Confirmed or Suspected runbook gap in the runbooks read for this change.',
  evidence: 'Every recovery page found was read and has numbered steps.',
  ownership: `Every runbook read declares a recovery owner (team or role) on an explicit "Recovery owner:" line or table row, and a "Last reviewed:" date within ${OWNER_REVIEW_WINDOW_DAYS} days. Declared in runbook, not identity-verified. Page creator, contributors, Teamwork Graph roles and team membership never count.`,
  rehearsal: 'The latest saved retest for this change resolved the gap.',
  security:
    'Every runbook read states on an explicit "Security controls preserved:" line which named controls (e.g. MFA, break-glass) the recovery path keeps, and none states a bypassed control. A security keyword alone is only a review signal.',
};

/** Change subjects that touch a security control (identity, keys, network guards). */
export const SECURITY_TERMS = [
  'auth',
  'sso',
  'idp',
  'identity',
  'mfa',
  'saml',
  'oauth',
  'okta',
  'certificate',
  'cert',
  'tls',
  'ssl',
  'key',
  'secret',
  'vault',
  'firewall',
  'waf',
  'vpn',
] as const;

function touchesSecurity(term: string): boolean {
  const t = term.toLowerCase();
  return SECURITY_TERMS.some((s) => t.includes(s));
}

function findingRef(f: ChangeAnalysis['findings'][number]): GateEvidenceRef {
  const step =
    f.evidence.find((e) => e.kind === 'runbook-step') ??
    f.evidence.find((e) => e.kind === 'confluence-page');
  return {
    label: `${f.pageTitle}, step ${f.stepOrder} (${f.confidence === 'confirmed' ? 'Confirmed' : 'Suspected'})`,
    excerpt: step?.excerpt,
    path: f.pageWebuiPath ?? undefined,
  };
}

function analysisInput(inputs: GateInputs): GateInputResult {
  const base = { id: 'analysis' as const, title: TITLES.analysis, policy: READY_POLICY.analysis };
  if (inputs.analysis.status === 'failed') {
    return { ...base, status: 'not-assessed', summary: inputs.analysis.reason, evidence: [] };
  }
  const a = inputs.analysis.analysis;
  if (a.status === 'not-assessed') {
    return {
      ...base,
      status: 'not-assessed',
      summary: a.notAssessedReason ?? 'The change could not be assessed against runbooks.',
      evidence: [],
    };
  }
  const confirmed = a.findings.filter((f) => f.confidence === 'confirmed');
  const suspected = a.findings.filter((f) => f.confidence === 'suspected');
  const evidence = [...confirmed, ...suspected].map(findingRef);
  if (confirmed.length > 0) {
    return {
      ...base,
      status: 'blocking',
      summary: `${confirmed.length} Confirmed runbook gap${confirmed.length === 1 ? '' : 's'}${
        suspected.length ? `, ${suspected.length} Suspected` : ''
      }.`,
      evidence,
    };
  }
  if (suspected.length > 0) {
    return {
      ...base,
      status: 'review',
      summary: `${suspected.length} Suspected runbook gap${suspected.length === 1 ? '' : 's'}; no Confirmed gap.`,
      evidence,
    };
  }
  return {
    ...base,
    status: 'clean',
    summary: 'No runbook step matched the change in the pages read.',
    evidence: [],
  };
}

function evidenceInput(inputs: GateInputs): GateInputResult {
  const base = { id: 'evidence' as const, title: TITLES.evidence, policy: READY_POLICY.evidence };
  if (inputs.analysis.status === 'failed') {
    return { ...base, status: 'not-assessed', summary: 'No source was read.', evidence: [] };
  }
  const a = inputs.analysis.analysis;
  const c = a.coverage;
  const evidence: GateEvidenceRef[] = [
    { label: `Jira change ${a.change.key}: ${a.change.summary}`, path: a.change.browsePath },
    ...c.pagesChecked.map((p) => ({
      label: `${p.title}${p.stepSource === 'none' ? ' (no numbered steps)' : ''}`,
      path: p.webuiPath ?? undefined,
    })),
  ];
  const counts = `${c.pagesRead} of ${c.pagesFound} recovery page${c.pagesFound === 1 ? '' : 's'} read`;
  if (c.pagesRead === 0) {
    return {
      ...base,
      status: 'not-assessed',
      summary: `No recovery page was read (${counts}).`,
      evidence,
    };
  }
  if (c.pagesSkipped > 0 || c.pagesWithoutSteps > 0) {
    return {
      ...base,
      status: 'review',
      summary: `${counts}; ${c.pagesSkipped} not read, ${c.pagesWithoutSteps} without numbered steps.`,
      evidence,
    };
  }
  return { ...base, status: 'clean', summary: `${counts}; all step-checked.`, evidence };
}

function pageRef(r: RunbookDeclarations, label: string, excerpt?: string): GateEvidenceRef {
  return { label: `${r.title}: ${label}`, excerpt, path: r.webuiPath ?? undefined };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function ownershipInput(inputs: GateInputs, evaluatedAt: string): GateInputResult {
  const base = {
    id: 'ownership' as const,
    title: TITLES.ownership,
    policy: READY_POLICY.ownership,
  };
  const o = inputs.ownership;
  if (o.status === 'not-assessed') {
    return { ...base, status: 'not-assessed', summary: o.reason, evidence: [] };
  }
  const evidence: GateEvidenceRef[] = o.candidates.map((c) => ({
    label: `${c.sourceLabel}${
      c.kind === 'recovery-owner-record'
        ? c.verified
          ? ' (verified recovery owner)'
          : ' (unverified)'
        : ' (does not count as ownership)'
    }`,
  }));
  const verified = o.candidates.some((c) => c.kind === 'recovery-owner-record' && c.verified);
  if (verified) {
    return {
      ...base,
      status: 'clean',
      summary: 'A verified recovery owner is recorded.',
      evidence,
    };
  }

  const pages = o.runbooks ?? [];
  if (pages.length > 0) {
    const missing: string[] = [];
    const stale: string[] = [];
    for (const r of pages) {
      if (!r.owner) {
        missing.push(r.title);
        evidence.push(pageRef(r, 'no "Recovery owner:" declaration'));
        continue;
      }
      evidence.push(
        pageRef(
          r,
          `declared owner "${r.owner.value}" (declared in runbook, not identity-verified)`,
          r.owner.excerpt,
        ),
      );
      if (!r.lastReviewed) {
        stale.push(`${r.title} (no "Last reviewed:" date)`);
        continue;
      }
      const age = daysSince(r.lastReviewed.value, evaluatedAt);
      evidence.push(pageRef(r, `last reviewed ${r.lastReviewed.value}`, r.lastReviewed.excerpt));
      if (age < 0) stale.push(`${r.title} (review date ${r.lastReviewed.value} is in the future)`);
      else if (age > OWNER_REVIEW_WINDOW_DAYS)
        stale.push(`${r.title} (last reviewed ${age} days ago)`);
    }
    if (missing.length > 0) {
      return {
        ...base,
        status: 'not-assessed',
        summary: `No declared recovery owner in ${plural(missing.length, 'runbook')}: ${missing.join(', ')}. Page roles and team membership do not count.`,
        evidence,
      };
    }
    if (stale.length > 0) {
      return {
        ...base,
        status: 'review',
        summary: `Declared owner not reviewed within ${OWNER_REVIEW_WINDOW_DAYS} days: ${stale.join('; ')}.`,
        evidence,
      };
    }
    return {
      ...base,
      status: 'clean',
      summary: `Every runbook read declares a recovery owner reviewed within ${OWNER_REVIEW_WINDOW_DAYS} days (declared in runbook, not identity-verified).`,
      evidence,
    };
  }

  return {
    ...base,
    status: 'not-assessed',
    summary:
      o.candidates.length > 0
        ? 'No verified or declared recovery owner. Page roles and team membership do not count as ownership.'
        : 'No recovery-owner record was found.',
    evidence,
  };
}

function rehearsalInput(inputs: GateInputs): GateInputResult {
  const base = {
    id: 'rehearsal' as const,
    title: TITLES.rehearsal,
    policy: READY_POLICY.rehearsal,
  };
  const r = inputs.rehearsal;
  switch (r.status) {
    case 'not-assessed':
      return { ...base, status: 'not-assessed', summary: r.reason, evidence: [] };
    case 'none':
      return {
        ...base,
        status: 'not-assessed',
        summary: 'No saved rehearsal for this change.',
        evidence: [],
      };
    case 'run-only':
      return {
        ...base,
        status: 'review',
        summary: `Rehearsed (${r.metCount} of ${r.totalCount} objectives met); no retest yet.`,
        evidence: [{ label: `Saved run ${r.runId}, ${r.completedAt}` }],
      };
    case 'retest': {
      const evidence = [{ label: `Saved retest ${r.retestId}, ${r.completedAt}` }];
      if (r.outcome === 'resolved') {
        return { ...base, status: 'clean', summary: 'Latest retest: resolved.', evidence };
      }
      if (r.outcome === 'still-failing') {
        return { ...base, status: 'blocking', summary: 'Latest retest: still failing.', evidence };
      }
      return { ...base, status: 'review', summary: 'Latest retest: inconclusive.', evidence };
    }
  }
}

function securityInput(inputs: GateInputs): GateInputResult {
  const base = { id: 'security' as const, title: TITLES.security, policy: READY_POLICY.security };
  const s = inputs.security;
  if (s.status === 'read') {
    if (s.failingControls.length > 0) {
      return {
        ...base,
        status: 'blocking',
        summary: `${s.failingControls.length} failing security control${s.failingControls.length === 1 ? '' : 's'}.`,
        evidence: s.failingControls.map((c) => ({ label: `${s.sourceLabel}: ${c}` })),
      };
    }
    return {
      ...base,
      status: 'clean',
      summary: 'No failing control in the security source.',
      evidence: [{ label: s.sourceLabel }],
    };
  }
  const findings = inputs.analysis.status === 'ok' ? inputs.analysis.analysis.findings : [];
  const signals = findings.filter((f) => touchesSecurity(f.subject.term));

  if (s.status === 'runbooks' && s.runbooks.length > 0) {
    const bypassed = s.runbooks.flatMap((r) =>
      r.controlsBypassed.map((d) => pageRef(r, `bypasses ${d.controls.join(', ')}`, d.excerpt)),
    );
    if (bypassed.length > 0) {
      return {
        ...base,
        status: 'blocking',
        summary: `The runbook states the recovery path bypasses a security control (${plural(bypassed.length, 'statement')}).`,
        evidence: bypassed,
      };
    }
    const declared = s.runbooks.filter((r) => r.controlsPreserved.length > 0);
    const undeclared = s.runbooks.filter((r) => r.controlsPreserved.length === 0);
    const evidence = [
      ...declared.flatMap((r) =>
        r.controlsPreserved.map((d) =>
          pageRef(r, `preserves ${d.controls.join(', ')} (declared in runbook)`, d.excerpt),
        ),
      ),
      ...undeclared.map((r) => pageRef(r, 'no "Security controls preserved:" statement')),
    ];
    if (undeclared.length === 0) {
      return {
        ...base,
        status: 'clean',
        summary:
          'Every runbook read states which named security controls its recovery path preserves.',
        evidence,
      };
    }
    const names = undeclared.map((r) => r.title).join(', ');
    if (signals.length > 0) {
      return {
        ...base,
        status: 'review',
        summary: `Findings touch a security control (${[
          ...new Set(signals.map((f) => f.subject.display)),
        ].join(', ')}); no preserved-controls statement in ${names}.`,
        evidence: [...evidence, ...signals.map(findingRef)],
      };
    }
    return {
      ...base,
      status: 'not-assessed',
      summary: `No preserved-controls statement in ${names}.`,
      evidence,
    };
  }

  if (signals.length > 0) {
    return {
      ...base,
      status: 'review',
      summary: `Findings touch a security control (${[
        ...new Set(signals.map((f) => f.subject.display)),
      ].join(', ')}); no security-control source was read.`,
      evidence: signals.map(findingRef),
    };
  }
  return {
    ...base,
    status: 'not-assessed',
    summary: s.status === 'not-assessed' ? s.reason : 'No runbook was read for security controls.',
    evidence: [],
  };
}

function actionsFor(results: GateInputResult[]): string[] {
  const actions: string[] = [];
  for (const r of results) {
    if (r.status === 'clean') continue;
    switch (r.id) {
      case 'analysis':
        actions.push(
          r.status === 'blocking'
            ? 'Update the runbook steps named by the Confirmed gaps, then run a targeted retest.'
            : r.status === 'review'
              ? 'Review the Suspected gaps against the runbook and confirm or dismiss each one.'
              : 'Re-run the change analysis once Jira and Confluence can be read.',
        );
        break;
      case 'evidence':
        actions.push(
          'Give access to, or add numbered steps to, the recovery pages that were not checked.',
        );
        break;
      case 'ownership':
        actions.push(
          r.status === 'review'
            ? 'Have the declared recovery owner review the runbook and update its "Last reviewed:" date.'
            : 'Add a "Recovery owner:" line (team or role) and a "Last reviewed:" date to each runbook.',
        );
        break;
      case 'rehearsal':
        actions.push(
          r.status === 'blocking'
            ? 'The fix did not resolve the gap: revise it and retest.'
            : 'Rehearse this change and run a targeted retest after the fix.',
        );
        break;
      case 'security':
        actions.push(
          r.status === 'blocking'
            ? 'Resolve the failing security controls before release.'
            : 'Have the security control owner review this change and state the preserved controls on a "Security controls preserved:" line in each runbook.',
        );
        break;
    }
  }
  return actions;
}

export function evaluateReadinessGate(
  inputs: GateInputs,
  evaluatedAt: string,
): ReadinessGateResult {
  const results = [
    analysisInput(inputs),
    evidenceInput(inputs),
    ownershipInput(inputs, evaluatedAt),
    rehearsalInput(inputs),
    securityInput(inputs),
  ];
  const core = results[0]!;
  const uncertainty = results
    .filter((r) => r.status === 'not-assessed')
    .map((r) => ({ input: r.id, title: r.title, reason: r.summary }));
  if (inputs.security.status === 'not-assessed' && results[4]!.status !== 'not-assessed') {
    uncertainty.push({
      input: 'security',
      title: TITLES.security,
      reason: inputs.security.reason,
    });
  }

  let verdict: GateVerdict;
  if (results.some((r) => r.status === 'blocking')) verdict = 'BLOCKED';
  else if (core.status === 'not-assessed') verdict = 'UNKNOWN';
  else if (uncertainty.length > 0 || results.some((r) => r.status !== 'clean'))
    verdict = 'NEEDS REVIEW';
  else verdict = 'READY';

  const order = { blocking: 0, review: 1, 'not-assessed': 2, clean: 3 } as const;
  const reasons = [...results]
    .filter((r) => r.status !== 'clean')
    .sort((a, b) => order[a.status] - order[b.status])
    .map((r) => `${r.title}: ${r.summary}`);
  if (verdict === 'READY') reasons.push('Every input was assessed and is clean.');

  const missingForReady =
    verdict === 'READY'
      ? []
      : results
          .filter((r) => r.status !== 'clean')
          .map(
            (r) =>
              `${r.title} is ${r.status === 'not-assessed' ? 'not assessed' : r.status}. Required: ${r.policy}`,
          );

  return {
    issueKey: inputs.issueKey,
    verdict,
    reasons,
    inputs: results,
    uncertainty,
    recommendedActions: actionsFor(results),
    missingForReady,
    evaluatedAt,
    aiAssisted: false,
  };
}
