import { Fragment, type ReactNode } from 'react';

/**
 * Renders the guides' inline markup: {{Label}} is an on-screen label shown in
 * the product's own words, `text` is code. Everything else is plain text.
 */
export function Inline({ text }: { text: string }) {
  const out: ReactNode[] = [];
  const pattern = /\{\{(.+?)\}\}|`([^`]+)`/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) out.push(text.slice(last, match.index));
    out.push(
      match[1] !== undefined ? (
        <strong key={match.index} className="help-ui">
          {match[1]}
        </strong>
      ) : (
        <code key={match.index}>{match[2]}</code>
      ),
    );
    last = pattern.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return (
    <>
      {out.map((node, i) => (
        <Fragment key={i}>{node}</Fragment>
      ))}
    </>
  );
}
