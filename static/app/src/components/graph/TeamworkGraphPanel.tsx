import type {
  IntelFilters,
  IntelProvenance,
  IntelRelKind,
  PersonTeams,
  SectionState,
} from '@shared/graph/twgIntelView';
import {
  ALL_INTEL_FILTERS,
  INTEL_PROVENANCE,
  INTEL_REL_KINDS,
  TEAMS_SHOWN_FIRST,
  applyIntelFilters,
  boundTeams,
  evidenceDetail,
  freshness,
  intelFilterCounts,
} from '@shared/graph/twgIntelView';
import { useCallback, useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import type { ApiResult } from '@shared/api';
import { changeNodeId } from '@shared/graph/build';
import { computeImpact } from '@shared/graph/impact';
import type { GraphCore, UnassessedLink } from '@shared/graph/types';
import type {
  GetTeamworkGraphRequest,
  TeamworkGraphPagesView,
  TwgViewStatus,
} from '@shared/graph/twgView';
import { TWG_VIEW_TEXT } from '@shared/graph/twgView';
import { StatusBadge, type StatusTone } from '../Badge';
import { Button } from '../Button';
import { ErrorPanel, Notice, SkeletonRows } from '../States';
import { recordTwgCheck } from '../../lib/sourceChecks';
import { ImpactGraphView } from './ImpactGraphView';
import { IntelFindings } from './IntelFindings';
import {
  SECTIONS,
  filterGraph,
  findingsOf,
  sectionCounts,
  type IntelFilter,
} from './intelSections';

/**
 * Teamwork Graph view: what Atlassian Teamwork Graph returns about the runbook
 * pages the readiness check reached (contributors, page owners, linked pages)
 * and, when configured, impacted Compass components. Read on demand as the
 * user. Exactly one of five plain statuses; `echo` is a small diagnostic line,
 * never a node. Never fixture data as a live connection, never a relationship
 * Teamwork Graph did not return, never a "recovery owner".
 */

export type TwgFetcher = (r: GetTeamworkGraphRequest) => Promise<ApiResult<TeamworkGraphPagesView>>;

/** Runbook pages the readiness check reached (at most 3), with their titles. */
export function runbookPagesOf(graph: GraphCore): Array<{ id: string; label: string }> {
  return graph.nodes
    .filter((n) => n.kind === 'runbook-page' && /^page:[0-9]{1,20}$/.test(n.id))
    .slice(0, 3)
    .map((n) => ({ id: n.id.slice('page:'.length), label: n.label }));
}

const STATUS_LABEL: Record<TwgViewStatus, string> = {
  connected: 'Connected',
  'connected-empty': 'Connected, no relationships found',
  'permission-required': 'Permission required',
  'not-connected': 'Not connected',
  unavailable: 'Temporarily unavailable',
};
const STATUS_TONE: Record<TwgViewStatus, StatusTone> = {
  connected: 'info',
  'connected-empty': 'unknown',
  'permission-required': 'warning',
  'not-connected': 'unknown',
  unavailable: 'danger',
};
const CONNECTIVITY_TEXT = {
  ok: 'Connectivity check (echo) passed.',
  failed: 'Connectivity check (echo) failed.',
  'not-run': 'Connectivity check not run.',
} as const;
const REL_LABEL: Partial<Record<string, string>> = {
  'page-has-contributor': 'Document contributor',
  'page-has-owner': 'Confluence page owner',
  'page-links-page': 'Related documentation',
  'change-impacts-service': 'Impacted by',
  'team-owns-service': 'Owning team (Compass)',
  'page-has-creator': 'Page creator',
  'change-links-pull-request': 'Linked pull request',
  'change-links-deployment': 'Linked deployment',
  'change-links-design': 'Linked design',
  'person-in-team': 'Team member',
  'person-assigned-work': 'Assigned work item',
};

const SECTION_LABEL: Record<IntelFilter, string> = {
  all: 'All evidence',
  documentation: 'Documentation',
  engineering: 'Engineering work',
  people: 'People and teams',
};
const STATE_WORD: Record<SectionState['state'], string> = {
  results: 'Relationships returned',
  partial: 'Connected with partial results',
  'no-results': 'No relationships returned',
  'not-queried': 'Not queried',
  'permission-required': 'Permission required',
  unavailable: 'Temporarily unavailable',
};

/** Section states, if this build's view carries them (older builds do not). */
function statesOf(
  view: unknown,
): Partial<Record<Exclude<IntelFilter, 'all'>, SectionState>> | null {
  const v = (view as { sectionStates?: unknown } | null)?.sectionStates;
  return typeof v === 'object' && v !== null
    ? (v as Partial<Record<Exclude<IntelFilter, 'all'>, SectionState>>)
    : null;
}

/** Why a section can be empty; never implies the work or pages do not exist. */
export const ENGINEERING_EMPTY_TEXT =
  'No relationships returned. Linked pull requests, deployments and designs appear only when the site has GitHub/Bitbucket/GitLab, a deployment integration or Figma for Jira connected.';
export const DOCUMENTATION_EMPTY_TEXT =
  'No relationships returned. Linked Confluence pages appear only when the runbook links to other pages and you can view them; an empty answer does not mean the runbook has no related documentation.';

const EMPTY_TEXT: Record<Exclude<IntelFilter, 'all'>, string> = {
  documentation: DOCUMENTATION_EMPTY_TEXT,
  engineering: ENGINEERING_EMPTY_TEXT,
  people: 'No people or teams returned.',
};

/** Empty-section line: the server state when it explains more, the honest reason when it is plain "no results". */
function emptyLine(s: Exclude<IntelFilter, 'all'>, state: SectionState | undefined): string {
  if (!state) return EMPTY_TEXT[s];
  if (state.state === 'no-results' && s !== 'people') return EMPTY_TEXT[s];
  return `${STATE_WORD[state.state]}. ${state.reason}`;
}

type State =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'ready'; view: TeamworkGraphPagesView };

