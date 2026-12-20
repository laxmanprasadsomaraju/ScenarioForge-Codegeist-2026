import { useCallback, useRef, useState } from 'react';
import type { ApiError, ApiResult } from '@shared/api';
import type {
  CheckRehearsalDriftResponse,
  DriftAction,
  DriftClass,
  DriftItem,
  DriftQuote,
  DriftReport,
} from '@shared/drift/types';
import { StatusBadge, type StatusTone } from '../Badge';
import { Button } from '../Button';
import { ErrorPanel, Notice, SkeletonRows } from '../States';
import { formatAbsolute } from '../../lib/format';
import './drift.css';

/**
 * Recovery Drift Watch for one saved rehearsal. On demand only: nothing is
 * read until the person presses "Check for drift". The verdicts come from the
 * server's deterministic comparison; this view only presents them.
 *
 * Wiring (see docs/lanes/AGENT4_DRIFT_WATCH.md): `load` calls the
 * `checkRehearsalDrift` resolver with `{ runId }`; `onAction` routes the
 * suggested next steps to existing screens. No action writes to Jira or
 * Confluence.
 */

export const DRIFT_WORD: Record<DriftClass, string> = {
  'verified-drift': 'Verified drift',
  'potential-drift': 'Potential drift',
  'no-drift': 'No drift',
  unknown: 'Unknown',
};

const TONE: Record<DriftClass, StatusTone> = {
  'verified-drift': 'danger',
  'potential-drift': 'suspected',
  'no-drift': 'success',
  unknown: 'unknown',
};

const OVERALL_TEXT: Record<DriftClass, string> = {
  'verified-drift':
    'The change or the runbook now contradicts something this rehearsal assumed. Its result may no longer apply.',
  'potential-drift':
    'The change or the runbook may have changed since this rehearsal. Review the items below to judge the impact.',
  'no-drift': 'Every recorded assumption was re-read and still holds.',
  unknown:
    'Some sources could not be fully re-read. Unchecked items are not a pass; nothing here claims drift without complete evidence.',
};

const ACTION_LABEL: Record<DriftAction['kind'], string> = {
  'rerun-analysis': 'Re-run analysis',
  'open-change': 'Open the change',
  'open-runbook': 'Open the runbook',
  'prepare-retest': 'Prepare a retest',
};

type State =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | { status: 'ready'; data: CheckRehearsalDriftResponse };

function Quote({ label, value }: { label: string; value: DriftQuote }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <q>{value.text}</q>
        {value.shortened ? <span className="panel-meta"> (shortened)</span> : null}
      </dd>
    </>
  );
}

function Item({ item }: { item: DriftItem }) {
  return (
    <li className="drift-item">
      <p>
        <StatusBadge tone={TONE[item.classification]}>
          {DRIFT_WORD[item.classification]}
        </StatusBadge>{' '}
        <strong>{item.label}</strong>
      </p>
      <p>{item.explanation}</p>
      {item.before || item.after ? (
        <dl className="facts">
          {item.before ? <Quote label="When rehearsed" value={item.before} /> : null}
          {item.after ? <Quote label="Now" value={item.after} /> : null}
        </dl>
      ) : null}
      <p className="panel-meta">
        Source: {item.source.product === 'jira' ? 'Jira' : 'Confluence'}, {item.source.title}
      </p>
    </li>
  );
}

function Report({
  report,
  onAction,
}: {
  report: DriftReport;
  onAction: (action: DriftAction) => void;
}) {
  return (
    <>
      <p>
        <StatusBadge tone={TONE[report.overall]}>{DRIFT_WORD[report.overall]}</StatusBadge>{' '}
        {OVERALL_TEXT[report.overall]}
      </p>
      <p className="panel-meta">
        Rehearsed <time dateTime={report.rehearsedAt}>{formatAbsolute(report.rehearsedAt)}</time>;
        re-read as you at{' '}
        <time dateTime={report.checkedAt}>{formatAbsolute(report.checkedAt)}</time>.
      </p>
      <ul className="drift-items" aria-label="Recorded assumptions">
        {report.items.map((item) => (
          <Item key={item.id} item={item} />
        ))}
      </ul>
      <p className="drift-actions">
        {report.actions.map((action) => (
          <Button
            key={action.kind}
            variant={action.kind === 'prepare-retest' ? 'primary' : 'secondary'}
            onClick={() => onAction(action)}
          >
            {ACTION_LABEL[action.kind]}
          </Button>
        ))}
      </p>
    </>
  );
}

const STATUS_TEXT = {
  NOT_FOUND: 'This rehearsal is not in your history, or you can no longer view its change in Jira.',
  NOT_APPLICABLE:
    'This is a synthetic demo rehearsal. It has no live change or runbook to compare against.',
  TAMPERED: 'The saved rehearsal failed its integrity check, so it was not compared.',
  UNVERIFIABLE: 'The saved rehearsal could not be verified, so it was not compared.',
} as const;

export function DriftWatch({
  load,
  onAction,
}: {
  load: () => Promise<ApiResult<CheckRehearsalDriftResponse>>;
  onAction: (action: DriftAction) => void;
}) {
  const [state, setState] = useState<State>({ status: 'idle' });
  const request = useRef(0);

  const check = useCallback(() => {
    const id = ++request.current;
    setState({ status: 'loading' });
    load().then(
      (result) => {
        if (id !== request.current) return;
        setState(
          result.ok
            ? { status: 'ready', data: result.data }
            : { status: 'error', error: result.error },
        );
      },
      () => {
        if (id !== request.current) return;
        setState({
          status: 'error',
          error: { code: 'UPSTREAM_ERROR', message: 'The drift check could not be completed.' },
        });
      },
    );
  }, [load]);

  let body;
  switch (state.status) {
    case 'idle':
      body = (
        <p className="region-body">
          Re-read the change and runbook as you and compare them with what this rehearsal assumed.
          Nothing is written to Jira or Confluence.
        </p>
      );
      break;
    case 'loading':
      body = <SkeletonRows rows={3} label="Re-reading the change and runbook" />;
      break;
    case 'error':
      body = <ErrorPanel error={state.error} onRetry={check} product="Jira or Confluence" />;
      break;
    case 'ready': {
      const data = state.data;
      if (data.status === 'OK') {
        body = <Report report={data.report} onAction={onAction} />;
      } else if (data.status === 'UNAVAILABLE' || data.status === 'IDENTITY_UNAVAILABLE') {
        body = (
          <Notice tone="warning" title="Drift check unavailable">
            <p>{data.detail}</p>
          </Notice>
        );
      } else {
        body = (
          <Notice tone="information" title="Not compared">
            <p>{STATUS_TEXT[data.status]}</p>
          </Notice>
        );
      }
      break;
    }
  }

  return (
    <section className="region drift-watch" aria-labelledby="drift-watch-title">
      <h2 id="drift-watch-title" className="section-title">
        Recovery drift
      </h2>
      <div aria-live="polite" aria-busy={state.status === 'loading'}>
        {body}
      </div>
      {state.status === 'idle' || state.status === 'ready' ? (
        <p>
          <Button variant="secondary" onClick={check}>
            {state.status === 'idle' ? 'Check for drift' : 'Check again'}
          </Button>
        </p>
      ) : null}
    </section>
  );
}
