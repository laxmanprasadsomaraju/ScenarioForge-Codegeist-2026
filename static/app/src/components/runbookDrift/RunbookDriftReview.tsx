import { useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import type { ApiError, ApiResult } from '@shared/api';
import type {
  RunbookDriftFinding,
  RunbookDriftKind,
  RunbookDriftReport,
  RunbookSourceRef,
} from '@shared/runbookDrift/types';
import type { CorrectionProvenance } from '@shared/runbookDrift/types';
import { correctionCopyText } from '@shared/runbookDrift/detect';
import { StatusBadge, type StatusTone } from '../Badge';
import { Button } from '../Button';
import { ErrorPanel, Notice, SkeletonRows } from '../States';
import { bridgeCall } from '../../lib/preview';

/**
 * Runbook Drift review. Read-only: findings come from the deterministic
 * detector (shared/runbookDrift). Approve and Reject only record a local
 * decision in this component (and, best effort, sessionStorage); Copy copies
 * the suggested text. Nothing is written to Confluence or Jira.
 */

export type DriftDecision = 'approved' | 'rejected';
export type RunbookDriftLoader = (issueKey: string) => Promise<ApiResult<RunbookDriftReport>>;

const KIND_LABEL: Record<RunbookDriftKind, string> = {
  'outdated-dependency': 'Outdated dependency',
  'conflicting-instruction': 'Conflicting instruction',
  'missing-fallback': 'Missing fallback',
  'stale-reference': 'Stale reference',
};
const SEVERITY_TONE: Record<RunbookDriftFinding['severity'], StatusTone> = {
  high: 'danger',
  medium: 'warning',
  low: 'info',
};

export const defaultRunbookDriftLoader: RunbookDriftLoader = async (issueKey) => {
  try {
    const result = await bridgeCall(() =>
      invoke<ApiResult<RunbookDriftReport>>('getRunbookDrift', { issueKey }),
    );
    if (result && typeof result === 'object' && 'ok' in result) return result;
  } catch {
    /* fall through */
  }
  return {
    ok: false,
    error: { code: 'UPSTREAM_ERROR', message: 'Could not reach the ScenarioForge backend.' },
  };
};

const storageKey = (issueKey: string) => `sf.runbookDrift.decisions.${issueKey}`;

function readDecisions(issueKey: string): Record<string, DriftDecision> {
  try {
    const raw = window.sessionStorage.getItem(storageKey(issueKey));
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, DriftDecision>) : {};
  } catch {
    return {};
  }
}

function writeDecisions(issueKey: string, decisions: Record<string, DriftDecision>): void {
  try {
    window.sessionStorage.setItem(storageKey(issueKey), JSON.stringify(decisions));
  } catch {
    /* session storage is optional */
  }
}

function sourceLabel(ref: RunbookSourceRef): string {
  return ref.stepOrder === null
    ? `${ref.pageTitle}, page text`
    : `${ref.pageTitle}, step ${ref.stepOrder}`;
}

const PROVENANCE_BADGE: Record<
  CorrectionProvenance['status'],
  { tone: StatusTone; label: string }
> = {
  'verified-from-source': { tone: 'success', label: 'Verified from source' },
  'substitution-unverified': { tone: 'warning', label: 'Suggested edit, not verified' },
  'guidance-only': { tone: 'info', label: 'Guidance only' },
};

function ProvenanceDetail({ provenance }: { provenance: CorrectionProvenance }) {
  const badge = PROVENANCE_BADGE[provenance.status];
  const evidence = provenance.evidence;
  return (
    <>
      <p>
        <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
      </p>
      {provenance.status === 'substitution-unverified' && provenance.warning ? (
        <Notice tone="warning" title="Not verified">
          <p>{provenance.warning}</p>
        </Notice>
      ) : null}
      {provenance.status === 'verified-from-source' && evidence ? (
        <figure>
          <figcaption>
            Verifying evidence:{' '}
            {evidence.origin === 'jira' ? `Jira ${evidence.key}` : sourceLabel(evidence.source)}
          </figcaption>
          <blockquote>
            {evidence.origin === 'jira' ? evidence.quote : evidence.source.quote}
          </blockquote>
        </figure>
      ) : null}
    </>
  );
}

