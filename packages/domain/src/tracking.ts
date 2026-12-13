import { VERTICAL_KEYS } from './entities/vertical.js';
import { addDays } from './pulse.js';

/*
 * Tracking mode of the scouts (phase 06b part 2, D-052): every country × vertical keeps two
 * shelves of topics — «Сейчас» (hot: this week and month) and «Всегда» (evergreen). Where a topic
 * is and whether it is active, fading or archived is computed here from facts — the shelf it
 * started on, where it came from, the vertical calendar and the publication dates of its
 * evidence — never by AI and never stored. Calendar dates choose topics, they are not published:
 * IRS deadlines moved off a weekend are not modelled.
 */

export const TOPIC_SHELVES = ['hot', 'evergreen'] as const;
export type TopicShelf = (typeof TOPIC_SHELVES)[number];

/** owner — /seek; seed — the vertical's starting list below; calendar — an event below. */
export const TOPIC_ORIGINS = ['owner', 'seed', 'calendar'] as const;
export type TopicOrigin = (typeof TOPIC_ORIGINS)[number];

export const TOPIC_STATUSES = ['active', 'fading', 'archived'] as const;
export type TopicStatus = (typeof TOPIC_STATUSES)[number];

export const TRACKING_LIMITS = {
  /** New calendar and seed topics per vertical and market in 7 days; calendar first. */
  autoTopicsPerWeek: 5,
  /** Hot topics (active and fading) per vertical and market. */
  hotTopics: 10,
  /** Evergreen topics per vertical and market. */
  evergreenTopics: 20,
  /** A calendar topic is hot from this many days before its event to the event. */
  leadDays: 30,
  /** Days without growth before a hot topic fades (still searched) … */
  fadingAfterDays: 14,
  /** … and before it is archived (not searched). */
  archivedAfterDays: 30,
  /** Mention windows of 7 days the rules look at, the last one first. */
  windows: 8,
  /** Mentions in at least this many of the windows: the topic is evergreen by its data. */
  steadyWindows: 6,
  /** A window grows with at least this many mentions … */
  growthMinimum: 3,
  /** … and this many times the average of the 4 windows before it. */
  growthRatio: 2,
  /** Hot topics, and evergreen ones after their first search, look at posts of 30 days. */
  recentDays: 30,
  /** An evergreen topic is searched once in this many days. */
  evergreenEveryDays: 7,
  /** Scout searches per run of the research agent (every 6 hours by default). */
  searchesPerRun: 6,
} as const;

// ---------------------------------------------------------------- days

const DAY_MS = 86_400_000;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function dayIndex(day: string): number {
  if (!DAY_PATTERN.test(day)) throw new RangeError(`Not a day: ${day}`);
  return Math.floor(Date.parse(`${day}T00:00:00.000Z`) / DAY_MS);
}

function dayOfIndex(index: number): string {
  return new Date(index * DAY_MS).toISOString().slice(0, 10);
}

/** The UTC day (YYYY-MM-DD) of a moment. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return dayIndex(to) - dayIndex(from);
}

function ymd(year: number, month: number, day: number): string {
  return dayOfIndex(Math.floor(Date.UTC(year, month - 1, day) / DAY_MS));
}

/** The nth weekday (0 = Sunday) of a month; nth = -1 is the last one. */
function nthWeekday(year: number, month: number, weekday: number, nth: number): string {
  if (nth > 0) {
    const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
    return ymd(year, month, 1 + ((weekday - first + 7) % 7) + (nth - 1) * 7);
  }
  const last = new Date(Date.UTC(year, month, 0));
  return ymd(year, month, last.getUTCDate() - ((last.getUTCDay() - weekday + 7) % 7));
}

// ---------------------------------------------------------------- the vertical calendar

