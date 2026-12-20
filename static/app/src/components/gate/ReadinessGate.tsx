import { useCallback } from 'react';
import type {
  GateInputStatus,
  GateVerdict,
  GetReadinessGateResponse,
} from '@shared/readiness/types';
import { api } from '../../lib/api';
import { useApi } from '../../lib/useApi';
import { StatusBadge } from '../Badge';
import type { StatusTone } from '../Badge';
import { PageHeader } from '../PageHeader';
import { EmptyState, ErrorPanel, SkeletonRows } from '../States';
import './gate.css';

const VERDICT_TONE: Record<GateVerdict, StatusTone> = {
  READY: 'success',
  'NEEDS REVIEW': 'warning',
  BLOCKED: 'danger',
  UNKNOWN: 'unknown',
};

const INPUT_TONE: Record<GateInputStatus, StatusTone> = {
  clean: 'success',
  review: 'suspected',
  blocking: 'danger',
  'not-assessed': 'unknown',
};

const INPUT_LABEL: Record<GateInputStatus, string> = {
  clean: 'Clean',
  review: 'Review',
  blocking: 'Blocking',
  'not-assessed': 'Not assessed',
};

export function ReadinessGateView({ gate }: { gate: GetReadinessGateResponse }) {
  return (
    <div className="gate">
      <div className="gate-verdict">
        <span className="gate-verdict-label">Gate verdict for {gate.issueKey}</span>
        <StatusBadge tone={VERDICT_TONE[gate.verdict]}>{gate.verdict}</StatusBadge>
      </div>

      <section aria-label="Reasons">
        <h3>Reasons</h3>
        <ul className="gate-list">
          {gate.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      </section>

      <section aria-label="Evidence">
        <h3>Evidence by input</h3>
        <ul className="gate-inputs">
          {gate.inputs.map((input) => (
            <li key={input.id} className="gate-input">
              <p className="gate-input-head">
                <strong>{input.title}</strong>
                <StatusBadge tone={INPUT_TONE[input.status]}>
                  {INPUT_LABEL[input.status]}
                </StatusBadge>
              </p>
              <p>{input.summary}</p>
              {input.policy ? (
                <p className="gate-policy">
                  <span>Policy for clean:</span> {input.policy}
                </p>
              ) : null}
              {input.evidence.length > 0 ? (
                <ul className="gate-evidence">
                  {input.evidence.map((e, i) => (
                    <li key={`${e.label}-${i}`}>
                      <span>{e.label}</span>
                      {e.excerpt ? <q>{e.excerpt}</q> : null}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      {gate.missingForReady && gate.missingForReady.length > 0 ? (
        <section aria-label="Missing for READY">
          <h3>What is missing for READY</h3>
          <ul className="gate-list">
            {gate.missingForReady.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {gate.uncertainty.length > 0 ? (
        <section aria-label="Uncertainty">
          <h3>Not assessed</h3>
          <p className="gate-note">Each item below keeps this change from READY.</p>
          <ul className="gate-list">
            {gate.uncertainty.map((u) => (
              <li key={u.input}>
                <strong>{u.title}:</strong> {u.reason}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {gate.recommendedActions.length > 0 ? (
        <section aria-label="Recommended actions">
          <h3>Recommended actions</h3>
          <ol className="gate-list">
            {gate.recommendedActions.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ol>
        </section>
      ) : null}

      <p className="gate-note">
        Deterministic verdict, no AI. Evaluated {gate.evaluatedAt}. Missing evidence never counts as
        ready. A declared recovery owner is quoted from the runbook and is not identity-verified.
      </p>
    </div>
  );
}

export function ReadinessGatePanel({ issueKey }: { issueKey: string | null | undefined }) {
  const load = useCallback(
    () =>
      issueKey
        ? api.getReadinessGate({ issueKey })
        : Promise.resolve({ ok: true as const, data: null }),
    [issueKey],
  );
  const { state, retry } = useApi<GetReadinessGateResponse | null>(load);

  if (!issueKey) {
    return (
      <EmptyState title="No change selected">
        <p>Pick a Jira change to see its recovery readiness gate.</p>
      </EmptyState>
    );
  }
  if (state.status === 'loading')
    return <SkeletonRows rows={4} label="Evaluating readiness gate" />;
  if (state.status === 'error') return <ErrorPanel error={state.error} onRetry={retry} />;
  if (!state.data) return null;
  return <ReadinessGateView gate={state.data} />;
}

export function ReadinessGatePage({ issueKey }: { issueKey?: string | null }) {
  return (
    <>
      <PageHeader
        title="Readiness gate"
        lead="READY, NEEDS REVIEW, BLOCKED or UNKNOWN for one change, from the evidence actually read."
        help={{ guide: 'readiness-gate', label: 'Help for the Readiness gate' }}
      />
      <ReadinessGatePanel issueKey={issueKey} />
    </>
  );
}
