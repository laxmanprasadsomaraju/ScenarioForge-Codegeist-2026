import { useEffect, useRef, useState } from 'react';
import { HELP_PATH } from '@shared/links/helpLink';
import { Button } from '../components/Button';
import { PageHeader } from '../components/PageHeader';
import { GuideLink, GuideView } from '../help/GuideView';
import { getGuide, GUIDES, searchGuides } from '../help/guides';
import {
  appHelpPath as helpPath,
  isAppGuideId as isGuideId,
  parseAppHelpLink as parseHelpLink,
  type AppGuideId as GuideId,
} from '../help/ids';
import { IndexView } from '../help/IndexView';
import { useRouter } from '../lib/router';
import { useMedia } from '../lib/useMedia';
import '../styles/screens/help.css';

/** Matches the CSS: under 60rem the guide list becomes a picker above the guide. */
const NARROW = '(max-width: 60rem)';

function countText(query: string, shown: number): string {
  if (query.trim() === '') return '';
  if (shown === 0) return `No guides match “${query.trim()}”.`;
  return `${shown} of ${GUIDES.length} guides match “${query.trim()}”.`;
}

/**
 * Help & Guides (route id `help`). `?guide=<id>` opens one guide; anything
 * else opens the index. Static text and images only: no resolver is called
 * except by the "Status in this environment" lines, which read existing
 * read-only resolvers.
 */
export function HelpPage() {
  const { search, navigatePath } = useRouter();
  const link = parseHelpLink(search);
  const guide = link.kind === 'guide' ? getGuide(link.guide) : null;
  const [query, setQuery] = useState('');
  const narrow = useMedia(NARROW);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const shown = useRef(guide?.id ?? null);

  // Opening another guide from inside Help moves focus to its heading, as a
  // route change moves focus to the main region. The first render is left alone.
  useEffect(() => {
    const id = guide?.id ?? null;
    if (id !== shown.current) {
      shown.current = id;
      headingRef.current?.focus();
    }
  }, [guide?.id]);

  const open = (id: GuideId | null) => navigatePath(id ? helpPath(id) : HELP_PATH);
  const hits = searchGuides(query);
  const filtering = query.trim() !== '';
  const clear = () => setQuery('');

  return (
    <>
      <PageHeader
        title="Help & Guides"
        lead="Step-by-step guides for every part of ScenarioForge, with a worked example you can follow alone."
      />
      <div className="help">
        <div className="help-side">
          <form
            className="help-search"
            role="search"
            aria-label="Search the guides"
            onSubmit={(event) => event.preventDefault()}
          >
            <div className="help-search-row">
              <label className="field field-grow">
                <span className="field-label">Search the guides</span>
                <input
                  type="search"
                  name="q"
                  autoComplete="off"
                  placeholder="For example Session ID"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Escape' && query !== '') {
                      event.preventDefault();
                      clear();
                    }
                  }}
                />
              </label>
              {query !== '' ? (
                <Button spacing="compact" onClick={clear}>
                  Clear search
                </Button>
              ) : null}
            </div>
          </form>
          <p className="help-count" role="status">
            {countText(query, hits.length)}
          </p>
          {filtering && hits.length === 0 ? (
            <div className="help-empty">
              <p>No guide mentions that. Try one word, such as a screen name or a button label.</p>
              <Button spacing="compact" onClick={clear}>
                Clear search
              </Button>
            </div>
          ) : null}

          {narrow ? (
            <label className="field help-picker">
              <span className="field-label">Guide</span>
              <select
                value={guide?.id ?? ''}
                onChange={(event) => {
                  const value = event.target.value;
                  open(isGuideId(value) ? value : null);
                }}
              >
                <option value="">Start here</option>
                {[...new Set([...(guide ? [guide.id] : []), ...hits.map((h) => h.guide.id)])]
                  .map((id) => GUIDES.find((g) => g.id === id)!)
                  .sort((a, b) => GUIDES.indexOf(a) - GUIDES.indexOf(b))
                  .map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.title}
                    </option>
                  ))}
              </select>
            </label>
          ) : (
            <nav className="help-nav" aria-label="Guides">
              <ul>
                {!filtering ? (
                  <li>
                    <GuideLink guide={null} onOpen={open} current={guide === null}>
                      Start here
                    </GuideLink>
                  </li>
                ) : null}
                {hits.map(({ guide: g, snippet }) => (
                  <li key={g.id}>
                    <GuideLink guide={g.id} onOpen={open} current={guide?.id === g.id}>
                      {g.title}
                    </GuideLink>
                    {filtering ? <span className="help-snippet">{snippet}</span> : null}
                  </li>
                ))}
              </ul>
            </nav>
          )}
        </div>

        <div className="help-main">
          {guide ? (
            <GuideView
              key={guide.id}
              guide={guide}
              onOpen={open}
              onGo={navigatePath}
              headingRef={headingRef}
            />
          ) : (
            <IndexView onOpen={open} headingRef={headingRef} />
          )}
        </div>
      </div>
    </>
  );
}
