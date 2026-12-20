import type { DataOrigin, EvidenceReference } from '../domain/types';
import { changeNodeId } from './build';
import type { TwgCall, TwgRow } from './twg';
import type { CuratedQuerySpec, IntelFinding, IntelSectionResult } from './twgIntel';
import type { GraphEdge, GraphNode } from './types';

/**
 * Jira work item → engineering artifacts (pull requests, deployments, designs)
 * through the documented curated queries `jiraWorkItemLinkedExternal*`
 * (https://developer.atlassian.com/platform/teamwork-graph/curated-queries/).
 *
 * Display fields come from the object-type pages ExternalPullRequest,
 * ExternalDeployment and ExternalDesign (`id`, `displayName`, `url`; the pull
 * request also documents `title`). No person fields (author, reviewers,
 * owners…) are ever requested. Scopes per the scopes page: the start type
 * `read:graph:issue:jira` plus the returned external type.
 *
 * A linked pull request, deployment or design is engineering context only; it is
 * never a risk, an owner, or proof that the change is (or is not) safe.
 */

/**
 * The type pages do not document the ARI format of these external objects, so
 * the check is structural: an ARI whose resource type is the expected one.
 */
function externalAri(resourceType: string): RegExp {
  return new RegExp(
    `^ari:cloud:[a-z0-9-]{1,40}:[A-Za-z0-9-]{0,64}:${resourceType}/[A-Za-z0-9:_./-]{1,240}$`,
  );
}

export const PULL_REQUEST_ARI = externalAri('pull-request');
export const DEPLOYMENT_ARI = externalAri('deployment');
export const DESIGN_ARI = externalAri('design');

export const ENGINEERING_SPECS = [
  {
    field: 'jiraWorkItemLinkedExternalPullRequests',
    start: 'issue',
    arg: 'id',
    fragment: '... on ExternalPullRequest { id displayName title url }',
    fragmentIdsOnly: '... on ExternalPullRequest { id }',
    returnsAri: PULL_REQUEST_ARI,
    nodeKind: 'pull-request',
    edgeKind: 'change-links-pull-request',
    section: 'engineering',
    basis:
      'Teamwork Graph links this pull request to the change. It is engineering context, not a risk or an approval.',
    scopes: ['read:graph:issue:jira', 'read:graph:pull-request:external'],
  },
  {
    field: 'jiraWorkItemLinkedExternalDeployments',
    start: 'issue',
    arg: 'id',
    fragment: '... on ExternalDeployment { id displayName url }',
    fragmentIdsOnly: '... on ExternalDeployment { id }',
    returnsAri: DEPLOYMENT_ARI,
    nodeKind: 'deployment',
    edgeKind: 'change-links-deployment',
    section: 'engineering',
    basis:
      'Teamwork Graph links this deployment to the change. It does not say whether the deployment is healthy.',
    scopes: ['read:graph:issue:jira', 'read:graph:deployment:external'],
  },
  {
    field: 'jiraWorkItemLinkedExternalDesigns',
    start: 'issue',
    arg: 'id',
    fragment: '... on ExternalDesign { id displayName url }',
    fragmentIdsOnly: '... on ExternalDesign { id }',
    returnsAri: DESIGN_ARI,
    nodeKind: 'design',
    edgeKind: 'change-links-design',
    section: 'engineering',
    basis: 'Teamwork Graph links this design to the change. It is engineering context only.',
    scopes: ['read:graph:issue:jira', 'read:graph:design:external'],
  },
] as const satisfies readonly CuratedQuerySpec[];

export type EngineeringField = (typeof ENGINEERING_SPECS)[number]['field'];

const LABEL: Record<string, string> = {
  'pull-request': 'Pull request',
  deployment: 'Deployment',
  design: 'Design',
};

function specFor(field: string): CuratedQuerySpec | undefined {
  return ENGINEERING_SPECS.find((s) => s.field === field);
}

