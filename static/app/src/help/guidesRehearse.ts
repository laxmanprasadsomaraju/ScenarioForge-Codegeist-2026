import type { Guide } from './types';

/** Guides 4 to 7: rehearse, read the report, fix and retest, find it again in History. */
export const REHEARSE_GUIDES: Guide[] = [
  {
    id: 'rehearsals',
    title: 'Recovery Rehearsals',
    summary:
      'Turn one finding into a short simulated outage: set your targets, take the decisions, watch the simulated clock.',
    badges: [
      {
        badge: 'Available',
        note: 'Rehearsals are built and played in your browser from the finding. No AI and no extra setup.',
      },
    ],
    env: [],
    journey: [7, 8, 9],
    routes: ['simulations'],
    before: [
      'A rehearsal is modelled. The change text and the runbook step in the briefing are real quotes; every consequence, every minute on the clock and every score is produced by fixed rules. The same choices always give the same result.',
      'Checks and rehearsals live in the browser tab. They are gone when you close it unless history saved them (see the History guide).',
    ],
    steps: [
      {
        text: 'On a readiness check that has findings, find the section {{Rehearse a finding}}. If there is more than one finding, choose one in {{Finding}}; each option reads like "Confirmed: step 3 of <runbook title>".',
        see: 'A short form under the headline. It says the outcomes are modelled by fixed rules, not observed.',
      },
      {
        text: 'Set the targets. {{Restore target (minutes)}} is required: whole minutes from 5 to 1440. ScenarioForge never assumes it, because no service tier is connected, so you decide how long recovery may take. {{Notify target (minutes, optional)}} is how soon stakeholders must hear (1 to 240); leave it empty to use the default of 15.',
        see: 'If you type a restore target that is not whole minutes from 5 to 1440, the form says "Enter whole minutes from 5 to 1440."',
        figure: 'rehearse-form',
      },
      {
        text: 'Press {{Rehearse this finding}}. It stays disabled until the targets are valid.',
        see: 'The {{Rehearsals}} page opens with a briefing and a badge reading "Modelled from" followed by the change key.',
      },
      {
        text: 'Read the briefing before you start. It shows the source change and your confidence ("Confirmed finding" or "Suspected finding, not yet confirmed"), your role (Incident commander), the restore target as "by T+N min", the quoted change text and the quoted runbook step, the {{Rules of the exercise}}, the four {{Objectives}} and the {{Runbook on file}}.',
        see: 'Quotes labelled "What changed, quoted from" and "Affected runbook step, quoted from". Nothing about consequences yet.',
        origin: 'real',
        figure: 'briefing',
      },
      {
        text: 'Press {{Start rehearsal}}. The clock is simulated: each action costs the minutes it would take in a real recovery, and you see what an action did only after you choose it.',
        see: 'A bar with "Simulated time T+0 min", "Decision 1" and "Next deadline". Your options are listed under the situation.',
        origin: 'modelled',
        figure: 'rehearsal-running',
      },
      {
        text: 'Take the decisions. Choose one option each time. Typical options include following the runbook step as written, checking recent changes to the retired dependency first, using the replacement in its place, escalating to the owner of the change, posting a status update, or bypassing security controls (which the rules penalise).',
        see: 'After each choice: "What happened:", a badge of Effective, Slow or Costly, "Took N min, clock now T+N", a "Modelled result" tag, any objective that changed, and "Why, from the evidence".',
        origin: 'modelled',
      },
      {
        text: 'Watch the {{Timeline}} and {{Objectives}} panels as you go. Objectives are Open, Met or Missed against their deadlines. {{On file}} keeps the runbook step and any service text in view.',
        see: 'Deadlines drawn as lines on the time rail that turn met or missed.',
      },
      {
        text: 'To stop, press {{Leave rehearsal}}, then {{Discard}} to throw it away or {{Keep going}}. After the last decision the after-action report opens by itself.',
        see: 'Back at the briefing after a discard, or the report after the final decision.',
      },
    ],
    see: [
      'A briefing with real quotes, then a clock that moves only when you decide.',
      'Every consequence tagged "Modelled result".',
      'An after-action report when the last decision is taken.',
    ],
    trouble: [
      {
        problem: 'I cannot find {{Rehearse a finding}}.',
        fix: 'It appears only on a readiness check that has findings. A check with no findings or Not assessed has nothing to rehearse. Without a change you can still press {{Try the synthetic demo}} on the {{Command center}}.',
      },
      {
        problem: '{{Rehearse this finding}} is disabled.',
        fix: 'The restore target must be whole minutes from 5 to 1440, and the notify target (if filled in) whole minutes from 1 to 240.',
      },
      {
        problem: 'The screen says "Synthetic scenario".',
        fix: 'You are on the demo rehearsal, not one built from your change. Open {{Readiness checks}} and rehearse one of its findings, or press {{Use the synthetic demo scenario instead}} to switch the other way.',
      },
      {
        problem: 'My rehearsal disappeared after a reload.',
        fix: 'In-progress and finished rehearsals live in the browser tab. Finished runs are kept only if history saved them; see the History guide.',
      },
      {
        problem: 'The outcome seems unfair.',
        fix: 'Outcomes follow fixed scenario rules written down in the report. Open the evidence under each decision in the report to see why.',
      },
    ],
    example: [
      {
        origin: 'real',
        text: 'Briefing quotes for MC-62: the change text "We will decommission the LegacyAuth tenant on 30 November." and the runbook step `authctl failover --target legacyauth` from `[DEMO] RB-AUTH-01`, step 3.',
        source: 'docs/M3_LIVE_TEST.md, check 3',
      },
      {
        origin: 'modelled',
        text: 'Owner’s first rehearsal, restore target 30 minutes: followed step 3 as written (the modelled failure), checked the LegacyAuth change, notified late, then used NimbusID. Result: 26 simulated minutes, 3 of 4 objectives met, and the stakeholder notice deadline missed. These minutes are the model’s, not a measurement of a real recovery.',
        source: 'docs/M4_M5_LIVE_TEST.md, M5 run 1',
      },
    ],
  },
  {
    id: 'report',
    title: 'After-Action Reports',
    summary: 'Read what happened, why, which objectives were met and what the report recommends.',
    badges: [{ badge: 'Available', note: 'Every report is computed from your decisions.' }],
    env: [],
    journey: [10],
    routes: ['simulations', 'reports'],
    before: [
      'The report opens by itself after the final decision. It is built from your choices and the scenario rules, so everything in it is modelled except the quoted Jira and Confluence text.',
    ],
    steps: [
      {
        text: 'Read the headline under {{After-action report}}: "N of M objectives met", then the stats {{Modelled time}}, {{Missed deadlines}}, {{Decisions}} (with how many were effective and costly) and {{Verdict}}.',
        see: 'Verdict reads "Gap found" if you identified the recovery gap during the run, or "Gap not found" if you did not.',
        figure: 'report',
      },
      {
        text: 'Read each objective. Each is marked Met or Missed with a sentence explaining why, for example whether restore finished before its deadline or the stakeholder notice went out in time.',
        see: 'Four objectives: restore within the target, notify stakeholders within the target, identify the recovery gap, keep security controls in place.',
        origin: 'modelled',
      },
      {
        text: 'Walk the {{Decision timeline}}. Each decision shows its simulated minute, what you chose, its rating, the narrative and an {{Evidence}} disclosure with the quoted sources behind it. {{Show the time rail}} draws the same events against the deadlines.',
        see: 'Decisions in order with T+ minutes. Evidence quoted earlier is listed once and referenced afterwards.',
      },
      {
        text: 'Read {{Recovery gap}}. It states whether you found the gap and shows the {{Exact correction}}: what the step uses now, the proposed replacement, and the quoted sentence from the change.',
        see: '"Now uses" with the old value struck through and "Proposed replacement" with the new one, plus the quote.',
        origin: 'real',
      },
      {
        text: 'Read {{Recommended corrections}}, {{Uncertainties}} and {{Next actions}}. Uncertainties always say that times and outcomes are modelled, and that fix approvals are simulated and held in this tab only.',
        see: 'A list of proposed fixes with their four-state tracker, then plain-language caveats.',
      },
    ],
    see: [
      'An objectives headline, four objective rows and a decision-by-decision timeline.',
      'The exact correction beside a quoted sentence from the change.',
      'A caveat list that never claims the outcome was observed.',
    ],
    trouble: [
      {
        problem: 'The verdict says "Gap not found" and I do not understand why.',
        fix: 'It means you did not identify the gap in this run (for example by following the step as written and never checking the change). It does not mean there is no gap. The Uncertainties list says so.',
      },
      {
        problem: 'I closed the tab and the report is gone.',
        fix: 'Reports that were not saved are not recoverable. If history is enabled, finished runs are saved and listed in {{History}}. The line under the result says whether this one was saved.',
      },
      {
        problem: 'The report says "Not saved: history is not enabled in this environment."',
        fix: 'This environment has no app storage switched on. The report stays available under "This tab only" in {{History}} until the tab closes.',
      },
      {
        problem: 'I want to run it again.',
        fix: 'Press {{Rehearse again}} under Next actions for a fresh run of the same scenario.',
      },
    ],
    example: [
      {
        origin: 'modelled',
        text: 'Owner’s first MC-62 report: 3 of 4 objectives met in 26 simulated minutes, with the stakeholder notice deadline missed.',
        source: 'docs/M4_M5_LIVE_TEST.md, M5 run 1',
      },
      {
        origin: 'real',
        text: 'The quoted sentence beside the correction is the real Jira description text from MC-62, unchanged.',
        source: 'docs/M3_LIVE_TEST.md, check 2',
      },
    ],
  },
  {
    id: 'fixes',
    title: 'Fixes & Targeted Retests',
    summary:
      'Approve a fix inside the simulation, replay the same outage against the corrected plan, and read the verdict.',
    badges: [
      {
        badge: 'Available',
        note: 'Approval and retest happen only in the simulation, in this browser tab.',
      },
    ],
    env: ['create'],
    journey: [11, 12],
    routes: ['simulations'],
    before: [
      'A simulated fix does not update the real runbook and does not create or change anything in Jira or Confluence. It changes the model so you can see whether the gap would close. The real runbook still has the gap until a person fixes it.',
    ],
    steps: [
      {
        text: 'In the report, open {{Recommended corrections}}. Each proposed fix has a description and a four-line tracker: {{Proposed}}, {{Approved (simulated, this tab)}}, {{Jira work item created}} and {{Runbook updated}}.',
        see: 'Proposed reads "Yes, by this report". Jira work item created reads "Not available: write permission not granted". Runbook updated reads "Not tracked".',
        figure: 'fixes',
      },
      {
        text: 'Tick {{Approve for the retest}} on each fix you would choose. This is a demo approval: it is held in this tab only and creates nothing in Jira.',
        see: 'The tracker line for that fix changes to "Approved for the retest".',
        origin: 'modelled',
      },
      {
        text: 'Press {{Run targeted retest}}. It is disabled until at least one fix is approved.',
        see: 'The page becomes {{Targeted retest}} with a note: the same outage replays against the corrected recovery plan with your approved fixes applied.',
      },
      {
        text: 'Take the decisions again. The runbook step now appears as updated, so following it works.',
        see: 'The same simulated clock and objectives as before.',
        origin: 'modelled',
      },
      {
        text: 'Read the {{Retest report}}. The verdict reads "Retest verdict:" followed by {{Gap resolved}}, {{Gap still failing}} or {{Inconclusive}}, and a before and after comparison of both runs.',
        see: 'A scope line: "Modelled, not measured. No runbook change or Jira work item is recorded, so the real runbook still has the gap until someone fixes it." and a table of objectives tied to the gap.',
        figure: 'retest-verdict',
      },
      {
        text: 'Follow Next actions. After a resolved retest the report tells you to update the runbook itself, because the fix is applied only in the simulation. If the gap is still failing, choose a different correction and rehearse again.',
        see: 'The line "Update <runbook title> itself: the fix is applied only in the simulation."',
      },
    ],
    see: [
      'A verdict word with an explicit "in the simulation" scope.',
      'A before and after view of both runs.',
      'No Jira work item and no runbook change recorded.',
    ],
    trouble: [
      {
        problem: '{{Run targeted retest}} is disabled.',
        fix: 'Approve at least one fix first. The page says: Approve at least one fix to retest the gap. Approval here is a demo step and creates nothing in Jira.',
      },
      {
        problem: 'The verdict is {{Inconclusive}}.',
        fix: 'The retest avoided the step that had the gap, so the fix was not exercised. Rehearse again and follow the corrected step.',
      },
      {
        problem: 'The verdict is {{Gap still failing}}.',
        fix: 'The approved fix did not close the gap in the model. Choose a different correction and rehearse again.',
      },
      {
        problem: 'I approved a fix but the runbook did not change.',
        fix: 'That is by design. ScenarioForge never edits Confluence. Update the runbook yourself, then run the check again.',
      },
    ],
    example: [
      {
        origin: 'modelled',
        text: 'Owner approved only the runbook step 3 correction (replace LegacyAuth with NimbusID) as a demo approval, then ran the targeted retest: 11 simulated minutes, 4 of 4 objectives met, verdict "Gap resolved". This is a result in the simulation only; the real runbook was not edited and no Jira work item was created.',
        source: 'docs/M4_M5_LIVE_TEST.md, M5 runs 2 and 3 and Limitations',
      },
    ],
  },
  {
    id: 'history',
    title: 'History & Session IDs',
    summary:
      'Find saved rehearsals and retests, check their integrity, and copy a Session ID to use with the Rovo agents.',
    badges: [
      {
        badge: 'Needs configuration',
        note: 'Saving needs app storage switched on for the environment (the Forge variable SF_STORAGE set to enabled). Without it, reports stay in the tab.',
      },
    ],
    env: ['history'],
    journey: [13],
    routes: ['reports'],
    before: [
      'History shows only your own rehearsals. Each saved record is checked again every time you open it: ScenarioForge replays your recorded decisions and compares the result.',
    ],
    steps: [
      {
        text: 'Finish a rehearsal. A line under the result says what happened to it: "Saved to your rehearsal history." or "Not saved: history is not enabled in this environment."',
        see: 'One of those two sentences, or "Not saved:" with a reason.',
      },
      {
        text: 'Open {{History}}. {{Saved rehearsals}} lists runs newest first with the scenario, when it completed, the original result ("N of M objectives met"), any retests and a status of "Saved, checked when opened".',
        see: 'A table with {{Open report}} on each run and {{Open retest}} on each retest.',
        figure: 'history-list',
      },
      {
        text: 'Press {{Open report}}. The record is re-verified and then shown as the same report you saw after the run, with extra facts above it.',
        see: 'Facts for Completed, {{Session ID}}, and Integrity ("Verified", with "Replayed from the saved decisions").',
        figure: 'history-detail',
      },
      {
        text: 'Copy the Session ID: press {{Copy}} next to it. If the browser blocks the clipboard, the ID is selected for you; press Ctrl+C or Cmd+C.',
        see: '"Copied", or "Press Ctrl+C or Cmd+C to copy". Real IDs are long identifiers (UUIDs).',
      },
      {
        text: 'Use {{Back to history}} to return to the list. Focus goes back to the button you opened the record from.',
        see: 'The list, with the integrity status you saw beside the record.',
      },
    ],
    see: [
      'Saved runs with integrity status, or a plain statement that history is not enabled.',
      'A Session ID with a Copy button on every saved record.',
    ],
    trouble: [
      {
        problem:
          'History says "History could not be loaded." or "not enabled in this environment".',
        fix: 'App storage is not switched on here, so nothing is saved. Reports from this browser tab are listed under "This tab only" until you close it. {{Settings}} shows the same state under Rehearsal history and retention.',
      },
      {
        problem: 'A record says "This record failed its integrity check and is not shown."',
        fix: 'The status is {{Tampered}}: the saved record no longer matches its checksum, so it is not displayed. {{Unverifiable}} means it was made by an older engine version or cannot be checked.',
      },
      {
        problem: 'A record says "This rehearsal is not in your history."',
        fix: 'It may have expired (90 days) or you can no longer view its change in Jira. The status shows {{Not found}}.',
      },
      {
        problem: 'There is no Session ID.',
        fix: 'Only saved records have one. A report from "This tab only" was never saved.',
      },
    ],
  },
];
