import { createAuditRecord, replaySession, scenarioFingerprint } from '../simulation/replay';
import { passportHash, replayHashOf } from './build';
import type { EvidencePassport, PassportVerification } from './types';

/**
 * Recomputes the content hash and, for every rehearsal that kept its inputs,
 * re-runs the deterministic replay and compares the outcome hash.
 *
 * - mismatch: the hash or any replay differs (or a replay fails).
 * - not-replayable: the hash matches but at least one rehearsal has no inputs.
 * - verified: the hash matches and every rehearsal was replayed to the same
 *   outcome (or there are none). Never returned without recomputation.
 */
export function verifyPassport(record: EvidencePassport, checkedAt: string): PassportVerification {
  const problems: string[] = [];
  let hashMatches: boolean;
  try {
    hashMatches = passportHash(record) === record.contentHash;
  } catch {
    hashMatches = false;
  }
  if (!hashMatches) problems.push('The content hash does not match the record.');

  const rehearsals: PassportVerification['rehearsals'] = [];
  for (const r of Array.isArray(record.rehearsals) ? record.rehearsals : []) {
    if (!r.replay) {
      rehearsals.push({ runId: r.runId, result: 'not-replayable' });
      continue;
    }
    try {
      const { scenario, sessionId, startedAt, decisionIds } = r.replay;
      if (scenarioFingerprint(scenario) !== r.scenarioFingerprint) {
        throw new Error('scenario fingerprint differs');
      }
      const session = replaySession(scenario, decisionIds, sessionId, startedAt);
      const audit = createAuditRecord(scenario, session);
      if (replayHashOf(audit) === r.replayHash) {
        rehearsals.push({ runId: r.runId, result: 'replayed-match' });
      } else {
        rehearsals.push({ runId: r.runId, result: 'replayed-mismatch' });
        problems.push(`Rehearsal ${r.runId}: the replayed outcome differs from the stored one.`);
      }
    } catch {
      rehearsals.push({ runId: r.runId, result: 'replayed-mismatch' });
      problems.push(`Rehearsal ${r.runId}: the replay could not reproduce the stored outcome.`);
    }
  }

  const result: PassportVerification['result'] =
    !hashMatches || rehearsals.some((r) => r.result === 'replayed-mismatch')
      ? 'mismatch'
      : rehearsals.some((r) => r.result === 'not-replayable')
        ? 'not-replayable'
        : 'verified';
  return { result, hashMatches, rehearsals, problems, checkedAt };
}
