import { useId, type ReactNode, type Ref } from 'react';
import { ROUTES } from '../lib/routes';
import { appHelpPath as helpPath, type AppGuideId as GuideId } from './ids';
import { OriginBadge, StatusBadge, type StatusTone } from '../components/Badge';
import { StatusInformationIcon } from '../components/icons';
import { EnvStatus } from './EnvStatus';
import { FIGURES, figureUrl } from './figures';
import { GUIDES } from './guides';
import { Inline } from './Inline';
import { PLACEHOLDERS } from './journey';
import type { ExampleLine, FeatureBadge, Guide, Step } from './types';

export const BADGE_TONE: Record<FeatureBadge, StatusTone> = {
  Available: 'success',
  'Needs configuration': 'warning',
  'Disabled in this build': 'unknown',
  'Pending, not yet tested live': 'suspected',
};

export function GuideLink({
  guide,
  onOpen,
  children,
  current,
}: {
  guide: GuideId | null;
  onOpen: (guide: GuideId | null) => void;
  children: ReactNode;
  current?: boolean;
}) {
  return (
    <a
      href={guide ? helpPath(guide) : '/help'}
      aria-current={current ? 'page' : undefined}
      onClick={(event) => {
        event.preventDefault();
        onOpen(guide);
      }}
    >
      {children}
    </a>
  );
}

export function FeatureBadges({ guide }: { guide: Guide }) {
  return (
    <ul className="help-badges" aria-label="Feature status">
      {guide.badges.map((b) => (
        <li key={b.badge}>
          <StatusBadge tone={BADGE_TONE[b.badge]}>{b.badge}</StatusBadge>
          <span>{b.note}</span>
        </li>
      ))}
    </ul>
  );
}

/** One small honest line where a screenshot cannot be captured. Never a box, never a mock-up. */
function ScreenshotNeeded({ id }: { id: string }) {
  const placeholder = PLACEHOLDERS[id];
  if (!placeholder) return null;
  return (
    <p className="help-shot-needed" data-placeholder={id}>
      <StatusInformationIcon label="" size="small" />
      <span>
        Screenshot needed: {placeholder.label}. Listed as {id} in{' '}
        <code>docs/HELP_SCREENSHOT_CHECKLIST.md</code>.
      </span>
    </p>
  );
}

/** Every capture sits below a heading and some steps, never at the top of the page: fetch it when it nears the screen. */
const OFF_SCREEN = { loading: 'lazy', decoding: 'async' } as const;

/** A real dev-preview capture with its caption. Renders nothing if the file is missing: the text stands alone. */
function FigureView({ id }: { id: string }) {
  const figure = FIGURES[id];
  const url = figure ? figureUrl(figure.file) : null;
  if (!figure || !url) return null;
  return (
    <figure className="help-figure">
      <img src={url} alt={figure.alt} width={figure.width} height={figure.height} {...OFF_SCREEN} />
      <figcaption>
        <strong>Dev preview, synthetic data.</strong> {figure.caption}
        {figure.standsInForMc62
          ? ' The sample change in the preview fixtures has a placeholder key starting with "PREVIEW"; it stands in for MC-62.'
          : ''}{' '}
        Light theme.
      </figcaption>
    </figure>
  );
}

const ORIGIN_WORDS = {
  real: 'Real evidence: quoted text',
  modelled: 'Modelled outcome: simulated',
  'live-test': 'Live test result',
} as const;

function OriginTagFor({ origin }: { origin: keyof typeof ORIGIN_WORDS }) {
  return (
    <OriginBadge
      origin={origin === 'real' ? 'live' : origin === 'modelled' ? 'modelled' : 'session'}
    >
      {ORIGIN_WORDS[origin]}
    </OriginBadge>
  );
}

function StepItem({ step }: { step: Step }) {
  return (
    <li className="help-step">
      <p className="help-step-text">
        <Inline text={step.text} />
        {step.origin ? (
          <>
            {' '}
            <OriginTagFor origin={step.origin} />
          </>
        ) : null}
      </p>
      {step.see ? (
        <p className="help-see">
          <span className="help-see-label">You should see:</span> <Inline text={step.see} />
        </p>
      ) : null}
      {step.figure ? <FigureView id={step.figure} /> : null}
      {step.placeholder ? <ScreenshotNeeded id={step.placeholder} /> : null}
    </li>
  );
}

