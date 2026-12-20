import { useEffect, useState } from 'react';
import type { ApiError, ApiResult } from '@shared/api';
import type {
  GetChangeImpactRequest,
  GetChangeImpactResponse,
  ImpactHop,
  ProvenanceClass,
} from '@shared/graph/impact';

/**
 * Data hook and view helpers for the impact query (Agent 2). Agent 5 owns the
 * page, navigation and api.ts: pass a fetcher such as
 * `(r) => call('getChangeImpact', r)` once the orchestrator registers the
 * resolver. Nothing here creates a finding or verdict; it only shows the
 * engine's graph.
 */
export type ImpactFetcher = (
  request: GetChangeImpactRequest,
) => Promise<ApiResult<GetChangeImpactResponse>>;

export type ImpactState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; message: string; code?: ApiError['code']; upstreamStatus?: number }
  | { status: 'ready'; data: GetChangeImpactResponse };

/** `fetcher` must be stable (module function or `useCallback`); a new one refetches. */
export function useChangeImpact(
  fetcher: ImpactFetcher,
  request: GetChangeImpactRequest | null,
): ImpactState {
  const issueKey = request?.issueKey;
  const nodeId = request?.nodeId;
  const maxDepth = request?.maxDepth;
  const key = issueKey ? `${issueKey}|${nodeId ?? ''}|${maxDepth ?? ''}` : null;
  const [settled, setSettled] = useState<{ key: string; state: ImpactState } | null>(null);
  useEffect(() => {
    if (!issueKey || !key) return;
    let live = true;
    const done = (state: ImpactState) => {
      if (live) setSettled({ key, state });
    };
    fetcher({ issueKey, ...(nodeId ? { nodeId } : {}), ...(maxDepth ? { maxDepth } : {}) })
      .then((result) =>
        done(
          result.ok
            ? { status: 'ready', data: result.data }
            : {
                status: 'error',
                message: result.error.message,
                code: result.error.code,
                ...(result.error.upstreamStatus !== undefined
                  ? { upstreamStatus: result.error.upstreamStatus }
                  : {}),
              },
        ),
      )
      .catch(() => done({ status: 'error', message: 'The impact query could not be loaded.' }));
    return () => {
      live = false;
    };
  }, [fetcher, key, issueKey, nodeId, maxDepth]);
  if (!key) return { status: 'idle' };
  return settled?.key === key ? settled.state : { status: 'loading' };
}

/** User-facing label per provenance class. Synthetic data never reads as observed live. */
export function provenanceLabel(
  confidence: ProvenanceClass | 'start',
  origin: 'live' | 'demo',
): string {
  if (confidence === 'not-assessed') return 'Not assessed';
  if (confidence === 'start')
    return origin === 'demo' ? 'Changed page (synthetic)' : 'Changed page';
  const base = confidence === 'observed' ? 'Observed' : 'Inferred';
  return origin === 'demo' ? `${base} (synthetic)` : base;
}

/** One line per hop: "basis [Observed · jsm · 1 evidence]". */
export function explainChain(chain: readonly ImpactHop[]): string[] {
  return chain.map((hop) => {
    const p = hop.provenance;
    const evidence = `${p.evidenceIds.length} evidence`;
    return `${hop.basis} [${provenanceLabel(p.confidence, p.origin)} · ${p.source} · ${evidence}]`;
  });
}

/** Teamwork Graph status line: "Not connected" unless the source was used. */
export function twgStatusLabel(data: GetChangeImpactResponse): string {
  const twg = data.sources.find((s) => s.source === 'teamwork-graph');
  if (!twg || twg.status === 'not-connected') return 'Not connected';
  if (twg.status === 'used')
    return twg.detail.startsWith('Synthetic') ? 'Synthetic fixture' : 'Used';
  if (twg.status === 'not-queried') return 'Not queried';
  return twg.status === 'not-permitted' ? 'Not permitted' : 'Error';
}
