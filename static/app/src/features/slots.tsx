import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { readinessLinkPath } from '@shared/links/deepLink';
import type { ApiResult } from '@shared/api';
import type { CheckRehearsalDriftResponse, DriftAction } from '@shared/drift/types';
import type { ReadinessGraph } from '@shared/graph/types';
import { Button } from '../components/Button';
import { DriftWatch } from '../components/drift/DriftWatch';
import { HistoryDetail } from '../components/history/HistoryDetail';
import { SESSION_ID_PATTERN } from '../components/history/SessionId';
import { EmptyState, ErrorPanel, SkeletonRows } from '../components/States';
import { ImpactGraphView } from '../components/graph/ImpactGraphView';
import { TeamworkGraphPanel, type TwgFetcher } from '../components/graph/TeamworkGraphPanel';
import { explainChain, provenanceLabel } from '../components/graph/useChangeImpact';
import { changeNodeId } from '@shared/graph/build';
import { computeImpact } from '@shared/graph/impact';
import { api } from '../lib/api';
import type { FeatureSlots } from '../lib/features';
import { useRouter } from '../lib/router';
import { useSite } from '../lib/site';
import { useApi } from '../lib/useApi';

/**
 * Orchestrator wiring for the feature slots (Agent 5 mount points):
 * - `impactGraph`: Agent 2's bounded impact query under the Readiness impact path.
 * - `drift`: Agent 4's on-demand Recovery Drift Watch over the caller's own saved runs.
 * Neither invents data: every state comes from a resolver result.
 */

/**
 * The impact is computed here from the readiness graph the page already
 * loaded, with the same deterministic `computeImpact` the `getChangeImpact`
 * resolver runs on the server. The server would rebuild the same graph with a
 * second Jira and Confluence read; test/readinessGraph.test.ts proves the two
 * answers are equal for the same reads.
 */