function edgeEvidence(
  call: Extract<TwgCall, { status: 'ok' }>,
  row: TwgRow,
  origin: DataOrigin,
): EvidenceReference {
  return {
    id: `twg:${call.query}:${call.input ?? ''}>${row.ari}`,
    origin,
    kind: 'teamwork-graph',
    title: `Teamwork Graph ${call.query}`,
    excerpt: row.ari,
    ...(row.url && isHttps(row.url) ? { url: row.url } : {}),
    retrievedAt: call.retrievedAt,
  };
}

function isHttps(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password;
  } catch {
    return false;
  }
}

/**
 * Nodes and edges for the rows Teamwork Graph returned (only `ok` calls; only
 * rows whose ARI matches the spec). Deterministic and deduplicated.
 */
export function engineeringGraph(
  changeKey: string,
  result: Pick<IntelSectionResult, 'calls' | 'origin'>,
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const from = changeNodeId(changeKey);
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  for (const { call } of result.calls) {
    if (call.status !== 'ok') continue;
    const spec = specFor(call.query);
    if (!spec) continue;
    const origin = call.origin ?? result.origin;
    for (const row of call.rows) {
      if (!spec.returnsAri.test(row.ari)) continue;
      const id = `${spec.nodeKind}:${row.ari}`;
      if (!nodes.has(id)) {
        nodes.set(id, {
          id,
          kind: spec.nodeKind,
          label: row.name ?? LABEL[spec.nodeKind] ?? spec.nodeKind,
          origin,
          source: 'teamwork-graph',
        });
      }
      const edgeId = `${spec.edgeKind}:${from}>${id}`;
      if (!edges.has(edgeId)) {
        edges.set(edgeId, {
          id: edgeId,
          kind: spec.edgeKind,
          from,
          to: id,
          confidence: 'confirmed',
          basis: spec.basis,
          source: 'teamwork-graph',
          evidence: [edgeEvidence(call, row, origin)],
        });
      }
    }
  }
  const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : 1);
  return { nodes: [...nodes.values()].sort(byId), edges: [...edges.values()].sort(byId) };
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Evidence-backed sentences. `observed` only for rows Teamwork Graph returned;
 * a failed call is "not assessed", never "none". Empty results say nothing
 * (empty is not absence: a missing scope also returns empty).
 */
export function engineeringFindings(
  result: Pick<IntelSectionResult, 'calls' | 'origin'>,
): IntelFinding[] {
  const rows = (field: EngineeringField) => {
    const ok = result.calls
      .map((c) => c.call)
      .filter(
        (c): c is Extract<TwgCall, { status: 'ok' }> => c.status === 'ok' && c.query === field,
      );
    const spec = specFor(field)!;
    const aris = new Set(
      ok.flatMap((c) => c.rows.map((r) => r.ari)).filter((a) => spec.returnsAri.test(a)),
    );
    return aris.size;
  };
  const prField = ENGINEERING_SPECS[0].field;
  const depField = ENGINEERING_SPECS[1].field;
  const designField = ENGINEERING_SPECS[2].field;
  const prs = rows(prField);
  const designs = rows(designField);
  const deployments = rows(depField);
  const out: IntelFinding[] = [];
  if (prs > 0 || designs > 0) {
    const parts = [
      ...(prs > 0 ? [count(prs, 'pull request', 'pull requests')] : []),
      ...(designs > 0 ? [count(designs, 'design', 'designs')] : []),
    ];
    out.push({
      kind: 'engineering-work',
      text: `Teamwork Graph links ${parts.join(' and ')} to this change.`,
      basedOn: [...(prs > 0 ? [prField] : []), ...(designs > 0 ? [designField] : [])],
      observed: result.origin === 'live',
    });
  }
  if (deployments > 0) {
    out.push({
      kind: 'linked-deployment',
      text: `Teamwork Graph links ${count(deployments, 'deployment', 'deployments')} to this change. Their health is not assessed here.`,
      basedOn: [depField],
      observed: result.origin === 'live',
    });
  }
  for (const { call } of result.calls) {
    if (call.status !== 'error' && call.status !== 'not-permitted') continue;
    if (!specFor(call.query)) continue;
    out.push({
      kind: 'not-assessed',
      text: `${call.query} was not assessed: ${call.reason}`,
      basedOn: [call.query],
      observed: false,
    });
  }
  return out;
}
