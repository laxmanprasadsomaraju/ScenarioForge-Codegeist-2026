import { OriginBadge, StatusBadge, type StatusTone } from '../components/Badge';
import { Button } from '../components/Button';
import { previewMode } from '../lib/preview';
import { FEATURE_NAMES, useProbe, type ProbeState } from './useProbe';
import type { EnvFeature } from './types';

const TONE: Record<ProbeState, StatusTone> = {
  checking: 'unknown',
  on: 'success',
  off: 'unknown',
  unknown: 'warning',
  config: 'unknown',
  disabled: 'unknown',
  idle: 'unknown',
};

function Row({ feature }: { feature: EnvFeature }) {
  const probe = useProbe(feature);
  return (
    <div className="help-env-row">
      <dt>{FEATURE_NAMES[feature]}</dt>
      <dd>
        <StatusBadge tone={TONE[probe.state]}>{probe.label}</StatusBadge>
        {probe.detail ? <span className="help-env-detail">{probe.detail}</span> : null}
        {probe.check && (probe.state === 'idle' || probe.state === 'unknown') ? (
          <Button spacing="compact" onClick={probe.check}>
            Check now
          </Button>
        ) : null}
      </dd>
    </div>
  );
}

/**
 * "Status in this environment": what this site has switched on, read live from
 * existing read-only resolvers. A check that fails says so; it never shows as
 * enabled. In the local dev preview the answers are fixtures, and say so.
 */
export function EnvStatus({ features, titleId }: { features: EnvFeature[]; titleId: string }) {
  if (features.length === 0) return null;
  return (
    <section className="help-env" aria-labelledby={titleId}>
      <div className="help-env-head">
        <h3 id={titleId} className="section-title">
          Status in this environment
        </h3>
        {previewMode ? (
          <OriginBadge origin="synthetic">Dev preview: fixture state, not a real site</OriginBadge>
        ) : null}
      </div>
      <div role="status">
        <dl className="help-env-list">
          {features.map((f) => (
            <Row key={f} feature={f} />
          ))}
        </dl>
      </div>
    </section>
  );
}
