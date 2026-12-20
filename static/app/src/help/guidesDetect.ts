import type { Guide } from './types';

/** Guides 1 to 3: open the app, find a change and check it, read the evidence. */
export const DETECT_GUIDES: Guide[] = [
  {
    id: 'getting-started',
    title: 'Getting Started',
    summary: 'Open ScenarioForge, find your way around, and pick where to begin.',
    badges: [
      {
        badge: 'Available',
        note: 'The app opens as a Jira page and reads Jira as you.',
      },
    ],
    env: ['jira'],
    journey: [1],
    routes: ['overview'],
    before: [
      'You need a Jira account that can browse the project you care about. ScenarioForge runs as you, so it shows only what you can already open in Jira and Confluence.',
      'Runbook evidence also needs Confluence on the same Atlassian site. Without it the app still opens and Jira changes still list.',
    ],
    steps: [
      {
        text: 'Open ScenarioForge from Jira. It is a Jira app page named ScenarioForge; the exact place it appears (for example the Apps menu) depends on how your site shows apps. If someone shared a link to it, open that.',
        see: 'The {{Command center}} page with a sidebar on the left. On a narrow window the sidebar becomes a {{Menu}} button at the top.',
        placeholder: 'SN-01',
      },
      {
        text: 'Read the top of the {{Command center}}. The connection line says whether ScenarioForge can read Jira as you, and the journey strip shows the five stages: Detect, Understand, Rehearse, Fix, Verify.',
        see: 'A line such as "Connected to Jira as" followed by your display name. Stages you have not started say "Not started".',
        figure: 'command-center',
      },
      {
        text: 'Learn the sidebar. Under {{Command center}} the destinations are grouped by stage. Detect: {{Changes}}. Understand: {{Readiness checks}}, {{Runbooks}}, {{Readiness gate}} and {{Runbook drift}}. Rehearse: {{Rehearsals}}, {{Crisis room}} and {{Compare rehearsals}}. Verify: {{History}}, {{Drift}} and {{Evidence passport}}. Each has its own guide here. {{Help & Guides}} and {{Settings}} sit at the bottom, with the Appearance choice (Light, Dark, or Match Jira). Use {{Collapse navigation}} to shrink the sidebar to icons and {{Expand navigation}} to bring the names back.',
        see: 'The page you are on is marked as the current page in the sidebar. Collapsed icons keep their names as tooltips.',
        figure: 'mobile-menu',
      },
      {
        text: 'Choose where to begin. For a real change, press {{Check a recent change}}. To see the whole flow without any Jira data, press {{Try the synthetic demo}}; it is labelled {{Synthetic demo data}} everywhere it appears.',
        see: 'Real checks open {{Readiness checks}}. The demo opens {{Rehearsals}} with a briefing for a made-up outage.',
      },
      {
        text: 'Learn the data labels. "Live Jira data" and "Live Jira and Confluence data" mean text read just now from your site. {{Synthetic demo data}} is made up. A rehearsal outcome is always modelled by fixed rules, never observed.',
        see: 'Every region of data carries one of these labels beside its title.',
      },
    ],
    see: [
      'You can name the five stages and find each in the sidebar.',
      'You know which labels mean real text and which mean a model.',
    ],
    trouble: [
      {
        problem: 'The connection line says "Jira not connected".',
        fix: 'Press {{Retry}}. If it keeps failing, your session may have expired: reload the Jira tab and open ScenarioForge again. {{Settings}} shows the same check under Jira connection.',
      },
      {
        problem: 'The sidebar is missing.',
        fix: 'In a narrow window it is behind the {{Menu}} button. Press it, choose a destination, or press {{Close menu}} (or Escape).',
      },
      {
        problem: 'The page is blank or shows a loading skeleton for a long time.',
        fix: 'Reload the Jira page. If one screen fails, the others still work; each screen has its own retry.',
      },
      {
        problem: 'Colours look wrong against Jira.',
        fix: 'Pick {{Match Jira}}, {{Light}} or {{Dark}} under Appearance in the sidebar or in {{Settings}}.',
      },
    ],
    example: [
      {
        origin: 'real',
        text: 'The worked example in these guides is the change MC-62, "Retire LegacyAuth backup SSO tenant". Its summary and description were written in Jira for the owner’s live test.',
        source: 'docs/M3_LIVE_TEST.md',
      },
    ],
  },
  {
    id: 'readiness',
    title: 'Changes & Readiness Checks',
    summary: 'Find a Jira change that might affect recovery and run a readiness check on it.',
    badges: [
      { badge: 'Available', note: 'Listing changes and running a check read Jira as you.' },
      {
        badge: 'Needs configuration',
        note: 'Runbook evidence needs Confluence on the same site. Without it a check says what it could not read.',
      },
    ],
    env: ['jira', 'confluence'],
    journey: [2, 3],
    routes: ['changes', 'readiness'],
    before: [
      'A readiness check reads one Jira change, searches Confluence for recovery pages that name what changed, and reads up to 5 of them, then quotes the text behind every finding. Pages found beyond the first 5 are not read and are counted under {{What was not checked}}. Nothing is checked until you ask.',
    ],
    steps: [
      {
        text: 'Open {{Changes}}. It lists Jira work items updated recently, newest first, as "Live Jira data".',
        see: 'A table of issues with key, summary, status and a {{Check recovery impact}} button on every row.',
        figure: 'changes',
      },
      {
        text: 'Narrow the list if you need to. Use {{Search}} (key or summary), {{Updated}} (the last 7 days, 30 days, 90 days or 12 months), {{Status}}, {{Type}} and {{Sort}}. {{Refresh}} reads Jira again. {{Show query}} reveals the exact JQL that was sent.',
        see: 'A line "Showing N of M" and a polite announcement of the count for screen readers.',
      },
      {
        text: 'Pick the change that might break recovery: something that retires, replaces, migrates, renames, disables or upgrades a dependency. Press {{Check recovery impact}} on its row. You can also start from {{Readiness checks}}, which lists recent changes the same way.',
        see: 'The page {{Readiness checks}} switches to one change and shows "Checking" while it reads Jira and Confluence.',
      },
      {
        text: 'Wait for the answer. The headline either says how many recovery steps may depend on the change, says "No conflicts found in N runbooks read", or says {{Not assessed}} with a reason.',
        see: 'One of three headlines, with counts of confirmed and suspected findings and a coverage line such as "Read 3 of 4 runbooks found".',
        figure: 'readiness-answer',
      },
      {
        text: 'Press the button that names the issue, "Open <issue key> in Jira", to read the original issue, or {{Back to recent changes}} to pick another change.',
        see: 'Jira opens in a new tab; ScenarioForge stays where it was.',
      },
    ],
    see: [
      'A headline that is one of: steps may depend on the change, no conflicts found in the runbooks read, or Not assessed.',
      'A coverage line saying how many runbooks were found and read.',
      'A section called {{What was not checked}} that is never empty.',
    ],
    trouble: [
      {
        problem: 'The list says "No issues you can see were updated in this window".',
        fix: 'Widen {{Updated}} or press {{Show the last 12 months}}. Results are limited to projects you can browse in Jira.',
      },
      {
        problem: 'The check says {{Not assessed}}.',
        fix: 'Read the reason under the headline. A change that names nothing it retires, replaces, migrates, renames, disables or upgrades gives the check nothing to search for, so it cannot say anything. That is not a pass.',
      },
      {
        problem: 'The check says no conflicts were found, but you expected one.',
        fix: 'Open {{Pages checked}}. Only runbooks listed there were read, and only steps in numbered lists are compared. A page that was not found, not readable by you, or has no numbered steps can still depend on the change.',
      },
      {
        problem: 'Confluence is missing or the check shows an error.',
        fix: 'Runbook evidence needs Confluence on the site. {{What was not checked}} and the Impact path sources say what could not be read. Check {{Settings}} for the connection.',
      },
    ],
    example: [
      {
        origin: 'real',
        text: 'In the owner’s live run, MC-62 was listed as live Jira data. Checking it recognised the subject LegacyAuth (retired, replaced by NimbusID) and quoted the sentence from the Jira description.',
        source: 'docs/M3_LIVE_TEST.md, checks 1 and 2',
      },
      {
        origin: 'real',
        text: 'Checking MC-63 (an email-template upgrade) and MC-42 returned {{Not assessed}} with a reason and no finding, which is the correct answer when a change names nothing it retires or replaces.',
        source: 'docs/M3_LIVE_TEST.md, checks 5 and 6',
      },
    ],
  },
  {
    id: 'evidence',
    title: 'Understanding Evidence & Impact Paths',
    summary:
      'Read Confirmed, Suspected and Not assessed, the quoted Jira and Confluence text, and the impact path.',
    badges: [
      { badge: 'Available', note: 'The findings engine is deterministic and needs no AI.' },
      {
        badge: 'Needs configuration',
        note: 'Quoted runbook steps need Confluence. The impact path does not read services or owning teams (they show as Not assessed); Teamwork Graph relationships are on their own tab.',
      },
    ],
    env: ['confluence'],
    journey: [4, 5, 6],
    routes: ['readiness'],
    before: [
      'Every finding is decided by fixed rules: an explicit link or a text match. An AI summary, if present, can explain a finding but never creates, upgrades or overrules one.',
    ],
    steps: [
      {
        text: 'Read the confidence badge on each finding. {{Confirmed — explicit link}} means the change and the runbook are tied by an explicit reference (for example the runbook page names the Jira issue, or the issue links to the page). {{Suspected — text match}} means a step names the retired or replaced thing but nothing links the page to the change. {{Not assessed}} means the check could not say, and it always gives a reason.',
        see: 'Findings are listed under {{Findings}}, each headed "Step N of <runbook title>" with its badge.',
        figure: 'readiness-answer',
      },
      {
        text: 'Read the two quotes side by side. {{Jira change, quoted}} is the exact text from the issue. {{Confluence step, quoted}} is the exact runbook step. Both are real text, not a summary. The {{ScenarioForge summary}} above them is generated from the same facts, and {{Why it is linked}} lists the basis.',
        see: 'Two quoted blocks, each with an open-in-product button such as {{Open runbook in Confluence}}.',
        origin: 'real',
        figure: 'finding-evidence',
        placeholder: 'SN-02',
      },
      {
        text: 'Check what the answer does not cover. {{What was not checked}} lists runbooks found but not read, runbooks without numbered steps, sources that are not connected, and always the pages the search did not return. {{Coverage}} and {{Pages checked}} say exactly which pages were read.',
        see: 'A list that is never empty, marked {{Not assessed}}.',
        figure: 'not-checked',
      },
      {
        text: 'Follow the {{Impact path}}. It traces the change to the thing it retires or replaces (the subject), to the recovery step that depends on it, to the runbook page, and then to a service and owning team. Each hop shows Confirmed or Suspected, where the link came from, and an {{Evidence}} button that opens the quoted text.',
        see: 'A Sources strip (Jira and Confluence used; Teamwork Graph shown as {{Not used in this view}} with "See the Teamwork Graph tab.") and one or more paths made of hops.',
        figure: 'impact-path',
      },
      {
        text: 'Notice the gaps. Where a service or team could not be looked up, the hop says {{Not assessed}} with the reason, or {{None returned}}. ScenarioForge never invents a service or an owner.',
        see: 'Service and Owning team rows marked Not assessed or None returned, with a sentence of explanation.',
      },
    ],
    see: [
      'Each finding shows a badge, two real quotes and the reason it is linked.',
      'A path from the change to a runbook step and page, with every hop labelled.',
      'No service or team unless a source returned one.',
    ],
    trouble: [
      {
        problem: 'A finding is Suspected and I need it confirmed.',
        fix: 'Suspected is a text match only. To make the link explicit, a person adds a reference between the change and the runbook (for example a line "Related change: MC-62" on the runbook page), then runs the check again. ScenarioForge never edits Confluence itself.',
      },
      {
        problem: 'The impact path says it could not be built.',
        fix: 'The findings above it still stand. {{What was not checked}} says the services and teams were not traced. Press the retry button on the Impact path section.',
      },
      {
        problem: 'A quote has no link.',
        fix: 'The source did not return a page path. The text is still the exact quote; the line "No link was returned for this source" says so.',
      },
      {
        problem: 'Everything shows as Not assessed.',
        fix: 'Not assessed is the honest answer when a source is missing or not connected. It is never a pass. Check {{Settings}} under Connected sources.',
      },
    ],
    example: [
      {
        origin: 'real',
        text: 'First check of MC-62: "Suspected — text match" on `[DEMO] RB-AUTH-01` step 3, whose text is `authctl failover --target legacyauth`. Coverage: 1 runbook found, 1 read, 0 not read.',
        source: 'docs/M3_LIVE_TEST.md, check 3',
      },
      {
        origin: 'real',
        text: 'After the owner added the line `Related change: MC-62` to the runbook page and checked again, the same finding became "Confirmed — explicit link" and the explanation named MC-62.',
        source: 'docs/M3_LIVE_TEST.md, check 4',
      },
      {
        origin: 'real',
        text: 'Impact path: MC-62, then LegacyAuth (replaced by NimbusID), then RB-AUTH-01 step 3, then the RB-AUTH-01 page. JSM and Teamwork Graph showed as not connected; service and team showed as not assessed.',
        source: 'docs/M4_M5_LIVE_TEST.md, M4 checks 1, 4 and 5',
      },
    ],
  },
];
