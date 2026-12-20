import { randomBytes } from 'node:crypto';
import api, { route } from '@forge/api';
import {
  crisisStorage as platformCrisisStorage,
  historyStorage as platformHistoryStorage,
  identityDiagEnabled,
} from './platform/storageFactory';
import Resolver from '@forge/resolver';
import type { ApiResult } from '../shared/api';
import type { AnalysisEngine } from './analysis/analyzeChange';
import { analyzeChange } from './analysis/analyzeChange';
import { ruleEngine } from './analysis/ruleEngine';
import type { ConfluenceGateway } from './confluence/client';
import { getRecoveryProcedure, searchRecoveryPages } from './confluence/client';
import type { JiraFieldGateway } from './jira/affectedServices';
import type { JiraGateway, JiraIssueGateway } from './jira/client';
import { checkConnection, listRecentChanges } from './jira/client';
import { getChangeImpact, parseGetChangeImpactRequest } from './graph/getChangeImpact';
import { getReadinessGraph } from './graph/getReadinessGraph';
import { getTeamworkGraph } from './graph/getTeamworkGraph';
import { forgeRemediationJira } from './remediation/forge';
import { handleApproveRemediation } from './remediation/approvals';
import { handleCreateRemediationWorkItem } from './remediation/create';
import { remediationCreateWiring } from './remediation/gateways';
import { checkRemediationApproval, prepareRemediationRequest } from './remediation/prepare';
import {
  parseCheckRemediationApprovalRequest,
  parsePrepareRemediationRequest,
} from './remediation/validation';

import type { StorageAdapter } from '../shared/agents/storage';
import { createDriftResolvers } from './drift/resolvers';
import { getRunbookDrift } from './runbookDrift/resolver';
import { createHistoryResolvers, historyUserOf } from './history/resolvers';
import { noteAccount, roomIdOf } from './privacy/registry';
import { createCompareResolver } from './history/compare';
import { createCrisisResolvers } from './crisis/resolvers';
import { createPassportResolvers, readinessFromGate } from './passport/resolver';
import { guardedCrisis } from './crisis/guard';
import { createReadinessGate, observeRunbooks } from './readiness/gate';
import {
  parseAnalyzeChangeRequest,
  parseGetReadinessGraphRequest,
  parseGetRecoveryProcedureRequest,
  parseListChangesRequest,
  parseListRecoveryPagesRequest,
} from './validation';

/**
 * All Jira calls run asUser so results are limited to what the signed-in user
 * can already see in Jira. No app-level credentials ever reach the browser.
 */
const forgeJira: JiraGateway & JiraIssueGateway & JiraFieldGateway = {
  searchIssues: (params) => api.asUser().requestJira(route`/rest/api/3/search/jql?${params}`),
  myself: () => api.asUser().requestJira(route`/rest/api/3/myself`),
  getIssue: (issueKey, params) =>
    api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}?${params}`),
  getRemoteLinks: (issueKey) =>
    api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`),
  // Field list for the JSM Affected services probe (read:jira-work, no new scope).
  listFields: () => api.asUser().requestJira(route`/rest/api/3/field`),
};

/**
 * Confluence calls also run asUser: search results and page bodies respect the
 * user's space and page restrictions. CQL search only exists in the v1 API;
 * page bodies use v2.
 */
const forgeConfluence: ConfluenceGateway = {
  searchContent: (params) => api.asUser().requestConfluence(route`/wiki/rest/api/search?${params}`),
  getPage: (pageId, params) =>
    api.asUser().requestConfluence(route`/wiki/api/v2/pages/${pageId}?${params}`),
};

/**
 * Deterministic change-to-recovery engine (no AI). Replaced by the
 * shared/analysis engine at integration; until then analysis reports
 * `not-assessed`.
 */
const analysisEngine: AnalysisEngine = ruleEngine;

async function guarded<T>(
  work: () => Promise<ApiResult<T>>,
  product: 'Jira' | 'Confluence' = 'Jira',
): Promise<ApiResult<T>> {
  try {
    return await work();
  } catch (error) {
    console.error('Resolver failed', error instanceof Error ? error.name : 'unknown error');
    return {
      ok: false,
      error: {
        code: 'UPSTREAM_ERROR',
        message: `ScenarioForge could not reach ${product}. Try again shortly.`,
      },
    };
  }
}

