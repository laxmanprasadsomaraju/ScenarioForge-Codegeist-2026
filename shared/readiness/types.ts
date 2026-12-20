/**
 * Recovery Readiness Gate: contract.
 *
 * A deterministic verdict for one Jira change, composed only from inputs the
 * app already reads (analysis findings, analysis coverage, saved rehearsal
 * history) plus ownership and security-control sources when one exists.
 *
 * Principles (CLAUDE.md hard rules):
 * - The deterministic engine owns the verdict; no AI input.
 * - Missing evidence or a failed check is "not assessed", never a pass.
 * - Ownership counts only from a verified recovery-owner record or an explicit
 *   declaration in the runbook being assessed (proposed D28: "declared, not
 *   identity-verified"). Teamwork Graph page roles, page creator/contributors
 *   and team membership are recorded but never count.
 */
import type { ChangeAnalysis } from '../analysis/types';
import type { RetestComparison } from '../simulation/types';
import type { RunbookDeclarations } from './declarations';

export type GateVerdict = 'READY' | 'NEEDS REVIEW' | 'BLOCKED' | 'UNKNOWN';

export type GateInputId = 'analysis' | 'evidence' | 'ownership' | 'rehearsal' | 'security';

/** Per-input outcome. `not-assessed` is never treated as clean. */
export type GateInputStatus = 'clean' | 'review' | 'blocking' | 'not-assessed';

export interface GateEvidenceRef {
  /** Short label of the source, e.g. the runbook title and step. */
  label: string;
  /** Verbatim excerpt when the source has one. */
  excerpt?: string;
  /** Relative link (Jira browse path or Confluence webui path) when known. */
  path?: string;
}

export interface GateInputResult {
  id: GateInputId;
  title: string;
  status: GateInputStatus;
  /** Deterministic one-line summary of what was found for this input. */
  summary: string;
  evidence: GateEvidenceRef[];
  /** The policy this input is judged against, in plain words. */
  policy?: string;
}

/** Ownership candidates. Only `recovery-owner-record` with `verified: true` counts. */
export type OwnershipSourceKind = 'recovery-owner-record' | 'twg-page-role' | 'team-membership';

export interface OwnershipCandidate {
  kind: OwnershipSourceKind;
  /** Non-identifying label of the source (never an account id, email or name). */
  sourceLabel: string;
  verified: boolean;
}

export type OwnershipInput =
  | { status: 'not-assessed'; reason: string }
  | {
      status: 'read';
      candidates: OwnershipCandidate[];
      /** Declarations parsed from every runbook read for this change. */
      runbooks?: RunbookDeclarations[];
    };

/** Latest saved rehearsal for this change, from the history index. */
export type RehearsalInput =
  | { status: 'not-assessed'; reason: string }
  | { status: 'none' }
  | {
      status: 'run-only';
      runId: string;
      completedAt: string;
      metCount: number;
      totalCount: number;
    }
  | {
      status: 'retest';
      retestId: string;
      completedAt: string;
      outcome: RetestComparison['outcome'];
    };

/**
 * A security-control source: a dedicated register (`read`, none wired today) or
 * explicit "controls preserved / bypassed" lines in the runbooks read (`runbooks`).
 */
export type SecurityInput =
  | { status: 'not-assessed'; reason: string }
  | { status: 'read'; sourceLabel: string; failingControls: string[] }
  | { status: 'runbooks'; runbooks: RunbookDeclarations[] };

export type AnalysisInput =
  { status: 'ok'; analysis: ChangeAnalysis } | { status: 'failed'; reason: string };

export interface GateInputs {
  issueKey: string;
  analysis: AnalysisInput;
  ownership: OwnershipInput;
  rehearsal: RehearsalInput;
  security: SecurityInput;
}

export interface ReadinessGateResult {
  issueKey: string;
  verdict: GateVerdict;
  /** Why the verdict is what it is, most severe first. */
  reasons: string[];
  inputs: GateInputResult[];
  /** Inputs that were not assessed; each one blocks READY. */
  uncertainty: { input: GateInputId; title: string; reason: string }[];
  recommendedActions: string[];
  /** Exactly what is still missing for READY; empty only when the verdict is READY. */
  missingForReady?: string[];
  evaluatedAt: string;
  /** Always false: no AI contributes to the gate. */
  aiAssisted: false;
}

/* Resolver contract: `getReadinessGate` */

export interface GetReadinessGateRequest {
  issueKey: string;
}

export type GetReadinessGateResponse = ReadinessGateResult;