function FindingCard({
  finding,
  decision,
  onDecide,
}: {
  finding: RunbookDriftFinding;
  decision: DriftDecision | undefined;
  onDecide: (decision: DriftDecision | undefined) => void;
}) {
  const [copied, setCopied] = useState<'yes' | 'failed' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(correctionCopyText(finding));
      setCopied('yes');
    } catch {
      setCopied('failed');
    }
  };
  return (
    <li className="card" aria-label={`${KIND_LABEL[finding.kind]}: ${sourceLabel(finding.source)}`}>
      <p>
        <StatusBadge tone={SEVERITY_TONE[finding.severity]}>
          {`${finding.severity} severity`}
        </StatusBadge>{' '}
        <strong>{KIND_LABEL[finding.kind]}</strong>
      </p>
      <p>{finding.explanation}</p>
      <figure>
        <figcaption>Runbook: {sourceLabel(finding.source)}</figcaption>
        <blockquote>{finding.source.quote}</blockquote>
      </figure>
      {finding.conflictsWith ? (
        <figure>
          <figcaption>Conflicts with: {sourceLabel(finding.conflictsWith)}</figcaption>
          <blockquote>{finding.conflictsWith.quote}</blockquote>
        </figure>
      ) : null}
      <figure>
        <figcaption>Jira: {finding.jira.key}</figcaption>
        <blockquote>{finding.jira.quote}</blockquote>
      </figure>
      <figure>
        <figcaption>Proposed correction (suggestion only)</figcaption>
        <blockquote>{finding.proposedCorrection}</blockquote>
      </figure>
      <ProvenanceDetail provenance={finding.correctionProvenance} />
      <p>
        <Button
          variant={decision === 'approved' ? 'primary' : 'secondary'}
          spacing="compact"
          aria-pressed={decision === 'approved'}
          onClick={() => onDecide(decision === 'approved' ? undefined : 'approved')}
        >
          Approve
        </Button>{' '}
        <Button
          variant={decision === 'rejected' ? 'primary' : 'secondary'}
          spacing="compact"
          aria-pressed={decision === 'rejected'}
          onClick={() => onDecide(decision === 'rejected' ? undefined : 'rejected')}
        >
          Reject
        </Button>{' '}
        <Button variant="subtle" spacing="compact" onClick={() => void copy()}>
          Copy correction
        </Button>
      </p>
      <p role="status">
        {decision ? `Decision recorded locally: ${decision}.` : ''}
        {copied === 'yes' ? ' Correction copied.' : ''}
        {copied === 'failed' ? ' Copy failed; select the text instead.' : ''}
      </p>
    </li>
  );
}

/** Keyed by change so state and decisions reset when the change differs. */
export function RunbookDriftPanel(props: { issueKey: string; load?: RunbookDriftLoader }) {
  return <PanelBody key={props.issueKey} {...props} />;
}

function PanelBody({
  issueKey,
  load = defaultRunbookDriftLoader,
}: {
  issueKey: string;
  load?: RunbookDriftLoader;
}) {
  const [state, setState] = useState<
    | { kind: 'loading' }
    | { kind: 'error'; error: ApiError }
    | { kind: 'ready'; report: RunbookDriftReport }
  >({ kind: 'loading' });
  const [decisions, setDecisions] = useState<Record<string, DriftDecision>>(() =>
    readDecisions(issueKey),
  );

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    void load(issueKey).then((result) => {
      if (!live) return;
      setState(
        result.ok ? { kind: 'ready', report: result.data } : { kind: 'error', error: result.error },
      );
    });
    return () => {
      live = false;
    };
  }, [issueKey, load, attempt]);

  const run = () => {
    setState({ kind: 'loading' });
    setAttempt((n) => n + 1);
  };

  const decide = (id: string, decision: DriftDecision | undefined) => {
    setDecisions((current) => {
      const next = { ...current };
      if (decision) next[id] = decision;
      else delete next[id];
      writeDecisions(issueKey, next);
      return next;
    });
  };

  return (
    <section aria-label="Runbook drift">
      <Notice tone="information" title="Nothing is written to Confluence">
        <p>
          Corrections are suggestions. Approve and Reject only record your decision in this browser
          session; copy a correction to apply it yourself.
        </p>
      </Notice>
      {state.kind === 'loading' ? <SkeletonRows rows={3} label="Checking runbooks" /> : null}
      {state.kind === 'error' ? (
        <ErrorPanel error={state.error} onRetry={run} product="Jira or Confluence" />
      ) : null}
      {state.kind === 'ready' ? (
        <>
          {state.report.status === 'not-assessed' ? (
            <Notice tone="warning" title="Not assessed">
              <p>{state.report.notAssessedReason}</p>
            </Notice>
          ) : null}
          {state.report.status === 'no-findings' ? (
            <p>
              No drift found in {state.report.pagesChecked.length} runbook page
              {state.report.pagesChecked.length === 1 ? '' : 's'} checked.
            </p>
          ) : null}
          {state.report.findings.length > 0 ? (
            <ol className="list-reset">
              {state.report.findings.map((finding) => (
                <FindingCard
                  key={finding.id}
                  finding={finding}
                  decision={decisions[finding.id]}
                  onDecide={(d) => decide(finding.id, d)}
                />
              ))}
            </ol>
          ) : null}
          {state.report.notAssessed.length > 0 ? (
            <section aria-label="Pages not assessed">
              <h3>Not assessed</h3>
              <ul>
                {state.report.notAssessed.map((page) => (
                  <li key={page.pageId}>
                    {page.title}: {page.reason}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

export function RunbookDriftPage({
  issueKey,
  load,
}: {
  issueKey?: string;
  load?: RunbookDriftLoader;
}) {
  const [draft, setDraft] = useState(issueKey ?? '');
  const [active, setActive] = useState(issueKey ?? '');
  return (
    <main aria-label="Runbook Drift Detection">
      <h1>Runbook drift</h1>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setActive(draft.trim().toUpperCase());
        }}
      >
        <label>
          Jira change key <input value={draft} onChange={(event) => setDraft(event.target.value)} />
        </label>{' '}
        <Button type="submit" variant="primary" spacing="compact">
          Check runbooks
        </Button>
      </form>
      {active ? <RunbookDriftPanel issueKey={active} load={load} /> : null}
    </main>
  );
}
