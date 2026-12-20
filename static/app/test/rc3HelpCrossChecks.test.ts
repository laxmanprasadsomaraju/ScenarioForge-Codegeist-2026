import { describe, expect, it } from 'vitest';
import { getGuide, GUIDES, guideStrings } from '../src/help/guides';

/**
 * rc3 cross-checks: Help text against the merged behaviour of the TWG, MCP and multiplayer lanes.
 */
const allText = GUIDES.flatMap((g) => guideStrings(g)).join('\n');

describe('Help vs the rc3 lanes', () => {
  it('Teamwork Graph is described as its own tab, not part of the impact path', () => {
    const evidence = guideStrings(getGuide('evidence')).join('\n');
    expect(evidence).toMatch(/Not used in this view/);
    expect(evidence).not.toMatch(/Teamwork Graph not connected in this build/);
    // Nothing in Help promises Teamwork Graph data as live.
    expect(allText).not.toMatch(/Teamwork Graph (is|are) connected/i);
  });

  it('Help makes no claim about the order of findings that an external client receives', () => {
    expect(allText).not.toMatch(/relevance order|search order/i);
  });

  it('Help names the app owner (not an admin) for every Forge setting it mentions', () => {
    for (const setting of ['SF_AI', 'SF_STORAGE', 'SF_CRISIS']) {
      for (const sentence of allText.split(/(?<=[.!?])\s+/).filter((s) => s.includes(setting))) {
        expect(sentence, setting).not.toMatch(/\b(an|the|site) admin\b/i);
      }
    }
  });
});
