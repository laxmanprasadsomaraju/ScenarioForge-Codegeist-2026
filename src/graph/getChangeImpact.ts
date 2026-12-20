import type { ApiResult } from '../../shared/api';
import { changeNodeId } from '../../shared/graph/build';
import type { GetChangeImpactRequest, GetChangeImpactResponse } from '../../shared/graph/impact';
import { MAX_IMPACT_DEPTH, computeImpact } from '../../shared/graph/impact';
import type { Validated } from '../validation';
import { parseGetReadinessGraphRequest } from '../validation';
import type { ReadinessGraphDeps } from './getReadinessGraph';
import { getReadinessGraph } from './getReadinessGraph';

/**
 * `getChangeImpact` resolver handler (not yet registered in src/index.ts;
 * the orchestrator wires it, see docs/lanes/AGENT2_TEAMWORK_GRAPH.md).
 *
 * Builds the readiness graph exactly as `getReadinessGraph` does (same
 * gateways, same validation, same TWG flag gate: flag off stays
 * "Not connected"), then runs the pure, bounded impact query. Read-only: no
 * write, no new scope, no AI. The result explains; it never creates or
 * upgrades a finding or verdict.
 */
const NODE_ID = /^(?:change|subject|page|step|service):[^\s]{1,400}$/;

export function parseGetChangeImpactRequest(payload: unknown): Validated<GetChangeImpactRequest> {
  const base = parseGetReadinessGraphRequest(payload);
  if (!base.ok) return base;
  const raw = payload as Record<string, unknown>;
  const request: GetChangeImpactRequest = { issueKey: base.value.issueKey };
  if (raw.nodeId !== undefined) {
    if (typeof raw.nodeId !== 'string' || !NODE_ID.test(raw.nodeId)) {
      return { ok: false, message: 'nodeId must be a readiness graph node id.' };
    }
    request.nodeId = raw.nodeId;
  }
  if (raw.maxDepth !== undefined) {
    if (
      typeof raw.maxDepth !== 'number' ||
      !Number.isInteger(raw.maxDepth) ||
      raw.maxDepth < 1 ||
      raw.maxDepth > MAX_IMPACT_DEPTH
    ) {
      return { ok: false, message: `maxDepth must be an integer from 1 to ${MAX_IMPACT_DEPTH}.` };
    }
    request.maxDepth = raw.maxDepth;
  }
  return { ok: true, value: request };
}

export async function getChangeImpact(
  deps: ReadinessGraphDeps,
  request: GetChangeImpactRequest,
): Promise<ApiResult<GetChangeImpactResponse>> {
  const graph = await getReadinessGraph(deps, { issueKey: request.issueKey });
  if (!graph.ok) return graph;
  const startId = request.nodeId ?? changeNodeId(graph.data.changeKey);
  const result = computeImpact(graph.data, startId, { maxDepth: request.maxDepth });
  if (result.status !== 'ok') {
    return { ok: false, error: { code: 'INVALID_REQUEST', message: result.detail } };
  }
  return { ok: true, data: result };
}
