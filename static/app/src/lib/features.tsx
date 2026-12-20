import { createContext, useContext, type ComponentType, type ReactNode } from 'react';
import type { ReadinessGraph } from '@shared/graph/types';

/**
 * Mount points for features that other lanes are still building. Each slot is
 * empty by default, and an empty slot renders a plain "Not available yet"
 * placeholder: no data is invented for it. To mount a feature, pass its
 * component to `<App slots={...} />` (or `FeatureSlotsProvider`); nothing
 * else in the shell, routes or pages has to change.
 */

/** Props the Readiness check hands to an Impact Graph enhancement. */
export interface ImpactGraphSlotProps {
  /** The Jira issue key the check ran on. */
  changeKey: string;
  /** The deterministic graph the readiness check already loaded. Read it; never change it. */
  graph: ReadinessGraph;
}

export interface FeatureSlots {
  /**
   * The whole Drift screen body (route `/drift`), rendered under the page h1.
   * Its top-level headings must be h2, and it owns its loading, empty and error states.
   */
  drift?: ComponentType;
  /** Shown under the Impact path on a finished Readiness check. */
  impactGraph?: ComponentType<ImpactGraphSlotProps>;
}

export type FeatureSlotId = keyof FeatureSlots;

const FeatureSlotsContext = createContext<FeatureSlots>({});

export function FeatureSlotsProvider({
  slots,
  children,
}: {
  slots: FeatureSlots;
  children: ReactNode;
}) {
  return <FeatureSlotsContext.Provider value={slots}>{children}</FeatureSlotsContext.Provider>;
}

export function useFeatureSlots(): FeatureSlots {
  return useContext(FeatureSlotsContext);
}

/** True when a component is mounted for the slot. */
export function useFeatureAvailable(id: FeatureSlotId): boolean {
  return useFeatureSlots()[id] !== undefined;
}
