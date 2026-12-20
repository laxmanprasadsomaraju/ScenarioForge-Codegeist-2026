import { useState } from 'react';
import type { ExerciseSession, SimulationScenario } from '@shared/domain/types';
import { applyDecision, evaluateSession, startSession } from '@shared/simulation/engine';
import { buildRetest, compareRetest } from '@shared/simulation/retest';
import { buildDeepLink } from '@shared/links/deepLink';
import { Button } from '../components/Button';
import { useRehearsalSource } from '../lib/rehearsalSource';
import { useRouter } from '../lib/router';
import { LinkedRehearsal } from '../components/readiness/LinkedRehearsal';
import { RejectedLinkNotice } from '../components/readiness/LinkNotice';
import { useExercises, type CompletedExercise } from '../lib/exercises';
import { OriginBadge } from '../components/Badge';
import { OriginTag } from '../components/OriginTag';
import { PageHeader } from '../components/PageHeader';
import { Briefing } from '../components/simulation/Briefing';
import { Debrief } from '../components/simulation/Debrief';
import { Rehearsal } from '../components/simulation/Rehearsal';
import { TwinSetup } from '../components/simulation/TwinSetup';
import { SaveNote } from '../components/history/SaveNote';
import { saveCompleted, type SaveOutcome } from '../components/history/save';

/** The run a retest is compared against, plus the fixes approved for it. */
interface RetestOf {
  original: CompletedExercise;
  appliedRemediationIds: string[];
}

type Phase =
  | { kind: 'briefing'; returned?: boolean }
  | {
      kind: 'running';
      scenario: SimulationScenario;
      session: ExerciseSession;
      retestOf?: RetestOf;
    }
  | { kind: 'debrief'; exercise: CompletedExercise };