export type CalendarRule =
  /** Fixed days of the year: [month 1–12, day]. */
  | { readonly kind: 'fixed'; readonly dates: readonly (readonly [number, number])[] }
  /** The nth weekday (0 = Sunday) of a month; nth = -1 is the last. */
  | {
      readonly kind: 'weekday';
      readonly month: number;
      readonly weekday: number;
      readonly nth: number;
    }
  /** Days after US Thanksgiving (the 4th Thursday of November). */
  | { readonly kind: 'thanksgiving'; readonly offsetDays: number };

export interface CalendarEvent {
  readonly key: string;
  readonly market: 'US';
  readonly vertical: string;
  /** The event in the owner's language. */
  readonly title: string;
  /** The topic words: plain English like /seek. */
  readonly query: string;
  readonly rule: CalendarRule;
}

const fixed = (...dates: (readonly [number, number])[]): CalendarRule => ({ kind: 'fixed', dates });
const sunday = (month: number, nth: number): CalendarRule => ({
  kind: 'weekday',
  month,
  weekday: 0,
  nth,
});
const thanksgiving = (offsetDays: number): CalendarRule => ({ kind: 'thanksgiving', offsetDays });

/**
 * Events of the US market by vertical. Sources of the dates: the IRS tax calendar (Publication
 * 509), the OPM federal holidays and dates everyone knows. A change is a pull request the owner
 * merges.
 */
