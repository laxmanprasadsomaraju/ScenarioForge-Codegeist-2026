import { describe, expect, it } from 'vitest';
import { DEFAULT_POLICY, UsageGovernor } from '../shared/agents/budget';
import { InMemoryStorage } from '../shared/agents/storage';
import type { AnalysisCoverage } from '../shared/analysis/types';
import { denialToFailure } from '../src/agents/actions';
import { AI_OFF_MESSAGE, MAX_TOOL_OUTPUT_BYTES, boundOutput } from '../src/agents/forge';
import { copyCoverage } from '../src/agents/output';

const ACCOUNT = 'acct-placeholder';

// Wording pins for the rc3 neutral-text changes. The judge may be a site admin who cannot set a
// Forge variable, so no message may tell them an admin should switch AI on.
describe('rc3 neutral wording', () => {
  it('AI-off message names the app owner, not a site admin', () => {
    expect(AI_OFF_MESSAGE).toBe(
      'AI features are switched off for this app. The app owner has not enabled them.',
    );
    expect(AI_OFF_MESSAGE).not.toMatch(/admin|this site/i);
  });

  it('governor DISABLED messages (opt-in and kill switch) are neutral and still a denial, never a pass', async () => {
    for (const policy of [{ ...DEFAULT_POLICY, enabled: false }, DEFAULT_POLICY]) {
      const governor = new UsageGovernor({
        storage: new InMemoryStorage(),
        now: () => new Date('2026-11-16T12:00:00.000Z'),
        policy,
      });
      const denied = await governor.checkAndReserve({
        operation: 'explain-outcome',
        accountId: ACCOUNT,
      });
      expect(denied.ok).toBe(false);
      if (denied.ok) return;
      expect(denied.reason).toBe('DISABLED');
      expect(denied.message).toMatch(/^AI features are switched off for this app\./);
      expect(denied.message).not.toMatch(/admin|this site/i);
      const failure = denialToFailure(denied);
      expect(failure.code).toBe('USAGE_LIMITED');
      expect(failure.message).not.toMatch(/admin|this site/i);
      expect(failure.message).toContain('no usage allowance was used up');
    }
  });

  it('too-large fallback is neutral and still NOT_ASSESSED without echoing the result', () => {
    const out = boundOutput({ blob: 'x'.repeat(MAX_TOOL_OUTPUT_BYTES + 1), secret: ACCOUNT }) as {
      ok: boolean;
      code: string;
      message: string;
    };
    expect(out).toMatchObject({ ok: false, code: 'NOT_ASSESSED' });
    expect(out.message).toContain('Try again shortly or open the item in ScenarioForge');
    expect(out.message).not.toContain('Open the change');
    expect(JSON.stringify(out)).not.toContain(ACCOUNT);
  });
});

describe('AnalysisCoverage.pagesChecked order (type comment truth)', () => {
  const page = (pageId: string) => ({
    pageId,
    title: `t${pageId}`,
    webuiPath: null,
    stepSource: 'none' as const,
  });

  it('agent and external-client output sorts by page id, numeric ids numerically; input is untouched', () => {
    const coverage: AnalysisCoverage = {
      pagesFound: 3,
      pagesRead: 3,
      pagesWithoutSteps: 3,
      pagesSkipped: 0,
      pagesChecked: [page('100'), page('9'), page('20')],
    };
    const out = copyCoverage(coverage);
    expect(out.pagesChecked.map((p) => p.pageId)).toEqual(['9', '20', '100']);
    expect(coverage.pagesChecked.map((p) => p.pageId)).toEqual(['100', '9', '20']);
  });
});
