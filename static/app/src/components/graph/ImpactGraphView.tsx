import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import type { GetChangeImpactResponse } from '@shared/graph/impact';
import type { GraphCore } from '@shared/graph/types';
import { useSite } from '../../lib/site';
import { Button } from '../Button';
import { SOURCE_LABELS, sourcePath } from '../readiness/ImpactPath';
import {
  labelLines,
  layoutImpact,
  neighbour,
  NODE_HEIGHT,
  NODE_WIDTH,
  type ImpactLayout,
  type LayoutEdge,
  type LayoutNode,
  type NodeRisk,
} from './impactLayout';
import { provenanceLabel } from './useChangeImpact';

/**
 * Visual Impact Graph: the recovery paths `computeImpact` found, drawn as a
 * left-to-right tree. Colour carries risk (what the node means for recovery);
 * line style and the edge words carry provenance (Observed / Inferred / Not
 * assessed). The two are never mixed. Every node opens its evidence; the text
 * list beside it stays the accessible equivalent.
 */

const KIND_LABEL: Record<LayoutNode['kind'], string> = {
  change: 'Jira change',
  subject: 'Dependency',
  'runbook-step': 'Runbook step',
  'runbook-page': 'Runbook',
  service: 'Service',
  team: 'Owning team',
  person: 'Person',
  document: 'Linked Confluence page',
  'pull-request': 'Pull request',
  deployment: 'Deployment',
  design: 'Design',
  'work-item': 'Jira work item',
  'not-assessed': 'Not assessed',
};

/**
 * A Teamwork Graph "service" is a Compass component; say so. A team reached
 * only through a person's membership is not an owning team: label it as such.
 */
function kindLabel(node: LayoutNode, memberTeams?: ReadonlySet<string>): string {
  if (node.kind === 'service' && node.source === 'teamwork-graph') return 'Compass component';
  if (node.kind === 'team' && memberTeams?.has(node.id)) return 'Team (person is a member)';
  return KIND_LABEL[node.kind];
}

/** Team node ids whose only incoming edges are person-in-team memberships. */
export function membershipTeams(edges: readonly LayoutEdge[]): Set<string> {
  const member = new Set<string>();
  const owning = new Set<string>();
  for (const e of edges) {
    if (e.hop?.kind === 'person-in-team') member.add(e.to);
    else owning.add(e.to);
  }
  for (const id of owning) member.delete(id);
  return member;
}

const RISK_LABEL: Record<NodeRisk, string> = {
  source: 'The change',
  dependency: 'Named by the change',
  'at-risk': 'Recovery at risk',
  possible: 'Recovery possibly at risk (suspected)',
  context: 'Context',
};

const PROVENANCE_WORD: Record<LayoutEdge['provenance'], string> = {
  observed: 'Observed',
  inferred: 'Inferred',
  'not-assessed': 'Not assessed',
};

type View = { x: number; y: number; w: number; h: number };
const MIN_ZOOM_W = 240;

function fitView(layout: ImpactLayout): View {
  return { x: 0, y: 0, w: layout.width, h: layout.height };
}

function edgePath(from: LayoutNode, to: LayoutNode): string {
  const x1 = from.x + NODE_WIDTH;
  const y1 = from.y + NODE_HEIGHT / 2;
  const x2 = to.x;
  const y2 = to.y + NODE_HEIGHT / 2;
  const mid = (x1 + x2) / 2;
  return `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2 - 6} ${y2}`;
}

function edgeWords(edge: LayoutEdge): string {
  if (edge.provenance === 'not-assessed') return 'Not assessed';
  return provenanceLabel(edge.provenance, edge.origin);
}