export function TeamworkGraphPanel({
  changeKey,
  fetcher,
  recovery,
  now = Date.now,
}: {
  changeKey: string;
  fetcher: TwgFetcher;
  /** The Recovery Impact graph: which runbook pages to ask about, and their titles. */
  recovery: GraphCore;
  /** Clock for the "retrieved … ago" indicator (tests pass a fixed one). */
  now?: () => number;
}) {
  const pages = useMemo(() => runbookPagesOf(recovery), [recovery]);
  const pageKey = pages.map((p) => p.id).join(',');
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    fetcher({ issueKey: changeKey, pageIds: pageKey ? pageKey.split(',') : [] })
      .then((r) => {
        if (!live) return;
        // Settings shows what was verified here (status only, no data).
        if (r.ok) {
          recordTwgCheck({
            status: r.data.status,
            connectivity: r.data.connectivity,
            at: new Date().toISOString(),
          });
        }
        setState(
          r.ok ? { kind: 'ready', view: r.data } : { kind: 'error', message: r.error.message },
        );
      })
      .catch(
        () => live && setState({ kind: 'error', message: 'Teamwork Graph could not be reached.' }),
      );
    return () => {
      live = false;
    };
  }, [changeKey, fetcher, attempt, pageKey]);
  const again = useCallback(() => {
    setState({ kind: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  if (state.kind === 'loading') return <SkeletonRows rows={3} label="Reading Teamwork Graph" />;
  if (state.kind === 'error') {
    return (
      <ErrorPanel error={{ code: 'UPSTREAM_ERROR', message: state.message }} onRetry={again} />
    );
  }
  return <TeamworkGraphResult view={withTitles(state.view, pages)} onAgain={again} now={now} />;
}

/** Runbook page nodes take their titles from the readiness check (same page ids). */
function withTitles(
  view: TeamworkGraphPagesView,
  pages: Array<{ id: string; label: string }>,
): TeamworkGraphPagesView {
  if (!view.graph) return view;
  const title = new Map(pages.map((p) => [`page:${p.id}`, p.label]));
  return {
    ...view,
    graph: {
      ...view.graph,
      nodes: view.graph.nodes.map((n) =>
        n.kind === 'runbook-page' && title.has(n.id) ? { ...n, label: title.get(n.id)! } : n,
      ),
    },
  };
}

function TeamworkGraphResult({
  view,
  onAgain,
  now,
}: {
  view: TeamworkGraphPagesView;
  onAgain: () => void;
  now: () => number;
}) {
  const synthetic = view.origin === 'demo';
  const findings = useMemo(() => findingsOf(view), [view]);
  const [section, setSection] = useState<IntelFilter>('all');
  const [filters, setFilters] = useState<IntelFilters>(ALL_INTEL_FILTERS);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const sectionGraph = useMemo(
    () => (view.graph ? filterGraph(view.graph, section) : null),
    [view, section],
  );
  const bounded = useMemo(
    () => (sectionGraph ? boundTeams(applyIntelFilters(sectionGraph, filters), expanded) : null),
    [sectionGraph, filters, expanded],
  );
  const shown = bounded?.graph ?? null;
  // Not assessed links the chips hide are still true: they are listed, never dropped.
  const hiddenGaps = useMemo(() => {
    if (!sectionGraph || !shown) return [];
    const kept = new Set(shown.unassessed.map(gapId));
    return sectionGraph.unassessed.filter((u) => !kept.has(gapId(u)));
  }, [sectionGraph, shown]);
  const toggleExpanded = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const readAt = now();
  const impact = useMemo(() => {
    if (!shown) return null;
    const r = computeImpact(shown, changeNodeId(view.changeKey));
    return r.status === 'ok' ? r : null;
  }, [shown, view.changeKey]);

  return (
    <div className="twg-panel">
      <p className="twg-status" role="status">
        <StatusBadge tone={STATUS_TONE[view.status]}>
          {synthetic
            ? `Synthetic preview: ${STATUS_LABEL[view.status]}`
            : STATUS_LABEL[view.status]}
        </StatusBadge>{' '}
        {view.status === 'connected' ? view.detail : TWG_VIEW_TEXT[view.status]}
      </p>
      {synthetic ? (
        <Notice tone="warning" title="Not a live Teamwork Graph read">
          <p>This is a local preview fixture. Nothing here came from Atlassian Teamwork Graph.</p>
        </Notice>
      ) : null}
      {view.status !== 'connected' ? (
        <p className="region-body">
          {view.detail}
          {view.status === 'permission-required'
            ? ' An organization admin installs the app with Teamwork Graph read scopes.'
            : null}
        </p>
      ) : null}
      {view.status === 'connected' && view.graph ? (
        <>
          <p className="region-body">
            Contributors and page owners are people Teamwork Graph links to the runbook document.
            They are not verified recovery owners.
          </p>
          <IntelFindings findings={findings} />
          <SectionTabs
            changeKey={view.changeKey}
            graph={view.graph}
            states={statesOf(view)}
            value={section}
            onChange={setSection}
          />
          <div
            role="tabpanel"
            id={`twg-sections-${view.changeKey}-panel`}
            aria-labelledby={`twg-sections-${view.changeKey}-${section}`}
          >
            <FilterChips graph={sectionGraph ?? view.graph} value={filters} onChange={setFilters} />
            {hiddenGaps.length > 0 ? (
              <div className="twg-hidden-notes" role="note">
                <p className="twg-diagnostic">Hidden by the current filters, still true:</p>
                <ul aria-label="Not assessed notes hidden by filters">
                  {hiddenGaps.map((u) => (
                    <li key={gapId(u)}>
                      {GAP_LABEL[u.expected]} not assessed. {u.reason}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <TeamBounds
              people={bounded?.people ?? []}
              expanded={expanded}
              onToggle={toggleExpanded}
            />
            {shown && impact ? (
              <ImpactGraphView graph={shown} impact={impact} risk={false} name="Teamwork Graph" />
            ) : shown ? (
              <p className="twg-diagnostic">No relationships match the current filters.</p>
            ) : null}
            <h4 className="impact-text-title">The same relationships as text</h4>
            <TwgTextList graph={shown ?? view.graph} />
          </div>
          <SectionFreshness states={statesOf(view)} fallback={view.retrievedAt} now={readAt} />
        </>
      ) : null}
      <p className="twg-diagnostic">{CONNECTIVITY_TEXT[view.connectivity]}</p>
      <p className="twg-source">
        Source: Atlassian Teamwork Graph, read as you
        {view.retrievedAt
          ? ` at ${new Date(view.retrievedAt).toISOString().slice(11, 16)} UTC`
          : ''}
        . ScenarioForge findings are in the Recovery Impact view; nothing here changes them.
      </p>
      <p className="twg-diagnostic" aria-label="Freshness">
        {view.retrievedAt
          ? `Retrieved ${freshness(view.retrievedAt, readAt).label}${freshness(view.retrievedAt, readAt).stale ? '; this may be out of date, refresh to read again' : ''}.`
          : 'Retrieval time not recorded.'}
      </p>
      <div>
        <Button spacing="compact" onClick={onAgain} aria-label="Refresh Teamwork Graph">
          Refresh
        </Button>
      </div>
    </div>
  );
}

/** Every Teamwork Graph relationship as a sentence, grouped by runbook page or component. */
function TwgTextList({ graph: g }: { graph: GraphCore }) {
  const label = (id: string) => {
    const n = g.nodes.find((x) => x.id === id);
    if (!n) return 'Unnamed';
    return n.origin === 'demo' && !n.label.startsWith('[DEMO]') ? `[DEMO] ${n.label}` : n.label;
  };
  // The change and people are roots only for what Teamwork Graph linked to them directly.
  const OWN: Partial<Record<string, (k: string) => boolean>> = {
    change: (k) => k.startsWith('change-links-'),
    person: (k) => k.startsWith('person-'),
  };
  const relsOf = (id: string, kind: string) =>
    g.edges.filter(
      (e) =>
        e.source === 'teamwork-graph' &&
        (OWN[kind] ? e.from === id && OWN[kind]!(e.kind) : e.from === id || e.to === id),
    );
  const roots = g.nodes.filter(
    (n) =>
      n.kind === 'runbook-page' ||
      n.kind === 'service' ||
      (OWN[n.kind] !== undefined && relsOf(n.id, n.kind).length > 0),
  );
  return (
    <ul>
      {roots.map((root) => {
        const rels = relsOf(root.id, root.kind);
        const gaps = g.unassessed.filter((u) => u.from === root.id);
        return (
          <li key={root.id}>
            <strong>{label(root.id)}</strong>
            <ul>
              {rels.map((e) => (
                <li key={e.id}>
                  {REL_LABEL[e.kind] ?? e.kind}: {label(e.from === root.id ? e.to : e.from)}
                  <EvidenceDetails
                    detail={{
                      ...evidenceDetail(e, g),
                      relationship: REL_LABEL[e.kind] ?? e.kind,
                      target: label(e.from === root.id ? e.to : e.from),
                    }}
                  />
                </li>
              ))}
              {gaps.map((u, i) => (
                <li key={`gap-${i}`}>Not assessed: {u.reason}</li>
              ))}
            </ul>
          </li>
        );
      })}
    </ul>
  );
}

/** Segmented control over the evidence sections (same tab pattern as the graph views). */
function SectionTabs({
  changeKey,
  graph,
  states,
  value,
  onChange,
}: {
  changeKey: string;
  graph: GraphCore;
  /** Per-section state from the server, when the build sends it. */
  states: Partial<Record<Exclude<IntelFilter, 'all'>, SectionState>> | null;
  value: IntelFilter;
  onChange: (s: IntelFilter) => void;
}) {
  const counts = sectionCounts(graph);
  const filled = SECTIONS.filter((s) => counts[s] > 0);
  const empty = SECTIONS.filter((s) => counts[s] === 0);
  const tabs: IntelFilter[] = ['all', ...filled];
  const total = filled.reduce((n, s) => n + counts[s], 0);
  const baseId = `twg-sections-${changeKey}`;
  const choose = (next: IntelFilter) => {
    onChange(next);
    document.getElementById(`${baseId}-${next}`)?.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const i = Math.max(0, tabs.indexOf(value));
      const j =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? tabs.length - 1
            : (i + (e.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
      choose(tabs[j]!);
    }
  };
  return (
    <div className="twg-sections">
      <div className="graph-tabs" role="tablist" aria-label="Evidence section">
        {tabs.map((t) => (
          <button
            key={t}
            id={`${baseId}-${t}`}
            type="button"
            role="tab"
            className="graph-tab"
            aria-selected={value === t}
            aria-controls={`${baseId}-panel`}
            tabIndex={value === t ? 0 : -1}
            onClick={() => choose(t)}
            onKeyDown={onKey}
          >
            {SECTION_LABEL[t]} <span className="twg-count">{t === 'all' ? total : counts[t]}</span>
          </button>
        ))}
      </div>
      {empty.length > 0 ? (
        <ul className="twg-section-states" aria-label="Sections without relationships">
          {empty.map((s) => (
            <li key={s}>
              <strong>{SECTION_LABEL[s]}:</strong> {emptyLine(s, states?.[s])}
            </li>
          ))}
        </ul>
      ) : null}
      {filled
        .filter((s) => states?.[s]?.state === 'partial')
        .map((s) => (
          <p key={s} className="twg-diagnostic">
            {SECTION_LABEL[s]}: connected with partial results. {states![s]!.reason}
          </p>
        ))}
    </div>
  );
}

const gapId = (u: UnassessedLink) => `${u.from}|${u.expected}|${u.source}`;

const GAP_LABEL: Record<UnassessedLink['expected'], string> = {
  'linked-page': 'Linked pages',
  service: 'Impacted component',
  team: 'Teams',
  contributor: 'Contributors',
  owner: 'Page owners',
  creator: 'Page creator',
  'work-item': 'Assigned work',
  'pull-request': 'Pull requests',
  deployment: 'Deployments',
  design: 'Designs',
};
const KIND_CHIP: Record<IntelRelKind, string> = {
  documentation: 'Documentation',
  people: 'People',
  teams: 'Teams',
  engineering: 'Engineering',
};
const PROVENANCE_CHIP: Record<IntelProvenance, string> = {
  observed: 'Observed',
  inferred: 'Inferred',
  'not-assessed': 'Not assessed',
};
const utc = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isFinite(t)
    ? `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`
    : 'not recorded';
};

/** Toggle chips (aria-pressed buttons, so Tab and Space/Enter work natively). */
function FilterChips({
  graph,
  value,
  onChange,
}: {
  graph: GraphCore;
  value: IntelFilters;
  onChange: (f: IntelFilters) => void;
}) {
  const counts = intelFilterCounts(graph);
  const toggle = <T,>(set: ReadonlySet<T>, item: T): Set<T> => {
    const next = new Set(set);
    if (next.has(item)) next.delete(item);
    else next.add(item);
    return next;
  };
  return (
    <div className="twg-filters">
      <div role="group" aria-label="Filter by relationship kind" className="twg-chip-row">
        {INTEL_REL_KINDS.map((k) => (
          <button
            key={k}
            type="button"
            className="twg-chip"
            aria-pressed={value.kinds.has(k)}
            onClick={() => onChange({ ...value, kinds: toggle(value.kinds, k) })}
          >
            {KIND_CHIP[k]} <span className="twg-count">{counts[k]}</span>
          </button>
        ))}
      </div>
      <div role="group" aria-label="Filter by provenance" className="twg-chip-row">
        {INTEL_PROVENANCE.map((p) => (
          <button
            key={p}
            type="button"
            className="twg-chip"
            aria-pressed={value.provenance.has(p)}
            onClick={() => onChange({ ...value, provenance: toggle(value.provenance, p) })}
          >
            {PROVENANCE_CHIP[p]} <span className="twg-count">{counts[p]}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/** Per-person team collapse. Only hides rows already read; never fetches more. */
function TeamBounds({
  people,
  expanded,
  onToggle,
}: {
  people: PersonTeams[];
  expanded: ReadonlySet<string>;
  onToggle: (personId: string) => void;
}) {
  const long = people.filter((p) => p.returned > TEAMS_SHOWN_FIRST);
  if (long.length === 0) return null;
  return (
    <ul className="twg-team-bounds" aria-label="Teams per person">
      {long.map((p) => {
        const open = expanded.has(p.personId);
        return (
          <li key={p.personId}>
            {p.label}: {p.shown} shown of {p.returned} teams returned. ScenarioForge does not fetch
            more.{' '}
            <Button spacing="compact" aria-expanded={open} onClick={() => onToggle(p.personId)}>
              {open
                ? `Show first ${TEAMS_SHOWN_FIRST} teams`
                : `Show ${p.returned - p.shown} more teams`}
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

/** Evidence for one relationship: query, input node, time, provenance, ownership caveat. */
function EvidenceDetails({
  detail: d,
}: {
  detail: ReturnType<typeof evidenceDetail> & { relationship: string; target: string };
}) {
  return (
    <details className="twg-evidence">
      <summary>Evidence</summary>
      <dl>
        <dt>Query</dt>
        <dd>{d.query}</dd>
        <dt>Input node</dt>
        <dd>{d.inputLabel}</dd>
        <dt>Retrieved at</dt>
        <dd>{d.retrievedAt ? utc(d.retrievedAt) : 'not recorded'}</dd>
        <dt>Relationship</dt>
        <dd>{d.relationship}</dd>
        <dt>Source</dt>
        <dd>
          {d.query === 'ScenarioForge readiness check' ? 'ScenarioForge' : 'From Teamwork Graph'}
        </dd>
        <dt>Provenance</dt>
        <dd>
          {PROVENANCE_CHIP[d.provenance]}
          {d.synthetic ? ', synthetic demo data' : ''}
        </dd>
        {d.url ? (
          <>
            <dt>Link</dt>
            <dd>
              <a href={d.url} target="_blank" rel="noreferrer noopener">
                Open {d.target} (new tab)
              </a>
            </dd>
          </>
        ) : null}
        {d.notOwnership ? (
          <>
            <dt>Ownership</dt>
            <dd>{d.notOwnership}</dd>
          </>
        ) : null}
      </dl>
    </details>
  );
}

/** "Retrieved at" per section with an age, from the section state or the view's time. */
function SectionFreshness({
  states,
  fallback,
  now,
}: {
  states: Partial<Record<Exclude<IntelFilter, 'all'>, SectionState>> | null;
  fallback: string | undefined;
  now: number;
}) {
  if (!states) return null;
  return (
    <ul className="twg-freshness" aria-label="Retrieved at per section">
      {SECTIONS.filter((s) => states[s]).map((s) => {
        const at = states[s]!.retrievedAt ?? fallback;
        const f = freshness(at, now);
        return (
          <li key={s}>
            {SECTION_LABEL[s]}:{' '}
            {at ? `retrieved ${utc(at)} (${f.label})` : 'retrieval time not recorded'}
            {f.stale ? <span className="twg-stale"> may be out of date</span> : null}
          </li>
        );
      })}
    </ul>
  );
}
