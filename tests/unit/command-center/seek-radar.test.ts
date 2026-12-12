import { describe, expect, it } from 'vitest';
import { parseRadar, parseSeek } from '@roi-dealer/command-center';

describe('/seek with a vertical and /radar (phase 06b)', () => {
  it('reads a scout topic of a vertical, the US by default', () => {
    expect(parseSeek('small-business-ai invoice reminders tool')).toEqual({
      query: 'invoice reminders tool',
      vertical: 'small-business-ai',
      market: 'US',
      shelf: 'evergreen',
    });
    expect(parseSeek('beauty gb acne routine')).toEqual({
      query: 'acne routine',
      vertical: 'beauty',
      market: 'GB',
      shelf: 'evergreen',
    });
    expect(parseSeek('escrow for freelancers')).toEqual({ query: 'escrow for freelancers' });
    expect(parseSeek('beauty x')).toBeUndefined();
  });

  it('reads «сейчас» as a hot topic, before or after the market (D-052)', () => {
    expect(parseSeek('small-business-ai сейчас invoice reminders')).toEqual({
      query: 'invoice reminders',
      vertical: 'small-business-ai',
      market: 'US',
      shelf: 'hot',
    });
    expect(parseSeek('goods Сейчас us black friday deals')).toMatchObject({
      query: 'black friday deals',
      market: 'US',
      shelf: 'hot',
    });
    expect(parseSeek('home ca всегда cleaning schedule')).toMatchObject({
      query: 'cleaning schedule',
      market: 'CA',
      shelf: 'evergreen',
    });
    // The shelf word counts once; a second one is a search word and is dropped as non-English.
    expect(parseSeek('home сейчас сейчас cleaning schedule')).toMatchObject({
      query: 'cleaning schedule',
      shelf: 'hot',
    });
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
