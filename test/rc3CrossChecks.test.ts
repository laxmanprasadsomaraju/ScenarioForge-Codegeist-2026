import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { roomIndexKey } from '../src/crisis/roomIndex';
import { orderFindings } from '../src/agents/output';
import { resolveTwgEnrichment, twgEnabled } from '../src/twg/gateway';
import { scanText } from './helpers/privacyScan';

/**
 * rc3 cross-checks between lanes that were built separately: the ordering changes (MCP lane)
 * against what prompts say, multiplayer room-index keys against the privacy guard, and the
 * Teamwork Graph hardening against the "not connected in this build" text.
 */

const root = join(__dirname, '..');
const prompts = readdirSync(join(root, 'agents/prompts'))
  .filter((f) => f.endsWith('.md'))
  .map((f) => readFileSync(join(root, 'agents/prompts', f), 'utf8'));

describe('MCP ordering changes vs the agent prompts', () => {
  it('prompts make no claim about an order that the output no longer has', () => {
    for (const text of prompts) {
      expect(text).not.toMatch(
        /relevance order|search order|in the order (they were|it was) (found|checked|read)/i,
      );
    }
  });

  it('output order is confirmed before suspected, then page, step, id (what a client may rely on)', () => {
    const f = (
      id: string,
      confidence: 'confirmed' | 'suspected',
      pageId: string,
      stepOrder: number,
    ) => ({ id, confidence, pageId, stepOrder });
    const ordered = orderFindings([
      f('c', 'suspected', '9', 1),
      f('b', 'confirmed', '100', 2),
      f('a', 'confirmed', '20', 5),
      f('d', 'suspected', '9', 0),
    ]);
    expect(ordered.map((x) => x.id)).toEqual(['a', 'b', 'd', 'c']);
  });
});

describe('multiplayer room index key vs the privacy guard and log hygiene', () => {
  const ACCOUNT = '557058:placeholder-account';

  it('is a hash: no account id, no UUID, nothing the privacy scanner reports when documented', () => {
    const key = roomIndexKey('placeholder-installation', ACCOUNT);
    expect(key).not.toContain(ACCOUNT);
    expect(key).toMatch(/^sfc1:[A-Za-z0-9_.~%-]+:ridx:[0-9a-f]{32}$/);
    // Written next to an installation word, as docs and review notes do.
    const line = `The per-person index lives at the installation key ${key}.`;
    expect(scanText('docs/example.md', line)).toEqual([]);
  });

  it('no source passes a storage key or room id to a log call (log hygiene stays global)', () => {
    for (const file of [
      'src/crisis/roomIndex.ts',
      'src/crisis/guard.ts',
      'src/crisis/resolvers.ts',
    ]) {
      const text = readFileSync(join(root, file), 'utf8');
      for (const call of text.match(/console\.(?:log|info|warn|error)\([^;]*\);/g) ?? []) {
        expect(call, file).not.toMatch(/key|roomId|accountId|entry|index/i);
      }
    }
  });
});

describe('Teamwork Graph hardening vs the "not connected in this build" text', () => {
  it('stays off unless SF_TWG is exactly "enabled": no call, not-connected', async () => {
    expect(twgEnabled(undefined)).toBe(false);
    const never = async () => {
      throw new Error('must not be called');
    };
    const out = await resolveTwgEnrichment(
      {
        twg: { request: never } as never,
        jira: { getIssue: never } as never,
      },
      { flag: undefined } as never,
      'MC-62',
    );
    expect(out.kind).toBe('not-connected');
  });
});
