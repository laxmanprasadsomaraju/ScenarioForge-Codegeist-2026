// Declarative spec of the ScenarioForge [DEMO] records. Pure data, no I/O.
// Every record is titled "[DEMO] ..." and carries the scenarioforge-demo label
// (Jira labels, Confluence page labels; remote links have no labels, so their
// globalId is namespaced with the label instead). No people, hosts or emails.

export const DEMO_LABEL = 'scenarioforge-demo';
export const DEMO_PREFIX = '[DEMO]';
export const PROJECT_KEY = 'MC';
export const ANCHOR_ISSUE = 'MC-62';
export const SPACE_KEY = 'SFDEMO';
export const ANCHOR_PAGE_TITLE = '[DEMO] RB-AUTH-01 Customer sign-in recovery';

const ISSUES = [
  {
    ref: 'task-migrate',
    title: '[DEMO] Migrate customer sign-in from LegacyAuth to NimbusID',
    text: 'Synthetic demo task. Move all customer sign-in traffic from LegacyAuth to NimbusID before LegacyAuth is retired (MC-62).',
  },
  {
    ref: 'task-test',
    title: '[DEMO] Test NimbusID failover path for customer sign-in',
    text: 'Synthetic demo task. Verify the NimbusID failover target works end to end in a test environment.',
  },
  {
    ref: 'task-release',
    title: '[DEMO] Release NimbusID-only sign-in configuration',
    text: 'Synthetic demo task. Release the configuration that removes LegacyAuth as a sign-in target.',
  },
  {
    ref: 'task-drill',
    title: '[DEMO] Run customer sign-in recovery drill after LegacyAuth retirement',
    text: 'Synthetic demo task. Rehearse RB-AUTH-01 once LegacyAuth is gone; step 3 still targets legacyauth.',
  },
];

const PAGES = [
  {
    ref: 'page-nimbus-failover',
    title: '[DEMO] NimbusID failover procedure',
    paragraphs: [
      'Synthetic demo page. Proposed replacement for the LegacyAuth failover step.',
      'Run: authctl failover --target nimbusid',
    ],
    linksTo: ['anchor', 'page-legacy-map'],
  },
  {
    ref: 'page-legacy-map',
    title: '[DEMO] LegacyAuth dependency map',
    paragraphs: [
      'Synthetic demo page. Runbooks and services that still depend on LegacyAuth.',
      'RB-AUTH-01 step 3 uses authctl failover --target legacyauth.',
    ],
    linksTo: ['anchor', 'page-nimbus-failover', 'page-escalation'],
  },
  {
    ref: 'page-escalation',
    title: '[DEMO] Sign-in incident escalation contacts',
    paragraphs: [
      'Synthetic demo page. Lists roles only, never people.',
      'Primary: Identity platform on-call. Secondary: Incident commander. Comms: Customer support lead.',
    ],
    linksTo: ['anchor'],
  },
];

/** Returns the full, deterministic plan. `options.editAnchorPage` stays false unless the owner approves editing RB-AUTH-01. */
export function buildPlan(options = {}) {
  const records = [];
  for (const i of ISSUES) {
    records.push({
      kind: 'jira-issue',
      ref: i.ref,
      title: i.title,
      labels: [DEMO_LABEL],
      project: PROJECT_KEY,
      issueType: 'Task',
      text: i.text,
      assignSelf: Boolean(options.assignSelf),
    });
  }
  for (const i of ISSUES) {
    records.push({
      kind: 'jira-issue-link',
      ref: `link-${i.ref}`,
      title: `${DEMO_PREFIX} Relates: ${i.ref} -> ${ANCHOR_ISSUE}`,
      labels: [DEMO_LABEL],
      linkType: 'Relates',
      from: i.ref,
      to: ANCHOR_ISSUE,
    });
  }
  records.push({
    kind: 'jira-remote-link',
    ref: 'remote-mc62-rbauth01',
    title: `${DEMO_PREFIX} ${ANCHOR_ISSUE} -> RB-AUTH-01 runbook`,
    labels: [DEMO_LABEL],
    issue: ANCHOR_ISSUE,
    target: 'anchor',
    globalId: `${DEMO_LABEL}:remote-mc62-rbauth01`,
  });
  for (const p of PAGES) {
    records.push({
      kind: 'confluence-page',
      ref: p.ref,
      title: p.title,
      labels: [DEMO_LABEL],
      space: SPACE_KEY,
      paragraphs: p.paragraphs,
      linksTo: p.linksTo,
    });
  }
  if (options.editAnchorPage) {
    records.push({
      kind: 'confluence-anchor-append',
      ref: 'anchor-append-links',
      title: `${DEMO_PREFIX} Append related-page links to RB-AUTH-01`,
      labels: [DEMO_LABEL],
      linksTo: PAGES.map((p) => p.ref),
    });
  }
  return {
    label: DEMO_LABEL,
    project: PROJECT_KEY,
    anchorIssue: ANCHOR_ISSUE,
    space: SPACE_KEY,
    anchorPageTitle: ANCHOR_PAGE_TITLE,
    records,
  };
}

/** Expected Teamwork Graph effects (for --verify). Statuses mirror docs/twg/DEMO_DATA.md. */
export const EXPECTED_TWG = [
  {
    query: 'confluencePageContributors',
    expect: 'Running user listed on each new [DEMO] page',
    support: 'expected',
  },
  {
    query: 'confluencePageCreator',
    expect: 'Running user is creator of each new [DEMO] page',
    support: 'expected',
  },
  {
    query: 'confluencePageOwners',
    expect: 'Running user is owner (creator is default owner)',
    support: 'unverified',
  },
  {
    query: 'confluencePageLinkedConfluencePages',
    expect: 'New pages link to RB-AUTH-01 and each other',
    support: 'unverified',
  },
  {
    query: 'atlassianUserAssignedJiraWorkItems',
    expect: 'Running user assigned to [DEMO] tasks (only with --assign-self)',
    support: 'expected',
  },
  {
    query: 'jiraWorkItemLinkedExternalPullRequests',
    expect: 'Nothing: needs a connected GitHub/Bitbucket/GitLab',
    support: 'not-creatable',
  },
  {
    query: 'jiraWorkItemLinkedExternalDeployments',
    expect: 'Nothing: needs a deployment provider integration',
    support: 'not-creatable',
  },
  {
    query: 'jiraWorkItemLinkedExternalDesigns',
    expect: 'Nothing: needs Figma for Jira',
    support: 'not-creatable',
  },
  {
    query: 'atlassianUserInTeams',
    expect: 'Unchanged: teams are not seeded by this tool',
    support: 'not-seeded',
  },
];
