import { useSyncExternalStore } from 'react';
import type { TwgConnectivity, TwgViewStatus } from '@shared/graph/twgView';

/**
 * The last Teamwork Graph result seen in this browser tab, written by the
 * Teamwork Graph view when the user opens it. Settings reads it so it can say
 * what was actually verified, without calling Teamwork Graph itself.
 * Not persisted: closing the tab forgets it.
 */
export interface TwgCheck {
  status: TwgViewStatus;
  connectivity: TwgConnectivity;
  at: string;
}

let last: TwgCheck | null = null;
const listeners = new Set<() => void>();

export function recordTwgCheck(check: TwgCheck): void {
  last = check;
  listeners.forEach((l) => l());
}

export function resetTwgCheck(): void {
  last = null;
  listeners.forEach((l) => l());
}

export function useTwgCheck(): TwgCheck | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => last,
    () => last,
  );
}