const resolver = new Resolver();

resolver.define('getConnectionStatus', () =>
  guarded(async () => {
    const result = await checkConnection(forgeJira);
    // Adds only whether Teamwork Graph is configured here; no Teamwork Graph call.
    return result.ok
      ? {
          ok: true as const,
          data: {
            ...result.data,
            teamworkGraph:
              process.env.SF_TWG === 'enabled'
                ? ('configured' as const)
                : ('not-configured' as const),
          },
        }
      : result;
  }),
);

resolver.define('listRecentChanges', ({ payload }) =>
  guarded(async () => {
    const parsed = parseListChangesRequest(payload);
    if (!parsed.ok) {
      return { ok: false, error: { code: 'INVALID_REQUEST', message: parsed.message } };
    }
    return listRecentChanges(forgeJira, parsed.value);
  }),
);

resolver.define('listRecoveryPages', ({ payload }) =>
  guarded(async () => {
    const parsed = parseListRecoveryPagesRequest(payload);
    if (!parsed.ok) {
      return { ok: false, error: { code: 'INVALID_REQUEST', message: parsed.message } };
    }
    return searchRecoveryPages(forgeConfluence, parsed.value);
  }, 'Confluence'),
);

resolver.define('getRecoveryProcedure', ({ payload }) =>
  guarded(async () => {
    const parsed = parseGetRecoveryProcedureRequest(payload);
    if (!parsed.ok) {
      return { ok: false, error: { code: 'INVALID_REQUEST', message: parsed.message } };
    }
    return getRecoveryProcedure(forgeConfluence, parsed.value.pageId);
  }, 'Confluence'),
);

resolver.define('analyzeChange', ({ payload }) =>
  guarded(async () => {
    const parsed = parseAnalyzeChangeRequest(payload);
    if (!parsed.ok) {
      return { ok: false, error: { code: 'INVALID_REQUEST', message: parsed.message } };
    }
    return analyzeChange(
      { jira: forgeJira, confluence: forgeConfluence, engine: analysisEngine },
      parsed.value,
    );
  }),
);

/** Teamwork Graph (M9): off unless `SF_TWG=enabled`; needs the graph-test scopes. */
const forgeTwg = {
  request: (query: string, variables: Record<string, unknown>, operationName: string) =>
    api.asUser().requestTeamworkGraph(query, variables, operationName),
};

const twgConfig = (context: unknown) => ({
  flag: process.env.SF_TWG,
  impactsKey: process.env.TWG_QK_IMPACTS,
  ownersKey: process.env.TWG_QK_OWNERS,
  extended: process.env.SF_TWG_EXTENDED,
  cloudId: (context as { cloudId?: string } | undefined)?.cloudId,
});

/**
 * The deps getReadinessGraph and getChangeImpact share. Recovery Impact is
 * ScenarioForge's own graph: it never calls Teamwork Graph (that is the
 * separate, on-demand getTeamworkGraph view below).
 */
const readinessDeps = (_context: unknown) => ({
  jira: forgeJira,
  confluence: forgeConfluence,
  engine: analysisEngine,
});

// Teamwork Graph view: on demand only, as the user, off unless SF_TWG=enabled.
resolver.define('getTeamworkGraph', ({ payload, context }) =>
  guarded(() => getTeamworkGraph({ twg: forgeTwg, jira: forgeJira }, twgConfig(context), payload)),
);

resolver.define('getReadinessGraph', ({ payload, context }) =>
  guarded(async () => {
    const parsed = parseGetReadinessGraphRequest(payload);
    if (!parsed.ok) {
      return { ok: false, error: { code: 'INVALID_REQUEST', message: parsed.message } };
    }
    return getReadinessGraph(readinessDeps(context), parsed.value);
  }),
);

// Agent 2: bounded impact query over the same readiness graph (no new reads or scopes).
resolver.define('getChangeImpact', ({ payload, context }) =>
  guarded(async () => {
    const parsed = parseGetChangeImpactRequest(payload);
    if (!parsed.ok) {
      return { ok: false, error: { code: 'INVALID_REQUEST', message: parsed.message } };
    }
    return getChangeImpact(readinessDeps(context), parsed.value);
  }),
);

