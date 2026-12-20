import { useCallback, useEffect, useState } from 'react';
import type { ApiError, ApiResult, ListRehearsalHistoryResponse } from '@shared/api';
import type {
  ComparableRun,
  CompareRehearsalsResponse,
  ComparisonCell,
  DimensionChange,
  RehearsalComparison,
} from '@shared/comparison';
import { compareRehearsalRuns, improvementSummary, NOT_RECORDED } from '@shared/comparison';
import { Button } from '../Button';
import { EmptyState, ErrorPanel, Notice, SkeletonRows } from '../States';
import { formatAbsolute } from '../../lib/format';
import { api } from '../../lib/api';

/**
 * Rehearsal Comparison: any two saved runs side by side. Every figure comes
 * from the server's deterministic comparison; restoration times are modelled
 * on the simulated clock, not measured. Read-only.
 */

const CHANGE_WORD: Record<DimensionChange, string> = {
  better: 'Better',
  worse: 'Worse',
  unchanged: 'Unchanged',
  changed: 'Changed',
  'not-recorded': NOT_RECORDED,
  'not-comparable': 'Not comparable',
};

function Cell({ cell }: { cell: ComparisonCell }) {
  if (!cell.recorded) return <span className="comparison-missing">{NOT_RECORDED}</span>;
  return (
    <>
      <span>{cell.text}</span>
      {cell.items && cell.items.length > 0 ? (
        <ul className="comparison-items">
          {cell.items.map((item, i) => (
            <li key={`${i}-${item}`}>{item}</li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

type RunRef = Pick<ComparableRun, 'runId' | 'completedAt'>;

const runLabel = (r: RunRef, n: string) => `${n} run (${formatAbsolute(r.completedAt)})`;

/**
 * Two saved runs side by side. Pass full run records to compare them here,
 * or pass the server's `comparison` (then left/right only label the columns).
 */
export function RehearsalComparisonView({
  left: leftRun,
  right: rightRun,
  comparison: given,
}: {
  left: ComparableRun | RunRef;
  right: ComparableRun | RunRef;
  comparison?: RehearsalComparison;
}) {
  const comparison = given ?? compareRehearsalRuns(leftRun, rightRun);
  const left = runLabel(leftRun, 'First');
  const right = runLabel(rightRun, 'Second');
  const status = comparison.comparability?.status;
  return (
    <div className="compare">
      <p className="comparison-summary" aria-label="Improvement summary">
        {improvementSummary(comparison)}
      </p>
      {status === 'not-comparable' ? (
        <Notice tone="warning" title="Not like for like">
          <p>
            These runs differ in scenario, injected failures or assumptions, so restoration time,
            objectives and outcome are not compared. The values are still shown side by side.
          </p>
          <ul>
            {comparison.comparability!.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        </Notice>
      ) : status === undefined && comparison.sameScenario === false ? (
        <Notice tone="warning" title="Different scenarios">
          <p>These runs rehearsed different scenarios, so differences may not be like for like.</p>
        </Notice>
      ) : null}
      {status === 'runbook-fix' ? (
        <Notice tone="information" title="After the runbook fix">
          <p>
            Same base scenario and injected failures; the second run used the corrected runbook.
            Differences are modelled on the simulated clock and do not prove the fix in production.
          </p>
        </Notice>
      ) : null}
      <table className="compare-table">
        <caption className="visually-hidden">Two saved rehearsal runs, side by side</caption>
        <thead>
          <tr>
            <td />
            <th scope="col">{left}</th>
            <th scope="col">{right}</th>
            <th scope="col">Change</th>
          </tr>
        </thead>
        <tbody>
          {comparison.dimensions.map((d) => (
            <tr key={d.id}>
              <th scope="row">{d.label}</th>
              <td data-label={left}>
                <Cell cell={d.left} />
              </td>
              <td
                data-label={right}
                className={
                  d.change === 'better'
                    ? 'compare-better'
                    : d.change === 'worse'
                      ? 'compare-worse'
                      : undefined
                }
              >
                <Cell cell={d.right} />
              </td>
              <td data-label="Change">
                <strong>{CHANGE_WORD[d.change]}</strong> <span>{d.note}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="comparison-scope">
        Modelled, not measured: times are minutes on the simulated clock.
      </p>
    </div>
  );
}

export function RehearsalComparisonPage({
  listRuns = api.listRehearsalHistory,
  compare = api.compareRehearsals,
}: {
  listRuns?: () => Promise<ApiResult<ListRehearsalHistoryResponse>>;
  compare?: (req: {
    leftRunId: string;
    rightRunId: string;
  }) => Promise<ApiResult<CompareRehearsalsResponse>>;
}) {
  const [runs, setRuns] = useState<{ id: string; completedAt: string }[] | null>(null);
  const [listError, setListError] = useState<ApiError | string | null>(null);
  const [leftId, setLeftId] = useState('');
  const [rightId, setRightId] = useState('');
  const [result, setResult] = useState<CompareRehearsalsResponse | null>(null);
  const [compareError, setCompareError] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = useCallback((res: ApiResult<ListRehearsalHistoryResponse>) => {
    if (!res.ok) return setListError(res.error);
    if (res.data.status !== 'OK') return setListError('History could not be loaded.');
    const items = res.data.items.map((i) => ({ id: i.run.id, completedAt: i.run.completedAt }));
    setRuns(items);
    const [newest, older] = items;
    if (newest && older) {
      setLeftId(older.id);
      setRightId(newest.id);
    }
  }, []);
  const load = () => listRuns().then(apply, () => undefined);

  useEffect(() => {
    listRuns().then(apply, () => undefined);
  }, [listRuns, apply]);

  async function run() {
    setBusy(true);
    setCompareError(null);
    setResult(null);
    const res = await compare({ leftRunId: leftId, rightRunId: rightId });
    setBusy(false);
    if (!res.ok) setCompareError(res.error);
    else setResult(res.data);
  }

  if (listError) {
    return typeof listError === 'string' ? (
      <Notice tone="error" title="History could not be loaded">
        <p>{listError}</p>
      </Notice>
    ) : (
      <ErrorPanel
        error={listError}
        onRetry={() => {
          setListError(null);
          setRuns(null);
          void load();
        }}
      />
    );
  }
  if (!runs) return <SkeletonRows rows={3} label="Loading saved rehearsals" />;
  if (runs.length < 2) {
    return (
      <EmptyState title="Not enough saved rehearsals to compare">
        <p>Save at least two rehearsal runs, then compare them here.</p>
      </EmptyState>
    );
  }
  const label = (id: string) => {
    const r = runs.find((x) => x.id === id);
    return r ? `Run of ${formatAbsolute(r.completedAt)}` : id;
  };
  return (
    <section aria-label="Rehearsal comparison">
      <div className="comparison-pickers">
        <label>
          First run
          <select value={leftId} onChange={(e) => setLeftId(e.target.value)}>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {label(r.id)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Second run
          <select value={rightId} onChange={(e) => setRightId(e.target.value)}>
            {runs.map((r) => (
              <option key={r.id} value={r.id}>
                {label(r.id)}
              </option>
            ))}
          </select>
        </label>
        <Button onClick={() => void run()} isDisabled={busy || leftId === rightId}>
          Compare runs
        </Button>
      </div>
      {leftId === rightId ? <p>Pick two different runs.</p> : null}
      {busy ? <SkeletonRows rows={4} label="Comparing runs" /> : null}
      {compareError ? <ErrorPanel error={compareError} onRetry={() => void run()} /> : null}
      {result && result.status === 'OK' ? (
        <RehearsalComparisonView
          left={result.comparison.left}
          right={result.comparison.right}
          comparison={result.comparison}
        />
      ) : null}
      {result && result.status === 'RUN_UNAVAILABLE' ? (
        <Notice tone="error" title="A run could not be read">
          <p>
            The {result.side === 'left' ? 'first' : 'second'} run is unavailable ({result.reason}).
          </p>
        </Notice>
      ) : null}
      {result && result.status === 'SAME_RUN' ? <p>Pick two different runs.</p> : null}
    </section>
  );
}