function newId(prefix: string): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${prefix}-${Date.now().toString(36)}`;
}

/**
 * A valid rehearsal link opens the linked check first; a rejected link shows
 * its notice above the default screen and applies nothing.
 */
export function SimulationsPage() {
  const { link } = useRouter();
  if (link.kind === 'link' && link.link.route === 'simulations') {
    // Keyed by the canonical link so back/forward between links starts each one afresh.
    return <LinkedRehearsal key={buildDeepLink(link.link)} link={link.link} />;
  }
  return (
    <>
      {link.kind === 'rejected' && link.route === 'simulations' ? (
        <RejectedLinkNotice link={link} />
      ) : null}
      <RehearsalScreen />
    </>
  );
}

function RehearsalScreen() {
  const [phase, setPhase] = useState<Phase>({ kind: 'briefing' });
  const { record } = useExercises();
  // History save of the latest completed run, keyed by its session id.
  const [saved, setSaved] = useState<{ id: string; outcome: SaveOutcome } | null>(null);
  const { source, selectDemo } = useRehearsalSource();
  const { scenario: baseScenario, remediation: remediationModel, provenance, analysis } = source;
  const workItemSource =
    analysis && provenance ? { analysis, findingId: provenance.findingId } : undefined;

  const run = (scenario: SimulationScenario, retestOf?: RetestOf) =>
    setPhase({
      kind: 'running',
      scenario,
      session: startSession(scenario, newId('session'), new Date().toISOString()),
      retestOf,
    });

  const start = () => run(baseScenario);

  // Fixes are approved inside this demo only; no Jira work item is created.
  const retest = (original: CompletedExercise, approvedIds: string[]) => {
    const scenario = buildRetest(
      original.scenario,
      original.session,
      approvedIds,
      remediationModel,
    );
    run(scenario, { original, appliedRemediationIds: approvedIds });
  };

  const decide = (
    scenario: SimulationScenario,
    session: ExerciseSession,
    decisionId: string,
    retestOf?: RetestOf,
  ) => {
    const next = applyDecision(scenario, session, decisionId);
    if (next.status !== 'completed') {
      setPhase({ kind: 'running', scenario, session: next, retestOf });
      return;
    }
    const exercise: CompletedExercise = {
      scenario,
      remediation: remediationModel,
      session: next,
      evaluation: evaluateSession(scenario, next),
      completedAt: new Date().toISOString(),
    };
    if (retestOf) {
      exercise.retest = {
        appliedRemediationIds: retestOf.appliedRemediationIds,
        original: retestOf.original,
        comparison: compareRetest(retestOf.original, exercise, remediationModel, {
          id: newId('retest'),
          comparedAt: exercise.completedAt,
        }),
      };
    }
    record(exercise);
    const id = next.id;
    setSaved({ id, outcome: { kind: 'saving' } });
    void saveCompleted(exercise, source).then((outcome) =>
      setSaved((current) => (current?.id === id ? { id, outcome } : current)),
    );
    setPhase({ kind: 'debrief', exercise });
  };

  const retesting = phase.kind === 'running' && phase.retestOf !== undefined;
  const title =
    phase.kind === 'debrief'
      ? phase.exercise.retest
        ? 'Retest report'
        : 'After-action report'
      : retesting
        ? 'Targeted retest'
        : 'Recovery rehearsal';

  // The report and the retest report have their own guides; everything before them is the rehearsal.
  const helpFor =
    phase.kind === 'debrief'
      ? phase.exercise.retest
        ? ({ guide: 'fixes', label: 'Help for the retest report' } as const)
        : ({ guide: 'report', label: 'Help for the after-action report' } as const)
      : ({ guide: 'rehearsals', label: 'Help for Rehearsals' } as const);

  return (
    <>
      <PageHeader
        title={title}
        lead={
          phase.kind === 'briefing'
            ? 'A short outage, played on a simulated clock, built from one change.'
            : baseScenario.title
        }
        aside={
          provenance ? (
            <OriginBadge origin="modelled">{`Modelled from ${provenance.changeKey}`}</OriginBadge>
          ) : (
            <OriginTag origin="demo" />
          )
        }
        help={helpFor}
      />
      {provenance ? (
        <div className="demo-note provenance-note">
          <p>
            Built from {provenance.confidence === 'confirmed' ? 'a confirmed' : 'a suspected'}{' '}
            finding on {provenance.changeKey}. The change text and runbook step are quoted from Jira
            and Confluence; every outcome is modelled by fixed rules, not observed.
          </p>
          {phase.kind === 'briefing' ? (
            <Button onClick={selectDemo}>Use the synthetic demo scenario instead</Button>
          ) : null}
        </div>
      ) : (
        <p className="demo-note">
          Synthetic scenario. To rehearse a real change, open Readiness checks and rehearse one of
          its findings.
        </p>
      )}
      {phase.kind === 'briefing' ? (
        <Briefing
          scenario={baseScenario}
          provenance={provenance}
          onStart={start}
          focusOnMount={phase.returned}
        />
      ) : null}
      {phase.kind === 'briefing' && !provenance ? <TwinSetup /> : null}
      {phase.kind === 'running' ? (
        <>
          {phase.retestOf ? (
            <p className="retest-note" role="note">
              Retest of your earlier run with {phase.retestOf.appliedRemediationIds.length} approved{' '}
              {phase.retestOf.appliedRemediationIds.length === 1 ? 'fix' : 'fixes'} applied. The
              same outage replays against the corrected recovery plan.
            </p>
          ) : null}
          <Rehearsal
            scenario={phase.scenario}
            session={phase.session}
            onDecide={(id) => decide(phase.scenario, phase.session, id, phase.retestOf)}
            onLeave={() => setPhase({ kind: 'briefing', returned: true })}
          />
        </>
      ) : null}
      {phase.kind === 'debrief' ? (
        <SaveNote outcome={saved?.id === phase.exercise.session.id ? saved.outcome : null} />
      ) : null}
      {phase.kind === 'debrief' ? (
        <Debrief
          scenario={phase.exercise.scenario}
          exercise={phase.exercise}
          onRunAgain={start}
          onRetest={(ids) => retest(phase.exercise, ids)}
          workItemSource={workItemSource}
        />
      ) : null}
    </>
  );
}
