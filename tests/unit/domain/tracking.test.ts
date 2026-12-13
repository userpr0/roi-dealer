import { describe, expect, it } from 'vitest';
import {
  calendarEventOf,
  calendarGrowthDay,
  daysBetween,
  EVERGREEN_SEEDS,
  eventDays,
  nextEventDay,
  planTopics,
  searchSince,
  topicDue,
  topicState,
  TRACKING_LIMITS,
  VERTICAL_CALENDAR,
  VERTICAL_KEYS,
  windowGrew,
  type TopicFacts,
  type TrackedTopic,
} from '@roi-dealer/domain';

const TOPIC_WORDS = /^[a-z0-9]+( [a-z0-9]+){1,7}$/;

const event = (key: string) => calendarEventOf(key) ?? expect.unreachable();

const hot = (overrides: Partial<TopicFacts> = {}): TopicFacts => ({
  shelf: 'hot',
  origin: 'owner',
  createdOn: '2026-12-01',
  mentions: [],
  ...overrides,
});

const topic = (overrides: Partial<TrackedTopic> & { readonly query: string }): TrackedTopic => ({
  vertical: 'small-business-ai',
  market: 'US',
  shelf: 'hot',
  origin: 'owner',
  createdOn: '2026-12-01',
  mentions: [],
  ...overrides,
});

