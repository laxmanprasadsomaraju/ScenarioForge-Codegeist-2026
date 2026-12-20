import type { RouteId } from '../lib/routes';
import type { AppGuideId as GuideId } from './ids';

/**
 * The only feature badges a guide may carry. They describe the code on this
 * branch, never an environment: what an environment actually has switched on
 * is read live and shown separately ("Status in this environment").
 */
export const FEATURE_BADGES = [
  'Available',
  'Needs configuration',
  'Disabled in this build',
  'Pending, not yet tested live',
] as const;
export type FeatureBadge = (typeof FEATURE_BADGES)[number];

/** Features whose state in this environment the Help page can read or say it cannot. */
export type EnvFeature = 'jira' | 'confluence' | 'history' | 'crisis' | 'ai' | 'create';

/**
 * Inline markup used in every guide string:
 *   {{Label}}  an exact on-screen label (checked against the source by a test)
 *   `text`     a command, key or value shown as code
 */
export interface Step {
  text: string;
  /** What the screen should show after this step. */
  see?: string;
  /** Marks the step as quoted real text or as a modelled outcome. */
  origin?: 'real' | 'modelled';
  /** A captured screenshot (id in figures.ts) shown under the step. */
  figure?: string;
  /** A screenshot that has not been captured yet (id in placeholders.ts). */
  placeholder?: string;
}

export interface Trouble {
  problem: string;
  fix: string;
}

export interface ExampleLine {
  origin: 'real' | 'modelled' | 'live-test';
  text: string;
  /** The repository document that records it. */
  source: string;
}

export interface Guide {
  id: GuideId;
  title: string;
  summary: string;
  /** Static badges from the fixed set, with a sentence on what each means here. */
  badges: { badge: FeatureBadge; note: string }[];
  /** Features to read live and show as "Status in this environment". */
  env: EnvFeature[];
  /** Journey step numbers (1 to 16) this guide covers. */
  journey: number[];
  /** The screens this guide teaches; Help links to each one. */
  routes?: RouteId[];
  before?: string[];
  steps: Step[];
  /** What you should see when the guide is done. */
  see: string[];
  trouble: Trouble[];
  /** The MC-62 worked example, as far as this guide goes. */
  example?: ExampleLine[];
}

export interface Figure {
  /** File name under src/assets/help (no path). */
  file: string;
  alt: string;
  /** Describes the capture; the standard "Dev preview, synthetic data" label is added on screen. */
  caption: string;
  /** The capture shows PREVIEW-14, which stands in for MC-62 in the dev-preview fixtures. */
  standsInForMc62?: boolean;
  width: number;
  height: number;
}

export interface Placeholder {
  /** Short sentence on what is missing. */
  label: string;
}

export interface JourneyStep {
  n: number;
  title: string;
  guide: GuideId;
}
