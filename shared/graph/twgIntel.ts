import type { DataOrigin } from '../domain/types';
import type { TwgCall } from './twg';
import type { GraphEdge, GraphEdgeKind, GraphNode, GraphNodeKind, UnassessedLink } from './types';

/**
 * CONTRACT for the Teamwork Graph recovery-intelligence workstreams
 * (owner: integration lead). Agents implement against these types; only the
 * lead edits this file.
 *
 * Rules every workstream follows:
 * - Only rows Teamwork Graph returned become nodes; every edge cites its query.
 * - Curated GraphQL queries or approved persisted queries only; no raw Cypher.
 * - Person ARIs (account ids) never leave the server mapping: opaque ids only.
 * - A document contributor / page owner / assignee / team member is never a
 *   "recovery owner". Nothing here claims operational risk.
 * - Empty is not absence (a missing scope also returns empty).
 */

/** Where a query starts. */
export type IntelStart = 'page' | 'issue' | 'user';

/** Product sections in the Teamwork Graph view. */
export type IntelSection = 'documentation' | 'engineering' | 'people';

/** One documented curated query, as the catalog records it. */
export interface CuratedQuerySpec {
  /** GraphQL root field, exactly as documented (curated-queries page). */
  field: string;
  start: IntelStart;
  /** Argument name the field takes for the start ARI (e.g. `id`, `userId`). */
  arg: 'id' | 'userId';
  /** Extra fixed arguments (e.g. `since: "P30D"`), as GraphQL literal text. */
  extraArgs?: string;
  /** Inline fragment selection for the returned type(s), ids + documented display fields. */
  fragment: string;
  /** Same with ids only (schema-rejection fallback). */
  fragmentIdsOnly: string;
  /** Returned object ARI must match this (anything else is ignored). */
  returnsAri: RegExp;
  nodeKind: GraphNodeKind;
  edgeKind: GraphEdgeKind;
  section: IntelSection;
  /** Plain basis text for the edge (what the relationship means, and what it does not). */
  basis: string;
  /** Per-object scopes this query needs (scopes page). */
  scopes: readonly string[];
}

/** Outcome of one section's reads for a change. */
export interface IntelSectionResult {
  section: IntelSection;
  origin: DataOrigin;
  /** Every call made, for status, provenance and "returned nothing" reporting. */
  calls: Array<{ spec: string; input: 'page' | 'issue' | 'person'; call: TwgCall }>;
  /** Nodes and edges this section contributes (deduplicated by the lead's merge). */
  nodes: GraphNode[];
  edges: GraphEdge[];
  unassessed: UnassessedLink[];
}

export type IntelFindingKind =
  | 'documentation-dependency'
  | 'engineering-work'
  | 'linked-deployment'
  | 'contributors-available'
  | 'ownership-not-established'
  | 'not-assessed';

/** One evidence-backed sentence in the findings summary. */
export interface IntelFinding {
  kind: IntelFindingKind;
  text: string;
  /** Queries (or `scenarioforge`) that back it; never empty. */
  basedOn: string[];
  observed: boolean;
  /** Optional next investigation step (site-relative path). */
  action?: { label: string; path: string };
}
