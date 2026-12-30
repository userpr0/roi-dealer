import { describe, expect, it } from 'vitest';
import { versionVerdict } from '@roi-dealer/domain';

/*
 * A new version of an instruction against the one before it (D-117): early until both have enough,
 * and never «better» when the difference may be chance.
 */

const answers = { least: 300, better: 'higher' } as const;
const corrections = { least: 50, better: 'lower' } as const;

describe('a new version against the one before', () => {
  it('is early until both have enough', () => {
    expect(versionVerdict({ count: 9, total: 299 }, { count: 30, total: 400 }, answers)).toEqual({
      state: 'early',
    });
    expect(versionVerdict({ count: 9, total: 400 }, { count: 0, total: 0 }, answers)).toEqual({
      state: 'early',
    });
  });

  it('is better with more answers and with fewer corrections', () => {
    const more = versionVerdict({ count: 5, total: 305 }, { count: 14, total: 310 }, answers);
    expect(more.state).toBe('better');
    const fewer = versionVerdict({ count: 24, total: 60 }, { count: 12, total: 60 }, corrections);
    expect(fewer.state).toBe('better');
    expect('probability' in fewer && fewer.probability).toBeGreaterThan(0.95);
  });

  it('is worse the other way round, with the same confidence', () => {
    const worse = versionVerdict({ count: 14, total: 310 }, { count: 5, total: 305 }, answers);
    const better = versionVerdict({ count: 5, total: 305 }, { count: 14, total: 310 }, answers);
    expect(worse.state).toBe('worse');
    if (!('probability' in worse) || !('probability' in better)) throw new Error('no probability');
    expect(worse.probability).toBeCloseTo(better.probability, 6);
  });

  it('calls a small difference chance', () => {
    expect(
      versionVerdict({ count: 9, total: 310 }, { count: 10, total: 310 }, answers),
    ).toMatchObject({ state: 'unclear' });
  });
});
