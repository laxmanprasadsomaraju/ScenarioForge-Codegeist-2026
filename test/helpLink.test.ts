import { describe, expect, it } from 'vitest';
import {
  GUIDE_IDS,
  HELP_PATH,
  helpPath,
  isGuideId,
  MAX_HELP_QUERY_LENGTH,
  parseHelpLink,
} from '../shared/links/helpLink';

describe('help links', () => {
  it('builds the index path and one canonical path per guide', () => {
    expect(helpPath()).toBe(HELP_PATH);
    for (const id of GUIDE_IDS) expect(helpPath(id)).toBe(`/help?guide=${id}`);
  });

  it('has eleven distinct guides', () => {
    expect(GUIDE_IDS).toHaveLength(11);
    expect(new Set(GUIDE_IDS).size).toBe(11);
  });

  it('round-trips every guide', () => {
    for (const id of GUIDE_IDS) {
      expect(parseHelpLink(helpPath(id).slice(HELP_PATH.length))).toEqual({
        kind: 'guide',
        guide: id,
      });
    }
  });

  it('opens the index for an empty query', () => {
    expect(parseHelpLink('')).toEqual({ kind: 'index' });
    expect(parseHelpLink('?')).toEqual({ kind: 'index' });
  });

  it('falls back to the index for anything that is not exactly a known guide', () => {
    for (const search of [
      '?guide=nope',
      '?guide=',
      '?guide=readiness&x=1',
      '?x=readiness',
      '?guide=READINESS',
      '?guide=readiness%20',
      '?guide=__proto__',
      '?guide=constructor',
      '?guide=readiness&guide=history',
      '?guide=../settings',
      `?guide=${'a'.repeat(MAX_HELP_QUERY_LENGTH)}`,
      'guide',
    ]) {
      expect(parseHelpLink(search)).toEqual({ kind: 'index' });
    }
  });

  it('refuses to build a path for an unknown guide and recognises ids only', () => {
    expect(() => helpPath('nope' as never)).toThrow(TypeError);
    expect(isGuideId('history')).toBe(true);
    expect(isGuideId('toString')).toBe(false);
    expect(isGuideId(5)).toBe(false);
  });
});
