import type { IntelFinding } from '@shared/graph/twgIntel';
import { useSite } from '../../lib/site';
import { Button } from '../Button';

/**
 * Teamwork Graph findings summary: one sentence each, with where it came
 * from. "Observed" means Teamwork Graph returned it; "ScenarioForge" means it
 * is ScenarioForge's own reading. Nothing here is a risk score or a verdict.
 */
export function IntelFindings({ findings }: { findings: IntelFinding[] }) {
  const { openInJira } = useSite();
  if (findings.length === 0) return null;
  return (
    <section className="intel-findings" aria-label="Teamwork Graph findings">
      <h4 className="impact-text-title">What Teamwork Graph shows</h4>
      <ul>
        {findings.map((f, i) => (
          <li key={`${f.kind}-${i}`} className="intel-finding">
            <span className="intel-chip">{f.observed ? 'Observed' : 'ScenarioForge'}</span> {f.text}
            <span className="intel-basis">Based on: {f.basedOn.join(', ')}</span>
            {f.action ? (
              <span>
                <Button spacing="compact" onClick={() => openInJira(f.action!.path)}>
                  {f.action.label}
                </Button>
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
