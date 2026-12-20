import { useId, useMemo, useState } from 'react';
import type { ExerciseSession, SimulationScenario } from '@shared/domain/types';
import { applyDecision, evaluateSession, startSession } from '@shared/simulation/engine';
import { authBackupRetiredScenario } from '@shared/simulation/scenarios/authBackupRetired';
import {
  compileTwinScenario,
  FAILURE_MODE_LABELS,
  FAILURE_MODES,
  findPreset,
  resolveInjections,
  runTwin,
  TWIN_PRESETS,
  TWIN_SEED_MAX,
  type FailureMode,
  type TwinOutcome,
} from '@shared/simulation/twin';
import { api } from '../../lib/api';
import type { CompletedExercise } from '../../lib/exercises';
import { Button } from '../Button';
import { StatusBadge } from '../Badge';
import { SaveNote } from '../history/SaveNote';
import { outcomeOf, submissionFor, type SaveOutcome } from '../history/save';
import { ObjectiveList } from './Objectives';
import { Rehearsal } from './Rehearsal';
import { TimeRail } from './TimeRail';

type Phase =
  | { kind: 'setup' }
  | { kind: 'running'; scenario: SimulationScenario; session: ExerciseSession }
  | { kind: 'result'; outcome: TwinOutcome; completedAt: string };

function newId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `session-${Date.now().toString(36)}`;
}

function minuteText(minute: number | null, target: number | null): string {
  const at = minute === null ? 'never reached' : `T+${minute} min`;
  return target === null ? at : `${at} (target T+${target} min)`;
}

/**
 * Recovery digital twin: pick an MC-62 preset, toggle failure injections and
 * a seed, then play the branching rehearsal and see an objective score. Runs
 * use the same deterministic engine and history save path as every rehearsal.
 */