export const VERTICAL_CALENDAR: readonly CalendarEvent[] = [
  // AI tools and money of small business — the IRS deadlines and the holiday season.
  {
    key: 'us-estimated-tax',
    market: 'US',
    vertical: 'small-business-ai',
    title: 'Квартальный налог IRS',
    query: 'quarterly estimated tax payments',
    rule: fixed([1, 15], [4, 15], [6, 15], [9, 15]),
  },
  {
    key: 'us-1099-forms',
    market: 'US',
    vertical: 'small-business-ai',
    title: 'Формы 1099 и W-2 подрядчикам и работникам',
    query: 'contractor 1099 forms',
    rule: fixed([1, 31]),
  },
  {
    key: 'us-s-corp-returns',
    market: 'US',
    vertical: 'small-business-ai',
    title: 'Декларации партнёрств и S-корпораций',
    query: 's corp tax return',
    rule: fixed([3, 15]),
  },
  {
    key: 'us-tax-day',
    market: 'US',
    vertical: 'small-business-ai',
    title: 'Налоговый день',
    query: 'small business tax filing',
    rule: fixed([4, 15]),
  },
  {
    key: 'us-small-business-saturday',
    market: 'US',
    vertical: 'small-business-ai',
    title: 'Small Business Saturday',
    query: 'small business saturday',
    rule: thanksgiving(2),
  },
  {
    key: 'us-year-end-books',
    market: 'US',
    vertical: 'small-business-ai',
    title: 'Закрытие года: бухгалтерия',
    query: 'year end bookkeeping',
    rule: fixed([12, 31]),
  },
  // Personal money.
  {
    key: 'us-new-year-budget',
    market: 'US',
    vertical: 'money-personal',
    title: 'Новый год: бюджет',
    query: 'new year budget',
    rule: fixed([1, 1]),
  },
  {
    key: 'us-tax-refund',
    market: 'US',
    vertical: 'money-personal',
    title: 'Налоговый возврат',
    query: 'tax refund',
    rule: fixed([4, 15]),
  },
  {
    key: 'us-back-to-school-budget',
    market: 'US',
    vertical: 'money-personal',
    title: 'Траты к школе',
    query: 'back to school budget',
    rule: fixed([8, 15]),
  },
  {
    key: 'us-holiday-spending',
    market: 'US',
    vertical: 'money-personal',
    title: 'Праздничные траты и долги',
    query: 'holiday spending debt',
    rule: fixed([12, 25]),
  },
  // Health and habits.
  {
    key: 'us-new-year-resolutions',
    market: 'US',
    vertical: 'health-habits',
    title: 'Новогодние цели',
    query: 'new year resolutions',
    rule: fixed([1, 1]),
  },
  {
    key: 'us-dry-january',
    market: 'US',
    vertical: 'health-habits',
    title: 'Месяц без алкоголя',
    query: 'dry january',
    rule: fixed([1, 1]),
  },
  {
    key: 'us-daylight-saving',
    market: 'US',
    vertical: 'health-habits',
    title: 'Перевод часов: сон',
    query: 'daylight saving sleep',
    rule: sunday(3, 2),
  },
  // Dating.
  {
    key: 'us-dating-sunday',
    market: 'US',
    vertical: 'dating',
    title: 'Пик знакомств в приложениях',
    query: 'dating apps new year',
    rule: sunday(1, 1),
  },
  {
    key: 'us-valentines-dating',
    market: 'US',
    vertical: 'dating',
    title: 'День святого Валентина',
    query: 'valentines day date ideas',
    rule: fixed([2, 14]),
  },
  {
    key: 'us-new-years-eve-date',
    market: 'US',
    vertical: 'dating',
    title: 'Новогодняя ночь',
    query: 'new years eve date',
    rule: fixed([12, 31]),
  },
  // Beauty.
  {
    key: 'us-valentines-beauty',
    market: 'US',
    vertical: 'beauty',
    title: 'День святого Валентина: образ',
    query: 'valentines day makeup',
    rule: fixed([2, 14]),
  },
  {
    key: 'us-prom-season',
    market: 'US',
    vertical: 'beauty',
    title: 'Сезон выпускных',
    query: 'prom makeup',
    rule: fixed([5, 1]),
  },
  {
    key: 'us-summer-skincare',
    market: 'US',
    vertical: 'beauty',
    title: 'Лето: уход за кожей',
    query: 'summer skincare routine',
    rule: fixed([6, 21]),
  },
  {
    key: 'us-holiday-party-look',
    market: 'US',
    vertical: 'beauty',
    title: 'Праздничные вечеринки',
    query: 'holiday party makeup',
    rule: fixed([12, 15]),
  },
  // Home.
  {
    key: 'us-spring-cleaning',
    market: 'US',
    vertical: 'home',
    title: 'Весенняя уборка',
    query: 'spring cleaning checklist',
    rule: fixed([3, 20]),
  },
  {
    key: 'us-moving-season',
    market: 'US',
    vertical: 'home',
    title: 'Сезон переездов',
    query: 'moving checklist',
    rule: fixed([6, 1]),
  },
  {
    key: 'us-back-to-school-home',
    market: 'US',
    vertical: 'home',
    title: 'Порядок к школе',
    query: 'back to school organization',
    rule: fixed([8, 15]),
  },
  {
    key: 'us-winterize-home',
    market: 'US',
    vertical: 'home',
    title: 'Подготовка дома к зиме',
    query: 'winterize home',
    rule: fixed([10, 15]),
  },
  {
    key: 'us-thanksgiving-hosting',
    market: 'US',
    vertical: 'home',
    title: 'День благодарения: гости',
    query: 'thanksgiving hosting',
    rule: thanksgiving(0),
  },
  {
    key: 'us-holiday-decorating',
    market: 'US',
    vertical: 'home',
    title: 'Праздничное украшение дома',
    query: 'holiday decorating ideas',
    rule: fixed([12, 1]),
  },
  // Useful goods.
  {
    key: 'us-valentines-gifts',
    market: 'US',
    vertical: 'goods',
    title: 'Подарки на День святого Валентина',
    query: 'valentines gift ideas',
    rule: fixed([2, 14]),
  },
  {
    key: 'us-mothers-day',
    market: 'US',
    vertical: 'goods',
    title: 'День матери',
    query: 'mothers day gift',
    rule: sunday(5, 2),
  },
  {
    key: 'us-fathers-day',
    market: 'US',
    vertical: 'goods',
    title: 'День отца',
    query: 'fathers day gift',
    rule: sunday(6, 3),
  },
  {
    key: 'us-back-to-school-supplies',
    market: 'US',
    vertical: 'goods',
    title: 'Покупки к школе',
    query: 'back to school supplies',
    rule: fixed([8, 15]),
  },
  {
    key: 'us-black-friday',
    market: 'US',
    vertical: 'goods',
    title: 'Чёрная пятница',
    query: 'black friday deals',
    rule: thanksgiving(1),
  },
  {
    key: 'us-cyber-monday',
    market: 'US',
    vertical: 'goods',
    title: 'Киберпонедельник',
    query: 'cyber monday deals',
    rule: thanksgiving(4),
  },
  {
    key: 'us-christmas-gifts',
    market: 'US',
    vertical: 'goods',
    title: 'Рождественские подарки',
    query: 'christmas gift ideas',
    rule: fixed([12, 25]),
  },
];

