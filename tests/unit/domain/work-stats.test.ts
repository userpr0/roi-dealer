import { describe, expect, it } from 'vitest';
import {
  answerSpeed,
  isBusinessDay,
  MAX_WORK_DAYS,
  lettersOf,
  nextStepDue,
  plannedLetters,
  planProgress,
  planSoFar,
  previousRange,
  sendingDays,
  stepEnd,
  stepsOf,
  stepStart,
  sumWork,
  trialDay,
  usFederalHolidays,
  usualStep,
  workBuckets,
  workChange,
  workFocus,
  workQuerySchema,
  workRange,
  workScores,
  type AnswerWait,
  type MailboxLife,
  type QueueSpan,
  type WorkDay,
  type WorkFacts,
} from '@roi-dealer/domain';
import { US_FEDERAL_HOLIDAYS } from '@roi-dealer/evidence';

/*
 * The panel's page of a participant (D-107; phase 40, items 26–30): the clients' working days, the
 * plan of letters, the colours and the one thing to work on.
 */

const full: QueueSpan[] = [{ from: '2027-01-01', count: 1_000 }];
const box: MailboxLife = { firstSentOn: '2027-01-05', pauses: [] };
const day = (date: string, first: number, more: Partial<WorkDay['numbers']> = {}): WorkDay => ({
  day: date,
  numbers: { first, ...more },
});
const waits = (...minutes: number[]): AnswerWait[] =>
  minutes.map((value) => ({ day: '2027-01-06', minutes: value, open: false }));

describe('the clients’ working days', () => {
  it('knows the US federal holidays as OPM publishes them', () => {
    for (const year of [2026, 2027]) {
      expect([...usFederalHolidays(year)]).toEqual(
        US_FEDERAL_HOLIDAYS.map((holiday) => holiday.date).filter((date) =>
          date.startsWith(String(year)),
        ),
      );
    }
    expect(isBusinessDay('2027-01-04')).toBe(true);
    expect(isBusinessDay('2027-01-09')).toBe(false);
    expect(isBusinessDay('2027-01-18')).toBe(false);
    // New Year's Day of 2028 is a Saturday: the Friday before is off.
    expect(isBusinessDay('2027-12-31')).toBe(false);
  });

  it('sends no letters on a holiday: they wait for the next working day', () => {
    expect(sendingDays('2027-01-15')).toEqual(['2027-01-15', '2027-01-19']);
    expect(sendingDays('2027-01-18')).toEqual(['2027-01-19', '2027-01-20']);
    // Friday + 3 days is Martin Luther King Day.
    expect(nextStepDue(2, { first: '2027-01-15' })).toBe('2027-01-19');
  });
});

