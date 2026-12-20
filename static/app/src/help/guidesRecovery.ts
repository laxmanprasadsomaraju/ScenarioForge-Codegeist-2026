import type { Guide } from './types';

/**
 * Guides for the runbook list and the 4.0 screens: Teamwork Graph, the
 * readiness gate, runbook drift, the digital twin, rehearsal comparison,
 * rehearsal drift and the evidence passport. Every {{label}} is checked
 * against the source by a test; every state named here is one the code shows.
 */
export const RECOVERY_GUIDES: Guide[] = [
  {
    id: 'runbooks',
    title: 'Runbooks',
    summary:
      'Browse the recovery pages ScenarioForge can find in Confluence and see exactly which steps it extracts from each.',
    badges: [
      { badge: 'Available', note: 'Reads Confluence as you; nothing is written.' },
      {
        badge: 'Needs configuration',
        note: 'Needs Confluence on the same site. Without it the page shows an error with a retry.',
      },
    ],
    env: ['confluence'],
    journey: [],
    routes: ['plans'],
    before: [
      'This page is read only. It shows the same pages and steps a readiness check reads, so you can see what a check will compare before you run one.',
    ],
    steps: [
      {
        text: 'Open {{Runbooks}} in the sidebar. The page is titled {{Recovery plans}} and is labelled as live Confluence data.',
        see: 'A table of {{Recovery pages}} with {{Page}}, {{Space}} and {{Updated}}, and a line such as "12 pages. Fetched" followed by the time.',
      },
      {
        text: 'To narrow the list, type a space key in {{Space key (optional)}} (letters and digits only, for example `OPS`) and press {{Search}}. Leave it empty to search every space you can view. {{Show query}} reveals the exact CQL that was sent.',
        see: 'The list for that space. If Confluence has more pages than were returned, the count line adds "(Confluence has more; narrow by space)".',
      },
      {
        text: 'Press a page title to open it.',
        see: 'A {{Recovery plan}} view with {{Extracted steps}}: "N numbered steps, in page order", then the steps.',
        origin: 'real',
      },
      {
        text: 'Read the facts under the steps: {{Source}}, {{Page updated}}, {{Read at}}, {{Read with}} (always "Your Confluence permissions") and {{Dependencies}}. Below them, {{Page text, quoted}} is the page as written.',
        see: 'The quoted page text. Dependencies are not listed here; they appear on the readiness check of a change that touches the page.',
      },
      {
        text: 'Press {{Open in Confluence}} to read the page itself, or {{Back to recovery pages}} to return to the list.',
        see: 'Confluence opens in a new tab; the list is where you left it.',
      },
    ],
    see: [
      'The recovery pages you can view, with when each was updated.',
      'The numbered steps ScenarioForge extracts, or {{No numbered steps}} when there are none.',
    ],
    trouble: [
      {
        problem: 'The page says {{No recovery pages found}}.',
        fix: 'Confluence returned no recovery pages you can view. Clear the space key, check that you can open the pages in Confluence, and press {{Show query}} to see what was searched.',
      },
      {
        problem: 'A page shows {{No numbered steps}}.',
        fix: 'The page has no numbered list, so ScenarioForge did not guess any steps and a readiness check cannot compare a change against it. A person can rewrite the procedure as a numbered list in Confluence.',
      },
      {
        problem: 'The space key field says "Use letters and digits only, for example OPS."',
        fix: 'Space keys have no spaces or punctuation. Fix the key, then press {{Search}}.',
      },
    ],
  },
  {
    id: 'teamwork-graph',
    title: 'Teamwork Graph',
    summary:
      'See what Atlassian Teamwork Graph links to a change and its runbooks: documentation, engineering work, people and teams, each with its evidence.',
    badges: [
      {
        badge: 'Available',
        note: 'A separate tab next to Recovery Impact on a readiness check. It reads only when you open it and never changes a finding.',
      },
      {
        badge: 'Needs configuration',
        note: 'Needs Teamwork Graph switched on by the app owner (a Forge setting) and the app installed with its Teamwork Graph read scopes. Linked pull requests, deployments and designs also need GitHub, Bitbucket or GitLab, a deployment integration, or Figma for Jira on the site.',
      },
    ],
    env: [],
    journey: [],
    routes: ['readiness'],
    before: [
      'Teamwork Graph is read as you, so it returns only what you can see. Its relationships sit beside ScenarioForge’s own evidence; they never create, upgrade or overrule a finding or the gate verdict.',
      'Team membership is not ownership. A person being in a team, or a contributor or page owner on the runbook, does not make them the recovery owner. Only a "Recovery owner:" line in the runbook counts, and that is declared in the runbook, not identity-verified (see the Readiness gate guide).',
    ],
    steps: [
      {
        text: 'Run a readiness check on a change (see Changes & Readiness Checks). Above the impact graph there are two tabs: {{Recovery Impact}} (the default, ScenarioForge’s own evidence) and {{Teamwork Graph}}.',
        see: 'Recovery Impact is open. Its Sources strip shows Teamwork Graph as {{Not used in this view}} with "See the Teamwork Graph tab."',
      },
      {
        text: 'Open the {{Teamwork Graph}} tab. It is read the first time you open it and kept while the page stays open.',
        see: '"Reading Teamwork Graph", then a status badge: {{Connected}}, {{Connected, no relationships found}}, {{Permission required}}, {{Not connected}} or {{Temporarily unavailable}}.',
      },
      {
        text: 'Choose a section tab: {{All evidence}}, {{Documentation}}, {{Engineering work}} or {{People and teams}}. Each shows how many relationships it holds.',
        see: 'The graph and "The same relationships as text" for that section. Empty sections are listed under the tabs with the reason they can be empty.',
      },
      {
        text: 'Narrow further with the filter chips. Relationship kind: {{Documentation}}, {{People}}, {{Teams}}, {{Engineering}}. Provenance: {{Observed}} (returned by Teamwork Graph), {{Inferred}} (derived from what was returned) and {{Not assessed}}. Press a chip to turn it off or on.',
        see: 'Fewer relationships. Not assessed notes that a chip hides stay listed under "Hidden by the current filters, still true:".',
      },
      {
        text: 'Open {{Evidence}} on a relationship to see where it came from: {{Query}}, {{Input node}}, {{Retrieved at}}, {{Relationship}}, {{Source}}, {{Provenance}} and, for people and teams, {{Ownership}}.',
        see: 'The ownership line says the relationship is not recovery ownership. Some relationships also offer a link to open the item in a new tab.',
        origin: 'real',
      },
      {
        text: 'Where a person is in many teams, only the first few are shown, with "shown of N teams returned. ScenarioForge does not fetch more." Use the show more or show first button to expand or collapse; it never reads more.',
        see: 'The same person with all returned teams, or the first few again.',
      },
      {
        text: 'Check freshness at the bottom: "Retrieved" with an age, per section. Press {{Refresh}} to read Teamwork Graph again.',
        see: 'A new retrieval time. An old read says it may be out of date.',
      },
    ],
    see: [
      'Relationships grouped into Documentation, Engineering work and People and teams, each with evidence.',
      'Gaps stated as Not assessed with a reason, never shown as empty or as a pass.',
      'People and teams shown as membership and page roles, never as recovery owners.',
    ],
    trouble: [
      {
        problem:
          'A section says "Connected with partial results" or a relationship kind is Not assessed.',
        fix: 'Some Teamwork Graph reads did not answer. A common reason is an intermittent schema rejection from Teamwork Graph ("query rejected by the schema"): the same query often succeeds on the next read. The relationships shown are real but the list may be incomplete. Press {{Refresh}}. Partial or not assessed is never a pass.',
      },
      {
        problem: 'Engineering work is empty.',
        fix: 'Linked pull requests, deployments and designs appear only when the site has GitHub, Bitbucket or GitLab, a deployment integration or Figma for Jira connected. An empty section does not mean the work does not exist.',
      },
      {
        problem: 'The status is {{Permission required}} or {{Not connected}}.',
        fix: 'Teamwork Graph is not switched on for this environment, or the app was installed without its Teamwork Graph read scopes. The Recovery Impact tab and the readiness check still work without it.',
      },
      {
        problem: 'A banner says "Not a live Teamwork Graph read".',
        fix: 'You are in the local preview with synthetic fixture data. Nothing on that screen came from Atlassian Teamwork Graph.',
      },
      {
        problem: 'Someone is shown in the team that owns a component. Are they the recovery owner?',
        fix: 'No. Team membership is not ownership, and Teamwork Graph roles never count towards the readiness gate. Ask the team, and record the owner on a "Recovery owner:" line in the runbook.',
      },
    ],
  },
  {
    id: 'readiness-gate',
    title: 'Readiness Gate',
    summary:
      'One verdict for one change, READY, NEEDS REVIEW, BLOCKED or UNKNOWN, with the evidence for each input and what is missing for READY.',
    badges: [
      {
        badge: 'Available',
        note: 'A deterministic verdict from the evidence read as you. No AI.',
      },
      {
        badge: 'Needs configuration',
        note: 'Runbook evidence needs Confluence. The latest-rehearsal input needs saved history (app storage); without it that input is Not assessed.',
      },
    ],
    env: ['jira', 'confluence', 'history'],
    journey: [],
    routes: ['gate'],
    before: [
      'The gate opens on the change you selected, or else on the change you last checked in this browser tab. Without either it says {{No change selected}}.',
      'Missing evidence never counts as ready. Any input that could not be assessed keeps the change off READY.',
    ],
    steps: [
      {
        text: 'Run a readiness check on the change first (see Changes & Readiness Checks), then open {{Readiness gate}} in the sidebar.',
        see: '"Evaluating readiness gate", then "Gate verdict for" the change key with one verdict badge.',
      },
      {
        text: 'Read the verdict. {{BLOCKED}}: a blocking input, such as a Confirmed runbook gap or a retest still failing. {{UNKNOWN}}: the core evidence is missing (the analysis failed or could not assess the change), so nothing can be said. {{NEEDS REVIEW}}: a Suspected gap, partial coverage, a security signal, or an input not assessed. {{READY}}: every input was assessed and is clean. The most severe wins, in that order.',
        see: 'One of the four verdicts, with {{Reasons}} under it.',
      },
      {
        text: 'Read {{Evidence by input}}. There are five inputs: Runbook gaps, Evidence completeness, Recovery owner, Latest rehearsal and Security controls. Each shows {{Clean}}, {{Review}}, {{Blocking}} or {{Not assessed}}, a summary, the evidence it used, and the {{Policy for clean:}} line that says exactly what clean requires.',
        see: 'Five input cards with quoted runbook lines where they exist. Latest rehearsal is clean only when the latest saved retest for this change resolved the gap; a rehearsal with no retest is Review, and no saved rehearsal is Not assessed.',
        origin: 'real',
      },
      {
        text: 'Read the Recovery owner input. It counts only an explicit `Recovery owner:` line (or table row) in each runbook read, with a `Last reviewed:` date within 180 days. A declared owner is shown as "declared in runbook, not identity-verified". Page creator, contributors, Teamwork Graph roles and team membership never count.',
        see: 'For example: declared owner "Payments SRE" (declared in runbook, not identity-verified), or "no Recovery owner: declaration".',
      },
      {
        text: 'Read the Security controls input. It is clean only when each runbook read states on a `Security controls preserved:` line which named controls the recovery path keeps (for example MFA or break-glass), and none states a bypassed control. A security keyword in the change alone is only a review signal.',
        see: 'The controls each runbook preserves, quoted, or "no Security controls preserved: statement".',
      },
      {
        text: 'Read {{What is missing for READY}}, {{Not assessed}} and {{Recommended actions}}. Each Not assessed item keeps the change from READY. Recommended actions say what a person can add, for example a `Recovery owner:` line and a `Last reviewed:` date in each runbook.',
        see: 'A short list of what to fix, and the note "Deterministic verdict, no AI." with the evaluation time.',
      },
      {
        text: 'Fix the evidence in Jira or Confluence yourself, run the readiness check again, then reopen the gate. ScenarioForge never edits a runbook.',
        see: 'The verdict recomputed from the new evidence.',
      },
    ],
    see: [
      'A single verdict with the reasons behind it.',
      'Five inputs, each with its policy and evidence.',
      'Declared owners labelled "declared in runbook, not identity-verified".',
    ],
    trouble: [
      {
        problem: 'The gate says {{No change selected}}.',
        fix: 'Pick a change in {{Changes}} or run a readiness check; the gate then opens on that change.',
      },
      {
        problem: 'The verdict is {{UNKNOWN}}.',
        fix: 'The analysis could not read or assess the change (for example it names nothing it retires or replaces, or Jira or Confluence could not be read). Read the Runbook gaps input for the reason. Unknown is never a pass.',
      },
      {
        problem: 'Everything looks fine but the verdict is {{NEEDS REVIEW}}.',
        fix: 'At least one input is Review or Not assessed. Common causes: no `Recovery owner:` line, a `Last reviewed:` date older than 180 days, no `Security controls preserved:` line, or no saved retest. The {{What is missing for READY}} list names each one.',
      },
      {
        problem: 'The owner shown is not the person who really recovers the service.',
        fix: 'The gate quotes what the runbook declares and does not verify anyone’s identity. Correct the `Recovery owner:` line in the runbook.',
      },
    ],
  },
  {
    id: 'runbook-drift',
    title: 'Runbook Drift Review',
    summary:
      'Find runbook steps that no longer match a change, with a suggested correction and where it came from. Nothing is written to Confluence.',
    badges: [
      {
        badge: 'Available',
        note: 'Deterministic detection from the change and runbooks read as you. Approve and Reject stay in this browser session.',
      },
      {
        badge: 'Needs configuration',
        note: 'Needs Confluence on the same site for the runbook text.',
      },
    ],
    env: ['jira', 'confluence'],
    journey: [],
    routes: ['runbook-drift'],
    before: [
      'Corrections are suggestions only. Nothing is written to Confluence or Jira; to apply a correction, copy it and edit the runbook yourself.',
    ],
    steps: [
      {
        text: 'Open {{Runbook drift}} in the sidebar. The {{Jira change key}} field is filled with the change you selected or last checked. Type another key if you want, then press {{Check runbooks}}.',
        see: 'A notice "Nothing is written to Confluence", then "Checking runbooks".',
      },
      {
        text: 'Read the result. Either "No drift found in N runbook pages checked", a {{Not assessed}} notice with the reason, or a list of findings.',
        see: 'One of the three. Pages that could not be read are listed under Not assessed with a reason.',
      },
      {
        text: 'Read each finding. It has a severity (high, medium or low) and a kind: {{Outdated dependency}}, {{Conflicting instruction}}, {{Missing fallback}} or {{Stale reference}}. It quotes the runbook step, any step it conflicts with, and the Jira text, then shows the {{Proposed correction (suggestion only)}}.',
        see: 'Quoted blocks headed "Runbook:", "Jira:" and, for a conflict, "Conflicts with:".',
        origin: 'real',
      },
      {
        text: 'Check where the correction came from. {{Verified from source}}: the corrected text was found in what was read, and the {{Verifying evidence:}} quote shows where. {{Suggested edit, not verified}}: no source shows the replacement, and a warning says "Suggested edit, not verified: no source shows this command for" the replacement, ending "Confirm with the service owner." {{Guidance only}}: advice without exact replacement text.',
        see: 'One provenance badge per finding, with a "Not verified" warning when the edit is unverified.',
      },
      {
        text: 'Decide. Press {{Approve}} or {{Reject}}; press it again to clear it. The decision is recorded only in this browser session. Press {{Copy correction}} to copy the suggested text.',
        see: '"Decision recorded locally: approved." (or rejected) and "Correction copied."',
      },
      {
        text: 'Apply the correction yourself in Confluence, then run the readiness check again.',
        see: 'The finding gone on the next check once the runbook matches the change.',
      },
    ],
    see: [
      'Each finding with real quotes, a kind, a severity and a provenance badge.',
      'Approve and Reject held in this browser session only; nothing sent anywhere.',
    ],
    trouble: [
      {
        problem: 'Copy says "Copy failed; select the text instead."',
        fix: 'The browser blocked the clipboard. Select the proposed correction and copy it by hand.',
      },
      {
        problem: 'My Approve and Reject decisions are gone.',
        fix: 'They are kept per change key in this browser session only and are gone when the tab closes. They are not saved anywhere else.',
      },
      {
        problem: 'The correction says "Suggested edit, not verified".',
        fix: 'No page or Jira text that was read shows the replacement. Do not apply it blindly: confirm the command or text with the service owner first.',
      },
      {
        problem: 'The check shows an error.',
        fix: 'Jira or Confluence could not be read. Press the retry button. Check {{Settings}} for the connection.',
      },
    ],
  },
  {
    id: 'digital-twin',
    title: 'Recovery Digital Twin',
    summary:
      'Play the synthetic MC-62 twin with injected failures and a seed, and get a repeatable, modelled score.',
    badges: [
      {
        badge: 'Available',
        note: 'Runs in your browser on the synthetic MC-62 twin. Saving the run needs app storage.',
      },
    ],
    env: ['history'],
    journey: [],
    routes: ['simulations'],
    before: [
      'The twin is synthetic: a made-up copy of MC-62 (LegacyAuth retired, NimbusID secondary). Every outcome is modelled by fixed rules on a simulated clock, not observed. The same preset, failures, seed and decisions always give the same outcome.',
    ],
    steps: [
      {
        text: 'Open {{Rehearsals}} on the synthetic demo (not a rehearsal built from your change). Under the briefing, find {{Recovery digital twin}}.',
        see: 'A {{Preset}} picker, {{Failure injections}} checkboxes, a {{Seed}} field and two buttons.',
      },
      {
        text: 'Choose a {{Preset}}. MC-62 baseline: stale runbook (`mc62-baseline-gap`). MC-62: IdP outage, responder unavailable (`mc62-idp-outage-unavailable-responder`). MC-62: corrected runbook (`mc62-fixed-runbook`, with the security conflict). MC-62: corrected runbook, same failure as baseline (`mc62-fixed-runbook-same-failures`), which keeps the baseline’s one failure so the two runs can be compared like for like.',
        see: 'The preset’s summary, and its failures ticked with its default seed.',
      },
      {
        text: 'Tick or untick {{Failure injections}}: {{Identity provider failure}}, {{Unavailable responder}}, {{Failed fallback}}, {{Delayed notification}}, {{Dependency failure}} and {{Security conflict}}. Each says what it does. All but the security conflict add delay; the seed picks how much within a fixed range.',
        see: 'The ticked set you chose. Changing the preset resets it.',
      },
      {
        text: 'Set the {{Seed}}: a whole number from 0 to 4294967295. Keep it to replay a run exactly.',
        see: 'The value you typed. Anything else is ignored.',
      },
      {
        text: 'Press {{Run twin}} to take the decisions yourself, or {{Play preset path}} to play the preset’s own decisions.',
        see: 'The same rehearsal screen as any rehearsal, with the simulated clock.',
        origin: 'modelled',
      },
      {
        text: 'With {{Security conflict}} on, a decision asks you to choose: disable MFA enforcement to restore sign-in now, or use the break-glass MFA enrolment path. Disabling MFA restores sooner in the model but bypasses a security control; break-glass keeps the control and takes longer.',
        see: 'A decision titled "Security conflict: MFA".',
        origin: 'modelled',
      },
      {
        text: 'Read the {{Digital twin score}}: {{All objectives met}} or {{Objectives missed}}, then {{Sign-in restored}}, {{Stakeholders notified}} (each with its target, on time or missed), {{Security controls}} (Preserved or Bypassed), the {{Seed}} and the {{Replay hash}}.',
        see: 'The score with the objectives and time rail. The replay hash is the same every time you replay the same settings, seed and decisions.',
        origin: 'modelled',
      },
      {
        text: 'The run saves to History by itself when storage is on; the line under the score says whether it was saved. Press {{Configure another twin run}} to go again.',
        see: '"Saved to your rehearsal history." or "Not saved:" with the reason.',
      },
    ],
    see: [
      'A modelled score with a seed and a replay hash that repeat exactly.',
      'Every twin run labelled synthetic.',
    ],
    trouble: [
      {
        problem: 'I cannot find the digital twin.',
        fix: 'It shows only on the synthetic demo rehearsal. If the page says "Modelled from" a change key, press {{Use the synthetic demo scenario instead}}.',
      },
      {
        problem: 'The run was not saved.',
        fix: 'History needs app storage switched on for this environment. The score is still shown until you leave the page.',
      },
      {
        problem: 'Can I retest a twin run?',
        fix: 'No. Twin runs have no fix model, so there is no targeted retest. To see the effect of the corrected runbook, run the corrected-runbook preset and compare the two runs in {{Compare rehearsals}}.',
      },
    ],
  },
  {
    id: 'compare-rehearsals',
    title: 'Compare Rehearsals',
    summary:
      'Put two saved rehearsal runs side by side. Times are modelled on a simulated clock, not measured.',
    badges: [
      { badge: 'Available', note: 'A deterministic comparison of two of your saved runs.' },
      {
        badge: 'Needs configuration',
        note: 'Needs saved history (app storage) and at least two saved runs.',
      },
    ],
    env: ['history'],
    journey: [],
    routes: ['compare'],
    before: [
      'Runs are compared only like for like. Two runs with different scenarios, injected failures or assumptions are shown side by side but not called better or worse.',
    ],
    steps: [
      {
        text: 'Open {{Compare rehearsals}}. It loads your saved runs.',
        see: 'Two pickers, {{First run}} and {{Second run}}, set to the older and the newest run, and a {{Compare runs}} button.',
      },
      {
        text: 'Choose two different runs and press {{Compare runs}}. Put the earlier run first: for the runbook-fix case the first run must be the stale runbook and the second the corrected one.',
        see: '"Comparing runs", then a summary line and a table: one row per dimension, both values, and a {{Change}} column.',
      },
      {
        text: 'Read the {{Change}} column: {{Better}}, {{Worse}}, {{Unchanged}}, {{Changed}}, {{Not recorded}} or {{Not comparable}}, each with a note.',
        see: 'Restoration time, objectives met and the outcome compared row by row.',
        origin: 'modelled',
      },
      {
        text: 'Read any banner above the table. {{Not like for like}}: the runs differ in scenario, injected failures or assumptions, so restoration time, objectives and outcome are not compared; the reasons are listed. {{After the runbook fix}}: same base scenario and injected failures, the second run used the corrected runbook; differences are modelled and do not prove the fix in production.',
        see: 'For example the twin presets `mc62-baseline-gap` then `mc62-fixed-runbook-same-failures` give After the runbook fix; `mc62-baseline-gap` then `mc62-fixed-runbook` (which adds the security conflict) gives Not like for like.',
      },
      {
        text: 'Read the scope line under the table: "Modelled, not measured: times are minutes on the simulated clock."',
        see: 'That line on every comparison.',
      },
    ],
    see: [
      'Two runs side by side with a word for each change.',
      'Not comparable said plainly when the runs are not like for like.',
    ],
    trouble: [
      {
        problem: 'The page says {{Not enough saved rehearsals to compare}}.',
        fix: 'Save at least two runs first. Runs save to History when app storage is on.',
      },
      {
        problem: '{{Compare runs}} is disabled, or the page says "Pick two different runs."',
        fix: 'Both pickers name the same run. Choose a different run in one of them.',
      },
      {
        problem: 'The page says "A run could not be read".',
        fix: 'One of the two runs is unavailable (it may have expired or failed its integrity check). Open {{History}} to see its status and pick another run.',
      },
      {
        problem: 'Everything says {{Not comparable}}.',
        fix: 'The runs differ in scenario, injected failures or assumptions. Compare runs of the same scenario with the same failures, or the baseline and the same-failures corrected preset of the twin.',
      },
    ],
  },
  {
    id: 'rehearsal-drift',
    title: 'Drift: Is a Rehearsal Still Valid?',
    summary:
      'Re-read the change and runbook behind a saved rehearsal and see whether what it assumed still holds.',
    badges: [
      {
        badge: 'Available',
        note: 'Re-reads Jira and Confluence as you and compares them with the saved rehearsal. Nothing is written.',
      },
      {
        badge: 'Needs configuration',
        note: 'Needs saved history (app storage) and a saved rehearsal built from a real finding.',
      },
    ],
    env: ['history', 'jira', 'confluence'],
    journey: [],
    routes: ['drift'],
    steps: [
      {
        text: 'Open {{Drift}} in the sidebar. Under {{Choose a saved rehearsal}} each saved run built from a real change is listed by change key and objectives met.',
        see: 'One button per run, such as "MC-62, 3 of 4 met".',
      },
      {
        text: 'Press a run, then {{Check for drift}}.',
        see: '"Re-reading the change and runbook", then an overall badge.',
      },
      {
        text: 'Read the overall result. {{Verified drift}}: the change or runbook now contradicts something the rehearsal assumed, so its result may no longer apply. {{Potential drift}}: something may have changed; review the items. {{No drift}}: every recorded assumption was re-read and still holds. {{Unknown}}: some sources could not be fully re-read; unchecked items are not a pass.',
        see: 'The badge, "Rehearsed" and "re-read as you at" times, and the list of recorded assumptions.',
      },
      {
        text: 'Read each assumption with its {{When rehearsed}} and {{Now}} values and its source.',
        see: 'The before and after text quoted from Jira or Confluence.',
        origin: 'real',
      },
      {
        text: 'Use the next steps: {{Re-run analysis}} opens a readiness check on the change, {{Open the change}} and {{Open the runbook}} open them in a new tab, and {{Prepare a retest}} opens this run’s saved report, where its retest starts. Press {{Check again}} to re-read.',
        see: 'The screen you chose. None of these writes to Jira or Confluence.',
      },
    ],
    see: [
      'One of Verified drift, Potential drift, No drift or Unknown, with the assumptions behind it.',
    ],
    trouble: [
      {
        problem: 'The page says {{No rehearsal to check yet}}.',
        fix: 'Drift is checked against a saved rehearsal built from a real finding. Synthetic demo and twin runs are not listed.',
      },
      {
        problem: 'The result says {{Not compared}}.',
        fix: 'The run is not in your history, you can no longer view its change, it is synthetic, or it failed its integrity check. The sentence under the notice says which.',
      },
      {
        problem:
          'The page says {{Saved rehearsals are not available}} or {{Drift check unavailable}}.',
        fix: 'History is not enabled in this environment, or ScenarioForge could not identify you. The app owner switches storage on (a Forge setting).',
      },
    ],
  },
  {
    id: 'evidence-passport',
    title: 'Evidence Passport',
    summary:
      'Save a hash-checked record of what was read, found and rehearsed for one change, verify it later and download it as JSON.',
    badges: [
      { badge: 'Available', note: 'Creates, lists, verifies and downloads passports.' },
      {
        badge: 'Needs configuration',
        note: 'Passports are saved in app storage. Without it the page says storage is not enabled and nothing is saved.',
      },
    ],
    env: ['history'],
    journey: [],
    routes: ['passport'],
    before: [
      'The page opens on the change you selected, or else on the change you last checked in this tab. A passport is only as complete as its evidence: findings, the readiness verdict, the runbook evidence, Teamwork Graph coverage and your saved rehearsals, each as recorded when it was created.',
    ],
    steps: [
      {
        text: 'Open {{Evidence passport}} in the sidebar.',
        see: 'A list of {{Saved passports}}, or {{No passports yet}}, and a button {{Create passport for}} followed by the change key.',
      },
      {
        text: 'Press {{Create passport for}} the change. ScenarioForge runs the readiness analysis for the change again, adds your saved rehearsals for it, and saves the passport.',
        see: 'The new passport opens: "Evidence passport for" the change, a {{Synthetic}} or {{Live}} badge (synthetic means demo data; live means the change was read from your site), the schema version and the content hash (SHA-256).',
      },
      {
        text: 'Read the passport: {{Readiness verdict}}, findings (Confirmed or Suspected), {{Runbook evidence}}, {{Teamwork Graph coverage}} and the rehearsals with their objectives, simulated minutes and replay hash. Runs left out are listed under "Not included:" with the reason.',
        see: 'Rehearsals marked modelled on a simulated clock, and "No findings. This is not a statement of readiness." when there are none.',
      },
      {
        text: 'Press {{Verify}}. ScenarioForge recomputes the content hash and replays each rehearsal it can.',
        see: '{{Verified}}: the hash matches and replays agree. {{Mismatch}}: the record or a replay no longer matches; the problems are listed. {{Not replayable}}: a rehearsal’s inputs were not kept, so it could not be replayed. The line says whether the content hash matches, and when it was checked.',
      },
      {
        text: 'Press {{Download JSON}} to save the stored record as a file named after the change and the passport.',
        see: 'A JSON file in your downloads.',
      },
      {
        text: 'To reopen an older passport, press its button in {{Saved passports}}, for example "Open MC-62 passport".',
        see: 'Each line shows when it was created, its findings, rehearsals and verdict, and "(synthetic)" where it applies.',
      },
    ],
    see: [
      'A saved passport with a content hash you can verify again.',
      'A verify result of Verified, Mismatch or Not replayable.',
    ],
    trouble: [
      {
        problem: 'The page says {{Passports are not available}} with "Storage not enabled".',
        fix: 'Storage not enabled: passports need app storage in this environment, so nothing was saved. The app owner switches storage on (a Forge setting).',
      },
      {
        problem: 'The button reads {{Select a change to create a passport}}.',
        fix: 'No change is selected or checked in this tab. Run a readiness check first, then come back.',
      },
      {
        problem: 'A notice says "This passport is not available to you."',
        fix: 'It was made for a change you can no longer view, or it does not exist. Passports for changes you cannot see are withheld.',
      },
      {
        problem: 'Verify shows {{Mismatch}}.',
        fix: 'The saved record or a replay no longer agrees with its hash. Read the listed problems, and create a new passport from the current evidence.',
      },
    ],
  },
];
