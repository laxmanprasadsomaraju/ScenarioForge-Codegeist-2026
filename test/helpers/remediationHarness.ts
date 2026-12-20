import { InMemoryStorage, type StorageAdapter } from '../../shared/agents/storage';
import type { CreateRemediationWorkItemRequest, PrepareRemediationRequest } from '../../shared/api';
import { ruleEngine } from '../../src/analysis/ruleEngine';
import type { ConfluenceGateway, ConfluenceResponse } from '../../src/confluence/client';
import type { JiraResponse } from '../../src/jira/client';
import {
  approvalRecordKey,
  approveRemediation,
  type ApprovalRecord,
} from '../../src/remediation/approvals';
import {
  remediationRecordKey,
  type CreateRemediationDeps,
  type JiraWriteGateway,
  type RemediationItemRecord,
} from '../../src/remediation/create';
import {
  prepareRemediationRequest,
  type RemediationJiraGateway,
} from '../../src/remediation/prepare';
import type { JiraWriteCall } from '../../shared/remediation';
import { RB_AUTH_STEPS } from '../fixtures/analysis/cases';

/** Shared fake site, writer and server-approval setup for the remediation hardening tests. */

export const SITE = 'https://example.atlassian.net';
export const ME = '557058:aaaa-bbbb';
export const SOMEONE_ELSE = '557058:cccc-dddd';
export const AT = '2026-11-10T09:30:00.000Z';
export const RB_TITLE = '[DEMO] RB-AUTH-01 Customer sign-in recovery';
export const WEBUI = '/spaces/SFDEMO/pages/98305/DEMO+RB-AUTH-01';
export const CHANGE =
  'Synthetic change for ScenarioForge testing.\n\nWe will decommission the LegacyAuth tenant on 30 November. NimbusID replaces LegacyAuth as the secondary identity provider.';

export const INPUT: PrepareRemediationRequest = {
  changeKey: 'MC-62',
  findingId: 'MC-62:98305:3:legacyauth',
  fixId: 'rem-step',
  projectKey: 'OPS',
  issueTypeName: 'Task',
};

export function respond(status: number, body: unknown = {}): JiraResponse & ConfluenceResponse {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

interface Existing {
  key: string;
  labels: string[];
}

/** A fake site: reads are GETs; `existing` is what the label search returns. */
export function site() {
  const state = {
    steps: [...RB_AUTH_STEPS],
    existing: [] as Existing[],
    searches: 0,
    updated: '2026-11-09T10:00:00.000+0000',
    title: RB_TITLE,
    webui: WEBUI,
    changeSummary: '[DEMO] Retire LegacyAuth backup SSO tenant',
    baseUrl: SITE,
    jqls: [] as string[],
  };
  const jira: RemediationJiraGateway = {
    serverInfo: async () => respond(200, { baseUrl: state.baseUrl }),
    searchIssues: async (params) => {
      state.searches += 1;
      state.jqls.push(params.get('jql') ?? '');
      return respond(200, {
        issues: state.existing.map((e) => ({
          key: e.key,
          fields: { summary: 's', labels: e.labels },
        })),
        isLast: true,
      });
    },
    getIssue: async (key) =>
      respond(200, {
        key,
        fields: {
          summary: state.changeSummary,
          description: {
            version: 1,
            type: 'doc',
            content: CHANGE.split('\n\n').map((p) => ({
              type: 'paragraph',
              content: [{ type: 'text', text: p }],
            })),
          },
          status: { name: 'To Do' },
          issuetype: { name: 'Change' },
          updated: state.updated,
        },
      }),
    getRemoteLinks: async () => respond(200, []),
  };
  const confluence: ConfluenceGateway = {
    searchContent: async () =>
      respond(200, { results: [{ content: { id: '98305', type: 'page', title: state.title } }] }),
    getPage: async (id) =>
      respond(200, {
        id,
        title: state.title,
        _links: { webui: state.webui },
        body: {
          storage: {
            value: `<p>Related change: MC-62</p><ol>${state.steps.map((s) => `<li>${s.replace(/&/g, '&amp;')}</li>`).join('')}</ol>`,
          },
        },
      }),
  };
  return { state, jira, confluence };
}

export type Script = (call: JiraWriteCall<unknown>) => Promise<JiraResponse>;

/** Records every write; `script` decides each answer. */
export function fakeWriter(script: Script) {
  const sent: JiraWriteCall<unknown>[] = [];
  const writer: JiraWriteGateway = {
    send: async (call) => {
      sent.push(structuredClone(call));
      return script(call);
    },
  };
  return { sent, writer };
}

export const created =
  (key = 'OPS-7'): Script =>
  async () =>
    respond(201, { id: '10007', key, self: `${SITE}/rest/api/3/issue/10007` });

export async function setup(
  script: Script = async (call) =>
    call.path === '/rest/api/3/issue' ? created()(call) : respond(201),
  storage: StorageAdapter = new InMemoryStorage(),
) {
  const s = site();
  const { sent, writer } = fakeWriter(script);
  const clock = { now: Date.parse(AT) };
  let counter = 0;
  const deps: CreateRemediationDeps = {
    jira: s.jira,
    confluence: s.confluence,
    engine: ruleEngine,
    writer,
    storage,
    now: () => new Date(clock.now),
    newApprovalId: () => `sfa-${(++counter).toString(16).padStart(32, '0')}`,
  };
  const prepared = await prepareRemediationRequest(deps, INPUT);
  if (!prepared.ok) throw new Error(prepared.error.message);
  const p = prepared.data;
  /** Asks the server for an approval as `actor`, for the request it prepares now. */
  const approve = async (
    actor = ME,
    input: PrepareRemediationRequest = INPUT,
    useDeps: CreateRemediationDeps = deps,
  ): Promise<CreateRemediationWorkItemRequest> => {
    const fresh = await prepareRemediationRequest(useDeps, input);
    if (!fresh.ok) throw new Error(fresh.error.message);
    const issued = await approveRemediation(
      useDeps,
      { ...input, requestHash: fresh.data.requestHash },
      actor,
    );
    if (!issued.ok) throw new Error(issued.error.message);
    return { ...input, approvalId: issued.data.approvalId };
  };
  const request = await approve();
  const label = p.draft.labels[1]!;
  const record = async () =>
    (await storage.get<RemediationItemRecord>(remediationRecordKey(label)))?.value;
  const approvalOf = async (id = request.approvalId) =>
    (await storage.get<ApprovalRecord>(approvalRecordKey(id)))?.value;
  return {
    s,
    sent,
    writer,
    storage,
    deps,
    prepared: p,
    request,
    label,
    record,
    approve,
    clock,
    approvalOf,
  };
}

export const creates = (sent: JiraWriteCall<unknown>[]) =>
  sent.filter((c) => c.path === '/rest/api/3/issue');