describe('the plan of letters', () => {
  const plan = (date: string, today: string, boxes = [box], queue = full) =>
    plannedLetters(date, today, boxes, queue);

  it('counts what the mailboxes may send from their first letter on, on working days', () => {
    expect(plan('2027-01-04', '2027-02-01')).toBe(0);
    expect(plan('2027-01-05', '2027-02-01')).toBe(10);
    expect(plan('2027-01-09', '2027-02-01')).toBe(0);
    expect(plan('2027-01-12', '2027-02-01')).toBe(20);
    expect(plan('2027-01-18', '2027-02-01')).toBe(0);
    expect(plan('2027-01-19', '2027-02-01')).toBe(30);
    // Two mailboxes, one of them not used yet.
    expect(plan('2027-01-19', '2027-02-01', [box, { pauses: [] }])).toBe(30);
    expect(plan('2027-01-19', '2027-02-01', [box, { firstSentOn: '2027-01-19', pauses: [] }])).toBe(
      40,
    );
  });

  it('never asks for more than waited in the queue, nor on a day of a pause', () => {
    const queue: QueueSpan[] = [
      { from: '2027-01-05', to: '2027-01-05', count: 4 },
      { from: '2027-01-05', to: '2027-01-06', count: 3 },
    ];
    expect(plan('2027-01-05', '2027-01-08', [box], queue)).toBe(7);
    expect(plan('2027-01-06', '2027-01-08', [box], queue)).toBe(3);
    expect(plan('2027-01-07', '2027-01-08', [box], queue)).toBe(0);
    // The days ahead count by the limit: their letters are not written yet.
    expect(plan('2027-01-11', '2027-01-08', [box], queue)).toBe(10);

    const paused: MailboxLife = {
      ...box,
      pauses: [{ from: '2027-01-06', to: '2027-01-07' }, { from: '2027-01-20' }],
    };
    expect(plan('2027-01-06', '2027-02-01', [paused])).toBe(0);
    expect(plan('2027-01-07', '2027-02-01', [paused])).toBe(0);
    expect(plan('2027-01-08', '2027-02-01', [paused])).toBe(10);
    expect(plan('2027-02-01', '2027-02-01', [paused])).toBe(0);
  });

  it('shows how far the day, the week and the month are', () => {
    const planOf = (date: string) => plan(date, '2027-01-07');
    const days = [day('2027-01-05', 10), day('2027-01-06', 6), day('2027-01-07', 4)];
    // Today is not over: no colour, and six letters may still go out.
    expect(planProgress('day', '2027-01-07', days, planOf)).toEqual({
      step: 'day',
      from: '2027-01-07',
      to: '2027-01-07',
      sent: 4,
      plan: 10,
      pace: 4,
      room: 6,
      today: 6,
    });
    // The week: 20 letters against 20 planned by now less four missed on Wednesday.
    expect(planProgress('week', '2027-01-07', days, planOf)).toEqual({
      step: 'week',
      from: '2027-01-04',
      to: '2027-01-10',
      sent: 20,
      plan: 40,
      pace: 24,
      room: 16,
      today: 6,
      ahead: { days: 1, least: 10, most: 10 },
      level: 'fair',
    });
    const month = planProgress('month', '2027-01-07', days, planOf);
    expect(month).toMatchObject({ from: '2027-01-01', to: '2027-01-31', sent: 20, pace: 24 });
    // 4 working days of 10, 5 of 20 after the first week, 9 of 30 after the second.
    expect(month.plan).toBe(4 * 10 + 1 * 10 + 5 * 20 - 20 + 9 * 30);
    // Two days of 10 are left, four of 20 and nine of 30: no letters on the holiday of the 18th.
    expect(month).toMatchObject({ today: 6, ahead: { days: 15, least: 10, most: 30 } });
    expect(planProgress('day', '2027-01-07', [day('2027-01-07', 10)], planOf)).toMatchObject({
      level: 'good',
      room: 0,
    });
    // Before the first letter there is no plan and no colour.
    expect(
      planProgress('week', '2027-01-07', [], (date) => plan(date, '2027-01-07', [{ pauses: [] }])),
    ).toMatchObject({ sent: 0, plan: 0 });
  });
});