function RecoveryImpactPanel({ changeKey, graph }: { changeKey: string; graph: ReadinessGraph }) {
  const result = useMemo(() => computeImpact(graph, changeNodeId(graph.changeKey)), [graph]);
  if (result.status !== 'ok') {
    return (
      <ErrorPanel
        error={{
          code: 'UNEXPECTED_RESPONSE',
          message: `The recovery impact of ${changeKey} could not be traced: ${result.detail}`,
        }}
      />
    );
  }
  const data = result;
  return (
    <section className="impact-query" aria-label="Recovery impact">
      <h3>Recovery paths this change reaches</h3>
      {/* A new graph (refresh) starts a fresh view: zoom, selection and focus reset. */}
      <ImpactGraphView key={`${graph.changeKey}:${graph.builtAt}`} graph={graph} impact={data} />
      {data.recoveryPaths.length === 0 ? (
        <p>No recovery path is reached from {data.changeKey} in the evidence read.</p>
      ) : (
        <>
          <h4 className="impact-text-title">The same paths as text</h4>
          <ol>
            {data.recoveryPaths.map((path) => (
              <li key={`${path.pageId}:${path.stepId ?? ''}`}>
                <p>
                  {provenanceLabel(path.confidence, path.origin)}
                  {path.suspected ? ', rests on a suspected finding' : ''}
                </p>
                <ul>
                  {explainChain(path.chain).map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ol>
        </>
      )}
      {data.notAssessed.length > 0 ? (
        <>
          <h3>Not assessed</h3>
          <ul>
            {data.notAssessed.map((u, i) => (
              <li key={i}>{u.reason}</li>
            ))}
          </ul>
        </>
      ) : null}
      <p>Teamwork Graph: not used in Recovery Impact. See the Teamwork Graph tab.</p>
      {data.truncated ? <p>The walk stopped at its bound; this list may be incomplete.</p> : null}
    </section>
  );
}

const fetchTeamworkGraph: TwgFetcher = (r) => api.getTeamworkGraph(r);
type GraphTab = 'recovery' | 'teamwork';
const TABS: Array<{ id: GraphTab; label: string }> = [
  { id: 'recovery', label: 'Recovery Impact' },
  { id: 'teamwork', label: 'Teamwork Graph' },
];

/**
 * Two views of the change. Recovery Impact (default) is ScenarioForge's own
 * evidence graph and never calls Teamwork Graph. Teamwork Graph is read only
 * when its tab is first opened, then kept while the page stays open.
 */
function ImpactGraphSlot({ changeKey, graph }: { changeKey: string; graph: ReadinessGraph }) {
  const [tab, setTab] = useState<GraphTab>('recovery');
  const [twgOpened, setTwgOpened] = useState(false);
  const baseId = `graph-tabs-${changeKey}`;
  const choose = (next: GraphTab) => {
    setTab(next);
    if (next === 'teamwork') setTwgOpened(true);
    document.getElementById(`${baseId}-${next}`)?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const i = TABS.findIndex((t) => t.id === tab);
      const j =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? TABS.length - 1
            : (i + (e.key === 'ArrowRight' ? 1 : -1) + TABS.length) % TABS.length;
      choose(TABS[j]!.id);
    }
  };
  return (
    <div className="graph-views">
      <div className="graph-tabs" role="tablist" aria-label="Graph view">
        {TABS.map((t) => (
          <button
            key={t.id}
            id={`${baseId}-${t.id}`}
            type="button"
            role="tab"
            className="graph-tab"
            aria-selected={tab === t.id}
            aria-controls={`${baseId}-${t.id}-panel`}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => choose(t.id)}
            onKeyDown={onKey}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${baseId}-recovery-panel`}
        aria-labelledby={`${baseId}-recovery`}
        hidden={tab !== 'recovery'}
      >
        <RecoveryImpactPanel changeKey={changeKey} graph={graph} />
      </div>
      <div
        role="tabpanel"
        id={`${baseId}-teamwork-panel`}
        aria-labelledby={`${baseId}-teamwork`}
        hidden={tab !== 'teamwork'}
      >
        {twgOpened ? (
          <TeamworkGraphPanel
            key={changeKey}
            changeKey={changeKey}
            fetcher={fetchTeamworkGraph}
            recovery={graph}
          />
        ) : null}
      </div>
    </div>
  );
}

function DriftScreen() {
  const { state: history, retry } = useApi(api.listRehearsalHistory);
  const [runId, setRunId] = useState<string | null>(null);
  const { navigatePath } = useRouter();
  const { openInJira } = useSite();
  const [retestFor, setRetestFor] = useState<string | null>(null);
  // After Back from the saved report, focus returns to the list heading.
  const listHeading = useRef<HTMLHeadingElement>(null);
  const [returning, setReturning] = useState(false);
  useEffect(() => {
    if (returning && retestFor === null && listHeading.current) {
      listHeading.current.focus();
      setReturning(false);
    }
  }, [returning, retestFor]);
  const noop = useCallback(() => {}, []);
  // Only a run id of the documented shape that the caller picked from their own list is sent.
  const validRunId = runId !== null && SESSION_ID_PATTERN.test(runId) ? runId : null;
  const load = useCallback(
    (): Promise<ApiResult<CheckRehearsalDriftResponse>> =>
      validRunId === null
        ? Promise.resolve({
            ok: false,
            error: { code: 'INVALID_REQUEST', message: 'Choose a saved rehearsal first.' },
          })
        : api.checkRehearsalDrift({ runId: validRunId }),
    [validRunId],
  );
  const onAction = useCallback(
    (action: DriftAction) => {
      switch (action.kind) {
        case 'rerun-analysis':
          navigatePath(readinessLinkPath(action.changeKey));
          return;
        case 'open-change':
          openInJira(action.url ?? `/browse/${action.changeKey}`);
          return;
        case 'open-runbook':
          openInJira(action.url ?? `/wiki/pages/viewpage.action?pageId=${action.pageId}`);
          return;
        case 'prepare-retest':
          // Open this run's saved report (where its retest starts), never another run.
          if (action.runId === validRunId) setRetestFor(action.runId);
          return;
      }
    },
    [navigatePath, openInJira, validRunId],
  );

  if (retestFor !== null) {
    return (
      <HistoryDetail
        target={{ kind: 'run', id: retestFor }}
        onBack={() => {
          setRetestFor(null);
          setReturning(true);
        }}
        onChecked={noop}
      />
    );
  }
  if (history.status === 'loading') {
    return <SkeletonRows rows={3} label="Loading your saved rehearsals" />;
  }
  if (history.status === 'error') {
    return <ErrorPanel error={history.error} onRetry={retry} />;
  }
  const data = history.data;
  if (data.status !== 'OK') {
    return (
      <EmptyState title="Saved rehearsals are not available">
        <p>{'detail' in data ? data.detail : 'History is not available in this environment.'}</p>
      </EmptyState>
    );
  }
  const runs = data.items
    .map((i) => i.run)
    .filter((r) => r.changeKey && SESSION_ID_PATTERN.test(r.id));
  if (runs.length === 0) {
    return (
      <EmptyState title="No rehearsal to check yet">
        <p>Drift is checked against a saved rehearsal built from a real finding.</p>
      </EmptyState>
    );
  }
  return (
    <>
      <h2 ref={listHeading} tabIndex={-1}>
        Choose a saved rehearsal
      </h2>
      <ul className="drift-runs">
        {runs.map((r) => (
          <li key={r.id}>
            <Button
              variant={r.id === runId ? 'primary' : 'secondary'}
              onClick={() => {
                setRunId(r.id);
                setRetestFor(null);
              }}
              aria-pressed={r.id === runId}
            >
              {r.changeKey}, {r.metCount} of {r.totalCount} met
            </Button>
          </li>
        ))}
      </ul>
      {validRunId ? <DriftWatch key={validRunId} load={load} onAction={onAction} /> : null}
    </>
  );
}

export const APP_SLOTS: FeatureSlots = {
  impactGraph: ImpactGraphSlot,
  drift: DriftScreen,
};
