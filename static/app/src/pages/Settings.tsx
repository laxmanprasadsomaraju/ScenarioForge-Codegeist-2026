import { useCallback } from 'react';
import { useSite } from '../lib/site';
import { api } from '../lib/api';
import { useApi } from '../lib/useApi';
import { PageHeader } from '../components/PageHeader';
import { useConnection } from '../components/Connection';
import { ErrorPanel, SkeletonRows } from '../components/States';
import { StatusBadge } from '../components/Badge';
import { AppearanceControl } from '../components/AppearanceControl';
import { useRovoEnabled } from '../components/AskRovo';
import { formatAbsolute } from '../lib/format';
import { declaredScopeRows, NOT_REQUESTED_SCOPES } from '@shared/environment';
import { useCheckLog } from '../lib/checkLog';
import { connectedSources } from '../lib/connectedSources';
import { useTwgCheck } from '../lib/sourceChecks';
import { MAX_AGE_DAYS, MAX_RETESTS_PER_RUN, MAX_RUNS_PER_USER } from '@shared/history/store';

/** Scopes in the manifest this build was made from (vite.config.ts reads manifest.yml). */
const DECLARED_SCOPES: string[] = String(import.meta.env.VITE_SF_DECLARED_SCOPES ?? '')
  .split(',')
  .filter(Boolean);

const SAFETY_RULES = [
  'Every request runs as you, so you only see what you can already open in Jira and Confluence.',
  'Read only: ScenarioForge never edits, creates or deletes anything in Jira or Confluence.',
  'Findings are never shown from a link alone; they come from your own check.',
  'Rehearsal outcomes are modelled by fixed scenario rules. The same choices give the same result.',
  'Synthetic demo data is labelled wherever it appears and is never mixed into live results.',
  'Fix work items are drafts for you to copy; nothing is created on your behalf.',
];

function HistoryRetention() {
  const load = useCallback(() => api.listRehearsalHistory(), []);
  const { state, retry } = useApi(load);
  if (state.status === 'loading') return <SkeletonRows rows={2} label="Checking history" />;
  if (state.status === 'error')
    return <ErrorPanel error={state.error} onRetry={retry} product="Jira" />;
  const r = state.data;
  const enabled = r.status === 'OK' || r.status === 'CONFLICT';
  return (
    <dl className="facts">
      <dt>Status</dt>
      <dd>
        {enabled ? (
          <StatusBadge tone="info">Saved on this site</StatusBadge>
        ) : (
          <StatusBadge tone="unknown">Not enabled in this environment</StatusBadge>
        )}
      </dd>
      {r.status === 'UNAVAILABLE' || r.status === 'IDENTITY_UNAVAILABLE' ? (
        <>
          <dt>Detail</dt>
          <dd>
            {r.detail} Rehearsals and their reports stay in this browser tab until you close it.
          </dd>
        </>
      ) : null}
      {r.status === 'OK' ? (
        <>
          <dt>Saved rehearsals</dt>
          <dd className="num">{r.items.length}</dd>
        </>
      ) : null}
      <dt>Retention</dt>
      <dd>
        {enabled
          ? `Your own rehearsals only, kept for ${MAX_AGE_DAYS} days; at most ${MAX_RUNS_PER_USER} runs, each with up to ${MAX_RETESTS_PER_RUN} retests. The oldest go first.`
          : 'Nothing is stored, so nothing is retained.'}
      </dd>
    </dl>
  );
}

