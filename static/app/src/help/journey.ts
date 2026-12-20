import type { JourneyStep, Placeholder } from './types';

/** The sixteen steps of the end-to-end walk, each pointing at the guide that teaches it. */
export const JOURNEY: JourneyStep[] = [
  { n: 1, title: 'Open ScenarioForge', guide: 'getting-started' },
  { n: 2, title: 'Find a Jira change', guide: 'readiness' },
  { n: 3, title: 'Run a readiness check', guide: 'readiness' },
  { n: 4, title: 'Understand Confirmed, Suspected and Not assessed', guide: 'evidence' },
  { n: 5, title: 'Inspect the Jira and Confluence evidence', guide: 'evidence' },
  { n: 6, title: 'Follow the impact path', guide: 'evidence' },
  { n: 7, title: 'Create a rehearsal', guide: 'rehearsals' },
  { n: 8, title: 'Set the restore and notification targets', guide: 'rehearsals' },
  { n: 9, title: 'Make decisions on the simulated clock', guide: 'rehearsals' },
  { n: 10, title: 'Read the after-action report', guide: 'report' },
  { n: 11, title: 'Review the proposed fixes', guide: 'fixes' },
  { n: 12, title: 'Approve a simulated fix and run a targeted retest', guide: 'fixes' },
  { n: 13, title: 'Open History, inspect runs and copy the Session ID', guide: 'history' },
  {
    n: 14,
    title: 'Use the Recovery Investigator and the Exercise Facilitator',
    guide: 'rovo-agents',
  },
  { n: 15, title: 'Create and join a Crisis room', guide: 'crisis' },
  { n: 16, title: 'Preview remediation and the human approval process', guide: 'remediation' },
];

/**
 * Screenshots that cannot be captured in the dev preview (authenticated
 * Atlassian screens, Rovo chat, admin consent, two real users). Each is shown
 * as one small honest line and must be listed in docs/HELP_SCREENSHOT_CHECKLIST.md.
 */
export const PLACEHOLDERS: Record<string, Placeholder> = {
  'SN-01': { label: 'ScenarioForge in Jira’s app navigation' },
  'SN-02': { label: 'The real Jira issue and Confluence runbook step side by side' },
  'SN-03': { label: 'The agents in Rovo chat with their starter prompts' },
  'SN-04': { label: 'The Exercise Facilitator explaining a saved rehearsal from a Session ID' },
  'SN-05': { label: 'An agent reply when ScenarioForge AI is off' },
  'SN-06': { label: 'A second person joining a Crisis room from an invite link' },
  'SN-07': { label: 'The consent screen listing ScenarioForge’s permissions' },
};