describe('periods and the trend', () => {
  it('asks today only for what already went out, and the days ahead for nothing', () => {
    const today = '2027-01-07';
    const planOf = (date: string) => plannedLetters(date, today, [box], full);
    const days = [day('2027-01-07', 4)];
    expect(planSoFar({ from: '2027-01-05', to: '2027-01-06' }, today, days, planOf)).toBe(20);
    expect(planSoFar({ from: '2027-01-05', to: today }, today, days, planOf)).toBe(24);
    expect(planSoFar({ from: today, to: '2027-01-10' }, today, days, planOf)).toBe(4);
    expect(planSoFar({ from: '2027-01-08', to: '2027-01-10' }, today, days, planOf)).toBe(0);
    // More than the plan asks for is not a higher plan.
    const many = [day('2027-01-07', 14)];
    expect(planSoFar({ from: today, to: today }, today, many, planOf)).toBe(10);
  });

  it('takes only a known person’s code and dates in order from the page', () => {
    expect(workQuerySchema.parse({ code: 'owner' })).toEqual({ code: 'owner', period: '30d' });
    expect(workQuerySchema.parse({ code: 'member:anna', period: 'all', step: 'week' })).toEqual({
      code: 'member:anna',
      period: 'all',
      step: 'week',
    });
    const own = { code: 'all', period: 'custom', from: '2027-01-05', to: '2027-02-10' };
    expect(workQuerySchema.parse(own)).toEqual(own);
    for (const bad of [
      {},
      { code: '' },
      { code: "x' or 1=1" },
      { code: 'owner', period: 'year' },
      { code: 'owner', step: 'hour' },
      { code: 'owner', period: 'custom' },
      { code: 'owner', period: 'custom', from: '2027-02-10', to: '2027-02-09' },
      { code: 'owner', period: 'custom', from: '2027-02-30', to: '2027-03-09' },
      { code: 'owner', period: 'custom', from: '2024-01-01', to: '2027-02-10' },
    ]) {
      expect(workQuerySchema.safeParse(bad).success).toBe(false);
    }
    expect(MAX_WORK_DAYS).toBe(731);
  });

  it('takes a period up to today and the same one before it', () => {
    const today = '2027-02-10';
    expect(workRange('7d', today)).toEqual({ from: '2027-02-04', to: today });
    expect(workRange('30d', today)).toEqual({ from: '2027-01-12', to: today });
    expect(workRange('month', today)).toEqual({ from: '2027-02-01', to: today });
    expect(workRange('all', today, '2027-01-05')).toEqual({ from: '2027-01-05', to: today });
    expect(workRange('all', today)).toEqual({ from: today, to: today });

    const start = '2027-01-05';
    expect(previousRange('7d', workRange('7d', today), start)).toEqual({
      from: '2027-01-28',
      to: '2027-02-03',
    });
    // The same days of the month before, cut at its end.
    expect(previousRange('month', { from: '2027-03-01', to: '2027-03-31' }, start)).toEqual({
      from: '2027-02-01',
      to: '2027-02-28',
    });
    // The person did not work all of the period before: nothing to compare.
    expect(previousRange('30d', workRange('30d', today), start)).toBeUndefined();
    expect(previousRange('all', workRange('all', today, start), start)).toBeUndefined();
    expect(previousRange('7d', workRange('7d', today))).toBeUndefined();
  });

  it('cuts it by days, weeks from Monday and months, no wider than a phone shows', () => {
    expect([stepStart('2027-01-10', 'week'), stepEnd('2027-01-10', 'week')]).toEqual([
      '2027-01-04',
      '2027-01-10',
    ]);
    expect([stepStart('2027-02-10', 'month'), stepEnd('2027-02-10', 'month')]).toEqual([
      '2027-02-01',
      '2027-02-28',
    ]);
    expect(stepEnd('2027-12-31', 'month')).toBe('2027-12-31');
    expect(usualStep({ from: '2027-01-05', to: '2027-01-31' })).toBe('day');
    expect(usualStep({ from: '2027-01-05', to: '2027-04-30' })).toBe('week');
    expect(usualStep({ from: '2027-01-05', to: '2027-12-31' })).toBe('month');
    expect(stepsOf({ from: '2027-01-05', to: '2027-01-31' })).toEqual(['day', 'week', 'month']);
    expect(stepsOf({ from: '2027-01-05', to: '2027-04-30' })).toEqual(['week', 'month']);
  });

  it('keeps empty columns and adds the plan and the speed of each', () => {
    const buckets = workBuckets({
      range: { from: '2027-01-06', to: '2027-01-12' },
      step: 'week',
      days: [day('2027-01-05', 9), day('2027-01-06', 8, { second: 2, deals: 1, money: 6_500 })],
      waits: waits(20, 90),
      plan: (date) => plannedLetters(date, '2027-01-12', [box], full),
    });
    expect(buckets).toHaveLength(2);
    expect(buckets[0]).toMatchObject({ from: '2027-01-06', to: '2027-01-10', plan: 30 });
    expect(lettersOf(buckets[0]?.numbers ?? {})).toBe(10);
    expect(buckets[0]?.numbers).toMatchObject({ deals: 1, money: 6_500 });
    expect(buckets[0]?.speed).toEqual({ total: 2, inTime: 1, medianMinutes: 55 });
    expect(buckets[1]).toMatchObject({ from: '2027-01-11', to: '2027-01-12', plan: 30 });
    expect(lettersOf(buckets[1]?.numbers ?? {})).toBe(0);
  });

  it('calls a small difference noise', () => {
    expect(workChange(100, 104).direction).toBe('flat');
    expect(workChange(100, 120).direction).toBe('up');
    expect(workChange(4, 1)).toEqual({ before: 4, after: 1, direction: 'down' });
    expect(workChange(0, 0).direction).toBe('flat');
  });
});

