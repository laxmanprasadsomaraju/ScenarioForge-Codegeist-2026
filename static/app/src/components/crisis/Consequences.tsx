import type { EvidenceReference } from '@shared/domain/types';
import type { ModelledConsequence, RoleView } from '@shared/crisis/types';
import { StatusBadge, type StatusTone } from '../Badge';
import { OBJECTIVE_LABEL } from '../simulation/Objectives';
import { sourcePath } from '../readiness/ImpactPath';
import { useSite } from '../../lib/site';
import { formatAbsolute } from '../../lib/format';
import { namer } from './parts';

// Same words as the solo rehearsal and debrief (Rehearsal.tsx, Debrief.tsx).
const ASSESSMENT: Record<ModelledConsequence['assessment'], { label: string; tone: StatusTone }> = {
  effective: { label: 'Effective', tone: 'success' },
  neutral: { label: 'Slow', tone: 'warning' },
  harmful: { label: 'Costly', tone: 'danger' },
};

const KIND_LABEL: Record<EvidenceReference['kind'], string> = {
  'jira-issue': 'Change record',
  'confluence-page': 'Runbook page',
  'jsm-service': 'Service record',
  'teamwork-graph': 'Teamwork Graph',
  'runbook-step': 'Runbook',
  'scenario-rule': 'Scenario rule',
};

/** "2 of 3 met, 1 missed": objective progress in one line, from the engine's verdicts. */
export function ObjectiveSummary({ view }: { view: RoleView }) {
  const total = view.objectives.length;
  const met = view.objectives.filter((o) => o.progress === 'met').length;
  const missed = view.objectives.filter((o) => o.progress === 'missed').length;
  return (
    <p className="crisis-progress num">
      {met} of {total} met{missed ? `, ${missed} missed` : ''}
      {total - met - missed ? `, ${total - met - missed} still open` : ''}
    </p>
  );
}

/**
 * Evidence, quoted verbatim, with a way back to the source. Only live sources
 * on this site link out; demo evidence says plainly it has no source to open.
 */
export function CrisisEvidenceList({ items }: { items: EvidenceReference[] }) {
  const { openInJira } = useSite();
  return (
    <ul className="evidence-list crisis-evidence">
      {items.map((e) => {
        const link = e.origin === 'live' ? sourcePath(e.url, e.kind) : null;
        return (
          <li key={e.id} className="evidence">
            <p className="crisis-evidence-head">
              <span className="evidence-kind">{KIND_LABEL[e.kind]}</span>
              <span className="evidence-title">{e.title}</span>
            </p>
            {e.excerpt ? <blockquote>{e.excerpt}</blockquote> : null}
            {link ? (
              <button
                type="button"
                className="issue-key hop-link"
                onClick={() => openInJira(link.path)}
              >
                Open {e.title} in {link.product}
              </button>
            ) : (
              <p className="source-nolink">
                {e.origin === 'live'
                  ? 'No link was returned for this source.'
                  : 'Synthetic demo source; there is nothing to open.'}
              </p>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function ConsequenceBody({
  consequence: c,
  view,
}: {
  consequence: ModelledConsequence;
  view: RoleView;
}) {
  const a = ASSESSMENT[c.assessment];
  return (
    <>
      <p className="consequence-meta">
        <StatusBadge tone={a.tone}>{a.label}</StatusBadge>
        <span className="num">
          T+{c.atMinute} to T+{c.endMinute} min
        </span>
        <span className="consequence-modelled">Modelled result, not observed</span>
      </p>
      <p>{c.narrative}</p>
      {c.objectiveChanges.length ? (
        <ul className="consequence-objectives" aria-label="Objective updates">
          {c.objectiveChanges.map((o) => (
            <li key={o.objectiveId}>
              {o.label}: {OBJECTIVE_LABEL[o.progress]}
            </li>
          ))}
        </ul>
      ) : (
        <p className="consequence-quiet">No objective changed.</p>
      )}
      <ConsequenceEvidence consequence={c} view={view} />
    </>
  );
}

function ConsequenceEvidence({
  consequence,
  view,
}: {
  consequence: ModelledConsequence;
  view: RoleView;
}) {
  const items = view.evidence.filter((e) => consequence.evidenceIds.includes(e.id));
  if (!items.length) return null;
  return (
    <details className="crisis-why">
      <summary>Why, from the evidence ({items.length})</summary>
      <CrisisEvidenceList items={items} />
    </details>
  );
}

/**
 * What the latest committed decision did, by the scenario's rules. Not a live
 * region: the room announcer already reads each commit once.
 */
export function LatestConsequence({ view }: { view: RoleView }) {
  const last = view.consequences.at(-1);
  if (!last) {
    return (
      <p className="region-body crisis-consequence-empty">
        No decision committed yet. The first commit starts the simulated clock moving.
      </p>
    );
  }
  return (
    <section
      className={`region outcome consequence consequence-${last.assessment}`}
      aria-labelledby="crisis-last-consequence"
      key={view.consequences.length}
    >
      <h3 id="crisis-last-consequence" className="section-title">
        What happened: {last.label}
      </h3>
      <ConsequenceBody consequence={last} view={view} />
    </section>
  );
}

/** Every commit in order, on the simulated clock, with who committed it (by seat). */
export function DecisionTrail({ view }: { view: RoleView }) {
  const name = namer(view);
  if (!view.consequences.length) {
    return <p className="region-body">Decisions appear here, with the time each was taken.</p>;
  }
  return (
    <ol className="crisis-trail" aria-label="Decisions taken">
      {view.consequences.map((c, i) => (
        <li key={`${i}-${c.decisionId}`} className={`crisis-trail-item trail-${c.assessment}`}>
          <p className="crisis-trail-head">
            <span className="crisis-event-time num">T+{c.atMinute}</span>
            <span className="crisis-trail-label">{c.label}</span>
            <StatusBadge tone={ASSESSMENT[c.assessment].tone}>
              {ASSESSMENT[c.assessment].label}
            </StatusBadge>
          </p>
          <p className="crisis-trail-meta">
            {c.stepTitle}. Committed by {name(c.actor)}
            {c.adopted ? ', adopting a proposal' : ''}.{' '}
            <time dateTime={c.at}>Recorded {formatAbsolute(c.at)}</time>
          </p>
        </li>
      ))}
    </ol>
  );
}