export function SettingsPage() {
  const { siteUrl } = useSite();
  const { state, retry } = useConnection();
  const rovoEnabled = useRovoEnabled();
  const { checks } = useCheckLog();
  const twg = useTwgCheck();
  // Every status comes from a real check in this tab or from configuration (lib/connectedSources.ts).
  const sources = connectedSources({
    jira:
      state.status === 'ready'
        ? {
            kind: 'ready',
            ...(state.data.teamworkGraph ? { teamworkGraph: state.data.teamworkGraph } : {}),
          }
        : state.status === 'error'
          ? { kind: 'error', code: state.error.code }
          : { kind: 'loading' },
    confluencePagesRead: checks.reduce((n, c) => n + c.pagesRead, 0),
    twg,
  });
  const scopes = declaredScopeRows(DECLARED_SCOPES);
  const notRequested = NOT_REQUESTED_SCOPES.filter((s) => !DECLARED_SCOPES.includes(s.scope));

  return (
    <>
      <PageHeader
        title="Settings"
        lead="What ScenarioForge can read, what it keeps, and the rules it follows."
        help={{ guide: 'settings', label: 'Help for Settings' }}
      />

      <section className="region" aria-labelledby="appearance-title">
        <h2 id="appearance-title" className="section-title">
          Appearance
        </h2>
        <AppearanceControl />
      </section>

      <section className="region" aria-labelledby="conn-title">
        <h2 id="conn-title" className="section-title">
          Jira connection
        </h2>
        {state.status === 'error' ? (
          <ErrorPanel error={state.error} onRetry={retry} />
        ) : (
          <dl className="facts">
            <dt>Status</dt>
            <dd>{state.status === 'loading' ? 'Checking' : 'Connected'}</dd>
            <dt>Signed in as</dt>
            <dd>
              {state.status === 'ready' ? (state.data.userDisplayName ?? 'Unknown') : 'Checking'}
            </dd>
            <dt>Site</dt>
            <dd>{siteUrl ?? 'Unknown'}</dd>
            <dt>Last checked</dt>
            <dd>{state.status === 'ready' ? formatAbsolute(state.data.checkedAt) : 'Checking'}</dd>
          </dl>
        )}
      </section>

      <section className="region" aria-labelledby="sources-title">
        <h2 id="sources-title" className="section-title">
          Connected sources
        </h2>
        <table className="plain-table" aria-labelledby="sources-title">
          <thead>
            <tr>
              <th scope="col">Source</th>
              <th scope="col">Status</th>
              <th scope="col">Used for</th>
              <th scope="col">How it is checked</th>
            </tr>
          </thead>
          <tbody>
            {sources.map((s) => (
              <tr key={s.name}>
                <th scope="row">{s.name}</th>
                <td data-label="Status">
                  <StatusBadge tone={s.tone}>{s.status}</StatusBadge>
                </td>
                <td data-label="Used for">{s.use}</td>
                <td data-label="How it is checked">{s.check}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="region" aria-labelledby="perm-title">
        <h2 id="perm-title" className="section-title">
          Permissions
        </h2>
        <p className="region-body">
          The scopes this build requests, read from its manifest when it was built. The site admin
          grants them at install; ScenarioForge cannot read the grant, so requested is not shown as
          granted. Nothing else is available to the app.
        </p>
        <table className="plain-table" aria-labelledby="perm-title">
          <thead>
            <tr>
              <th scope="col">Requested scope</th>
              <th scope="col">Product</th>
              <th scope="col">Used for</th>
            </tr>
          </thead>
          <tbody>
            {scopes.map((s) => (
              <tr key={s.scope}>
                <th scope="row">
                  <code>{s.scope}</code>
                </th>
                <td data-label="Product">{s.product}</td>
                <td data-label="Used for">{s.use}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <h3 className="settings-subtitle">Not requested</h3>
        <ul className="settings-list">
          {notRequested.map((s) => (
            <li key={s.scope}>
              <code>{s.scope}</code>: not granted, so {s.needed} is off.
            </li>
          ))}
        </ul>
      </section>

      <section className="region" aria-labelledby="ai-title">
        <h2 id="ai-title" className="section-title">
          AI availability
        </h2>
        <dl className="facts">
          <dt>ScenarioForge AI</dt>
          <dd>
            <StatusBadge tone="unknown">Set by the app owner; cannot be read here</StatusBadge>
          </dd>
          <dt>How results are made</dt>
          <dd>
            Findings come from explicit links and text matches; rehearsal outcomes from fixed
            scenario rules. No AI model is called to make a finding, a score or a retest verdict.
            The ScenarioForge Rovo and MCP actions work with AI generation off: they run these same
            deterministic checks as you and return their results. Rovo may word the answer, but it
            cannot change a finding, a score or a verdict.
          </dd>
          <dt>Rovo on this site</dt>
          <dd>
            {rovoEnabled
              ? 'Enabled. Where a ScenarioForge agent is installed, an "Ask the investigator" action appears on readiness checks.'
              : 'Not detected. No Rovo actions are shown.'}
          </dd>
        </dl>
      </section>

      <section className="region" aria-labelledby="history-title">
        <h2 id="history-title" className="section-title">
          Rehearsal history and retention
        </h2>
        <HistoryRetention />
      </section>

      <section className="region" aria-labelledby="safety-title">
        <h2 id="safety-title" className="section-title">
          Safety rules
        </h2>
        <ul className="settings-list">
          {SAFETY_RULES.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
      </section>

      <section className="region" aria-labelledby="info-title">
        <h2 id="info-title" className="section-title">
          App info
        </h2>
        <dl className="facts">
          <dt>App</dt>
          <dd>ScenarioForge, a Forge app for Jira (global page)</dd>
          <dt>Runtime</dt>
          <dd>Atlassian Forge; the app runs on Atlassian infrastructure, no external egress.</dd>
          <dt>Site</dt>
          <dd>{siteUrl ?? 'Unknown'}</dd>
          <dt>Demo data</dt>
          <dd>The demo rehearsal scenario is synthetic and labelled wherever it appears.</dd>
        </dl>
      </section>
    </>
  );
}
