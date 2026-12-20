import { useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import type { ApiError, ApiResult } from '@shared/api';
import type {
  CreatePassportResponse,
  EvidencePassport,
  GetPassportResponse,
  ListPassportsResponse,
  PassportSummary,
  PassportVerification,
  VerifyPassportResponse,
} from '@shared/passport/types';
import { StatusBadge, type StatusTone } from '../Badge';
import { Button } from '../Button';
import { EmptyState, ErrorPanel, Notice, SkeletonRows } from '../States';
import { formatAbsolute } from '../../lib/format';
import { bridgeCall } from '../../lib/preview';

/**
 * Recovery Evidence Passport: list, create (for the selected change), read,
 * verify and download. Everything shown comes from the server's deterministic
 * record; Verify shows the server's recomputation, never a local claim.
 *
 * Resolvers: createPassport, listPassports, getPassport, verifyPassport.
 */

export type PassportCall = <T>(functionKey: string, payload?: object) => Promise<ApiResult<T>>;

const defaultCall: PassportCall = async <T,>(functionKey: string, payload?: object) => {
  try {
    const result = await bridgeCall(() => invoke<ApiResult<T>>(functionKey, payload));
    if (result && typeof result === 'object' && 'ok' in result) return result;
    return {
      ok: false,
      error: {
        code: 'UNEXPECTED_RESPONSE',
        message: 'The ScenarioForge backend returned an unexpected response.',
      },
    } as ApiResult<T>;
  } catch {
    return {
      ok: false,
      error: { code: 'UPSTREAM_ERROR', message: 'Could not reach the ScenarioForge backend.' },
    } as ApiResult<T>;
  }
};

const VERDICT_TONE: Record<string, StatusTone> = {
  READY: 'success',
  'NEEDS REVIEW': 'warning',
  BLOCKED: 'danger',
  UNKNOWN: 'unknown',
  'NOT ASSESSED': 'unknown',
};

const VERIFY_TEXT: Record<PassportVerification['result'], { title: string; tone: StatusTone }> = {
  verified: { title: 'Verified', tone: 'success' },
  mismatch: { title: 'Mismatch', tone: 'danger' },
  'not-replayable': { title: 'Not replayable', tone: 'unknown' },
};

type Gate = { status: 'UNAVAILABLE' | 'IDENTITY_UNAVAILABLE'; detail: string };
type ListState =
  | { status: 'loading' }
  | { status: 'error'; error: ApiError }
  | { status: 'gate'; gate: Gate }
  | { status: 'ok'; items: PassportSummary[] };

function isGate(value: { status: string }): value is Gate {
  return value.status === 'UNAVAILABLE' || value.status === 'IDENTITY_UNAVAILABLE';
}

export function downloadPassportJson(record: EvidencePassport): void {
  // The export is the canonical record as stored.
  const blob = new Blob([JSON.stringify(record, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${record.change.key}-${record.id}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export function PassportReport({ record }: { record: EvidencePassport }) {
  return (
    <article className="passport-report" aria-label={`Evidence passport ${record.id}`}>
      <header>
        <h3>
          Evidence passport for {record.change.key}: {record.change.summary}
        </h3>
        <p>
          <StatusBadge tone={record.synthetic ? 'unknown' : 'info'}>
            {record.synthetic ? 'Synthetic' : 'Live'}
          </StatusBadge>{' '}
          {record.originLabel}
        </p>
        <p>
          Created {formatAbsolute(record.timestamps.createdAt)}. Change read{' '}
          {formatAbsolute(record.change.readAt)}. Schema version {record.schemaVersion}.
        </p>
        <p>
          Content hash (SHA-256): <code>{record.contentHash}</code>
        </p>
      </header>

      <section aria-label="Readiness verdict">
        <h4>Readiness verdict</h4>
        <StatusBadge tone={VERDICT_TONE[record.readiness.verdict] ?? 'unknown'}>
          {record.readiness.verdict}
        </StatusBadge>
        {record.readiness.reasons.length > 0 ? (
          <ul>
            {record.readiness.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        ) : null}
      </section>

      <section aria-label="Findings">
        <h4>Findings ({record.findings.length})</h4>
        <p>
          Analysis: {record.analysis.status}
          {record.analysis.notAssessedReason ? `. ${record.analysis.notAssessedReason}` : ''}. Pages
          read {record.analysis.pagesRead} of {record.analysis.pagesFound}
          {record.analysis.pagesSkipped > 0 ? `, ${record.analysis.pagesSkipped} not read` : ''}.
        </p>
        {record.findings.length === 0 ? (
          <p>No findings. This is not a statement of readiness.</p>
        ) : (
          <ul>
            {record.findings.map((f) => (
              <li key={f.id}>
                <StatusBadge tone={f.confidence === 'confirmed' ? 'warning' : 'suspected'}>
                  {f.confidence === 'confirmed' ? 'Confirmed' : 'Suspected'}
                </StatusBadge>{' '}
                {f.pageTitle}, step {f.stepOrder}: {f.explanation}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Runbook evidence">
        <h4>Runbook evidence</h4>
        {record.runbookEvidence.length === 0 ? (
          <p>No runbook pages were read.</p>
        ) : (
          record.runbookEvidence.map((p) => (
            <div key={p.pageId}>
              <p>
                <strong>{p.title}</strong> (page {p.pageId})
              </p>
              {p.quotedSteps.map((s) => (
                <blockquote key={s.order}>
                  Step {s.order}: {s.quote}
                </blockquote>
              ))}
            </div>
          ))
        )}
      </section>

      <section aria-label="Teamwork Graph coverage">
        <h4>Teamwork Graph coverage</h4>
        {record.teamworkGraph.status === 'not-assessed' ? (
          <p>Not assessed. {record.teamworkGraph.reason}</p>
        ) : (
          <ul>
            {Object.entries(record.teamworkGraph.sections).map(([name, s]) => (
              <li key={name}>
                {name}: {s.state}. {s.reason}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Rehearsals">
        <h4>Rehearsals ({record.rehearsals.length})</h4>
        {record.rehearsals.length === 0 ? <p>No rehearsal runs are included.</p> : null}
        <ul>
          {record.rehearsals.map((r) => (
            <li key={r.runId}>
              Run {r.runId} ({r.synthetic ? 'synthetic, modelled' : 'modelled on a simulated clock'}
              ): {r.outcome.metCount} of {r.outcome.totalCount} objectives met in{' '}
              {r.outcome.elapsedMinutes} simulated minutes. Replay hash{' '}
              <code>{r.replayHash.slice(0, 16)}</code>
              {r.replay ? '' : ' (inputs not kept: not replayable)'}
            </li>
          ))}
        </ul>
        {record.omittedRuns.length > 0 ? (
          <p>
            Not included: {record.omittedRuns.map((o) => `${o.runId} (${o.reason})`).join(', ')}
          </p>
        ) : null}
      </section>
    </article>
  );
}

export function EvidencePassportPage({
  issueKey,
  runIds,
  call = defaultCall,
}: {
  /** The selected change; without it, create is disabled. */
  issueKey?: string | null;
  runIds?: string[];
  call?: PassportCall;
}) {
  const [list, setList] = useState<ListState>({ status: 'loading' });
  const [open, setOpen] = useState<EvidencePassport | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<ApiError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [verification, setVerification] = useState<PassportVerification | null>(null);

  const [reloads, setReloads] = useState(0);

  useEffect(() => {
    let live = true;
    void call<ListPassportsResponse>('listPassports', issueKey ? { issueKey } : {}).then(
      (result) => {
        if (!live) return;
        if (!result.ok) setList({ status: 'error', error: result.error });
        else if (isGate(result.data)) setList({ status: 'gate', gate: result.data });
        else setList({ status: 'ok', items: result.data.passports });
      },
    );
    return () => {
      live = false;
    };
  }, [call, issueKey, reloads]);

  const load = () => {
    setList({ status: 'loading' });
    setReloads((n) => n + 1);
  };

  const create = async () => {
    if (!issueKey) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);
    const result = await call<CreatePassportResponse>('createPassport', {
      issueKey,
      ...(runIds && runIds.length > 0 ? { runIds } : {}),
    });
    setBusy(false);
    if (!result.ok) return setActionError(result.error);
    if (isGate(result.data)) return setNotice(result.data.detail);
    setOpen(result.data.passport);
    setVerification(null);
    load();
  };

  const openPassport = async (id: string) => {
    setActionError(null);
    setNotice(null);
    setVerification(null);
    const result = await call<GetPassportResponse>('getPassport', { id });
    if (!result.ok) return setActionError(result.error);
    if (result.data.status === 'OK') setOpen(result.data.passport);
    else if (result.data.status === 'NOT_FOUND')
      setNotice('This passport is not available to you.');
    else setNotice(result.data.detail);
  };

  const verify = async () => {
    if (!open) return;
    setBusy(true);
    setActionError(null);
    const result = await call<VerifyPassportResponse>('verifyPassport', { id: open.id });
    setBusy(false);
    if (!result.ok) return setActionError(result.error);
    if (result.data.status === 'OK') setVerification(result.data.verification);
    else if (result.data.status === 'NOT_FOUND')
      setNotice('This passport is not available to you.');
    else setNotice(result.data.detail);
  };

  return (
    <section className="passport-page" aria-label="Evidence passports">
      <h2>Evidence passports</h2>
      <p>
        A passport records what was read, found and rehearsed for one change, with a content hash
        you can re-check.
      </p>

      {list.status === 'gate' ? (
        <Notice tone="information" title="Passports are not available">
          <p>{list.gate.detail}</p>
        </Notice>
      ) : (
        <p>
          <Button variant="primary" isDisabled={!issueKey || busy} onClick={() => void create()}>
            {issueKey ? `Create passport for ${issueKey}` : 'Select a change to create a passport'}
          </Button>
        </p>
      )}

      {notice ? (
        <Notice tone="warning" title="Nothing was saved or shown">
          <p>{notice}</p>
        </Notice>
      ) : null}
      {actionError ? <ErrorPanel error={actionError} /> : null}

      {list.status === 'loading' ? <SkeletonRows rows={3} label="Loading passports" /> : null}
      {list.status === 'error' ? (
        <ErrorPanel error={list.error} onRetry={() => void load()} />
      ) : null}
      {list.status === 'ok' && list.items.length === 0 ? (
        <EmptyState title="No passports yet">
          <p>Create one for the selected change to record its evidence.</p>
        </EmptyState>
      ) : null}
      {list.status === 'ok' && list.items.length > 0 ? (
        <ul aria-label="Saved passports">
          {list.items.map((p) => (
            <li key={p.id}>
              <Button variant="secondary" spacing="compact" onClick={() => void openPassport(p.id)}>
                Open {p.changeKey} passport
              </Button>{' '}
              {formatAbsolute(p.createdAt)}, {p.findingCount} findings, {p.rehearsalCount}{' '}
              rehearsals, verdict {p.readiness}
              {p.synthetic ? ' (synthetic)' : ''}
            </li>
          ))}
        </ul>
      ) : null}

      {open ? (
        <div className="passport-open">
          <p>
            <Button variant="secondary" isDisabled={busy} onClick={() => void verify()}>
              Verify
            </Button>{' '}
            <Button variant="secondary" onClick={() => downloadPassportJson(open)}>
              Download JSON
            </Button>
          </p>
          {verification ? (
            <section aria-label="Verification result">
              <StatusBadge tone={VERIFY_TEXT[verification.result].tone}>
                {VERIFY_TEXT[verification.result].title}
              </StatusBadge>{' '}
              Content hash {verification.hashMatches ? 'matches' : 'does not match'}. Checked{' '}
              {formatAbsolute(verification.checkedAt)}.
              {verification.problems.length > 0 ? (
                <ul>
                  {verification.problems.map((p, i) => (
                    <li key={i}>{p}</li>
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}
          <PassportReport record={open} />
        </div>
      ) : null}
    </section>
  );
}
