import { z } from 'zod';
import { isBusinessDay } from './business-days.js';
import { mailboxDailyCap, REPLY_NUDGE_MINUTES, type CalendarDay } from './outreach-chain.js';
import { addDays } from './pulse.js';
import { daysBetween } from './tracking.js';

/*
 * A participant's work in numbers (D-104, D-107; phase 40, items 26–30): the plan of letters from
 * the mailboxes' limits, how much of it went out in a day, a week and a month, how fast clients get
 * an answer, what comes of it, the colour of each indicator and the one thing to work on. All of it
 * is code, never AI (§2.13); a change of these thresholds is a PR the owner merges. Few data — no
 * colour: a judgement by chance is worse than none.
 */

export const WORK_METRICS = [
  /** Letters of the chains sent, by step. */
  'first',
  'second',
  'third',
  /** Answers to clients. */
  'answers',
  /** Companies a first letter reached. */
  'reached',
  /** Companies, on the day of their first answer and of their first interest. */
  'replied',
  'interested',
  'deals',
  /** What the clients of the deals paid, less refunds, in cents. */
  'money',
  'returned',
  'complaints',
  /** Letters the person changed or sent back to the writer. */
  'changed',
  /** Addresses refused over the daily limit. */
  'refusals',
] as const;
export type WorkMetric = (typeof WORK_METRICS)[number];
export type WorkNumbers = Readonly<Record<WorkMetric, number>>;

/** What a letters' day brought; a missing metric is zero. */
export interface WorkDay {
  readonly day: CalendarDay;
  readonly numbers: Partial<WorkNumbers>;
}

export function sumWork(days: readonly WorkDay[]): WorkNumbers {
  const total = Object.fromEntries(WORK_METRICS.map((metric) => [metric, 0])) as Record<
    WorkMetric,
    number
  >;
  for (const { numbers } of days) {
    for (const metric of WORK_METRICS) total[metric] += numbers[metric] ?? 0;
  }
  return total;
}

/** Letters of the chains: what the plan counts. Answers to clients are over it. */
export function lettersOf(numbers: Partial<WorkNumbers>): number {
  return (numbers.first ?? 0) + (numbers.second ?? 0) + (numbers.third ?? 0);
}

// ---------------------------------------------------------------- periods

export const WORK_PERIODS = ['7d', '30d', 'month', 'all', 'custom'] as const;
export type WorkPeriod = (typeof WORK_PERIODS)[number];

export interface WorkRange {
  readonly from: CalendarDay;
  /** Inclusive. */
  readonly to: CalendarDay;
}

const monthStart = (day: CalendarDay): CalendarDay => `${day.slice(0, 7)}-01`;

/** The days of a period that ends today; `all` starts with the person's first day. */
export function workRange(
  period: Exclude<WorkPeriod, 'custom'>,
  today: CalendarDay,
  startedOn?: CalendarDay,
): WorkRange {
  switch (period) {
    case '7d':
      return { from: addDays(today, -6), to: today };
    case '30d':
      return { from: addDays(today, -29), to: today };
    case 'month':
      return { from: monthStart(today), to: today };
    case 'all':
      return {
        from: startedOn === undefined || startedOn > today ? today : startedOn,
        to: today,
      };
  }
}

/**
 * The period to compare with: the same number of days before it, and for a month its same days a
 * month earlier. None when the person had not worked all of it: there is nothing to compare.
 */
export function previousRange(
  period: WorkPeriod,
  range: WorkRange,
  startedOn?: CalendarDay,
): WorkRange | undefined {
  if (period === 'all' || startedOn === undefined) return undefined;
  const length = daysBetween(range.from, range.to);
  let previous: WorkRange;
  if (period === 'month') {
    const last = addDays(range.from, -1);
    const from = monthStart(last);
    const to = addDays(from, length);
    previous = { from, to: to > last ? last : to };
  } else {
    previous = { from: addDays(range.from, -length - 1), to: addDays(range.from, -1) };
  }
  return startedOn > previous.from ? undefined : previous;
}

export const WORK_STEPS = ['day', 'week', 'month'] as const;
export type WorkStep = (typeof WORK_STEPS)[number];

/** The longest period of one's own dates: two years. */
export const MAX_WORK_DAYS = 731;

const calendarDaySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((day) => {
    const parsed = new Date(`${day}T00:00:00Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(day);
  }, 'a real day');

/** What the panel asks about a participant: untrusted query parameters. */
export const workQuerySchema = z
  .object({
    /** `all`, `owner`, or the code of a member. */
    code: z.string().regex(/^[a-z0-9][a-z0-9:_-]{0,99}$/),
    period: z.enum(WORK_PERIODS).default('30d'),
    step: z.enum(WORK_STEPS).optional(),
    from: calendarDaySchema.optional(),
    to: calendarDaySchema.optional(),
  })
  .refine(
    ({ period, from, to }) =>
      period !== 'custom' ||
      (from !== undefined &&
        to !== undefined &&
        from <= to &&
        daysBetween(from, to) < MAX_WORK_DAYS),
    `own dates need both days, in order, at most ${String(MAX_WORK_DAYS)} days`,
  );
export type WorkQuery = z.infer<typeof workQuerySchema>;

/** A chart of a phone shows at most this many columns. */
export const MAX_WORK_BUCKETS = 62;

/** The first day of the day, the week (from Monday) or the month that holds `day`. */
export function stepStart(day: CalendarDay, step: WorkStep): CalendarDay {
  if (step === 'day') return day;
  if (step === 'month') return monthStart(day);
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((weekday + 6) % 7));
}

/** Its last day. */
export function stepEnd(day: CalendarDay, step: WorkStep): CalendarDay {
  const start = stepStart(day, step);
  if (step === 'day') return start;
  if (step === 'week') return addDays(start, 6);
  return addDays(monthStart(addDays(start, 31)), -1);
}

function stepRanges(range: WorkRange, step: WorkStep): WorkRange[] {
  const ranges: WorkRange[] = [];
  let from = range.from;
  while (from <= range.to) {
    const end = stepEnd(from, step);
    ranges.push({ from, to: end < range.to ? end : range.to });
    from = addDays(end, 1);
  }
  return ranges;
}

const STEP_DAYS: Readonly<Record<WorkStep, number>> = { day: 1, week: 7, month: 28 };

/** The steps a period can be shown by: no more than `MAX_WORK_BUCKETS` columns. */
export function stepsOf(range: WorkRange): WorkStep[] {
  const days = daysBetween(range.from, range.to) + 1;
  return WORK_STEPS.filter((step) => days / STEP_DAYS[step] <= MAX_WORK_BUCKETS);
}

/** Days up to a month, weeks up to half a year, then months. */
export function usualStep(range: WorkRange): WorkStep {
  const days = daysBetween(range.from, range.to) + 1;
  if (days <= 31) return 'day';
  return days <= 184 ? 'week' : 'month';
}

// ---------------------------------------------------------------- the plan of letters

/** A mailbox of a person, as the plan sees it. */
export interface MailboxLife {
  /** The letters' day of its first letter: the plan counts from it. */
  readonly firstSentOn?: CalendarDay | undefined;
  /** Its pauses, the last one open while it lasts. */
  readonly pauses: readonly {
    readonly from: CalendarDay;
    readonly to?: CalendarDay | undefined;
  }[];
}

/** Letters that waited in the person's queue from one day to another, both inclusive. */
export interface QueueSpan {
  readonly from: CalendarDay;
  readonly to?: CalendarDay | undefined;
  readonly count: number;
}

const within = (day: CalendarDay, span: { from: CalendarDay; to?: CalendarDay | undefined }) =>
  span.from <= day && (span.to === undefined || day <= span.to);

/**
 * The letters planned for a day: what the person's working mailboxes may send, on the clients'
 * working days, from the first letter on — and on past days no more than waited in the queue: an
 * empty queue is not the person's fault. A day with a pause of a mailbox has no plan for it.
 */
export function plannedLetters(
  day: CalendarDay,
  today: CalendarDay,
  mailboxes: readonly MailboxLife[],
  queue: readonly QueueSpan[],
): number {
  if (!isBusinessDay(day)) return 0;
  let limit = 0;
  for (const { firstSentOn, pauses } of mailboxes) {
    if (firstSentOn === undefined || day < firstSentOn) continue;
    if (pauses.some((pause) => within(day, pause))) continue;
    limit += mailboxDailyCap(firstSentOn, day);
  }
  if (day > today || limit === 0) return limit;
  let waiting = 0;
  for (const span of queue) if (within(day, span)) waiting += span.count;
  return Math.min(limit, waiting);
}

// ---------------------------------------------------------------- answers to clients

/** How long a client waited for the person's answer, or waits still. */
export interface AnswerWait {
  readonly day: CalendarDay;
  readonly minutes: number;
  /** Nobody has answered yet. */
  readonly open: boolean;
}

export interface AnswerSpeed {
  /** Answers, and clients who have already waited longer than an hour. */
  readonly total: number;
  /** Of them, answered within an hour. */
  readonly inTime: number;
  /** The middle answer, in minutes. */
  readonly medianMinutes?: number | undefined;
}

export function answerSpeed(waits: readonly AnswerWait[]): AnswerSpeed {
  const answered = waits.filter((wait) => !wait.open).map((wait) => wait.minutes);
  const late = waits.filter((wait) => wait.open && wait.minutes > REPLY_NUDGE_MINUTES).length;
  const sorted = [...answered].sort((left, right) => left - right);
  const middle = sorted.length / 2;
  const median =
    sorted.length === 0
      ? undefined
      : sorted.length % 2 === 1
        ? sorted[Math.floor(middle)]
        : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
  return {
    total: answered.length + late,
    inTime: answered.filter((minutes) => minutes <= REPLY_NUDGE_MINUTES).length,
    ...(median === undefined ? {} : { medianMinutes: Math.round(median) }),
  };
}

// ---------------------------------------------------------------- the trend

export interface WorkBucket extends WorkRange {
  readonly numbers: WorkNumbers;
  readonly plan: number;
  readonly speed: AnswerSpeed;
}

/** The period by days, weeks or months, with every empty one: a gap is a fact too. */
export function workBuckets(input: {
  readonly range: WorkRange;
  readonly step: WorkStep;
  readonly days: readonly WorkDay[];
  readonly waits: readonly AnswerWait[];
  readonly plan: (day: CalendarDay) => number;
}): WorkBucket[] {
  return stepRanges(input.range, input.step).map((range) => ({
    ...range,
    numbers: sumWork(input.days.filter((item) => within(item.day, range))),
    plan: sumPlan(range, input.plan),
    speed: answerSpeed(input.waits.filter((wait) => within(wait.day, range))),
  }));
}

export function sumPlan(range: WorkRange, plan: (day: CalendarDay) => number): number {
  let total = 0;
  for (let day = range.from; day <= range.to; day = addDays(day, 1)) total += plan(day);
  return total;
}

/**
 * The plan up to now: finished days, and of today only what already went out — the day is not
 * over, and the days ahead ask for nothing yet.
 */
export function planSoFar(
  range: WorkRange,
  today: CalendarDay,
  days: readonly WorkDay[],
  plan: (day: CalendarDay) => number,
): number {
  if (range.from > today) return 0;
  if (range.to < today) return sumPlan(range, plan);
  const finished =
    range.from === today ? 0 : sumPlan({ from: range.from, to: addDays(today, -1) }, plan);
  const sentToday = lettersOf(sumWork(days.filter((item) => item.day === today)));
  return finished + Math.min(sentToday, plan(today));
}

// ---------------------------------------------------------------- colours

export const SCORE_LEVELS = ['good', 'fair', 'weak', 'bad'] as const;
export type ScoreLevel = (typeof SCORE_LEVELS)[number];

/** From which share a level starts (phase 40, item 28). */
type Thresholds = readonly [good: number, fair: number, weak: number];
const LETTERS_LEVELS: Thresholds = [0.95, 0.8, 0.6];
const SPEED_LEVELS: Thresholds = [0.9, 0.75, 0.5];
const REPLIES_LEVELS: Thresholds = [1, 0.75, 0.5];

/** Fewer answers than this say nothing about a person's speed. */
export const SPEED_MIN_ANSWERS = 5;
/** Replies are compared after this many companies whose chain finished (phase 40, item 28). */
export const REPLIES_MIN_COMPANIES = 300;

/** Compared as people read it: in whole percent. */
function levelOf(share: number, [good, fair, weak]: Thresholds): ScoreLevel {
  const percent = Math.round(share * 100) / 100;
  if (percent >= good) return 'good';
  if (percent >= fair) return 'fair';
  return percent >= weak ? 'weak' : 'bad';
}

/** In the order the one thing to work on is chosen (phase 40, item 29). */
export const WORK_SCORES = ['complaints', 'speed', 'letters', 'replies', 'deals'] as const;
export type WorkScoreKey = (typeof WORK_SCORES)[number];

export interface WorkScore {
  readonly key: WorkScoreKey;
  /** Absent while there is too little to judge by. */
  readonly level?: ScoreLevel | undefined;
}

/** Companies whose chain finished and those that answered, over all time. */
export interface ReplyShare {
  readonly finished: number;
  readonly replied: number;
}

export interface WorkFacts {
  readonly numbers: WorkNumbers;
  /** The plan up to now: whole finished days, and of today only what already went out. */
  readonly plan: number;
  readonly speed: AnswerSpeed;
  readonly own: ReplyShare;
  /** The other participants together: the average to compare with. */
  readonly others: ReplyShare;
}

export function workScores(facts: WorkFacts): WorkScore[] {
  const { numbers, plan, speed, own, others } = facts;
  const letters = lettersOf(numbers);
  const level: Record<WorkScoreKey, ScoreLevel | undefined> = {
    // A complaint, or going around the limit of addresses, is red at once.
    complaints:
      numbers.complaints + numbers.refusals > 0 ? 'bad' : letters > 0 ? 'good' : undefined,
    speed:
      speed.total < SPEED_MIN_ANSWERS
        ? undefined
        : levelOf(speed.inTime / speed.total, SPEED_LEVELS),
    letters: plan === 0 ? undefined : levelOf(letters / plan, LETTERS_LEVELS),
    replies:
      own.finished < REPLIES_MIN_COMPANIES ||
      others.finished < REPLIES_MIN_COMPANIES ||
      others.replied === 0
        ? undefined
        : levelOf(own.replied / own.finished / (others.replied / others.finished), REPLIES_LEVELS),
    // Deals get a colour with the month's plan of the cascade (phase 40, item 26).
    deals: undefined,
  };
  return WORK_SCORES.map((key) => ({
    key,
    ...(level[key] === undefined ? {} : { level: level[key] }),
  }));
}

/**
 * The one thing for the week: the worst colour, and of equal ones the first in the order
 * complaints → answers within an hour → letters → replies → deals. None when nothing is wrong.
 */
export function workFocus(scores: readonly WorkScore[]): WorkScoreKey | undefined {
  let focus: WorkScore | undefined;
  for (const key of WORK_SCORES) {
    const score = scores.find((item) => item.key === key);
    if (score?.level === undefined || score.level === 'good') continue;
    if (
      focus?.level === undefined ||
      SCORE_LEVELS.indexOf(score.level) > SCORE_LEVELS.indexOf(focus.level)
    ) {
      focus = score;
    }
  }
  return focus?.key;
}

// ---------------------------------------------------------------- the day, the week, the month

export interface PlanProgress extends WorkRange {
  readonly step: WorkStep;
  readonly sent: number;
  /** The plan of the whole day, week or month. */
  readonly plan: number;
  /** The plan up to now: finished days, and of today what already went out. */
  readonly pace: number;
  /** Letters that can still go out before its end: the mailboxes' limits let no more. */
  readonly room: number;
  /** Of them, today. */
  readonly today: number;
  /** The working days after today: how many letters each of them takes. */
  readonly ahead?:
    { readonly days: number; readonly least: number; readonly most: number } | undefined;
  /** Absent until a day of it is finished, unless the plan is already done. */
  readonly level?: ScoreLevel | undefined;
}

/** How far the day, the week or the month of `today` is. */
export function planProgress(
  step: WorkStep,
  today: CalendarDay,
  days: readonly WorkDay[],
  plan: (day: CalendarDay) => number,
): PlanProgress {
  const range = { from: stepStart(today, step), to: stepEnd(today, step) };
  const sent = lettersOf(sumWork(days.filter((item) => within(item.day, range))));
  const sentToday = lettersOf(sumWork(days.filter((item) => item.day === today)));
  const planToday = plan(today);
  const pace = planSoFar(range, today, days, plan);
  const finished = pace - Math.min(sentToday, planToday);
  const next: number[] = [];
  for (let day = addDays(today, 1); day <= range.to; day = addDays(day, 1)) {
    const letters = plan(day);
    if (letters > 0) next.push(letters);
  }
  const ahead = next.reduce((sum, letters) => sum + letters, 0);
  const leftToday = Math.max(0, planToday - sentToday);
  const whole = finished + planToday + ahead;
  const level =
    whole > 0 && sent >= whole * LETTERS_LEVELS[0]
      ? 'good'
      : finished === 0
        ? undefined
        : levelOf(sent / pace, LETTERS_LEVELS);
  return {
    step,
    ...range,
    sent,
    plan: whole,
    pace,
    room: leftToday + ahead,
    today: leftToday,
    ...(next.length === 0
      ? {}
      : { ahead: { days: next.length, least: Math.min(...next), most: Math.max(...next) } }),
    ...(level === undefined ? {} : { level }),
  };
}

// ---------------------------------------------------------------- before and after

export interface WorkChange {
  readonly before: number;
  readonly after: number;
  readonly direction: 'up' | 'down' | 'flat';
}

/** A change under 5 % of the larger value is noise. */
const NOISE = 0.05;

export function workChange(before: number, after: number): WorkChange {
  const difference = after - before;
  const flat = Math.abs(difference) <= Math.max(Math.abs(before), Math.abs(after)) * NOISE;
  return { before, after, direction: flat ? 'flat' : difference > 0 ? 'up' : 'down' };
}

// ---------------------------------------------------------------- the trial

/** The days of the trial's checks (phase 40, item 30). */
export const TRIAL_CHECK_DAYS = [14, 28, 56] as const;

export interface TrialDay {
  /** The person's day of work, from 1. */
  readonly day: number;
  /** The next check; none after the last one. */
  readonly nextCheck?: { readonly day: number; readonly on: CalendarDay } | undefined;
}

export function trialDay(startedOn: CalendarDay, today: CalendarDay): TrialDay {
  const day = Math.max(0, daysBetween(startedOn, today)) + 1;
  const next = TRIAL_CHECK_DAYS.find((check) => check >= day);
  return {
    day,
    ...(next === undefined ? {} : { nextCheck: { day: next, on: addDays(startedOn, next - 1) } }),
  };
}