describe('the colours and the one thing to work on', () => {
  const facts = (change: Partial<WorkFacts> = {}): WorkFacts => ({
    numbers: sumWork([day('2027-01-05', 95)]),
    plan: 100,
    speed: { total: 10, inTime: 9 },
    own: { finished: 0, replied: 0 },
    others: { finished: 0, replied: 0 },
    ...change,
  });
  const level = (key: string, change?: Partial<WorkFacts>) =>
    workScores(facts(change)).find((score) => score.key === key)?.level;

  it('follows the table of phase 40', () => {
    expect(level('letters')).toBe('good');
    expect(level('letters', { plan: 100, numbers: sumWork([day('2027-01-05', 80)]) })).toBe('fair');
    expect(level('letters', { plan: 100, numbers: sumWork([day('2027-01-05', 79)]) })).toBe('weak');
    expect(level('letters', { plan: 100, numbers: sumWork([day('2027-01-05', 59)]) })).toBe('bad');
    expect(level('speed')).toBe('good');
    expect(level('speed', { speed: { total: 8, inTime: 6 } })).toBe('fair');
    expect(level('speed', { speed: { total: 8, inTime: 3 } })).toBe('bad');
    expect(level('complaints')).toBe('good');
    expect(
      level('complaints', { numbers: sumWork([day('2027-01-05', 95, { complaints: 1 })]) }),
    ).toBe('bad');
    // Going around the limit of addresses is as red as a complaint.
    expect(
      level('complaints', { numbers: sumWork([day('2027-01-05', 95, { refusals: 1 })]) }),
    ).toBe('bad');
  });

  it('gives no colour while there is too little to judge by', () => {
    expect(level('letters', { plan: 0 })).toBeUndefined();
    expect(level('speed', { speed: { total: 4, inTime: 0 } })).toBeUndefined();
    expect(level('deals')).toBeUndefined();
    const own = { finished: 300, replied: 3 };
    expect(level('replies', { own })).toBeUndefined();
    expect(level('replies', { own, others: { finished: 299, replied: 9 } })).toBeUndefined();
    expect(level('replies', { own, others: { finished: 600, replied: 6 } })).toBe('good');
    expect(level('replies', { own, others: { finished: 300, replied: 5 } })).toBe('weak');
    expect(
      level('replies', {
        own: { finished: 299, replied: 1 },
        others: { finished: 600, replied: 6 },
      }),
    ).toBeUndefined();
  });

  it('names the worst one first, and of equal ones the first in the order', () => {
    expect(workFocus(workScores(facts()))).toBeUndefined();
    const slow = { speed: { total: 10, inTime: 7 } };
    expect(workFocus(workScores(facts(slow)))).toBe('speed');
    const few = { numbers: sumWork([day('2027-01-05', 65)]) };
    // Both weak: a client who waits comes before a letter.
    expect(workFocus(workScores(facts({ ...slow, ...few })))).toBe('speed');
    const veryFew = { numbers: sumWork([day('2027-01-05', 20)]) };
    expect(workFocus(workScores(facts({ ...slow, ...veryFew })))).toBe('letters');
    const complaint = { numbers: sumWork([day('2027-01-05', 20, { complaints: 1 })]) };
    expect(workFocus(workScores(facts({ ...slow, ...complaint })))).toBe('complaints');
  });

  it('counts a client who has waited over an hour as not answered in time', () => {
    const open = (minutes: number): AnswerWait => ({ day: '2027-01-06', minutes, open: true });
    expect(answerSpeed([...waits(10, 60, 61), open(30), open(90)])).toEqual({
      total: 4,
      inTime: 2,
      medianMinutes: 60,
    });
    expect(answerSpeed([])).toEqual({ total: 0, inTime: 0 });
  });

  it('knows the day of the trial and its next check', () => {
    expect(trialDay('2027-02-01', '2027-02-01')).toEqual({
      day: 1,
      nextCheck: { day: 14, on: '2027-02-14' },
    });
    expect(trialDay('2027-02-01', '2027-02-15').nextCheck).toEqual({ day: 28, on: '2027-02-28' });
    expect(trialDay('2027-02-01', '2027-06-01').nextCheck).toBeUndefined();
  });
});
