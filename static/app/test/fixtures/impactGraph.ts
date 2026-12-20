import type { EvidenceReference } from '@shared/domain/types';
import type { GraphEdge, GraphNode, ReadinessGraph } from '@shared/graph/types';

/**
 * A small readiness graph shaped like MC-62, built by hand for the Impact
 * Graph tests. Live evidence except where `demo` is asked for. Includes a
 * `page-recovers-service` edge (walked both ways, so a cycle page ↔ service)
 * and an unassessed owning team.
 */
const ev = (id: string, extra: Partial<EvidenceReference> = {}): EvidenceReference => ({
  id,
  origin: 'live',
  kind: 'confluence-page',
  title: `Evidence ${id}`,
  ...extra,
});

export function mc62Graph(opts: { suspected?: boolean; demo?: boolean } = {}): ReadinessGraph {
  const origin = opts.demo ? 'demo' : 'live';
  const nodes: GraphNode[] = [
    {
      id: 'change:MC-62',
      kind: 'change',
      label: 'MC-62',
      origin,
      source: 'jira',
      path: '/browse/MC-62',
    },
    {
      id: 'subject:legacyauth',
      kind: 'subject',
      label: 'LegacyAuth',
      origin,
      source: 'm3-analysis',
    },
    { id: 'subject:nimbusid', kind: 'subject', label: 'NimbusID', origin, source: 'm3-analysis' },
    {
      id: 'step:98305:3',
      kind: 'runbook-step',
      label: 'Step 3: run authctl failover --target legacyauth',
      origin,
      source: 'confluence',
    },
    {
      id: 'page:98305',
      kind: 'runbook-page',
      label: 'RB-AUTH-01 Customer sign-in recovery',
      origin,
      source: 'confluence',
      path: '/wiki/spaces/SFDEMO/pages/98305',
    },
    { id: 'service:signin', kind: 'service', label: 'Customer sign-in', origin, source: 'jsm' },
  ];
  const e = (
    id: string,
    kind: GraphEdge['kind'],
    from: string,
    to: string,
    source: GraphEdge['source'],
    evidence: EvidenceReference[],
    confidence: GraphEdge['confidence'] = 'confirmed',
  ): GraphEdge => ({ id, kind, from, to, confidence, basis: `basis ${id}`, source, evidence });
  const o = { origin } as const;
  const edges: GraphEdge[] = [
    e('e1', 'change-names-subject', 'change:MC-62', 'subject:legacyauth', 'm3-analysis', [
      ev('ev-change', {
        ...o,
        kind: 'jira-issue',
        excerpt: 'decommission the LegacyAuth tenant',
        url: '/browse/MC-62',
      }),
    ]),
    e('e2', 'subject-replaced-by', 'subject:legacyauth', 'subject:nimbusid', 'm3-analysis', [
      ev('ev-repl', { ...o, kind: 'jira-issue', excerpt: 'NimbusID replaces LegacyAuth' }),
    ]),
    e(
      'e3',
      'step-depends-on-subject',
      'step:98305:3',
      'subject:legacyauth',
      'm3-analysis',
      [
        ev('ev-step', {
          ...o,
          kind: 'runbook-step',
          excerpt: 'authctl failover --target legacyauth',
          url: '/wiki/spaces/SFDEMO/pages/98305',
        }),
      ],
      opts.suspected ? 'suspected' : 'confirmed',
    ),
    e('e4', 'step-in-page', 'step:98305:3', 'page:98305', 'confluence', [ev('ev-list', o)]),
    e('e5', 'page-recovers-service', 'page:98305', 'service:signin', 'jsm', [
      ev('ev-svc', { ...o, kind: 'jsm-service' }),
    ]),
  ];
  return {
    changeKey: 'MC-62',
    builtAt: '2026-11-17T10:00:00.000Z',
    analysis: {} as ReadinessGraph['analysis'],
    nodes,
    edges,
    unassessed: [
      {
        from: 'service:signin',
        expected: 'team',
        source: 'teamwork-graph',
        reason: 'No team source is connected yet.',
      },
    ],
    sources: [{ source: 'teamwork-graph', status: 'not-connected', detail: 'Not connected yet.' }],
  };
}

/** Only the change: no subject, nothing reached. */
export function loneChangeGraph(): ReadinessGraph {
  const g = mc62Graph();
  return { ...g, nodes: g.nodes.slice(0, 1), edges: [], unassessed: [] };
}
