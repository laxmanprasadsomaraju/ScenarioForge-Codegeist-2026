/**
 * What this build of ScenarioForge is allowed to do, as declared in
 * manifest.yml. The Settings screen shows these words; a root test
 * (test/environment.test.ts) fails if they drift from the manifest, so the UI
 * never claims a permission the environment lacks.
 */
export interface ManifestScope {
  scope: string;
  product: 'Jira' | 'Confluence' | 'Forge' | 'Teamwork Graph' | 'Other';
  use: string;
}

export const MANIFEST_SCOPES: readonly ManifestScope[] = [
  {
    scope: 'read:jira-work',
    product: 'Jira',
    use: 'Search issues and read their summary, status, type and update time.',
  },
  {
    scope: 'read:jira-user',
    product: 'Jira',
    use: 'Read your own profile for the connection check.',
  },
  {
    scope: 'search:confluence',
    product: 'Confluence',
    use: 'Search for recovery runbooks. Returns titles and links only.',
  },
  {
    scope: 'read:page:confluence',
    product: 'Confluence',
    use: 'Read one runbook page body to find its steps.',
  },
  {
    scope: 'storage:app',
    product: 'Forge',
    use: 'Store rehearsal history, AI usage limits and team rooms in app storage. Used only when the app owner turns saving on; otherwise nothing is stored.',
  },
];

/** Scopes the plans name that this build does not request; shown as not granted. */
export const NOT_REQUESTED_SCOPES: readonly { scope: string; needed: string }[] = [
  { scope: 'write:jira-work', needed: 'creating fix work items in Jira' },
];

/** What each scope this app may request is used for (Settings explains declared scopes with it). */
const SCOPE_USE: Record<string, Omit<ManifestScope, 'scope'>> = {
  ...Object.fromEntries(MANIFEST_SCOPES.map(({ scope, ...rest }) => [scope, rest])),
  'read:graph:page:confluence': {
    product: 'Teamwork Graph',
    use: 'Read Confluence pages in Teamwork Graph: the runbook a query starts from and pages linked from it.',
  },
  'read:graph:user:atlassian': {
    product: 'Teamwork Graph',
    use: 'Read the people Teamwork Graph links to a runbook page (document contributors and page owners).',
  },
};

/**
 * Rows for the scopes a build declares, in manifest order. Requested is not the
 * same as granted: the site admin grants them at install, and the app cannot
 * read the grant, so Settings never calls these "granted".
 */
export function declaredScopeRows(declared: readonly string[]): ManifestScope[] {
  return declared.map(
    (scope) =>
      ({
        scope,
        ...(SCOPE_USE[scope] ?? { product: 'Other', use: "Declared in this build's manifest." }),
      }) as ManifestScope,
  );
}
