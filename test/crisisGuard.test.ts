import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CRISIS_FAILURE_TEXT, guardedCrisis } from '../src/crisis/guard';

/** An unexpected throw in a crisis resolver must not blame Jira. */
describe('guardedCrisis', () => {
  afterEach(() => vi.restoreAllMocks());

  it('passes a normal answer through unchanged', async () => {
    const answer = { ok: true as const, data: { status: 'AVAILABLE' } };
    expect(await guardedCrisis(async () => answer)).toBe(answer);
  });

  it('answers an unexpected throw with a neutral message that names no product', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const result = await guardedCrisis(async () => {
      throw new TypeError('secret detail acc-123');
    });
    expect(result).toEqual({
      ok: false,
      error: { code: 'UPSTREAM_ERROR', message: CRISIS_FAILURE_TEXT },
    });
    expect(CRISIS_FAILURE_TEXT).not.toMatch(/jira|confluence/i);
    expect(JSON.stringify(result)).not.toContain('acc-123');
  });

  it('does not promise that nothing changed: the throw can come after a write landed', () => {
    expect(CRISIS_FAILURE_TEXT).not.toMatch(/nothing was lost|nothing changed/i);
    expect(CRISIS_FAILURE_TEXT).toMatch(/check the room|read the room/i);
  });

  it('logs only the error name, never its message', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await guardedCrisis(async () => {
      throw new RangeError('acc-123 token');
    });
    expect(spy).toHaveBeenCalledWith('Resolver failed', 'RangeError');
    expect(JSON.stringify(spy.mock.calls)).not.toContain('acc-123');
  });
});

describe('resolver wiring', () => {
  it('every crisis resolver in src/index.ts goes through guardedCrisis, none through guarded', () => {
    const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    const defs = source.match(/resolver\.define\('crisis[A-Za-z]+',[^;]*;/g) ?? [];
    // Seven since crisisMyRooms ("Your open rooms") was added; it is guarded like the rest.
    expect(defs.length).toBe(7);
    expect(defs.some((d) => d.includes("'crisisMyRooms'"))).toBe(true);
    for (const def of defs) {
      expect(def).toContain('guardedCrisis(');
      expect(def).not.toMatch(/[^A-Za-z]guarded\(/);
    }
  });
});
