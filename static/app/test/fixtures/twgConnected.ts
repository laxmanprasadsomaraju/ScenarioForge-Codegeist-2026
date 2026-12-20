import type { DataOrigin } from '@shared/domain/types';
import type { TwgCall } from '@shared/graph/twg';
import type { IntelSectionResult } from '@shared/graph/twgIntel';
import { engineeringGraph } from '@shared/graph/twgEngineering';
import { composeIntelView, type TeamworkGraphIntelView } from '@shared/graph/twgIntelView';
import { peopleGraph } from '@shared/graph/twgPeople';
import { teamworkGraphPagesView } from '@shared/graph/twgView';

/**
 * A fully connected MC-62 Teamwork Graph view (runbook → linked page, person →
 * 5 teams, change → pull request, deployment, design). Synthetic test data in
 * the shapes the curated queries return; `origin` switches live/demo.
 */
export const CONNECTED_AT = '2026-11-18T10:00:00.000Z';
const PAGE = 'ari:cloud:confluence:c1:page/98305';
const LINKED = 'ari:cloud:confluence:c1:page/98400';
const PERSON = 'ari:cloud:identity::user/000000:synthetic-person';
const ISSUE = 'ari:cloud:jira:site-123:issue/10062';
export const CONNECTED_PR = 'ari:cloud:jira:site-123:pull-request/activation/abc/repo/41';
export const CONNECTED_DEP = 'ari:cloud:jira:site-123:deployment/activation/abc/pipe/7';
export const CONNECTED_DESIGN = 'ari:cloud:jira:site-123:design/activation/abc/fig/9';
export const CONNECTED_TEAMS = [
  'Identity Platform',
  'Payments SRE',
  'Auth Guild',
  'Incident Commanders',
  'Platform Reliability',
];

export function connectedView(
  origin: DataOrigin = 'live',
  engineeringRows = true,
  linkedRows = true,
): TeamworkGraphIntelView {
  const ok = (
    query: string,
    input: string,
    rows: Array<{ ari: string; name?: string; url?: string }>,
  ): TwgCall =>
    rows.length
      ? { status: 'ok', query, retrievedAt: CONNECTED_AT, input, origin, truncated: false, rows }
      : { status: 'empty', query, retrievedAt: CONNECTED_AT, input, origin };
  const person = [{ ari: PERSON, name: 'Synthetic Person' }];
  const linked = ok(
    'confluencePageLinkedConfluencePages',
    PAGE,
    linkedRows
      ? [{ ari: LINKED, name: 'Auth token rotation guide', url: 'https://example.test/wiki/98400' }]
      : [],
  );
  const opaque = new Map<string, string>();
  const base = teamworkGraphPagesView(
    'MC-62',
    {
      kind: 'read',
      origin,
      pages: [
        {
          pageId: '98305',
          pageAri: PAGE,
          calls: {
            confluencePageContributors: ok('confluencePageContributors', PAGE, person),
            confluencePageOwners: ok('confluencePageOwners', PAGE, []),
            confluencePageLinkedConfluencePages: linked,
          },
        },
      ],
    },
    null,
    opaque,
  );
  const people = peopleGraph(
    {
      origin,
      pages: [
        {
          pageId: '98305',
          pageAri: PAGE,
          calls: {
            confluencePageCreator: ok('confluencePageCreator', PAGE, []),
            confluencePageOwners: ok('confluencePageOwners', PAGE, []),
            confluencePageContributors: ok('confluencePageContributors', PAGE, person),
          },
        },
      ],
      people: [
        {
          ari: PERSON,
          teams: ok(
            'atlassianUserInTeams',
            PERSON,
            CONNECTED_TEAMS.map((name, i) => ({
              ari: `ari:cloud:identity::team/t-${i + 1}`,
              name,
            })),
          ),
        },
      ],
      notFollowed: 0,
    },
    opaque,
  );
  const calls: IntelSectionResult['calls'] = [
    {
      spec: 'jiraWorkItemLinkedExternalPullRequests',
      input: 'issue',
      call: ok(
        'jiraWorkItemLinkedExternalPullRequests',
        ISSUE,
        engineeringRows
          ? [
              {
                ari: CONNECTED_PR,
                name: 'PR 41: rotate auth token',
                url: 'https://example.test/pr/41',
              },
            ]
          : [],
      ),
    },
    {
      spec: 'jiraWorkItemLinkedExternalDeployments',
      input: 'issue',
      call: ok(
        'jiraWorkItemLinkedExternalDeployments',
        ISSUE,
        engineeringRows
          ? [{ ari: CONNECTED_DEP, name: 'auth-service #7', url: 'https://example.test/deploy/7' }]
          : [],
      ),
    },
    {
      spec: 'jiraWorkItemLinkedExternalDesigns',
      input: 'issue',
      call: ok(
        'jiraWorkItemLinkedExternalDesigns',
        ISSUE,
        engineeringRows
          ? [
              {
                ari: CONNECTED_DESIGN,
                name: 'Sign-in error states',
                url: 'https://example.test/d/9',
              },
            ]
          : [],
      ),
    },
  ];
  const { nodes, edges } = engineeringGraph('MC-62', { calls, origin });
  const engineering: IntelSectionResult = {
    section: 'engineering',
    origin,
    calls,
    nodes,
    edges,
    unassessed: [],
  };
  return composeIntelView(base, [people, engineering], [], {
    baseCalls: { documentation: [linked] },
  });
}