export function calendarEventOf(key: string): CalendarEvent | undefined {
  return VERTICAL_CALENDAR.find((event) => event.key === key);
}

/** The days of an event in a year, earliest first. */
export function eventDays(rule: CalendarRule, year: number): string[] {
  switch (rule.kind) {
    case 'fixed':
      return rule.dates.map(([month, day]) => ymd(year, month, day)).sort();
    case 'weekday':
      return [nthWeekday(year, rule.month, rule.weekday, rule.nth)];
    case 'thanksgiving':
      return [addDays(nthWeekday(year, 11, 4, 4), rule.offsetDays)];
  }
}

function occurrences(event: CalendarEvent, today: string): string[] {
  const year = Number(today.slice(0, 4));
  return [year - 1, year, year + 1].flatMap((each) => eventDays(event.rule, each));
}

/** The next day of the event, today included, and the days until it. */
export function nextEventDay(
  event: CalendarEvent,
  today: string,
): { readonly on: string; readonly inDays: number } {
  const on = occurrences(event, today).find((day) => day >= today) ?? today;
  return { on, inDays: daysBetween(today, on) };
}

/**
 * The last day the event made its topic grow: today inside the 30 days before an event, else
 * the day of its last event; undefined when the event has not happened yet.
 */
export function calendarGrowthDay(event: CalendarEvent, today: string): string | undefined {
  const next = nextEventDay(event, today);
  if (next.inDays <= TRACKING_LIMITS.leadDays) return today;
  const past = occurrences(event, today).filter((day) => day < today);
  return past[past.length - 1];
}

// ---------------------------------------------------------------- evergreen seeds

/**
 * The starting «Всегда» shelf of each vertical in the US market (D-052): pains that do not
 * depend on the season. The owner approves the list by merging the pull request that changes it.
 */
export const EVERGREEN_SEEDS: Readonly<Record<string, readonly string[]>> = {
  'small-business-ai': [
    'late invoice payments',
    'small business bookkeeping',
    'reply to customer reviews',
    'appointment no shows',
    'writing job quotes',
    'social media for small business',
    'hiring first employee',
    'ai tools small business',
  ],
  beauty: [
    'sensitive skin routine',
    'acne prone skin routine',
    'frizzy hair',
    'dark circles under eyes',
    'affordable skincare',
    'makeup for beginners',
    'nail care at home',
    'skincare for men',
  ],
  'health-habits': [
    'sleep schedule tips',
    'drink more water',
    'stop doom scrolling',
    'home workout routine',
    'meal prep for beginners',
    'cut down on sugar',
    'morning routine habits',
    'walking every day',
  ],
  dating: [
    'dating app burnout',
    'first date ideas',
    'texting after first date',
    'dating after divorce',
    'long distance relationship',
    'how to meet people',
    'dating in your 30s',
    'ghosting after dates',
  ],
  'money-personal': [
    'paycheck to paycheck',
    'credit card debt payoff',
    'emergency fund',
    'budgeting app',
    'save money on groceries',
    'student loan payments',
    'cancel subscriptions',
    'saving for a house',
  ],
  home: [
    'declutter small apartment',
    'cleaning schedule',
    'organize kitchen',
    'laundry tips',
    'home repairs diy',
    'reduce energy bill',
    'pet hair cleaning',
    'small space storage',
  ],
  goods: [
    'gift ideas for him',
    'gift ideas for her',
    'kitchen gadgets',
    'travel essentials',
    'home office essentials',
    'phone accessories',
    'eco friendly products',
    'useful gadgets under 50',
  ],
};