// M8: preparation is read-only (GETs as the user). The create resolver is
// compiled in but hard-disabled: unless SF_REMEDIATION_WRITE and SF_STORAGE are
// both exactly 'enabled' the writer is null and it answers WRITE_NOT_PERMITTED
// before reading anything (src/remediation/gateways.ts). No write scope either.
const remediationDeps = {
  jira: forgeRemediationJira,
  confluence: forgeConfluence,
  engine: analysisEngine,
};

resolver.define('prepareRemediationRequest', ({ payload }) =>
  guarded(async () => {
    const parsed = parsePrepareRemediationRequest(payload);
    if (!parsed.ok) {
      return { ok: false, error: { code: 'INVALID_REQUEST', message: parsed.message } };
    }
    return prepareRemediationRequest(remediationDeps, parsed.value);
  }),
);

resolver.define('checkRemediationApproval', ({ payload, context }) =>
  guarded(async () => {
    const parsed = parseCheckRemediationApprovalRequest(payload);
    if (!parsed.ok) {
      return { ok: false, error: { code: 'INVALID_REQUEST', message: parsed.message } };
    }
    const accountId: unknown = context?.accountId;
    if (typeof accountId !== 'string' || accountId === '') {
      return {
        ok: false,
        error: { code: 'UNAUTHENTICATED', message: 'Sign in to Jira to check an approval.' },
      };
    }
    return checkRemediationApproval(remediationDeps, parsed.value, accountId);
  }),
);

// Approvals are issued by the server: the approver comes from the invocation
// context, the time from the server clock; the payload cannot set either.
resolver.define('approveRemediationRequest', ({ payload, context }) =>
  guarded(() =>
    handleApproveRemediation(
      {
        ...remediationDeps,
        ...remediationCreateWiring(),
      },
      payload,
      context?.accountId,
    ),
  ),
);

resolver.define('createRemediationWorkItem', ({ payload, context }) =>
  guarded(() =>
    handleCreateRemediationWorkItem(
      {
        ...remediationDeps,
        ...remediationCreateWiring(),
      },
      payload,
      context?.accountId,
    ),
  ),
);

/**
 * Storage for rehearsal history. The Forge adapter is
 * returned only when SF_STORAGE=enabled; otherwise
 * null and every history resolver answers UNAVAILABLE.
 */
const historyStorage = (): StorageAdapter | null => platformHistoryStorage();

/**
 * Records the caller in the personal-data registry after a resolver that
 * stores their data succeeds (src/privacy/registry.ts). Never fails the call.
 */
async function noted<T>(
  request: { payload?: unknown; context?: unknown },
  work: () => Promise<ApiResult<T>>,
): Promise<ApiResult<T>> {
  const result = await work();
  if (result.ok) {
    const user = historyUserOf(request.context);
    const status = await noteAccount(
      historyStorage(),
      user && { ...user, roomId: roomIdOf(request.payload, result) },
    );
    if (status === 'FAILED') console.error('Privacy registry', 'FAILED');
    if (status === 'FULL') console.error('Privacy registry', 'FULL');
  }
  return result;
}

const history = createHistoryResolvers({
  historyStorage,
  jira: forgeJira,
  confluence: forgeConfluence,
  engine: analysisEngine,
  namespaceDiag: () => identityDiagEnabled(),
});

// The user comes from `context` (accountId, installContext), never the payload.
resolver.define('listRehearsalHistory', (request) =>
  guarded(() => history.listRehearsalHistory(request)),
);
resolver.define('getRehearsalRun', (request) => guarded(() => history.getRehearsalRun(request)));
resolver.define('getRetestComparison', (request) =>
  guarded(() => history.getRetestComparison(request)),
);
resolver.define('saveRehearsalRun', (request) =>
  guarded(() => noted(request, () => history.saveRehearsalRun(request))),
);
resolver.define('saveRetest', (request) =>
  guarded(() => noted(request, () => history.saveRetest(request))),
);

// Agent 4: on-demand Recovery Drift Watch over the caller's own saved run
// (asUser reads only, no writes; same SF_STORAGE gate as History).
const drift = createDriftResolvers({
  historyStorage,
  jira: forgeJira,
  confluence: forgeConfluence,
});
resolver.define('checkRehearsalDrift', (request) =>
  guarded(() => drift.checkRehearsalDrift(request)),
);