function ExampleItem({ line }: { line: ExampleLine }) {
  return (
    <li className="help-example-line">
      <OriginTagFor origin={line.origin} />
      <p>
        <Inline text={line.text} />
      </p>
      <p className="help-source">
        Source: <code>{line.source}</code>
      </p>
    </li>
  );
}

/** Links from a guide to the screens it teaches. Real links that route inside the app. */
function ScreenLinks({ guide, onGo }: { guide: Guide; onGo: (path: string) => void }) {
  const routes = (guide.routes ?? []).map((id) => ROUTES.find((r) => r.id === id)!);
  if (routes.length === 0) return null;
  return (
    <nav className="help-screens" aria-label="Screens in this guide">
      <ul className="help-list">
        {routes.map((r) => (
          <li key={r.id}>
            <a
              href={r.path}
              onClick={(event) => {
                event.preventDefault();
                onGo(r.path);
              }}
            >
              Open {r.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function GuideView({
  guide,
  onOpen,
  onGo,
  headingRef,
}: {
  guide: Guide;
  onOpen: (guide: GuideId | null) => void;
  /** Opens an app screen by path. Without it, no screen links are shown. */
  onGo?: (path: string) => void;
  headingRef: Ref<HTMLHeadingElement>;
}) {
  const uid = useId();
  const index = GUIDES.findIndex((g) => g.id === guide.id);
  const prev = GUIDES[index - 1];
  const next = GUIDES[index + 1];
  return (
    <article className="help-guide" aria-labelledby={`${uid}-title`}>
      <h2 id={`${uid}-title`} className="help-guide-title" ref={headingRef} tabIndex={-1}>
        {guide.title}
      </h2>
      <p className="help-guide-summary">{guide.summary}</p>
      <FeatureBadges guide={guide} />
      {onGo ? <ScreenLinks guide={guide} onGo={onGo} /> : null}
      <EnvStatus features={guide.env} titleId={`${uid}-env`} />

      {guide.before?.length ? (
        <section aria-labelledby={`${uid}-before`}>
          <h3 id={`${uid}-before`} className="section-title">
            Before you start
          </h3>
          {guide.before.map((p) => (
            <p key={p} className="help-para">
              <Inline text={p} />
            </p>
          ))}
        </section>
      ) : null}

      <section aria-labelledby={`${uid}-steps`}>
        <h3 id={`${uid}-steps`} className="section-title">
          Steps
        </h3>
        <ol className="help-steps">
          {guide.steps.map((s) => (
            <StepItem key={s.text} step={s} />
          ))}
        </ol>
      </section>

      <section aria-labelledby={`${uid}-see`}>
        <h3 id={`${uid}-see`} className="section-title">
          What you should see
        </h3>
        <ul className="help-list">
          {guide.see.map((s) => (
            <li key={s}>
              <Inline text={s} />
            </li>
          ))}
        </ul>
      </section>

      {guide.example?.length ? (
        <section aria-labelledby={`${uid}-example`}>
          <h3 id={`${uid}-example`} className="section-title">
            Worked example: MC-62
          </h3>
          <ul className="help-examples">
            {guide.example.map((e) => (
              <ExampleItem key={e.text} line={e} />
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby={`${uid}-trouble`}>
        <h3 id={`${uid}-trouble`} className="section-title">
          If something goes wrong
        </h3>
        <dl className="help-trouble">
          {guide.trouble.map((t) => (
            <div key={t.problem}>
              <dt>
                <Inline text={t.problem} />
              </dt>
              <dd>
                <Inline text={t.fix} />
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <nav className="help-pager" aria-label="Guide pager">
        {prev ? (
          <GuideLink guide={prev.id} onOpen={onOpen}>
            Previous: {prev.title}
          </GuideLink>
        ) : (
          <span />
        )}
        {next ? (
          <GuideLink guide={next.id} onOpen={onOpen}>
            Next: {next.title}
          </GuideLink>
        ) : (
          <GuideLink guide={null} onOpen={onOpen}>
            Back to all guides
          </GuideLink>
        )}
      </nav>
    </article>
  );
}