// ---------------------------------------------------------------- the state of a topic

export interface TopicFacts {
  /** The shelf the topic started on. */
  readonly shelf: TopicShelf;
  readonly origin: TopicOrigin;
  /** The calendar event of a calendar topic. */
  readonly eventKey?: string | undefined;
  /** The UTC day the topic was added. */
  readonly createdOn: string;
  /** Mentions by publication day in 7-day windows back from today: [0] = the last 7 days. */
  readonly mentions: readonly number[];
}

/** Why a topic is where it is. */
export type TopicReason = 'new' | 'calendar' | 'growth' | 'steady' | 'evergreen' | 'quiet';

export interface TopicState {
  readonly shelf: TopicShelf;
  readonly status: TopicStatus;
  readonly reason: TopicReason;
  /** The last day the topic grew (hot topics). */
  readonly lastGrowthDay?: string | undefined;
  /** The event a calendar topic follows, with its next day. */
  readonly event?:
    { readonly title: string; readonly on: string; readonly inDays: number } | undefined;
  /** Windows with mentions among the last `TRACKING_LIMITS.windows`. */
  readonly steadyWindows: number;
}

const mentionsAt = (mentions: readonly number[], window: number): number => mentions[window] ?? 0;

/** Whether a 7-day window grew: enough mentions and twice the average of the 4 before. */
export function windowGrew(mentions: readonly number[], window: number): boolean {
  const count = mentionsAt(mentions, window);
  let before = 0;
  for (let back = 1; back <= 4; back += 1) before += mentionsAt(mentions, window + back);
  return (
    count >= TRACKING_LIMITS.growthMinimum && count >= (TRACKING_LIMITS.growthRatio * before) / 4
  );
}

/** Where a topic is today and why — computed from its facts, the same facts the same answer. */
export function topicState(facts: TopicFacts, today: string): TopicState {
  let steadyWindows = 0;
  for (let window = 0; window < TRACKING_LIMITS.windows; window += 1) {
    if (mentionsAt(facts.mentions, window) > 0) steadyWindows += 1;
  }
  const calendar = facts.eventKey === undefined ? undefined : calendarEventOf(facts.eventKey);
  const event =
    calendar === undefined
      ? undefined
      : { title: calendar.title, ...nextEventDay(calendar, today) };
  if (facts.shelf === 'evergreen') {
    return { shelf: 'evergreen', status: 'active', reason: 'evergreen', event, steadyWindows };
  }
  if (steadyWindows >= TRACKING_LIMITS.steadyWindows) {
    return { shelf: 'evergreen', status: 'active', reason: 'steady', event, steadyWindows };
  }
  // The latest day the topic grew; a later reason wins, at the same day the stronger one.
  const created = facts.createdOn > today ? today : facts.createdOn;
  let growth: { day: string; reason: TopicReason } = { day: created, reason: 'new' };
  const better = (day: string, reason: TopicReason): void => {
    if (day >= growth.day) growth = { day, reason };
  };
  for (let window = 0; window < 4; window += 1) {
    if (windowGrew(facts.mentions, window)) {
      better(addDays(today, -7 * window), 'growth');
      break;
    }
  }
  const calendarDay = calendar === undefined ? undefined : calendarGrowthDay(calendar, today);
  if (calendarDay !== undefined) better(calendarDay, 'calendar');
  const quietDays = daysBetween(growth.day, today);
  const status: TopicStatus =
    quietDays < TRACKING_LIMITS.fadingAfterDays
      ? 'active'
      : quietDays < TRACKING_LIMITS.archivedAfterDays
        ? 'fading'
        : 'archived';
  return {
    shelf: 'hot',
    status,
    reason: status === 'active' ? growth.reason : 'quiet',
    lastGrowthDay: growth.day,
    event,
    steadyWindows,
  };
}