/**
 * Crisis Room (M7). Storage comes from the factory and is null unless both
 * SF_STORAGE=enabled and SF_CRISIS=enabled; while null every crisis resolver
 * answers UNAVAILABLE. There is no realtime channel; the UI polls crisisView.
 */
const crisisStorage = (): StorageAdapter | null => platformCrisisStorage();

const crisis = createCrisisResolvers({
  crisisStorage,
  historyStorage,
  trustedScenario: history.trustedScenario,
  random: (bytes) => randomBytes(bytes).toString('base64url'),
});

resolver.define('crisisStatus', (request) => guardedCrisis(() => crisis.crisisStatus(request)));

resolver.define('crisisMyRooms', (request) => guardedCrisis(() => crisis.crisisMyRooms(request)));

resolver.define('crisisOpenRoom', (request) =>
  guardedCrisis(() => noted(request, () => crisis.crisisOpenRoom(request))),
);
resolver.define('crisisView', (request) => guardedCrisis(() => crisis.crisisView(request)));
resolver.define('crisisCommand', (request) =>
  guardedCrisis(() => noted(request, () => crisis.crisisCommand(request))),
);
resolver.define('crisisInviteToken', (request) =>
  guardedCrisis(() => noted(request, () => crisis.crisisInviteToken(request))),
);
resolver.define('crisisSaveDebrief', (request) =>
  guardedCrisis(() => noted(request, () => crisis.crisisSaveDebrief(request))),
);
// Rehearsal Comparison: two saved runs side by side (read-only, via getRehearsalRun).
const compareRehearsals = createCompareResolver(history);
resolver.define('compareRehearsals', (request) => guarded(() => compareRehearsals(request)));

/** Recovery Readiness Gate (v4): read-only composition of analyzeChange and history. */
const readinessGate = createReadinessGate({
  analyze: (request, onRunbooks) =>
    analyzeChange(
      {
        jira: forgeJira,
        confluence: forgeConfluence,
        engine: observeRunbooks(analysisEngine, onRunbooks),
      },
      request,
    ),
  listHistory: (request) => history.listRehearsalHistory(request),
});
resolver.define('getReadinessGate', (request) =>
  guarded(() => readinessGate.getReadinessGate(request)),
);

/** Runbook Drift Detection: read-only; findings come from shared/runbookDrift. */
resolver.define('getRunbookDrift', ({ payload }) =>
  guarded(
    () =>
      getRunbookDrift(
        { jira: forgeJira, confluence: forgeConfluence, engine: analysisEngine },
        payload,
      ),
    'Confluence',
  ),
);

// Recovery Evidence Passport: read-only on Atlassian; stored in the existing
// rehearsal-history entity under `sf-passport:` only when SF_STORAGE is enabled.
const passports = createPassportResolvers({
  historyStorage,
  analyze: (issueKey) =>
    analyzeChange(
      { jira: forgeJira, confluence: forgeConfluence, engine: analysisEngine },
      { issueKey },
    ),
  issueStatus: async (issueKey) =>
    (await forgeJira.getIssue(issueKey, new URLSearchParams({ fields: 'summary' }))).status,
  // Readiness verdict comes from the deterministic gate, computed as the caller.
  readiness: readinessFromGate((request) => readinessGate.getReadinessGate(request)),
});
resolver.define('createPassport', (request) =>
  guarded(() => noted(request, () => passports.createPassport(request))),
);
resolver.define('listPassports', (request) => guarded(() => passports.listPassports(request)));
resolver.define('getPassport', (request) => guarded(() => passports.getPassport(request)));
resolver.define('verifyPassport', (request) => guarded(() => passports.verifyPassport(request)));

export const handler = resolver.getDefinitions();

/*
 * Rovo agents and MCP tools: handlers for the four read-only agent actions
 * (manifest functions `action-*`). The Phase 1 probe handlers in
 * src/probes/forge.ts are kept with their tests but no longer exported or
 * registered in the manifest.
 */
export {
  compareRehearsals,
  explainOutcome,
  explainReadiness,
  findRecoveryRisks,
  getEvidencePassport,
  getServiceReadiness,
  investigateGaps,
  prepareRehearsal,
} from './agents/forge';

// Weekly personal-data report and closed-account erasure (scheduled trigger).
export { privacyReport } from './privacy/forge';