describe('the vertical calendar (D-052)', () => {
  it('has valid, unique events and seeds for the registry verticals', () => {
    const keys = VERTICAL_CALENDAR.map((each) => each.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const each of VERTICAL_CALENDAR) {
      expect(VERTICAL_KEYS).toContain(each.vertical);
      expect(each.query).toMatch(TOPIC_WORDS);
      expect(each.key).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
    for (const [vertical, seeds] of Object.entries(EVERGREEN_SEEDS)) {
      expect(VERTICAL_KEYS).toContain(vertical);
      expect(seeds.length).toBeLessThanOrEqual(8);
      expect(new Set(seeds).size).toBe(seeds.length);
      for (const seed of seeds) expect(seed).toMatch(TOPIC_WORDS);
      const calendar = VERTICAL_CALENDAR.filter((each) => each.vertical === vertical);
      for (const seed of seeds) expect(calendar.map((each) => each.query)).not.toContain(seed);
    }
    expect(Object.keys(EVERGREEN_SEEDS).sort()).toEqual([...VERTICAL_KEYS].sort());
  });

  it('computes fixed days, nth weekdays and days after Thanksgiving', () => {
    expect(eventDays(event('us-estimated-tax').rule, 2027)).toEqual([
      '2027-01-15',
      '2027-04-15',
      '2027-06-15',
      '2027-09-15',
    ]);
    expect(eventDays(event('us-mothers-day').rule, 2027)).toEqual(['2027-05-09']);
    expect(eventDays(event('us-fathers-day').rule, 2027)).toEqual(['2027-06-20']);
    expect(eventDays(event('us-daylight-saving').rule, 2027)).toEqual(['2027-03-14']);
    expect(eventDays(event('us-dating-sunday').rule, 2027)).toEqual(['2027-01-03']);
    expect(eventDays(event('us-thanksgiving-hosting').rule, 2026)).toEqual(['2026-11-26']);
    expect(eventDays(event('us-black-friday').rule, 2026)).toEqual(['2026-11-27']);
    expect(eventDays(event('us-cyber-monday').rule, 2027)).toEqual(['2027-11-29']);
    expect(eventDays(event('us-small-business-saturday').rule, 2027)).toEqual(['2027-11-27']);
  });

  it('finds the next day across the year and the last day an event made its topic grow', () => {
    expect(nextEventDay(event('us-new-year-budget'), '2026-12-12')).toEqual({
      on: '2027-01-01',
      inDays: 20,
    });
    expect(nextEventDay(event('us-christmas-gifts'), '2026-12-25')).toEqual({
      on: '2026-12-25',
      inDays: 0,
    });
    // Inside the 30 days before the event the topic grows today; after it — on the event day.
    expect(calendarGrowthDay(event('us-christmas-gifts'), '2026-12-12')).toBe('2026-12-12');
    expect(calendarGrowthDay(event('us-christmas-gifts'), '2027-01-10')).toBe('2026-12-25');
    expect(calendarGrowthDay(event('us-christmas-gifts'), '2026-11-20')).toBe('2025-12-25');
  });
});

describe('the state of a topic is computed from its facts (D-052)', () => {
  it('keeps an evergreen topic active and makes a steady hot topic evergreen', () => {
    expect(topicState(hot({ shelf: 'evergreen' }), '2026-12-12')).toMatchObject({
      shelf: 'evergreen',
      status: 'active',
      reason: 'evergreen',
    });
    expect(topicState(hot({ mentions: [1, 1, 1, 1, 1, 1, 0, 0] }), '2026-12-12')).toMatchObject({
      shelf: 'evergreen',
      reason: 'steady',
      steadyWindows: 6,
    });
    expect(topicState(hot({ mentions: [1, 1, 1, 1, 1, 0, 0, 0] }), '2026-12-12')).toMatchObject({
      shelf: 'hot',
      steadyWindows: 5,
    });
  });

  it('fades a hot topic after 14 days without growth and archives it after 30', () => {
    const facts = hot({ createdOn: '2026-12-01' });
    expect(topicState(facts, '2026-12-14')).toMatchObject({ status: 'active', reason: 'new' });
    expect(topicState(facts, '2026-12-15')).toMatchObject({ status: 'fading', reason: 'quiet' });
    expect(topicState(facts, '2026-12-30')).toMatchObject({ status: 'fading' });
    expect(topicState(facts, '2026-12-31')).toMatchObject({ status: 'archived' });
    // A topic added «tomorrow» by another clock counts as added today.
    expect(topicState(hot({ createdOn: '2026-12-20' }), '2026-12-12')).toMatchObject({
      status: 'active',
      lastGrowthDay: '2026-12-12',
    });
  });

  it('grows with mentions: at least 3 and twice the average of the 4 windows before', () => {
    expect(windowGrew([6, 1, 1, 1, 1], 0)).toBe(true);
    expect(windowGrew([2], 0)).toBe(false);
    expect(windowGrew([3, 2, 2, 2, 2], 0)).toBe(false);
    expect(windowGrew([4, 2, 2, 2, 2], 0)).toBe(true);
    const grown = topicState(hot({ createdOn: '2026-10-01', mentions: [0, 5] }), '2026-12-12');
    expect(grown).toMatchObject({
      status: 'active',
      reason: 'growth',
      lastGrowthDay: '2026-12-05',
    });
  });

  it('follows the calendar and comes back for the next event', () => {
    const facts = hot({
      origin: 'calendar',
      eventKey: 'us-christmas-gifts',
      createdOn: '2026-11-25',
    });
    expect(topicState(facts, '2026-12-12')).toMatchObject({
      status: 'active',
      reason: 'calendar',
      event: { title: 'Рождественские подарки', on: '2026-12-25', inDays: 13 },
    });
    expect(topicState(facts, '2027-01-10')).toMatchObject({ status: 'fading' });
    expect(topicState(facts, '2027-01-24')).toMatchObject({ status: 'archived' });
    expect(topicState(facts, '2027-11-25')).toMatchObject({ status: 'active', reason: 'calendar' });
  });
});

describe('searches of the scouts (D-052)', () => {
  const active = topicState(hot({ createdOn: '2026-12-10' }), '2026-12-12');
  const evergreen = topicState(hot({ shelf: 'evergreen' }), '2026-12-12');
  const archived = topicState(hot({ createdOn: '2026-10-01' }), '2026-12-12');

  it('searches hot topics daily, evergreen weekly and archived never', () => {
    expect(topicDue(active, undefined, '2026-12-12')).toBe(true);
    expect(topicDue(active, '2026-12-12', '2026-12-12')).toBe(false);
    expect(topicDue(active, '2026-12-11', '2026-12-12')).toBe(true);
    expect(topicDue(evergreen, '2026-12-06', '2026-12-12')).toBe(false);
    expect(topicDue(evergreen, '2026-12-05', '2026-12-12')).toBe(true);
    expect(topicDue(archived, undefined, '2026-12-12')).toBe(false);
  });

  it('looks at 30 days of fresh posts, except the first search of an evergreen topic', () => {
    expect(searchSince(active, undefined, '2026-12-12')).toBe('2026-11-12');
    expect(searchSince(evergreen, undefined, '2026-12-12')).toBeUndefined();
    expect(searchSince(evergreen, '2026-12-01', '2026-12-12')).toBe('2026-11-12');
  });
});

describe('the scouts add topics themselves within the limits (D-052)', () => {
  it('adds the events of the next 30 days first, then the seeds, five per vertical', () => {
    const planned = planTopics('2026-12-12', []);
    expect(planned).toHaveLength(5 * VERTICAL_KEYS.length);
    expect(planned.filter((each) => each.vertical === 'small-business-ai')).toEqual([
      {
        vertical: 'small-business-ai',
        market: 'US',
        query: 'year end bookkeeping',
        shelf: 'hot',
        origin: 'calendar',
        eventKey: 'us-year-end-books',
      },
      ...[
        'late invoice payments',
        'small business bookkeeping',
        'reply to customer reviews',
        'appointment no shows',
      ].map((query) => ({
        vertical: 'small-business-ai',
        market: 'US',
        query,
        shelf: 'evergreen',
        origin: 'seed',
      })),
    ]);
    // The soonest event first.
    expect(
      planned.filter((each) => each.vertical === 'money-personal' && each.origin === 'calendar'),
    ).toMatchObject([{ query: 'holiday spending debt' }, { query: 'new year budget' }]);
  });

  it('keeps the weekly budget, the caps and never repeats words', () => {
    const recent = (query: string, origin: 'seed' | 'calendar' = 'seed') =>
      topic({ query, origin, shelf: 'evergreen', createdOn: '2026-12-09' });
    // Five topics added three days ago: nothing more this week.
    const full = ['a b', 'c d', 'e f', 'g h', 'i j'].map((query) => recent(query));
    expect(
      planTopics('2026-12-12', full).filter((each) => each.vertical === 'small-business-ai'),
    ).toEqual([]);
    // Owner topics do not use the budget; the same words are never added twice.
    const owner = topic({ query: 'year end bookkeeping', shelf: 'evergreen' });
    const planned = planTopics('2026-12-12', [owner]).filter(
      (each) => each.vertical === 'small-business-ai',
    );
    expect(planned.map((each) => each.query)).not.toContain('year end bookkeeping');
    expect(planned).toHaveLength(5);
    // Ten active hot topics: no calendar topic, seeds still.
    const hotTen = Array.from({ length: TRACKING_LIMITS.hotTopics }, (_, index) =>
      topic({ query: `hot topic ${String(index)}`, createdOn: '2026-12-11' }),
    );
    const capped = planTopics('2026-12-12', hotTen).filter(
      (each) => each.vertical === 'small-business-ai',
    );
    expect(capped.every((each) => each.origin === 'seed')).toBe(true);
    // Twenty evergreen topics: no seeds.
    const evergreenTwenty = Array.from({ length: TRACKING_LIMITS.evergreenTopics }, (_, index) =>
      topic({ query: `evergreen topic ${String(index)}`, shelf: 'evergreen' }),
    );
    expect(
      planTopics('2026-12-12', evergreenTwenty)
        .filter((each) => each.vertical === 'small-business-ai')
        .map((each) => each.origin),
    ).toEqual(['calendar']);
    expect(daysBetween('2026-12-09', '2026-12-12')).toBe(3);
  });
});
