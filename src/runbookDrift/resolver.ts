import type { ChangeSubject, RunbookEvidence } from '../../shared/analysis/types';
import { MAX_RUNBOOKS_READ } from '../../shared/analysis/types';
import type { ApiResult } from '../../shared/api';
import { detectRunbookDrift } from '../../shared/runbookDrift';
import type { RunbookDriftReport, RunbookNotAssessed } from '../../shared/runbookDrift';
import type { AnalysisEngine } from '../analysis/analyzeChange';
import type { ConfluenceGateway } from '../confluence/client';
import { readRunbookEvidence, searchRunbooksForSubjects } from '../confluence/client';
import type { JiraIssueGateway } from '../jira/client';
import { getChangeEvidence } from '../jira/client';
import { parseAnalyzeChangeRequest, parseSubjectTerms } from '../validation';

/**
 * `getRunbookDrift`: read-only. Reads the change and its runbooks with the same
 * readers and engine as `analyzeChange` (as the calling user), then runs the
 * pure detector in shared/runbookDrift. Nothing is written to Jira, Confluence
 * or storage. Logging: none (no ids, names or content).
 */
export interface RunbookDriftDeps {
  jira: JiraIssueGateway;
  confluence: ConfluenceGateway;
  engine: Pick<AnalysisEngine, 'extractChangeSubjects' | 'searchTermsForSubjects'>;
  now?: () => Date;
}

const UNREAD = 'Found, but could not be read (limit, permission or error).';

export async function getRunbookDrift(
  deps: RunbookDriftDeps,
  payload: unknown,
): Promise<ApiResult<RunbookDriftReport>> {
  const parsed = parseAnalyzeChangeRequest(payload);
  if (!parsed.ok) {
    return { ok: false, error: { code: 'INVALID_REQUEST', message: parsed.message } };
  }
  const now = deps.now ?? (() => new Date());
  const changeResult = await getChangeEvidence(deps.jira, parsed.value.issueKey, now);
  if (!changeResult.ok) return changeResult;
  const change = changeResult.data;
  const checkedAt = now().toISOString();
  const subjects: ChangeSubject[] = deps.engine.extractChangeSubjects(change);

  const notAssessedOnly = (reason: string): ApiResult<RunbookDriftReport> => ({
    ok: true,
    data: {
      ...detectRunbookDrift({ change, subjects, runbooks: [], checkedAt }),
      status: 'not-assessed',
      notAssessedReason: reason,
    },
  });

  if (subjects.length === 0) {
    return { ok: true, data: detectRunbookDrift({ change, subjects, runbooks: [], checkedAt }) };
  }
  const terms = parseSubjectTerms(deps.engine.searchTermsForSubjects(subjects));
  if (!terms.ok) return notAssessedOnly(`Runbooks were not searched: ${terms.message}`);

  let search: Awaited<ReturnType<typeof searchRunbooksForSubjects>>;
  try {
    search = await searchRunbooksForSubjects(deps.confluence, terms.value);
  } catch {
    return notAssessedOnly('Runbooks were not checked: ScenarioForge could not reach Confluence.');
  }
  if (!search.ok) return notAssessedOnly(`Runbooks were not checked: ${search.error.message}`);

  const runbooks: RunbookEvidence[] = [];
  const unreadPages: RunbookNotAssessed[] = [];
  const found = search.data.pages;
  const reads = await Promise.all(
    found.slice(0, MAX_RUNBOOKS_READ).map(async (page) => {
      try {
        const read = await readRunbookEvidence(deps.confluence, page.id, now);
        return read.ok ? read.data : null;
      } catch {
        return null;
      }
    }),
  );
  found.forEach((page, index) => {
    const read = index < reads.length ? reads[index] : null;
    if (read) runbooks.push(read);
    else unreadPages.push({ pageId: page.id, title: page.title, reason: UNREAD });
  });

  return {
    ok: true,
    data: detectRunbookDrift({ change, subjects, runbooks, unreadPages, checkedAt }),
  };
}
