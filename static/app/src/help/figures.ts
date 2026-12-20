import type { Figure } from './types';

/**
 * Screenshots in src/assets/help, all captured from the local dev preview
 * (SF_PREVIEW=1, synthetic fixtures) by scripts/help-screenshots.mjs, with the
 * control for the step outlined by an injected highlight. They are bundled
 * with the app: no external URL, and Vite emits each as a file next to the
 * chunks (assetsInlineLimit is 0), never as a data: URI.
 */
const files = import.meta.glob('../assets/help/*.webp', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

/** The built URL for a file name under src/assets/help, or null if it is missing. */
export function figureUrl(file: string): string | null {
  return files[`../assets/help/${file}`] ?? null;
}

export const FIGURES: Record<string, Figure> = {
  'command-center': {
    file: 'command-center.webp',
    alt: 'The Command center page next to the collapsed navigation rail. The Jira connection line is outlined and numbered 1, the five-stage journey strip 2, and the Help & Guides icon in the rail 3.',
    caption:
      'Command center. 1: the connection line. 2: the journey strip. 3: Help & Guides in the navigation rail.',
    width: 1280,
    height: 760,
  },
  'mobile-menu': {
    file: 'mobile-menu.webp',
    alt: 'The open mobile menu at phone width, listing every destination. The Help & Guides entry is outlined and numbered 1, between History and Settings.',
    caption: 'Mobile menu (390 px wide). 1: Help & Guides sits above Settings.',
    width: 390,
    height: 760,
  },
  changes: {
    file: 'changes.webp',
    alt: 'The Changes page: a filter bar outlined and numbered 1, and the Check recovery impact button on the first row outlined and numbered 2.',
    caption: 'Changes. 1: the filter bar. 2: Check recovery impact on a row.',
    standsInForMc62: true,
    width: 1280,
    height: 760,
  },
  'readiness-answer': {
    file: 'readiness-answer.webp',
    alt: 'A readiness check result. The headline saying two recovery steps may depend on the change is outlined and numbered 1; the badges for one confirmed and one suspected finding, with the coverage line, are numbered 2.',
    caption:
      'Readiness check. 1: the headline. 2: the Confirmed and Suspected counts and the coverage line.',
    standsInForMc62: true,
    width: 1280,
    height: 800,
  },
  'finding-evidence': {
    file: 'finding-evidence.webp',
    alt: 'A finding on the readiness check. The Jira change quote beside the Confluence step quote is outlined and numbered 1, and the Why it is linked list above them is numbered 2.',
    caption:
      'A Confirmed finding. 1: the Jira and Confluence quotes side by side. 2: why it is linked.',
    standsInForMc62: true,
    width: 1280,
    height: 900,
  },
  'not-checked': {
    file: 'not-checked.webp',
    alt: 'The What was not checked section, outlined and numbered 1, beside the Coverage facts and the list of pages checked.',
    caption:
      'What was not checked. 1: the list of gaps, with Coverage and Pages checked beside it.',
    standsInForMc62: true,
    width: 1280,
    height: 760,
  },
  'impact-path': {
    file: 'impact-path.webp',
    alt: 'The Impact path section. The Sources strip is outlined and numbered 1; the path from the change through the subject to the recovery step, runbook page, service and owning team is numbered 2.',
    caption:
      'Impact path. 1: sources read. 2: the path. The preview fixture includes a sample service and team from a Teamwork Graph source; in the recorded live MC-62 run that source was not connected and service and team were Not assessed.',
    standsInForMc62: true,
    width: 1280,
    height: 900,
  },
  'rehearse-form': {
    file: 'rehearse-form.webp',
    alt: 'The Rehearse a finding form with 30 typed into the restore target. The restore target field is numbered 1, the optional notify target 2 and the Rehearse this finding button 3.',
    caption: 'Rehearse a finding. 1: restore target. 2: notify target. 3: Rehearse this finding.',
    standsInForMc62: true,
    width: 1280,
    height: 760,
  },
  briefing: {
    file: 'briefing.webp',
    alt: 'The rehearsal briefing. The Start rehearsal button is outlined and numbered 1, the quoted change text and runbook step 2, and the list of four objectives 3.',
    caption:
      'Briefing. 1: Start rehearsal. 2: the quoted change and runbook step. 3: the objectives.',
    standsInForMc62: true,
    width: 1280,
    height: 900,
  },
  'rehearsal-running': {
    file: 'rehearsal-running.webp',
    alt: 'A rehearsal after the first decision. The simulated clock reading T+10 min is outlined and numbered 1, and the What happened panel with its Costly badge and Modelled result tag is numbered 2.',
    caption:
      'A rehearsal in progress. 1: the simulated clock. 2: the modelled result of the decision. The minutes come from the choices made while capturing, not from the recorded MC-62 run.',
    standsInForMc62: true,
    width: 1280,
    height: 900,
  },
  report: {
    file: 'report.webp',
    alt: 'The after-action report. The headline 2 of 4 objectives met is outlined and numbered 1, the statistics and Gap found verdict 2, and the four objectives with Met or Missed 3.',
    caption:
      'After-action report. 1: objectives met. 2: statistics and verdict. 3: each objective. These figures come from the choices made while capturing, not from the recorded MC-62 run.',
    standsInForMc62: true,
    width: 1280,
    height: 900,
  },
  fixes: {
    file: 'fixes.webp',
    alt: 'The Recommended corrections section. The Approve for the retest checkbox is numbered 1 and the four-state tracker 2.',
    caption:
      'Recommended corrections. 1: Approve for the retest, ticked. 2: the four-state tracker. The tracker says a Jira work item is not available and the runbook update is not tracked.',
    standsInForMc62: true,
    width: 1280,
    height: 900,
  },
  remediation: {
    file: 'remediation.webp',
    alt: 'The Prepare a Jira work item section. The review strip, with Create in Jira reading Disabled: no write permission, is outlined and numbered 1, and the Review and approve the exact draft disclosure is numbered 2.',
    caption:
      'Prepare a Jira work item. 1: the review strip, where Create in Jira is disabled. 2: the disclosure that holds the draft and the approval.',
    standsInForMc62: true,
    width: 1280,
    height: 900,
  },
  'retest-verdict': {
    file: 'retest-verdict.webp',
    alt: 'The retest report. The Retest verdict: Gap resolved heading is numbered 1, and the scope line stating the result is modelled and the real runbook still has the gap is numbered 2.',
    caption:
      'Retest report. 1: the verdict. 2: the scope line. The figures come from the choices made while capturing, not from the recorded MC-62 run.',
    standsInForMc62: true,
    width: 1280,
    height: 900,
  },
  'history-list': {
    file: 'history-list.webp',
    alt: 'The History page listing three saved rehearsals. The Open report button on the first run is numbered 1 and its Saved, checked when opened status 2.',
    caption:
      'History. 1: Open report. 2: the integrity status. The saved runs are preview fixtures.',
    standsInForMc62: true,
    width: 1280,
    height: 760,
  },
  'history-detail': {
    file: 'history-detail.webp',
    alt: 'A saved report opened from History. The Session ID with its Copy button is outlined and numbered 1, and the Integrity line reading Verified is numbered 2.',
    caption:
      'A saved record. 1: the Session ID and Copy. 2: Integrity. The Session ID is a fixture value; real ones are long UUIDs.',
    width: 1280,
    height: 760,
  },
  'crisis-unavailable': {
    file: 'crisis-unavailable.webp',
    alt: 'The Crisis room page when team rooms are not enabled. The notice Team rooms are not available here and the Rehearse solo instead button are outlined and numbered 1.',
    caption:
      'Crisis room with team rooms not enabled, loaded with the preview switched to its storage-off state. 1: the notice and the Rehearse solo instead button.',
    width: 1280,
    height: 760,
  },
  'crisis-start': {
    file: 'crisis-start.webp',
    alt: 'The Open a team room form. The choice between a generated rehearsal and the demo scenario is numbered 1 and the Open room button 2, below the invite role checkboxes.',
    caption:
      'Open a team room. 1: choose the rehearsal. 2: Open room, after choosing which invite links to create.',
    width: 1280,
    height: 900,
  },
  'crisis-lobby': {
    file: 'crisis-lobby.webp',
    alt: 'The Crisis room lobby for the room owner. The Participants heading is numbered 1 and a newly created invite link with its Copy link button is numbered 2. Further invites are listed below.',
    caption:
      'Crisis room lobby. 1: participants. 2: a one-time invite link. This is one browser tab over an in-memory store, not a two-person room, and the invite values are throwaway development values.',
    width: 1280,
    height: 900,
  },
  settings: {
    file: 'settings.webp',
    alt: 'The Settings page. The Connected sources table is outlined and numbered 1, showing Jira connected, Confluence permitted and checked on use, and Jira Service Management and Teamwork Graph not connected.',
    caption: 'Settings. 1: Connected sources. The connection details are preview fixtures.',
    width: 1280,
    height: 900,
  },
};
