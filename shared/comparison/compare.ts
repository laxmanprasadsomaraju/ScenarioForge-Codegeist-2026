import type {
  Comparability,
  ComparableRun,
  ComparisonCell,
  ComparisonDimension,
  DimensionChange,
  DimensionId,
  RehearsalComparison,
} from './types';
import { NOT_RECORDED } from './types';

/**
 * Side-by-side comparison of two saved rehearsal runs. Pure and
 * deterministic: every figure is read from the two records; the per-run
 * evaluation is the engine's own. Restoration times are modelled minutes on
 * the simulated clock, never observed. Absent fields are "not recorded".
 */

const none: ComparisonCell = { recorded: false };

function listCell(items: string[] | undefined, empty = 'None'): ComparisonCell {
  if (!Array.isArray(items)) return none;
  return { recorded: true, text: items.length ? `${items.length}` : empty, items };
}

function decisionLabels(run: ComparableRun): string[] | undefined {
  if (Array.isArray(run.decisions)) return run.decisions.map((d) => d.label);
  const audit = run.audit?.decisions;
  if (!Array.isArray(audit)) return undefined;
  return audit.map((d) => {
    const step = run.scenario?.steps?.[d.stepId];
    return step?.decisions.find((x) => x.id === d.decisionId)?.label ?? d.decisionId;
  });
}

interface Objective {
  /** Identity: objective id (or label) plus its target, when known. */
  key: string;
  label: string;
  status: 'met' | 'missed';
}

function objectiveList(run: ComparableRun): Objective[] | undefined {
  if (run.evaluation?.objectives) {
    const rules = new Map((run.scenario?.objectives ?? []).map((o) => [o.id, o.rule]));
    return run.evaluation.objectives.map((o) => {
      const rule = rules.get(o.objectiveId);
      return {
        key: `${o.objectiveId}|${rule ? JSON.stringify(rule) : ''}`,
        label: o.label,
        status: o.status,
      };
    });
  }
  if (!Array.isArray(run.objectives)) return undefined;
  return run.objectives.map((o) => ({
    key: `${o.id ?? o.label}|${o.target ?? ''}`,
    label: o.label,
    status: o.status,
  }));
}

function sameSet(a: string[] | undefined, b: string[] | undefined) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return sameList([...a].sort(), [...b].sort());
}

const fingerprintOf = (r: ComparableRun) => r.scenarioFingerprint ?? r.audit?.scenarioFingerprint;

/**
 * Decides whether directional verdicts are allowed. Conservative: identity
 * that is not recorded on both runs makes the runs not comparable.
 */
export function assessComparability(left: ComparableRun, right: ComparableRun): Comparability {
  const reasons: string[] = [];
  const injectionsSame = sameSet(left.injectedFailures, right.injectedFailures);
  const assumptionsSame = sameSet(left.assumptions, right.assumptions);
  const lo = objectiveList(left)?.map((o) => o.key);
  const ro = objectiveList(right)?.map((o) => o.key);
  const objectivesSame = !!lo && !!ro && sameSet(lo, ro);

  const lBase = left.baseScenarioId;
  const rBase = right.baseScenarioId;
  const runbookFix =
    !!lBase &&
    lBase === rBase &&
    left.runbookFixed === false &&
    right.runbookFixed === true &&
    Array.isArray(left.injectedFailures) &&
    Array.isArray(right.injectedFailures) &&
    injectionsSame &&
    assumptionsSame &&
    objectivesSame;
  if (runbookFix) return { status: 'runbook-fix', reasons: [] };

  const lId = left.scenario?.id;
  const rId = right.scenario?.id;
  if (lBase !== rBase) {
    reasons.push('The runs come from different base scenarios.');
  } else if (!lId || !rId) {
    reasons.push('The scenario is not recorded on both runs.');
  } else if (lId !== rId) {
    reasons.push('The runs rehearsed different scenarios.');
  } else {
    const lf = fingerprintOf(left);
    const rf = fingerprintOf(right);
    if (lf !== rf) {
      reasons.push(
        lf && rf
          ? 'The scenario content differs between the runs (different fingerprints).'
          : 'The scenario fingerprint is not recorded on both runs.',
      );
    } else if (left.runbookFixed !== right.runbookFixed) {
      reasons.push('One run used the corrected runbook and the other did not.');
    }
  }
  if (!injectionsSame) reasons.push('The injected failures differ.');
  if (!assumptionsSame) reasons.push('The assumptions differ.');
  return reasons.length
    ? { status: 'not-comparable', reasons }
    : { status: 'like-for-like', reasons: [] };
}