export function ImpactGraphView({
  graph,
  impact,
  risk = true,
  name = 'Impact graph',
}: {
  graph: GraphCore;
  impact: GetChangeImpactResponse;
  /** `false`: no recovery-risk colours or legend (Teamwork Graph view). */
  risk?: boolean;
  /** Accessible name of the drawing. */
  name?: string;
}) {
  const layout = useMemo(() => layoutImpact(graph, impact, { risk }), [graph, impact, risk]);
  const memberTeams = useMemo(() => membershipTeams(layout.edges), [layout.edges]);
  const [view, setView] = useState<View>(() => fitView(layout));
  const [selected, setSelected] = useState<string>(impact.startId);
  const [focusedRaw, setFocused] = useState<string>(impact.startId);
  const drag = useRef<{ px: number; py: number; view: View } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const titleId = useId();
  const markerId = `${useId()}-arrow`.replace(/:/g, '');
  const byId = useMemo(() => new Map(layout.nodes.map((n) => [n.id, n])), [layout]);
  // Always one reachable tab stop, even if the focused node is gone.
  const focused = byId.has(focusedRaw) ? focusedRaw : impact.startId;

  const zoom = useCallback(
    (factor: number) =>
      setView((v) => {
        const w = Math.max(MIN_ZOOM_W, Math.min(layout.width * 2, v.w * factor));
        const h = (v.h * w) / v.w;
        return { x: v.x + (v.w - w) / 2, y: v.y + (v.h - h) / 2, w, h };
      }),
    [layout],
  );
  const fit = useCallback(() => setView(fitView(layout)), [layout]);

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    if ((e.target as Element).closest('[data-node]')) return;
    drag.current = { px: e.clientX, py: e.clientY, view };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const d = drag.current;
    const svg = svgRef.current;
    if (!d || !svg) return;
    // preserveAspectRatio "meet" uses the larger of the two ratios.
    const scale = Math.max(
      d.view.w / (svg.clientWidth || d.view.w),
      d.view.h / (svg.clientHeight || d.view.h),
    );
    setView({
      ...d.view,
      x: d.view.x - (e.clientX - d.px) * scale,
      y: d.view.y - (e.clientY - d.py) * scale,
    });
  };
  const endDrag = () => {
    drag.current = null;
  };

  const focusNode = (id: string) => {
    setFocused(id);
    const nodes = svgRef.current?.querySelectorAll<SVGGElement>('[data-node]') ?? [];
    Array.from(nodes)
      .find((n) => n.getAttribute('data-node') === id)
      ?.focus();
  };
  const onNodeKey = (e: KeyboardEvent<SVGGElement>, id: string) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      setSelected(id);
      return;
    }
    if (
      e.key === 'ArrowLeft' ||
      e.key === 'ArrowRight' ||
      e.key === 'ArrowUp' ||
      e.key === 'ArrowDown'
    ) {
      e.preventDefault();
      focusNode(neighbour(layout, id, e.key));
      return;
    }
    if (e.key === '+' || e.key === '=') zoom(0.8);
    else if (e.key === '-') zoom(1.25);
    else if (e.key === '0') fit();
  };

  const chosen = byId.get(selected) ?? byId.get(impact.startId);
  const incoming = chosen ? layout.edges.find((e) => e.to === chosen.id) : undefined;

  if (layout.nodes.length <= 1 && impact.notAssessed.length === 0) {
    return (
      <p className="region-body impact-graph-empty">
        Nothing to draw: no recovery path is reached from {impact.changeKey} in the evidence read.
      </p>
    );
  }

  return (
    <div className="impact-graph">
      <div className="impact-graph-toolbar" role="toolbar" aria-label="Impact graph view">
        <Button spacing="compact" onClick={() => zoom(0.8)} aria-label="Zoom in">
          Zoom in
        </Button>
        <Button spacing="compact" onClick={() => zoom(1.25)} aria-label="Zoom out">
          Zoom out
        </Button>
        <Button spacing="compact" onClick={fit}>
          Fit to view
        </Button>
        <span className="impact-graph-hint">
          Drag to pan. Arrow keys move between nodes; Enter shows the evidence.
        </span>
      </div>
      <ul className="impact-graph-legend" aria-label="Legend">
        {risk ? (
          <>
            <li>
              <span className="legend-swatch risk-at-risk" aria-hidden="true" /> Recovery at risk
            </li>
            <li>
              <span className="legend-swatch risk-possible" aria-hidden="true" /> Possibly at risk
              (suspected)
            </li>
            <li>
              <span className="legend-swatch risk-source" aria-hidden="true" /> The change
            </li>
            <li>
              <span className="legend-swatch" aria-hidden="true" /> Dependency or context
            </li>
          </>
        ) : null}
        <li>
          <span className="legend-line line-observed" aria-hidden="true" /> Observed
        </li>
        <li>
          <span className="legend-line line-inferred" aria-hidden="true" /> Inferred
        </li>
        <li>
          <span className="legend-line line-not-assessed" aria-hidden="true" /> Not assessed
        </li>
      </ul>
      <div className="impact-graph-canvas">
        <svg
          ref={svgRef}
          role="group"
          aria-labelledby={titleId}
          viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
          preserveAspectRatio="xMidYMid meet"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <title id={titleId}>
            {`${name} of ${impact.changeKey}: ${layout.nodes.length} nodes. The text list below has the same information.`}
          </title>
          <defs>
            <marker
              id={markerId}
              viewBox="0 0 10 10"
              refX="8"
              refY="5"
              markerWidth="7"
              markerHeight="7"
              orient="auto-start-reverse"
            >
              <path d="M 0 0 L 10 5 L 0 10 z" className="impact-arrow" />
            </marker>
          </defs>
          {layout.edges.map((edge) => {
            const from = byId.get(edge.from);
            const to = byId.get(edge.to);
            if (!from || !to) return null;
            // The word sits just before the target node, on its row, so labels of
            // branching edges never collide; it carries provenance only.
            const lx = to.x - 10;
            const ly = to.y + NODE_HEIGHT / 2 - 7;
            return (
              <g key={edge.id} className={`impact-edge line-${edge.provenance}`} aria-hidden="true">
                <path d={edgePath(from, to)} markerEnd={`url(#${markerId})`} />
                <text x={lx} y={ly} textAnchor="end" className="impact-edge-label">
                  {PROVENANCE_WORD[edge.provenance]}
                </text>
              </g>
            );
          })}
          {layout.nodes.map((node) => {
            const [line1, line2] = labelLines(node.label);
            const active = node.id === selected;
            return (
              <g
                key={node.id}
                data-node={node.id}
                role="button"
                tabIndex={node.id === focused ? 0 : -1}
                aria-current={active ? 'true' : undefined}
                aria-label={`${kindLabel(node, memberTeams)}: ${node.label}. ${RISK_LABEL[node.risk]}${node.origin === 'demo' ? ', synthetic' : ''}.`}
                className={`impact-node kind-${node.kind} risk-${node.risk}${active ? ' is-selected' : ''}`}
                transform={`translate(${node.x} ${node.y})`}
                onClick={() => {
                  setSelected(node.id);
                  setFocused(node.id);
                }}
                onFocus={() => setFocused(node.id)}
                onKeyDown={(e) => onNodeKey(e, node.id)}
              >
                <title>{node.label}</title>
                <rect width={NODE_WIDTH} height={NODE_HEIGHT} rx="8" />
                <text x="12" y="18" className="impact-node-kind">
                  {kindLabel(node, memberTeams)}
                  {node.origin === 'demo' ? ' (synthetic)' : ''}
                </text>
                <text x="12" y="36" className="impact-node-label">
                  {line1}
                </text>
                {line2 ? (
                  <text x="12" y="51" className="impact-node-label">
                    {line2}
                  </text>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>
      {chosen ? <NodeDetails node={chosen} incoming={incoming} memberTeams={memberTeams} /> : null}
    </div>
  );
}

function NodeDetails({
  node,
  incoming,
  memberTeams,
}: {
  node: LayoutNode;
  incoming: LayoutEdge | undefined;
  memberTeams: ReadonlySet<string>;
}) {
  const { openInJira } = useSite();
  const own = node.path ? sourcePath(node.path) : null;
  return (
    <section className="impact-graph-details" aria-label="Selected node">
      <h4 className="impact-details-title" aria-live="polite">
        {kindLabel(node, memberTeams)}: {node.label}
      </h4>
      <p className="impact-details-risk">
        {node.source === 'teamwork-graph' ? 'From Teamwork Graph' : RISK_LABEL[node.risk]}
        {node.origin === 'demo' ? '. Synthetic demo data.' : '.'}
      </p>
      {node.unknown ? (
        <p>
          Not assessed. {node.unknown.reason} (source: {SOURCE_LABELS[node.unknown.source]})
        </p>
      ) : null}
      {incoming?.hop ? (
        <>
          <p>
            <strong>Why it is here:</strong> {incoming.hop.basis}
          </p>
          <p>
            {edgeWords(incoming)}
            {incoming.suspected ? ', rests on a suspected finding' : ''}. Source:{' '}
            {SOURCE_LABELS[incoming.hop.provenance.source]}
            {incoming.hop.provenance.rule ? `. Rule: ${incoming.hop.provenance.rule}` : ''}
          </p>
          {incoming.evidence.length > 0 ? (
            <ul className="impact-details-evidence">
              {incoming.evidence.map((ev) => {
                const link = sourcePath(ev.url, ev.kind);
                return (
                  <li key={ev.id}>
                    <span className="impact-evidence-title">{ev.title}</span>
                    {ev.excerpt ? <q className="impact-evidence-quote">{ev.excerpt}</q> : null}
                    {ev.origin === 'demo' ? (
                      <span className="impact-evidence-note">Synthetic demo source.</span>
                    ) : null}
                    {link ? (
                      <Button spacing="compact" onClick={() => openInJira(link.path)}>
                        Open in {link.product}
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      ) : node.depth === 0 && !node.unknown ? (
        <p>The change every path starts from.</p>
      ) : null}
      {own && !incoming?.evidence.some((e) => sourcePath(e.url, e.kind)?.path === own.path) ? (
        <Button spacing="compact" onClick={() => openInJira(own.path)}>
          Open in {own.product}
        </Button>
      ) : null}
    </section>
  );
}
