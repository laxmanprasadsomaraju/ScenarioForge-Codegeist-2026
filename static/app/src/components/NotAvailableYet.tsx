import type { ReactNode } from 'react';
import { StatusBadge } from './Badge';
import { Button } from './Button';

/**
 * Stands in for a feature that is not built into this version. It says so in
 * plain words, shows no figures and no controls that look operable, and offers
 * a working alternative when one exists.
 */
export function NotAvailableYet({
  id,
  title,
  children,
  alternative,
}: {
  /** Heading id, so the region is named by its heading. */
  id: string;
  title: string;
  children: ReactNode;
  alternative?: { label: string; onClick: () => void };
}) {
  return (
    <section className="region" aria-labelledby={id}>
      <div className="region-head">
        <h2 id={id} className="section-title">
          {title}
        </h2>
        <StatusBadge tone="unknown">Not available yet</StatusBadge>
      </div>
      <div className="region-body">{children}</div>
      {alternative ? (
        <div className="region-foot">
          <Button onClick={alternative.onClick}>{alternative.label}</Button>
        </div>
      ) : null}
    </section>
  );
}