function sameList(a: string[], b: string[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function neutral(
  id: DimensionId,
  label: string,
  l: string[] | undefined,
  r: string[] | undefined,
  ordered: boolean,
): ComparisonDimension {
  const left = listCell(l);
  const right = listCell(r);
  if (!l || !r) return { id, label, left, right, change: 'not-recorded', note: missingNote(l, r) };
  const a = ordered ? l : [...l].sort();
  const b = ordered ? r : [...r].sort();
  if (sameList(a, b))
    return { id, label, left, right, change: 'unchanged', note: 'Same in both runs.' };
  const added = r.filter((x) => !l.includes(x)).length;
  const removed = l.filter((x) => !r.includes(x)).length;
  const note =
    added || removed
      ? `${added} added, ${removed} removed in the second run.`
      : 'Same items in a different order.';
  return { id, label, left, right, change: 'changed', note };
}

function missingNote(l: unknown, r: unknown) {
  if (!l && !r) return 'Not recorded in either run.';
  return l ? 'Not recorded in the second run.' : 'Not recorded in the first run.';
}

function directional(
  id: DimensionId,
  label: string,
  left: ComparisonCell,
  right: ComparisonCell,
  l: number | undefined,
  r: number | undefined,
  lowerIsBetter: boolean,
  describe: (delta: number) => string,
): ComparisonDimension {
  if (l === undefined || r === undefined) {
    return { id, label, left, right, change: 'not-recorded', note: missingNote(l, r) };
  }
  if (l === r) return { id, label, left, right, change: 'unchanged', note: 'Same in both runs.' };
  const improved = lowerIsBetter ? r < l : r > l;
  return { id, label, left, right, change: improved ? 'better' : 'worse', note: describe(r - l) };
}

function minutesOf(run: ComparableRun): number | undefined {
  const m = run.evaluation?.elapsedMinutes;
  return typeof m === 'number' && Number.isFinite(m) ? m : undefined;
}

function counts(run: ComparableRun) {
  const list = objectiveList(run);
  if (!list) return undefined;
  const met = list.filter((o) => o.status === 'met').length;
  return { met, total: list.length, list };
}

export function compareRehearsalRuns(
  left: ComparableRun,
  right: ComparableRun,
): RehearsalComparison {
  const dims: ComparisonDimension[] = [];
  const comparability = assessComparability(left, right);
  const scenarioComparable = comparability.status !== 'not-comparable';
  const blocked = (d: ComparisonDimension, reason: string): ComparisonDimension =>
    d.change === 'not-recorded' ? d : { ...d, change: 'not-comparable', note: reason };
  const scenarioReason = `Not comparable: ${comparability.reasons.join(' ')}`;

  dims.push(neutral('decisions', 'Decisions', decisionLabels(left), decisionLabels(right), true));

  const lm = minutesOf(left);
  const rm = minutesOf(right);
  const minuteCell = (m: number | undefined): ComparisonCell =>
    m === undefined ? none : { recorded: true, text: `${m} min (modelled)` };
  const time = directional(
    'restorationTime',
    'Modelled restoration time',
    minuteCell(lm),
    minuteCell(rm),
    lm,
    rm,
    true,
    (d) => (d < 0 ? `${-d} modelled min faster.` : `${d} modelled min slower.`),
  );
  dims.push(scenarioComparable ? time : blocked(time, scenarioReason));

  dims.push(
    neutral('notifications', 'Notifications', left.notifications, right.notifications, false),
  );
  dims.push(
    neutral(
      'securityControls',
      'Security controls',
      left.securityControls,
      right.securityControls,
      false,
    ),
  );

  const lc = counts(left);
  const rc = counts(right);
  const objCell = (c: ReturnType<typeof counts>): ComparisonCell =>
    c
      ? {
          recorded: true,
          text: `${c.met}/${c.total} met`,
          items: c.list.map((o) => `${o.status === 'met' ? 'Met' : 'Missed'}: ${o.label}`),
        }
      : none;
  // Objectives: per shared objective (same id and target) only.
  const lKeys = new Set(lc?.list.map((o) => o.key));
  const rKeys = new Set(rc?.list.map((o) => o.key));
  const sameObjectives =
    !!lc && !!rc && lKeys.size === rKeys.size && [...lKeys].every((k) => rKeys.has(k));
  const shared = [...lKeys].filter((k) => rKeys.has(k));
  const metIn = (c: NonNullable<typeof lc>, keys: string[]) =>
    c.list.filter((o) => keys.includes(o.key) && o.status === 'met').length;
  let objectives = directional(
    'objectives',
    'Objectives met',
    objCell(lc),
    objCell(rc),
    lc ? metIn(lc, shared) : undefined,
    rc ? metIn(rc, shared) : undefined,
    false,
    (d) =>
      d > 0
        ? `${d} more of the ${shared.length} shared objective(s) met.`
        : `${-d} fewer of the ${shared.length} shared objective(s) met.`,
  );
  if (!scenarioComparable) objectives = blocked(objectives, scenarioReason);
  else if (lc && rc && !sameObjectives) {
    objectives = shared.length
      ? {
          ...objectives,
          note: `Compared on the ${shared.length} objective(s) both runs share; the objective sets differ. ${objectives.note}`,
        }
      : blocked(objectives, 'Not comparable: the runs share no objective with the same target.');
  }
  dims.push(objectives);

  dims.push(neutral('assumptions', 'Assumptions', left.assumptions, right.assumptions, false));
  dims.push(
    neutral(
      'injectedFailures',
      'Injected failures',
      left.injectedFailures,
      right.injectedFailures,
      false,
    ),
  );

  const missed = (c: ReturnType<typeof counts>) => (c ? c.total - c.met : undefined);
  const outcomeCell = (c: ReturnType<typeof counts>): ComparisonCell =>
    !c
      ? none
      : {
          recorded: true,
          text: c.met === c.total ? 'All objectives met' : `${c.total - c.met} objective(s) missed`,
        };
  const outcome = directional(
    'outcome',
    'Outcome',
    outcomeCell(lc),
    outcomeCell(rc),
    missed(lc),
    missed(rc),
    true,
    (d) => (d < 0 ? `${-d} fewer missed objective(s).` : `${d} more missed objective(s).`),
  );
  dims.push(
    !scenarioComparable
      ? blocked(outcome, scenarioReason)
      : lc && rc && !sameObjectives
        ? blocked(outcome, 'Not comparable: the runs were scored against different objectives.')
        : outcome,
  );

  const summary: Record<DimensionChange, DimensionId[]> = {
    better: [],
    worse: [],
    unchanged: [],
    changed: [],
    'not-recorded': [],
    'not-comparable': [],
  };
  for (const d of dims) summary[d.change].push(d.id);

  const side = (r: ComparableRun) => ({
    runId: r.runId,
    completedAt: r.completedAt,
    title: r.scenario?.title ?? null,
    replayHash: typeof r.replayHash === 'string' ? r.replayHash : null,
  });
  const sameScenario =
    left.scenario?.id && right.scenario?.id ? left.scenario.id === right.scenario.id : null;

  return {
    left: side(left),
    right: side(right),
    sameScenario,
    comparability,
    dimensions: dims,
    summary,
  };
}

/** One plain sentence for the top of a comparison. */
export function improvementSummary(c: RehearsalComparison): string {
  const n = (k: DimensionChange) => c.summary[k]?.length ?? 0;
  const counts = `${n('better')} better, ${n('worse')} worse, ${n('unchanged')} unchanged, ${n('changed')} changed, ${n('not-recorded')} not recorded`;
  const status = c.comparability?.status;
  if (status === 'not-comparable') {
    return `These runs are not like for like, so no better or worse verdict is given (${n('not-comparable')} not comparable, ${n('changed')} changed, ${n('unchanged')} unchanged).`;
  }
  if (status === 'runbook-fix') {
    return `After the runbook fix, in the model: ${counts}. Modelled outcome only; it does not prove the fix works in production.`;
  }
  return `${counts}.`;
}

export function comparisonCellText(cell: ComparisonCell): string {
  return cell.recorded ? cell.text : NOT_RECORDED;
}
