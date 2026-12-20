import type { ApiError } from '@shared/api';
import type { StatusTone } from '../components/Badge';
import type { TwgCheck } from './sourceChecks';

/**
 * Settings → Connected sources. Every status comes from something that actually
 * happened or from configuration, never from declared scopes, an enabled flag
 * alone or a successful deploy:
 *
 * - Connected: a real read succeeded (Jira check, a Confluence page read in a
 *   readiness check, or the Teamwork Graph view in this tab).
 * - Available, checked when used: configured, not yet verified in this tab.
 * - Not configured: switched off for this environment.
 * - Permission required / Temporarily unavailable: what the last real check said.
 */

export type SourceState =
  | 'connected'
  | 'checking'
  | 'available'
  | 'permitted'
  | 'not-configured'
  | 'permission-required'
  | 'unavailable'
  | 'via-jira';

export interface SourceRow {
  name: string;
  state: SourceState;
  status: string;
  tone: StatusTone;
  /** What ScenarioForge uses it for. */
  use: string;
  /** When it is checked and where the user can verify it. */
  check: string;
}

const LABEL: Record<SourceState, { status: string; tone: StatusTone }> = {
  connected: { status: 'Connected', tone: 'info' },
  checking: { status: 'Checking', tone: 'unknown' },
  available: { status: 'Available, checked when used', tone: 'unknown' },
  permitted: { status: 'Permitted, checked on use', tone: 'unknown' },
  'not-configured': { status: 'Not configured', tone: 'unknown' },
  'permission-required': { status: 'Permission required', tone: 'warning' },
  unavailable: { status: 'Temporarily unavailable', tone: 'danger' },
  'via-jira': { status: 'Read through Jira', tone: 'unknown' },
};

const time = (iso: string) => new Date(iso).toISOString().slice(11, 16);

export type JiraCheck =
  | { kind: 'loading' }
  | { kind: 'ready'; teamworkGraph?: 'configured' | 'not-configured' }
  | { kind: 'error'; code: ApiError['code'] };

export interface SourceInputs {
  jira: JiraCheck;
  /** Runbook pages Confluence returned in readiness checks run in this tab. */
  confluencePagesRead: number;
  twg: TwgCheck | null;
}

function row(name: string, state: SourceState, use: string, check: string): SourceRow {
  return { name, state, ...LABEL[state], use, check };
}

export function connectedSources({ jira, confluencePagesRead, twg }: SourceInputs): SourceRow[] {
  const jiraState: SourceState =
    jira.kind === 'loading'
      ? 'checking'
      : jira.kind === 'ready'
        ? 'connected'
        : jira.code === 'FORBIDDEN' || jira.code === 'UNAUTHENTICATED'
          ? 'permission-required'
          : 'unavailable';

  const confluence = confluencePagesRead > 0;

  let twgState: SourceState;
  let twgCheck: string;
  const configured = jira.kind === 'ready' ? jira.teamworkGraph : undefined;
  if (twg && twg.status !== 'not-connected') {
    twgState =
      twg.status === 'connected' || twg.status === 'connected-empty'
        ? 'connected'
        : twg.status === 'permission-required'
          ? 'permission-required'
          : 'unavailable';
    twgCheck = `Checked in the Teamwork Graph view at ${time(twg.at)} UTC${
      twg.status === 'connected-empty' ? '; it answered with no relationships for that change' : ''
    }. Check again there.`;
  } else if (configured === 'configured') {
    twgState = 'available';
    twgCheck =
      'Checked when used: open a readiness check, then Impact path → Teamwork Graph, to verify it live.';
  } else if (jira.kind === 'loading') {
    twgState = 'checking';
    twgCheck = 'Checking now.';
  } else {
    // 'not-configured', or a build that does not report it: never shown as available.
    twgState = 'not-configured';
    twgCheck =
      configured === 'not-configured'
        ? 'Not set up for this environment.'
        : 'This build does not report whether it is set up.';
  }

  return [
    row(
      'Jira',
      jiraState,
      'Changes and your own profile, read only, as you.',
      'Checked automatically when ScenarioForge opens.',
    ),
    row(
      'Confluence',
      confluence ? 'connected' : 'permitted',
      'Runbook search and page steps, read only, as you.',
      confluence
        ? `${confluencePagesRead} runbook page${confluencePagesRead === 1 ? '' : 's'} read in readiness checks in this tab.`
        : 'Checked each time you open Runbooks or run a readiness check.',
    ),
    row(
      'Jira Service Management',
      'via-jira',
      "The change's Affected services field, when the site has one.",
      'No separate Jira Service Management connection: the field is read through Jira during a readiness check.',
    ),
    row(
      'Teamwork Graph',
      twgState,
      'Reads Confluence document contributors and related page relationships on demand, subject to permissions.',
      twgCheck,
    ),
  ];
}
