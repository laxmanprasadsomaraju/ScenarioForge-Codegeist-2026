import type { ScenarioPreset } from '../types';

/**
 * DEMO TWIN PRESETS: synthetic configurations of the MC-62 rehearsal
 * (LegacyAuth retired, NimbusID secondary IdP). Origin is 'demo'; every
 * outcome is modelled on a simulated clock, never observed.
 */
export const TWIN_PRESETS: readonly ScenarioPreset[] = [
  {
    id: 'mc62-baseline-gap',
    title: 'MC-62 baseline: stale runbook',
    summary:
      'The primary IdP fails and RB-AUTH-01 still points at the retired LegacyAuth tenant. ' +
      'Following the runbook as written loses the restore window.',
    changeKey: 'MC-62',
    origin: 'demo',
    runbookFixed: false,
    injections: ['idp-failure'],
    defaultSeed: 62,
    presetPath: ['follow-runbook', 'retry-failover', 'defer-comms', 'wait-primary-uninformed'],
    expected: 'fails-objectives',
  },
  {
    id: 'mc62-idp-outage-unavailable-responder',
    title: 'MC-62: IdP outage, responder unavailable',
    summary:
      'The IdP fails out of hours, the on-call responder misses the page, the status tool is ' +
      'slow and NimbusID asks for MFA to be disabled. Even good calls run out of time.',
    changeKey: 'MC-62',
    origin: 'demo',
    runbookFixed: false,
    injections: [
      'idp-failure',
      'unavailable-responder',
      'delayed-notification',
      'security-conflict',
    ],
    defaultSeed: 62,
    presetPath: ['check-changes', 'notify-now', 'activate-nimbus', 'disable-mfa'],
    expected: 'fails-objectives',
  },
  {
    id: 'mc62-fixed-runbook',
    title: 'MC-62: corrected runbook',
    summary:
      'RB-AUTH-01 step 3 now promotes NimbusID with a break-glass MFA path. The same IdP ' +
      'failure and MFA conflict are injected, and every objective can still be met.',
    changeKey: 'MC-62',
    origin: 'demo',
    runbookFixed: true,
    injections: ['idp-failure', 'security-conflict'],
    defaultSeed: 62,
    presetPath: ['follow-runbook', 'break-glass-mfa', 'notify-restored'],
    expected: 'meets-objectives',
  },
  {
    id: 'mc62-fixed-runbook-same-failures',
    title: 'MC-62: corrected runbook, same failure as baseline',
    summary:
      'The same primary IdP failure as the baseline, injected against the corrected RB-AUTH-01 ' +
      '(step 3 promotes NimbusID). Paired with the baseline, this is the modelled before/after ' +
      'of the runbook fix.',
    changeKey: 'MC-62',
    origin: 'demo',
    runbookFixed: true,
    injections: ['idp-failure'],
    defaultSeed: 62,
    presetPath: ['follow-runbook', 'notify-restored'],
    expected: 'meets-objectives',
  },
];
