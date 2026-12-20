import type { ReactNode } from 'react';
import type { AppGuideId as GuideId } from '../help/ids';
import { HelpLink } from './HelpLink';

/**
 * A screen's title block: the h1, one lead sentence, and an aside for the
 * screen's origin badge, connection line or header actions, plus an optional
 * Help link to the guide for the screen.
 */
export function PageHeader({
  title,
  lead,
  aside,
  help,
}: {
  title: string;
  lead: string;
  aside?: ReactNode;
  /** The guide this screen's Help link opens, with the link's accessible name. */
  help?: { guide: GuideId; label: string };
}) {
  return (
    <header className="page-header">
      <div className="page-heading">
        <h1>{title}</h1>
        <p className="page-lead">{lead}</p>
      </div>
      {aside || help ? (
        <div className="page-aside">
          {aside}
          {help ? <HelpLink guide={help.guide} label={help.label} /> : null}
        </div>
      ) : null}
    </header>
  );
}
