import type { EvidenceReference } from '../domain/types';
import { applyDecision, currentStep, objectiveProgress, startSession } from '../simulation/engine';
import { PROPOSER_ROLES } from './room';
import type {
  CommunicationKind,
  CrisisRole,
  CrisisRoomState,
  ModelledConsequence,
  ParticipantAlias,
  RoleView,
} from './types';

/**
 * Role-scoped views. The server builds one per caller; the browser never
 * receives the full room (invite hashes, other roles' evidence).
 *
 * Evidence scoping is about focus, not secrecy from teammates: every role can
 * see the situation, objectives, timeline and communications. Only the
 * commander sees all evidence, because only the commander commits.
 */
export const ROLE_EVIDENCE: Record<CrisisRole, readonly EvidenceReference['kind'][]> = {
  'incident-commander': [
    'jira-issue',
    'confluence-page',
    'jsm-service',
    'teamwork-graph',
    'runbook-step',
    'scenario-rule',
  ],
  'engineering-responder': [
    'jira-issue',
    'runbook-step',
    'jsm-service',
    'teamwork-graph',
    'scenario-rule',
  ],
  'security-responder': ['jira-issue', 'confluence-page', 'runbook-step', 'scenario-rule'],
  'communications-lead': ['jsm-service', 'scenario-rule'],
  observer: [],
};

/**
 * The committed decisions with what the scenario's rules say happened.
 * Replays the authoritative session one decision at a time through the
 * engine, so objective changes are the engine's, never recomputed here.
 */
export function modelledConsequences(
  state: CrisisRoomState,
  alias: ParticipantAlias,
  visibleEvidence: ReadonlySet<string>,
): ModelledConsequence[] {
  const { session, scenario } = state;
  if (!session) return [];
  let replay = startSession(scenario, session.id, session.startedAt);
  const out: ModelledConsequence[] = [];
  for (const committed of state.decisions) {
    const before = replay;
    const step = scenario.steps[committed.stepId];
    const decision = step?.decisions.find((d) => d.id === committed.decisionId);
    // A rebuilt room always matches its scenario; stop rather than guess if not.
    if (!step || !decision) break;
    replay = applyDecision(scenario, before, committed.decisionId);
    const objectiveChanges = scenario.objectives.flatMap((o) => {
      const was = objectiveProgress(o, before);
      const now = objectiveProgress(o, replay);
      return was === now ? [] : [{ objectiveId: o.id, label: o.label, progress: now }];
    });
    out.push({
      stepId: step.id,
      stepTitle: step.title,
      decisionId: decision.id,
      label: decision.label,
      actor: alias(committed.actor),
      adopted: committed.proposalId !== null,
      atMinute: committed.atMinute,
      endMinute: committed.atMinute + decision.consequence.minutes,
      narrative: decision.consequence.narrative,
      assessment: decision.consequence.assessment,
      objectiveChanges,
      evidenceIds: decision.consequence.evidenceIds.filter((id) => visibleEvidence.has(id)),
      at: committed.at,
    });
  }
  return out;
}

export type ViewResult = { ok: true; view: RoleView } | { ok: false; reason: 'NOT_PARTICIPANT' };

export function roleView(
  state: CrisisRoomState,
  viewer: string,
  alias: ParticipantAlias,
): ViewResult {
  const me = state.participants.find((p) => p.accountId === viewer && p.active);
  if (!me) return { ok: false, reason: 'NOT_PARTICIPANT' };
  const { role } = me;
  const running = state.status === 'running';
  const step = state.session ? currentStep(state.scenario, state.session) : null;
  const isCommander = viewer === state.commander;
  const canPropose = running && PROPOSER_ROLES.includes(role);
  const canCommit = running && isCommander;
  const kinds = new Set(ROLE_EVIDENCE[role]);
  const evidence = state.scenario.evidence.filter((e) => kinds.has(e.kind));

  const communicate: CommunicationKind[] = [];
  if (role !== 'observer' && (running || state.status === 'debrief'))
    communicate.push('status-update');
  if (running && (role === 'incident-commander' || role === 'communications-lead')) {
    communicate.push('stakeholder-notice');
  }

  return {
    ok: true,
    view: {
      roomId: state.roomId,
      version: state.version,
      status: state.status,
      viewer: alias(viewer),
      role,
      commander: alias(state.commander),
      participants: state.participants.map(({ accountId, role: r, active }) => ({
        participantId: alias(accountId),
        role: r,
        active,
      })),
      step: step ? { id: step.id, title: step.title, situation: step.situation } : null,
      options:
        step && (canPropose || canCommit)
          ? step.decisions.map((d) => ({
              id: d.id,
              label: d.label,
              ...(d.detail ? { detail: d.detail } : {}),
            }))
          : [],
      evidence,
      objectives: state.scenario.objectives.map((o) => ({
        objectiveId: o.id,
        label: o.label,
        progress: state.session ? objectiveProgress(o, state.session) : 'pending',
      })),
      elapsedMinutes: state.session?.elapsedMinutes ?? 0,
      openProposals: state.proposals
        .filter((p) => p.status === 'open')
        .map(({ status: _status, proposer, ...rest }) => ({ ...rest, proposer: alias(proposer) })),
      decisions: state.decisions.map((d) => ({ ...d, actor: alias(d.actor) })),
      communications: state.communications.map((c) => ({ ...c, actor: alias(c.actor) })),
      consequences: modelledConsequences(state, alias, new Set(evidence.map((e) => e.id))),
      can: {
        propose: canPropose,
        commit: canCommit,
        communicate,
        manage: viewer === state.owner && state.status !== 'closed',
      },
    },
  };
}
