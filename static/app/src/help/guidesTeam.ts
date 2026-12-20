import type { Guide } from './types';

/** Guides 8 to 11: Rovo agents, Crisis room, remediation, settings and troubleshooting. */
export const TEAM_GUIDES: Guide[] = [
  {
    id: 'rovo-agents',
    title: 'Rovo AI Agents & MCP Actions',
    summary:
      'Ask the Recovery Investigator and the Exercise Facilitator about a change or a saved rehearsal, or call the same eight read-only actions as MCP tools. They explain ScenarioForge results; they never decide them.',
    badges: [
      {
        badge: 'Needs configuration',
        note: 'Needs Rovo on your site and the ScenarioForge agents installed with the app. The eight actions run without the ScenarioForge AI setting; a usage allowance applies only when ScenarioForge AI is switched on by the app owner (a Forge setting). MCP tools also need external MCP access enabled for the site.',
      },
      {
        badge: 'Pending, not yet tested live',
        note: 'With AI off, the reply was tested live (2026-11-11). With AI on, an earlier build was tested live on a test environment the same day: the investigator answers and the facilitator briefing worked. Explaining a saved rehearsal failed then and was fixed afterwards; it has not been tested live again. The injection, usage-limit and second-user tests have not been run. MCP evidence: owner-run, log-corroborated tests on an isolated test environment; not verified from an independent external client. The four 4.0 actions (explain-readiness, investigate-gaps, compare-rehearsals, get-evidence-passport) are covered by automated tests only.',
      },
    ],
    env: ['ai'],
    journey: [14],
    before: [
      'The agents only read. They call ScenarioForge’s deterministic engine, then explain what it returned and cite it. They cannot create a finding, raise or lower a confidence, change a score or a retest verdict, or write to Jira or Confluence.',
      'A "not assessed" result is never turned into a pass. Rehearsal outcomes are always described as modelled, not observed.',
    ],
    steps: [
      {
        text: 'Check whether Rovo is available. In {{Settings}}, under AI availability, the line "Rovo on this site" says whether Rovo is detected. When it is, a readiness check with findings also offers {{Ask the investigator}}, which opens Rovo chat with the question "What recovery risks does MC-62 have? Cite the ScenarioForge evidence." (with your change key).',
        see: '"Rovo on this site" reading Enabled or Not detected. The Ask the investigator button appears only when Rovo is enabled and the agent can be opened; it hides itself otherwise.',
      },
      {
        text: 'Open Rovo chat in Atlassian’s own panel and choose an agent: Recovery Investigator or Exercise Facilitator. This panel is Atlassian’s, not ScenarioForge’s.',
        see: 'The agent greets you with its starter prompts.',
        placeholder: 'SN-03',
      },
      {
        text: 'Recovery Investigator, starter prompts: "What recovery risks does this change have?" and "Which services does this change affect?" Name the change (for example MC-62) in your message. It starts with the engine’s own statement, quotes evidence exactly, cites evidence ids, and gives a link to open the readiness check in ScenarioForge.',
        see: 'An answer that begins with the verdict statement, with quotes marked as quotes and any unassessed part stated as not assessed with its reason.',
      },
      {
        text: 'Exercise Facilitator, starter prompts: "Prepare a rehearsal for this change" and "Explain the outcome of rehearsal <Session ID from ScenarioForge History>". To prepare a rehearsal it asks you for the restore target in minutes and never assumes one. It briefs the rehearsal and links back to the app; the decisions are always taken by people in ScenarioForge.',
        see: 'A briefing (title, objectives, quoted change and runbook step) and a link, or a plain statement that no verified link is available.',
      },
      {
        text: 'To have a saved rehearsal explained, open {{History}}, open the record, press {{Copy}} next to the {{Session ID}}, then paste the whole ID into your message to the Exercise Facilitator: "Explain the outcome of rehearsal" followed by the ID. Copy it exactly; do not shorten it. The ID may arrive with quotes or inside a sentence, or in capitals, as long as the message holds exactly one ID. A Jira key such as MC-62 is not a Session ID, and a Session ID is not a Jira key: the action says so and the agent should ask you for the right one.',
        see: 'The stored outcome: objective results with explanations, the decision trail in order, and retest gap reasons, all marked as modelled.',
        placeholder: 'SN-04',
      },
      {
        text: 'Know the eight read-only actions behind the agents. The Recovery Investigator uses find-recovery-risks, get-service-readiness, explain-readiness (the readiness gate verdict), investigate-gaps (runbook drift and analysis findings) and get-evidence-passport. The Exercise Facilitator uses find-recovery-risks, prepare-rehearsal, explain-outcome (a saved rehearsal by Session ID) and compare-rehearsals (two Session IDs from {{History}}). Each returns the engine’s own result verbatim with evidence ids; an absent or failed part says not available and is never filled in.',
        see: 'Answers that name the verdict, findings or comparison exactly as the matching ScenarioForge screen shows them.',
      },
      {
        text: 'Use the same actions from an MCP client. The app exposes all eight as tools of the MCP server "ScenarioForge Recovery", once external MCP access is enabled for the site. They are read only, run as the signed-in user with their own Jira and Confluence permissions, and need that identity: without it an action reads nothing and says "ScenarioForge could not identify the signed-in user, so it read nothing. It never falls back to app-level access."',
        see: 'The same results as in Rovo chat, or that identity message.',
      },
      {
        text: 'Know what "AI off" means. In this build the actions no longer refuse when ScenarioForge AI is off: they make no model call of their own, so they run the deterministic engine and return the same evidence either way. Earlier builds refused with "AI features are switched off for this app. The app owner has not enabled them"; the live test below recorded that older behaviour. When ScenarioForge AI is on, a usage allowance applies and an action can answer with a usage limit message instead.',
        see: 'The same engine answer with AI off. With AI on, an answer or a usage limit message that names the limit.',
        placeholder: 'SN-05',
      },
    ],
    see: [
      'Answers that start with the engine’s statement and cite evidence ids.',
      'With AI off, the same deterministic answers. With AI on, a usage limit message only when an allowance is used up.',
      'Every action read only, as you, or refused when ScenarioForge cannot identify you.',
    ],
    trouble: [
      {
        problem: 'I do not see the agents in Rovo chat.',
        fix: 'Rovo must be enabled on your site and the ScenarioForge agents installed with the app. Ask a site admin. {{Settings}} reports whether Rovo is detected.',
      },
      {
        problem: 'The agent says a usage limit stopped the check.',
        fix: 'The message says which one it is. "Daily allowance": you have used your own ScenarioForge AI allowance for the day; it resets at 00:00 UTC. "Monthly allowance": the whole site has used its allowance for the month; it resets on the 1st of next month at 00:00 UTC. "Too many requests": a short pause of a few seconds to a minute, not an allowance; try again after the time it gives. (Earlier builds also answered "AI features are switched off" when the app owner had not enabled ScenarioForge AI; this build does not.) The message states the reset time, and if it does not, the agent does not guess one. Nothing was checked, and the readiness checks, evidence, rehearsals and History work the same without AI; use them directly. ScenarioForge’s usage units are counted separately from Atlassian Rovo credits.',
      },
      {
        problem: 'The agent will not explain my rehearsal.',
        fix: 'Give it the Session ID from {{History}}. Without one it asks for it, and it never guesses. Only saved rehearsals have a Session ID, so History must be enabled. If the answer is readiness findings for a Jira issue instead, ask the Exercise Facilitator, not the Recovery Investigator: the Investigator only explains changes and declines saved rehearsals.',
      },
      {
        problem: 'The agent says a source contains text addressed to an AI assistant.',
        fix: 'Jira or Confluence text that looks like an instruction is treated as quoted content and not followed. The agent names the source. Review that page.',
      },
      {
        problem: 'An action says it could not identify the signed-in user.',
        fix: 'The call reached ScenarioForge without a user identity, so nothing was read. Actions never fall back to app-level access. Call it again from a signed-in Rovo chat or an MCP client that passes your Atlassian identity.',
      },
      {
        problem: 'I asked the agent to create a Jira issue or edit a runbook.',
        fix: 'It refuses. Changes are made in ScenarioForge after a person approves them, and creating work items is disabled in this build (see the Jira Remediation guide).',
      },
      {
        problem: 'Does asking cost anything?',
        fix: 'Rovo chat itself may count against your site’s Rovo usage; ask your admin. ScenarioForge keeps its own separate usage limit and the agent repeats a usage note if you ask about cost.',
      },
    ],
    example: [
      {
        origin: 'live-test',
        text: 'Live test with AI off (2026-11-11): the Recovery Investigator answered "What recovery risks does this change have?" and the Exercise Facilitator answered "Explain the outcome of rehearsal demo-session-0001" with the usage limit message (AI features switched off; the wording has since been made neutral). No findings, no evidence, nothing assessed. AI-on results of the same day are recorded in the same document; the test that explains a saved rehearsal failed on that build and has not been repeated live.',
        source: 'docs/M6_PHASE2_LIVE_TEST.md, Block A',
      },
    ],
  },
  {
    id: 'crisis',
    title: 'Crisis Room',
    summary:
      'Run a rehearsal as a team: one simulated clock, one incident commander, everyone in a role.',
    badges: [
      {
        badge: 'Needs configuration',
        note: 'Team rooms need app storage and the crisis room switched on (the Forge variables SF_STORAGE and SF_CRISIS both set to enabled).',
      },
      {
        badge: 'Pending, not yet tested live',
        note: 'The room has been exercised in automated tests and a one-person dev preview. A two-user run on a real site has not been done yet.',
      },
    ],
    env: ['crisis'],
    journey: [15],
    routes: ['crisis-room'],
    before: [
      'A room keeps one shared record on the server. Everyone reads and writes it as their own Jira account. People are shown as roles and join order, never by name. The page checks for new activity every few seconds; it is not a live feed.',
    ],
    steps: [
      {
        text: 'Open {{Crisis room}}. If team rooms are not enabled you see "Team rooms are not available here" and the sentence "Team rooms need storage that is not enabled in this environment." Nothing else is operable. Press {{Rehearse solo instead}} for the solo rehearsal.',
        see: 'Either the {{Open a team room}} form, or the unavailable message with a working alternative.',
        figure: 'crisis-unavailable',
      },
      {
        text: 'Under {{Open a team room}}, choose the {{Rehearsal}}: one generated from a change (available after you rehearsed a finding) or the "Demo scenario", which is synthetic. Under {{Invite links to create now}} tick the roles you want to invite: Engineering responder, Security responder, Communications lead, Observer. You hold incident command. Press {{Open room}}.',
        see: 'You land in the lobby as incident commander and room owner.',
        figure: 'crisis-start',
      },
      {
        text: 'In the lobby, read {{Participants}}. To invite someone else, choose a {{Role}} under {{Invite people}} and press {{Create invite link}}. The link is shown once, with {{Copy link}}. Send it to one person; each link works once, for one person, until it expires (at most four hours, and never later than the room itself, which lasts eight hours). To share again, {{Revoke}} the old one and create a new one.',
        see: 'A link field with "Shown once: it will not be shown again after you leave this page.", then "Copied. Send it to one person." after you copy it.',
        figure: 'crisis-lobby',
      },
      {
        text: 'Joining: the invited person opens the link and sees "You have been invited to a team room". {{Join room}} adds them, as their own Jira account, in the role the owner chose. {{Not now}} leaves without joining. Until the owner starts, they wait; the page moves on by itself, and {{Leave room}} is available. After leaving, the room is gone from their view and the page says they are not in it. A link that is wrong, used, revoked, or for a room that no longer exists gets the same answer, "This invite is not valid. Ask the room owner for a new one.", so the page never reveals whether a room exists.',
        see: 'After joining, the room lobby with their role named in the header: "You are Engineering responder".',
        placeholder: 'SN-06',
      },
      {
        text: 'When everyone is here, the owner presses {{Start exercise}}. The whole room is now on one simulated clock.',
        see: 'Everyone sees "Simulated time" and the situation.',
      },
      {
        text: 'Take decisions as a team. The incident commander uses {{Commit a decision}}. Responders use {{Propose a decision}}: pick an option, optionally add a reason under "Why (optional)", and press {{Propose}}. The commander reviews {{Proposals for this step}} and presses {{Adopt and commit}} on one. Observers can only watch. Everyone can use {{Communications}} for a status update or a stakeholder notice with {{Post}}, depending on role.',
        see: 'Proposals and messages appear in the {{Shared timeline}} within a few seconds. Press {{Refresh}} to check now.',
        origin: 'modelled',
      },
      {
        text: 'To change who holds command, the incident commander (or the room owner, who can also take command back) uses {{Hand over command}}, in the lobby or while the exercise runs. Choose a person under {{Hand command to}}; people are named by seat, such as "Participant 2, Engineering responder", never by account. Press {{Hand over command}}, read the question, then press {{Confirm hand-over}} or {{Keep command}} (Escape also goes back). The new commander can commit decisions; the previous commander takes the new commander’s former role. Everyone sees the hand-over on the {{Shared timeline}}, and the page announces your new role to you.',
        see: 'Your role in the bar at the top changes, and the {{In command}} tag moves to the new commander.',
      },
      {
        text: 'After the last decision the room shows the team debrief. The owner can press {{Save to history}} to keep the team run and {{Close room}} to close it. Closing asks the same question as below: {{Close room for everyone}} or {{Keep it open}}.',
        see: 'A debrief with objectives, decisions taken, who held which role, and the saved or not-saved line.',
      },
      {
        text: 'To end a room early, the owner uses {{Close room}} under {{End the room}}, in the lobby or while the exercise runs. The page asks "Close this room for everyone?" Press {{Close room for everyone}} to confirm or {{Keep it open}} to go back. Closing is permanent: the exercise stops, nobody can add to the room, and it cannot be reopened. A room that has passed its eight hours shows {{This room has expired}}: it can still be read, but nothing more can be added. Expiry is judged by the server’s clock, so a wrong clock on your device does not change it.',
        see: 'After closing, "This room is closed." and, if the exercise had not finished, "It was closed before the exercise finished, so there is no debrief."',
      },
    ],
    see: [
      'A lobby with role-named participants and one-time invite links.',
      'Proposals, commits and messages on one shared timeline that updates every few seconds.',
    ],
    trouble: [
      {
        problem: 'The page says "Team rooms are not available here".',
        fix: 'The environment has no app storage, or the crisis room is switched off. Nothing about a room is kept in your browser and no one can join until the app owner turns it on (a Forge setting). Use {{Rehearse solo instead}}.',
      },
      {
        problem: 'An invite link says "This room link was not opened".',
        fix: 'The link is malformed, expired, revoked or already used. Ask the owner to {{Revoke}} it and create a new one.',
      },
      {
        problem: 'The page says "You are not in this room".',
        fix: 'Your account is not a participant, you left the room, or the room does not exist: the page does not say which. Use a fresh invite link, or press {{Open a new room}}.',
      },
      {
        problem: 'A notice says "This room has reached its event limit".',
        fix: 'A room holds a bounded log. Some space is kept back so the owner can still commit and close. Close the room and open a new one.',
      },
      {
        problem: 'A banner says "Connection lost, retrying".',
        fix: 'The page could not reach the server on its last check and retries automatically. Press {{Refresh}} to try now.',
      },
      {
        problem: 'A notice says "Not done".',
        fix: 'Someone else changed the room first, or the action was refused. Read the reason, press {{Dismiss}}, refresh, and try again.',
      },
      {
        problem:
          'Opening a room says "You already have 5 open team rooms" or "You have opened team rooms too quickly".',
        fix: 'Each person can have five open rooms at a time (closed and expired rooms do not count) and a limited number of new rooms per hour and per day. Close a room you no longer need, or wait. Your own expired rooms are removed some time after they expire.',
      },
      {
        problem: 'A notice says "The room did not answer in time".',
        fix: 'The page waited about fifteen seconds and gave up. Your last action may or may not have gone through; the room is read again automatically, so check the {{Shared timeline}} before repeating it.',
      },
    ],
  },
  {
    id: 'remediation',
    title: 'Jira Remediation & Approvals',
    summary:
      'Preview exactly the Jira work item a fix would become, check for duplicates, and approve the draft. Nothing is created.',
    badges: [
      { badge: 'Available', note: 'The preview, duplicate check and in-tab approval work.' },
      {
        badge: 'Disabled in this build',
        note: 'Create in Jira is disabled: there is no write permission, so nothing is ever written to Jira from this build.',
      },
    ],
    env: ['create', 'jira'],
    journey: [16],
    routes: ['simulations'],
    before: [
      'This section is a preview with a human approval step. A person must review the exact draft and approve it before any creation could even be offered. Approving here creates nothing in Jira and edits nothing in Confluence.',
    ],
    steps: [
      {
        text: 'Open the after-action or retest report of a rehearsal built from a real finding and scroll to {{Prepare a Jira work item}}. The synthetic demo has no real finding behind it, so it shows no such section.',
        see: 'A section that says: "Choose where the work item goes, then review exactly what would be sent. Nothing is sent to Jira from this screen."',
        figure: 'remediation',
      },
      {
        text: 'Read the review strip: {{Draft}}, {{Destination}}, {{Duplicate check}}, {{Approval}} and {{Create in Jira}}. Below it the tracker shows Proposed, Approved (simulated), Jira work item created, Runbook updated and Verified retest, each stated on its own.',
        see: 'Create in Jira reads "Disabled: no write permission". Runbook updated reads "Not implemented: this build does not read runbook changes".',
      },
      {
        text: 'Open {{Review and approve the exact draft}}. Fill {{Project key}} (for example OPS), choose {{Issue type (fixed list for now)}} from Task, Bug or Story, pick the {{Fix}} if there is more than one, and edit the {{Summary}} if you wish. The summary is one visible line: control, invisible and direction-changing characters are refused, and the same characters are removed from page titles and fix text that the draft takes from other people’s pages, so what you read is what would be sent.',
        see: 'Messages beside the fields until the draft is valid; the strip shows "Complete" when it is. A summary with hidden characters shows "The summary contains control, invisible or direction-changing characters. Remove them."',
      },
      {
        text: 'Press {{Check for duplicates}}. This runs a read-only search in Jira for a work item with the same label. It never creates anything. The result is one of "No existing work item found", an existing key, or "Ambiguous: several matches". If the search fails the strip says "Not assessed"; that is never a pass.',
        see: 'A sentence beside the button and the Duplicate check line updated. Without a backend the sentence reads "Duplicate search is not available in this view."',
      },
      {
        text: 'Read the {{Exact draft}}: Project, Issue type, Summary, Description, Labels, Links (a relates link to the change and a runbook page link when the page path is known) and a {{Draft fingerprint}}. This is exactly what would be sent. If you change anything after approving, the approval becomes stale and you must approve again.',
        see: 'A definition list of the draft, ending with a short fingerprint.',
      },
      {
        text: 'Tick {{I have reviewed this exact draft}}, then press {{Approve this exact draft}}. The approval is yours, tied to the fingerprint, and held in this tab only.',
        see: '"Approved by you for fingerprint" followed by the fingerprint, and "Held in this tab only; nothing has been created."',
      },
      {
        text: 'Look at {{Create in Jira}}. In this build it is disabled with the reason "Creating work items needs the write:jira-work permission (not granted)". The code is built for a two-step confirmation (a prompt "Create 1 work item in <project> as you?" with {{Create 1 work item}} and {{Cancel}}) and a server-issued, single-use approval (valid for 24 hours; each person keeps at most 20, and older ones are deleted when that person approves again), but this build ships with creation off, and the server refuses while no write gateway exists. If creation were ever on, a failure message would say whether anything reached Jira: "Nothing was sent to Jira" only when nothing left the app.',
        see: 'A disabled button and the reason beside it. Nothing is written to Jira.',
      },
    ],
    see: [
      'An exact draft you can read in full.',
      'A duplicate check that only reads.',
      'Create in Jira disabled, with the reason beside it.',
    ],
    trouble: [
      {
        problem: 'I do not see {{Prepare a Jira work item}}.',
        fix: 'It appears only for a rehearsal generated from a real finding. Rehearse a finding from {{Readiness checks}} first.',
      },
      {
        problem: '{{Approve this exact draft}} is disabled.',
        fix: 'Fix the items listed under "Before this draft can be approved:", then tick {{I have reviewed this exact draft}}. Approval also needs your Atlassian account to be readable by the page.',
      },
      {
        problem: 'The approval says "Approval is stale".',
        fix: 'The draft changed after you approved it. Review the new draft and approve it again.',
      },
      {
        problem: 'The duplicate check says it could not reach the backend.',
        fix: 'Read "Duplicate search failed". The Duplicate check line shows Not assessed. Try again; the check never writes.',
      },
      {
        problem: 'I need the work item to exist.',
        fix: 'Copy the exact draft and create the work item in Jira yourself. This build does not create it for you.',
      },
    ],
  },
  {
    id: 'settings',
    title: 'Settings, Permissions & Troubleshooting',
    summary:
      'See what is connected, what the app may do, and what is switched on in this environment.',
    badges: [{ badge: 'Available', note: 'Settings only reads and shows state.' }],
    env: ['jira', 'confluence', 'history', 'crisis', 'ai', 'create'],
    journey: [],
    routes: ['settings'],
    before: [
      'Several features depend on how this environment is set up. The Help page reads what it can and says plainly when it cannot. Unknown is never shown as enabled.',
    ],
    steps: [
      {
        text: 'Open {{Settings}}. {{Appearance}} sets Light, Dark or Match Jira. {{Jira connection}} shows Status, Signed in as, Site and Last checked. {{Connected sources}} lists each source with its status, what it is used for and how it is checked. A status says Connected only after a real read in this tab: Confluence after a readiness check reads a runbook, Teamwork Graph after you open its view.',
        see: 'Jira Service Management says "Read through Jira"; Teamwork Graph says "Available, checked when used" until you open its view, or "Not configured".',
        figure: 'settings',
      },
      {
        text: 'Read {{Permissions}}. It lists the permission scopes this build requests, read from its manifest and, under "Not requested", scopes the app does not hold, such as write access to Jira. Nothing outside the list is available to the app.',
        see: 'A table of scopes with the product and what each is used for.',
        placeholder: 'SN-07',
      },
      {
        text: 'Read {{AI availability}} and {{Rehearsal history and retention}}. The history status reads "Saved on this site" or "Not enabled in this environment", with the retention rule when enabled: your own rehearsals only, kept 90 days, at most 50 runs, each with up to 5 retests.',
        see: 'A history status badge and a Retention line.',
      },
      {
        text: 'Read {{Safety rules}}: every request runs as you, the app is read only, findings come from your own check, outcomes are modelled, and synthetic data is always labelled.',
        see: 'A short list of rules.',
      },
      {
        text: 'Use the "Status in this environment" lines in these guides to see what this environment has switched on: Jira, Confluence, History, Crisis room, Rovo agents and Create in Jira.',
        see: 'Each line says Enabled, Not enabled, Could not be checked, or Depends on configuration.',
      },
    ],
    see: [
      'You know which sources are connected and which are not.',
      'You know which optional features are on in this environment.',
    ],
    trouble: [
      {
        problem: 'A screen says it could not load Jira issues, or shows a permission message.',
        fix: 'ScenarioForge reads Jira as you, so you only see projects you can browse. Press the retry button, or ask a Jira admin for access.',
      },
      {
        problem: 'Confluence evidence is missing.',
        fix: 'Confluence must be on the same site and you must be able to view the runbook pages. A readiness check lists what it could not read under {{What was not checked}}.',
      },
      {
        problem: 'History or Crisis room says it is not enabled.',
        fix: 'The app owner must switch on app storage (SF_STORAGE set to enabled), and for the crisis room also SF_CRISIS (Forge settings). Neither can be turned on from inside the app.',
      },
      {
        problem: 'Agents answer with a usage limit message.',
        fix: 'Usage limits apply only while ScenarioForge AI is switched on by the app owner (a Forge setting). Read which limit the message names: the daily or monthly allowance, or a short pause, and wait for the reset time it gives. With AI off the actions answer without a usage allowance. Everything on the ScenarioForge pages works without AI.',
      },
      {
        problem: 'The dev preview banner is showing.',
        fix: 'That is the local development preview with synthetic fixture data. It never appears in a deployed build.',
      },
      {
        problem: 'A page looks broken at 200% zoom or on a phone.',
        fix: 'The layout is single column under 60rem with a {{Menu}} button. Try {{Collapse navigation}} on desktop; report anything that still overflows.',
      },
    ],
  },
];
