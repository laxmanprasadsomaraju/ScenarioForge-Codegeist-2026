import { appHelpPath as helpPath, type AppGuideId as GuideId } from '../help/ids';
import { useRouter } from '../lib/router';
import { OpenBookIcon } from './icons';

/**
 * A small "Help" link beside a screen's title that opens Help & Guides at the
 * guide for that screen. A real link (href, middle-click, Enter) that routes
 * inside the app. `label` is the accessible name and starts with the visible
 * word.
 */
export function HelpLink({ guide, label }: { guide: GuideId; label: string }) {
  const { navigatePath } = useRouter();
  const path = helpPath(guide);
  return (
    <a
      className="help-link"
      href={path}
      aria-label={label}
      onClick={(event) => {
        event.preventDefault();
        navigatePath(path);
      }}
    >
      <OpenBookIcon label="" size="small" />
      <span>Help</span>
    </a>
  );
}
