import { useCallback, useEffect, useState } from 'react';
import { rovo } from '@forge/bridge';
import { HISTORY_NOT_ENABLED, RECOVERY_TERMS } from '@shared/api';
import { api } from '../lib/api';
import { bridgeCall } from '../lib/preview';
import { remediationCreateUiEnabled } from '../lib/remediationCreator';
import type { EnvFeature } from './types';

/**
 * What the Help page can honestly say about one feature in this environment.
 *  on        read from a resolver and enabled
 *  off       read from a resolver and not enabled (or not connected)
 *  unknown   the check failed: never shown as enabled
 *  config    cannot be read from the browser; depends on how the app is configured
 *  disabled  switched off in this build
 *  idle      not asked yet (Confluence is checked only when the reader presses the button)
 *  checking  in flight
 */
export type ProbeState = 'checking' | 'on' | 'off' | 'unknown' | 'config' | 'disabled' | 'idle';

export interface Probe {
  state: ProbeState;
  /** The short answer, in words. */
  label: string;
  /** One sentence of detail, from the resolver's own text where there is one. */
  detail?: string;
  /** Present for features that are read only on request. */
  check?: () => void;
}

export const FEATURE_NAMES: Record<EnvFeature, string> = {
  jira: 'Jira',
  confluence: 'Confluence',
  history: 'History (saved rehearsals)',
  crisis: 'Crisis room (team rooms)',
  ai: 'Rovo agents and AI',
  create: 'Create in Jira',
};

const CHECKING: Probe = { state: 'checking', label: 'Checking' };

function useResolverProbe(load: (() => Promise<Probe>) | null): Probe {
  // The answer belongs to the load that produced it, so a new load reads as checking again.
  const [done, setDone] = useState<{ load: () => Promise<Probe>; probe: Probe } | null>(null);
  useEffect(() => {
    if (!load) return;
    let live = true;
    load()
      .then((probe) => live && setDone({ load, probe }))
      .catch(
        () => live && setDone({ load, probe: { state: 'unknown', label: 'Could not be checked' } }),
      );
    return () => {
      live = false;
    };
  }, [load]);
  return done && done.load === load ? done.probe : CHECKING;
}

const loadJira = async (): Promise<Probe> => {
  const r = await api.getConnectionStatus();
  if (!r.ok) return { state: 'unknown', label: 'Could not be checked', detail: r.error.message };
  return r.data.connected
    ? { state: 'on', label: 'Connected', detail: 'ScenarioForge can read Jira as you.' }
    : { state: 'off', label: 'Not connected', detail: 'Jira did not accept the connection check.' };
};

const loadHistory = async (): Promise<Probe> => {
  const r = await api.listRehearsalHistory();
  if (!r.ok) return { state: 'unknown', label: 'Could not be checked', detail: r.error.message };
  const data = r.data;
  if (data.status === 'OK' || data.status === 'CONFLICT') {
    return {
      state: 'on',
      label: 'Enabled in this environment',
      detail: 'Finished rehearsals are saved to your own history.',
    };
  }
  // The resolver answers UNAVAILABLE both when no storage is configured and when storage
  // failed just now. Only the first is "not enabled"; the second is a check that failed.
  if (data.status === 'UNAVAILABLE' && data.detail === HISTORY_NOT_ENABLED) {
    return {
      state: 'off',
      label: 'Not enabled in this environment',
      detail: data.detail,
    };
  }
  return {
    state: 'unknown',
    label: 'Could not be checked',
    detail: 'detail' in data ? data.detail : 'History could not be read.',
  };
};

const loadCrisis = async (): Promise<Probe> => {
  const r = await api.crisisStatus();
  if (!r.ok) return { state: 'unknown', label: 'Could not be checked', detail: r.error.message };
  if (r.data.status === 'AVAILABLE') {
    return {
      state: 'on',
      label: 'Enabled in this environment',
      detail: 'Team rooms can be opened. Joining with two real users is not yet tested live.',
    };
  }
  if (r.data.status === 'UNAVAILABLE') {
    return { state: 'off', label: 'Not enabled in this environment', detail: r.data.detail };
  }
  return { state: 'unknown', label: 'Could not be checked', detail: r.data.detail };
};

async function loadAi(): Promise<Probe> {
  let rovoNote: string;
  try {
    rovoNote = (await bridgeCall(() => rovo.isEnabled())) === true ? 'Detected' : 'Not detected';
  } catch {
    rovoNote = 'Could not be checked';
  }
  return {
    state: 'config',
    label: 'Depends on configuration: check Settings',
    detail: `The ScenarioForge AI switch cannot be read from this page. Rovo on this site: ${rovoNote}. The eight read-only actions run with AI on or off; a usage limit applies only when AI is on.`,
  };
}

const CREATE: Probe = remediationCreateUiEnabled()
  ? {
      state: 'unknown',
      label: 'Requested by this build, refused without write permission',
      detail: 'The server still refuses to create work items while it has no write permission.',
    }
  : {
      state: 'disabled',
      label: 'Disabled in this build',
      detail: 'No write permission: nothing is ever created in Jira.',
    };

/** Reads the state of one feature. Calls only existing read-only resolvers, and only when its row is shown. */
export function useProbe(feature: EnvFeature): Probe {
  const load =
    feature === 'jira'
      ? loadJira
      : feature === 'history'
        ? loadHistory
        : feature === 'crisis'
          ? loadCrisis
          : feature === 'ai'
            ? loadAi
            : null;
  const resolved = useResolverProbe(load);
  const [confluence, setConfluence] = useState<Probe>({
    state: 'idle',
    label: 'Not checked yet',
    detail: 'Reading Confluence is done only when you ask.',
  });

  const checkConfluence = useCallback(() => {
    setConfluence({ state: 'checking', label: 'Checking' });
    api
      .listRecoveryPages({ terms: [...RECOVERY_TERMS], spaceKey: null, maxResults: 1 })
      .then((r) =>
        setConfluence(
          r.ok
            ? {
                state: 'on',
                label: 'Connected',
                detail: 'Confluence answered a read-only search as you.',
              }
            : {
                state: 'off',
                label: 'Not connected or not readable',
                detail: r.error.message,
              },
        ),
      )
      .catch(() => setConfluence({ state: 'unknown', label: 'Could not be checked' }));
  }, []);

  if (feature === 'confluence') return { ...confluence, check: checkConfluence };
  if (feature === 'create') return CREATE;
  return resolved;
}