export function TwinSetup() {
  const uid = useId();
  const [presetId, setPresetId] = useState(TWIN_PRESETS[0]!.id);
  const [injections, setInjections] = useState<FailureMode[]>(TWIN_PRESETS[0]!.injections);
  const [seed, setSeed] = useState(TWIN_PRESETS[0]!.defaultSeed);
  const [phase, setPhase] = useState<Phase>({ kind: 'setup' });
  const [saved, setSaved] = useState<{ id: string; outcome: SaveOutcome } | null>(null);

  const preset = findPreset(presetId);
  const config = useMemo(() => ({ presetId, injections }), [presetId, injections]);

  const choosePreset = (id: string) => {
    const next = findPreset(id);
    setPresetId(id);
    setInjections(next.injections);
    setSeed(next.defaultSeed);
  };

  const toggle = (mode: FailureMode) =>
    setInjections((current) =>
      resolveInjections({
        presetId,
        injections: current.includes(mode) ? current.filter((m) => m !== mode) : [...current, mode],
      }),
    );

  const finish = (session: ExerciseSession) => {
    const outcome = runTwin(
      config,
      session.decisions.map((d) => d.decisionId),
      seed,
      { sessionId: session.id, startedAt: session.startedAt },
    );
    const completedAt = new Date().toISOString();
    const exercise: CompletedExercise = {
      scenario: outcome.scenario,
      // Twins have no remediation model, so a twin run cannot be retested.
      remediation: { scenarioId: outcome.scenario.id, baseVersion: 0, effects: {}, gaps: [] },
      session: outcome.session,
      evaluation: evaluateSession(outcome.scenario, outcome.session),
      completedAt,
    };
    setPhase({ kind: 'result', outcome, completedAt });
    save(exercise, outcome);
  };

  const save = (exercise: CompletedExercise, outcome: TwinOutcome) => {
    const id = exercise.session.id;
    setSaved({ id, outcome: { kind: 'saving' } });
    void api
      .saveRehearsalRun({
        source: {
          kind: 'demo',
          scenarioId: authBackupRetiredScenario.id,
          twin: { presetId: outcome.presetId, injections: outcome.injections, seed: outcome.seed },
        },
        submission: submissionFor(exercise),
      })
      .then(outcomeOf, () => ({
        kind: 'not-saved' as const,
        reason: 'The ScenarioForge backend did not answer.',
      }))
      .then((result) => setSaved((cur) => (cur?.id === id ? { id, outcome: result } : cur)));
  };

  const start = () => {
    const scenario = compileTwinScenario(config, seed);
    setPhase({
      kind: 'running',
      scenario,
      session: startSession(scenario, newId(), new Date().toISOString()),
    });
  };

  const playPresetPath = () => {
    const outcome = runTwin(config, [], seed, {
      sessionId: newId(),
      startedAt: new Date().toISOString(),
    });
    let session = outcome.session;
    for (const id of preset.presetPath) {
      if (session.status === 'completed') break;
      try {
        session = applyDecision(outcome.scenario, session, id);
      } catch {
        break;
      }
    }
    if (session.status === 'completed') finish(session);
    else setPhase({ kind: 'running', scenario: outcome.scenario, session });
  };

  if (phase.kind === 'running') {
    return (
      <section className="twin" aria-label="Digital twin run">
        <Rehearsal
          scenario={phase.scenario}
          session={phase.session}
          onDecide={(id) => {
            const next = applyDecision(phase.scenario, phase.session, id);
            if (next.status === 'completed') finish(next);
            else setPhase({ ...phase, session: next });
          }}
          onLeave={() => setPhase({ kind: 'setup' })}
        />
      </section>
    );
  }

  if (phase.kind === 'result') {
    const { outcome } = phase;
    const score = outcome.score!;
    return (
      <section className="twin region" aria-labelledby={`${uid}-result`}>
        <h2 id={`${uid}-result`} className="section-title">
          Digital twin score
        </h2>
        <p className="demo-note">
          Synthetic twin of MC-62. Every outcome is modelled by fixed rules on a simulated clock,
          not observed.
        </p>
        <p>
          <StatusBadge tone={score.passed ? 'success' : 'danger'}>
            {score.passed ? 'All objectives met' : 'Objectives missed'}
          </StatusBadge>{' '}
          {score.session.metCount} of {score.session.totalCount} objectives met.
        </p>
        <dl className="twin-score">
          <dt>Sign-in restored</dt>
          <dd>
            {minuteText(score.restoreMinute, score.restoreTarget)}:{' '}
            {score.restoreOnTime ? 'on time' : 'missed'}
          </dd>
          <dt>Stakeholders notified</dt>
          <dd>
            {minuteText(score.notifyMinute, score.notifyTarget)}:{' '}
            {score.notifiedOnTime ? 'on time' : 'missed'}
          </dd>
          <dt>Security controls</dt>
          <dd>{score.securityPreserved ? 'Preserved' : 'Bypassed'}</dd>
          <dt>Seed</dt>
          <dd>{outcome.seed}</dd>
          <dt>Replay hash</dt>
          <dd>
            <code data-testid="twin-replay-hash">{outcome.replayHash}</code>
          </dd>
        </dl>
        <ObjectiveList scenario={outcome.scenario} session={outcome.session} />
        <TimeRail scenario={outcome.scenario} session={outcome.session} />
        <SaveNote outcome={saved?.id === outcome.session.id ? saved.outcome : null} />
        <Button variant="primary" onClick={() => setPhase({ kind: 'setup' })}>
          Configure another twin run
        </Button>
      </section>
    );
  }

  return (
    <section className="twin region" aria-labelledby={`${uid}-title`}>
      <h2 id={`${uid}-title`} className="section-title">
        Recovery digital twin
      </h2>
      <p className="demo-note">
        Synthetic MC-62 twin (LegacyAuth retired, NimbusID secondary). Inject failures, choose a
        seed and play the branching rehearsal. Same settings, seed and decisions always give the
        same outcome.
      </p>
      <label htmlFor={`${uid}-preset`}>Preset</label>
      <select id={`${uid}-preset`} value={presetId} onChange={(e) => choosePreset(e.target.value)}>
        {TWIN_PRESETS.map((p) => (
          <option key={p.id} value={p.id}>
            {p.title}
          </option>
        ))}
      </select>
      <p>{preset.summary}</p>
      <fieldset>
        <legend>Failure injections</legend>
        {FAILURE_MODES.map((mode) => (
          <div key={mode}>
            <input
              type="checkbox"
              id={`${uid}-${mode}`}
              checked={injections.includes(mode)}
              onChange={() => toggle(mode)}
            />{' '}
            <label htmlFor={`${uid}-${mode}`}>{FAILURE_MODE_LABELS[mode].label}</label>
            <span className="field-help"> {FAILURE_MODE_LABELS[mode].detail}</span>
          </div>
        ))}
      </fieldset>
      <label htmlFor={`${uid}-seed`}>Seed</label>
      <input
        id={`${uid}-seed`}
        type="number"
        min={0}
        max={TWIN_SEED_MAX}
        step={1}
        value={seed}
        onChange={(e) => {
          const value = Number(e.target.value);
          if (Number.isInteger(value) && value >= 0 && value <= TWIN_SEED_MAX) setSeed(value);
        }}
      />
      <div className="twin-actions">
        <Button variant="primary" onClick={start}>
          Run twin
        </Button>{' '}
        <Button onClick={playPresetPath}>Play preset path</Button>
      </div>
    </section>
  );
}
