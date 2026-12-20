import { Button } from '../Button';

/** What a step shows when no state for it is held: never a guessed figure. */
export const NOT_CHECKED = 'Not checked yet';

export interface RecoveryStep {
  id: string;
  title: string;
  /** Plain words from real state, or NOT_CHECKED. */
  status: string;
  /** True when the status comes from state the app holds (not NOT_CHECKED). */
  known: boolean;
  /** Where the state came from, such as "This session" or "Live from Jira". */
  scope?: string;
  action: { label: string; onClick: () => void };
}

/** One step of the recovery path: a title, its state and a working link. */
export function RecoveryStepCard({ step, index }: { step: RecoveryStep; index: number }) {
  return (
    <li className="recovery-step" data-known={step.known}>
      <span className="recovery-step-index" aria-hidden="true">
        {index + 1}
      </span>
      <div className="recovery-step-body">
        <h3 className="recovery-step-title">{step.title}</h3>
        <p className="recovery-step-status">{step.status}</p>
        {step.scope ? <p className="recovery-step-scope">{step.scope}</p> : null}
      </div>
      <Button spacing="compact" onClick={step.action.onClick}>
        {step.action.label}
      </Button>
    </li>
  );
}