// ---------------------------------------------------------------- searches

/** Whether a topic is searched today: hot daily, evergreen once in 7 days, archived never. */
export function topicDue(
  state: TopicState,
  lastRunDay: string | undefined,
  today: string,
): boolean {
  if (state.status === 'archived') return false;
  if (lastRunDay === undefined) return true;
  const since = daysBetween(lastRunDay, today);
  return since >= (state.shelf === 'evergreen' ? TRACKING_LIMITS.evergreenEveryDays : 1);
}

/** Search order: hot active, hot fading, evergreen. */
export function topicPriority(state: TopicState): number {
  if (state.shelf === 'evergreen') return 2;
  return state.status === 'active' ? 0 : 1;
}

/**
 * The day a search starts from: hot topics and evergreen ones after their first search look at
 * fresh posts only; the first search of an evergreen topic ranks by relevance (undefined).
 */
export function searchSince(
  state: TopicState,
  lastRunDay: string | undefined,
  today: string,
): string | undefined {
  if (state.shelf === 'evergreen' && lastRunDay === undefined) return undefined;
  return addDays(today, -TRACKING_LIMITS.recentDays);
}

// ---------------------------------------------------------------- new topics

export interface TrackedTopic extends TopicFacts {
  readonly vertical: string;
  readonly market: string;
  readonly query: string;
}

export interface PlannedTopic {
  readonly vertical: string;
  readonly market: 'US';
  readonly query: string;
  readonly shelf: TopicShelf;
  readonly origin: Exclude<TopicOrigin, 'owner'>;
  readonly eventKey?: string | undefined;
}

/**
 * The topics the scouts add themselves today (US market, D-051): the calendar events of the
 * next 30 days first, the soonest first, then the evergreen seeds — within the limits of each
 * vertical, never the same words twice. A calendar topic of last year comes back by itself.
 */
export function planTopics(today: string, topics: readonly TrackedTopic[]): PlannedTopic[] {
  const planned: PlannedTopic[] = [];
  for (const vertical of VERTICAL_KEYS) {
    const own = topics.filter((topic) => topic.vertical === vertical && topic.market === 'US');
    const queries = new Set(own.map((topic) => topic.query));
    const states = own.map((topic) => topicState(topic, today));
    let budget =
      TRACKING_LIMITS.autoTopicsPerWeek -
      own.filter((topic) => topic.origin !== 'owner' && daysBetween(topic.createdOn, today) < 7)
        .length;
    let hot = states.filter((state) => state.shelf === 'hot' && state.status !== 'archived').length;
    let evergreen = states.filter((state) => state.shelf === 'evergreen').length;
    const events = VERTICAL_CALENDAR.filter(
      (event) => event.vertical === vertical && event.market === 'US',
    )
      .map((event) => ({ event, next: nextEventDay(event, today) }))
      .filter(({ next }) => next.inDays <= TRACKING_LIMITS.leadDays)
      .sort((a, b) => a.next.inDays - b.next.inDays || a.event.key.localeCompare(b.event.key));
    for (const { event } of events) {
      if (budget <= 0 || hot >= TRACKING_LIMITS.hotTopics) break;
      if (queries.has(event.query)) continue;
      planned.push({
        vertical,
        market: 'US',
        query: event.query,
        shelf: 'hot',
        origin: 'calendar',
        eventKey: event.key,
      });
      queries.add(event.query);
      budget -= 1;
      hot += 1;
    }
    for (const seed of EVERGREEN_SEEDS[vertical] ?? []) {
      if (budget <= 0 || evergreen >= TRACKING_LIMITS.evergreenTopics) break;
      if (queries.has(seed)) continue;
      planned.push({ vertical, market: 'US', query: seed, shelf: 'evergreen', origin: 'seed' });
      queries.add(seed);
      budget -= 1;
      evergreen += 1;
    }
  }
  return planned;
}
