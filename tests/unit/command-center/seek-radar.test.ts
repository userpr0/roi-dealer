import { describe, expect, it } from 'vitest';
import { parseRadar, parseSeek } from '@roi-dealer/command-center';

describe('/seek with a vertical and /radar (phase 06b)', () => {
  it('reads a scout topic of a vertical, the US by default', () => {
    expect(parseSeek('small-business-ai invoice reminders tool')).toEqual({
      query: 'invoice reminders tool',
      vertical: 'small-business-ai',
      market: 'US',
    });
    expect(parseSeek('beauty gb acne routine')).toEqual({
      query: 'acne routine',
      vertical: 'beauty',
      market: 'GB',
    });
    expect(parseSeek('escrow for freelancers')).toEqual({ query: 'escrow for freelancers' });
    expect(parseSeek('beauty x')).toBeUndefined();
  });

  it('reads the market and the vertical in any order', () => {
    expect(parseRadar('us small-business-ai')).toMatchObject({
      market: 'US',
      vertical: { key: 'small-business-ai' },
    });
    expect(parseRadar('home ca')).toMatchObject({ market: 'CA', vertical: { key: 'home' } });
    expect(parseRadar('us')).toBeUndefined();
  });
});
