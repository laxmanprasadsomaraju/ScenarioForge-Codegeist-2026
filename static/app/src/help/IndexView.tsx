import type { Ref } from 'react';
import type { AppGuideId as GuideId } from './ids';
import { OriginBadge } from '../components/Badge';
import { Notice } from '../components/States';
import { FeatureBadges, GuideLink } from './GuideView';
import { GUIDES } from './guides';
import { JOURNEY } from './journey';

/** The worked example at a glance, every figure from a recorded live test. */
const EXAMPLE: { stage: string; what: string; origin: 'real' | 'modelled'; source: string }[] = [
  {
    stage: 'Detect',
    what: 'MC-62, "Retire LegacyAuth backup SSO tenant", replaces LegacyAuth with NimbusID. The runbook `[DEMO] RB-AUTH-01` step 3 still runs `authctl failover --target legacyauth`.',
    origin: 'real',
    source: 'docs/M3_LIVE_TEST.md',
  },
  {
    stage: 'Understand',
    what: 'First check: Suspected, text match. After the runbook page named MC-62: Confirmed, explicit link. Coverage 1 runbook found, 1 read.',
    origin: 'real',
    source: 'docs/M3_LIVE_TEST.md',
  },
  {
    stage: 'Evidence and impact path',
    what: 'Quoted Jira sentence beside the quoted step. Path: MC-62, LegacyAuth, RB-AUTH-01 step 3, the page. Service and team: Not assessed.',
    origin: 'real',
    source: 'docs/M3_LIVE_TEST.md, docs/M4_M5_LIVE_TEST.md',
  },
  {
    stage: 'Rehearse',
    what: 'Restore target 30 minutes. First run: 26 simulated minutes, 3 of 4 objectives met, stakeholder notice deadline missed.',
    origin: 'modelled',
    source: 'docs/M4_M5_LIVE_TEST.md',
  },
  {
    stage: 'After-action and fix',
    what: 'The report proposed the step 3 correction. The owner approved it as a demo approval.',
    origin: 'modelled',
    source: 'docs/M4_M5_LIVE_TEST.md',
  },
  {
    stage: 'Retest',
    what: 'Targeted retest: 11 simulated minutes, 4 of 4 objectives met, verdict "Gap resolved", in the simulation only.',
    origin: 'modelled',
    source: 'docs/M4_M5_LIVE_TEST.md',
  },
];

function Code({ text }: { text: string }) {
  const parts = text.split('`');
  return (
    <>{parts.map((p, i) => (i % 2 === 1 ? <code key={i}>{p}</code> : <span key={i}>{p}</span>))}</>
  );
}

export function IndexView({
  onOpen,
  headingRef,
}: {
  onOpen: (guide: GuideId | null) => void;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  return (
    <div className="help-index">
      <h2 className="help-guide-title" ref={headingRef} tabIndex={-1}>
        Start here
      </h2>
      <p className="help-guide-summary">
        The {GUIDES.length} guides below take you from a Jira change to a verified fix. Each has
        numbered steps, what you should see, and what to do when something goes wrong. Every guide
        works as plain text: screenshots are extra.
      </p>

      <Notice tone="information" title="Real evidence and modelled outcomes">
        <p>
          <OriginBadge origin="live">Real evidence: quoted text</OriginBadge> is text read from your
          Jira and Confluence, quoted exactly.{' '}
          <OriginBadge origin="modelled">Modelled outcome: simulated</OriginBadge> is the simulated
          clock and its consequences, produced by fixed rules, not observed. A simulated fix does
          not update the real runbook or Jira.
        </p>
      </Notice>

      <section aria-labelledby="help-journey">
        <h3 id="help-journey" className="section-title">
          The 16-step journey
        </h3>
        <ol className="help-journey">
          {JOURNEY.map((s) => (
            <li key={s.n}>
              <GuideLink guide={s.guide} onOpen={onOpen}>
                {s.title}
              </GuideLink>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="help-example">
        <h3 id="help-example" className="section-title">
          Worked example: MC-62
        </h3>
        <p className="help-para">
          MC-62 retires the LegacyAuth backup SSO tenant. Every figure below is recorded in the
          owner&rsquo;s live tests; the guides cite the document for each.
        </p>
        <table className="plain-table help-example-table">
          <caption className="visually-hidden">The MC-62 worked example, stage by stage</caption>
          <thead>
            <tr>
              <th scope="col">Stage</th>
              <th scope="col">What happens</th>
              <th scope="col">Kind</th>
              <th scope="col">Recorded in</th>
            </tr>
          </thead>
          <tbody>
            {EXAMPLE.map((row) => (
              <tr key={row.stage}>
                <th scope="row">{row.stage}</th>
                <td data-label="What happens">
                  <Code text={row.what} />
                </td>
                <td data-label="Kind">
                  <OriginBadge origin={row.origin === 'real' ? 'live' : 'modelled'}>
                    {row.origin === 'real' ? 'Real evidence' : 'Modelled outcome'}
                  </OriginBadge>
                </td>
                <td data-label="Recorded in">
                  <code>{row.source}</code>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section aria-labelledby="help-about-shots">
        <h3 id="help-about-shots" className="section-title">
          About the screenshots
        </h3>
        <p className="help-para">
          Screenshots are captured from the local development preview with synthetic data, in the
          light theme, with the control for the step outlined. The preview names its sample change
          with a placeholder key starting with &ldquo;PREVIEW&rdquo;; it stands in for MC-62.
          Screens that cannot be captured there (Jira itself, Confluence, Rovo chat, admin consent,
          two real users) show a single &ldquo;Screenshot needed&rdquo; line instead.
        </p>
      </section>

      <section aria-labelledby="help-all">
        <h3 id="help-all" className="section-title">
          All guides
        </h3>
        <ol className="help-all">
          {GUIDES.map((g) => (
            <li key={g.id}>
              <GuideLink guide={g.id} onOpen={onOpen}>
                {g.title}
              </GuideLink>
              <p>{g.summary}</p>
              <FeatureBadges guide={g} />
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
