import type { Database, WorkMailbox } from '@roi-dealer/database';
import {
  addDays,
  answerSpeed,
  formatUsd,
  isBusinessDay,
  lettersDay,
  lettersOf,
  mailboxDailyCap,
  plannedLetters,
  planProgress,
  planSoFar,
  previousRange,
  REPLIES_MIN_COMPANIES,
  REWARD_STATUSES,
  sameActor,
  SPEED_MIN_ANSWERS,
  stepsOf,
  stepStart,
  sumWork,
  toTimestamp,
  trialDay,
  usd,
  usualStep,
  WORK_STEPS,
  workBuckets,
  workChange,
  workFocus,
  workRange,
  workScores,
  type Actor,
  type AnswerSpeed,
  type AnswerWait,
  type CalendarDay,
  type PlanProgress,
  type ReplyShare,
  type Reward,
  type RewardStatus,
  type ScoreLevel,
  type Timestamp,
  type TrialDay,
  type WorkDay,
  type WorkFacts,
  type WorkNumbers,
  type WorkPeriod,
  type WorkQuery,
  type WorkRange,
  type WorkScoreKey,
  type WorkStep,
} from '@roi-dealer/domain';
import { chainsFinishedBefore } from '@roi-dealer/outreach';
import { actorKey } from './confirmations.js';
import { waitText } from './outreach-marks.js';
import { sharePercent } from './outreach-report.js';
import { shorten } from './texts.js';

/*
 * The card of a participant on the panel (D-107; phase 40, items 26–31): the name, the first day,
 * the plan of the day, the week and the month, the trend, what is good, what to improve, the one
 * thing for the week and the payouts — for any period, of one person or of everyone together.
 * Numbers come from the database and the judgements from the rules of `work-stats.ts`, never from
 * AI. No company, client or address; a person's name comes from their signature, which is deleted
 * for real, and only the owner sees it.
 */

/** The code of everyone together. */
export const EVERYONE = 'all';
const OWNER_CODE = 'owner';
const MAX_PAYOUTS = 12;

export interface PanelTeamItem {
  /** `all`, `owner`, or the code of a member. */
  readonly code: string;
  readonly name: string;
  /** What the person does. */
  readonly role: string;
  /** Whether the person may work now. */
  readonly active: boolean;
  /** Said only when the person may not. */
  readonly state?: string | undefined;
}

interface Person extends PanelTeamItem {
  readonly actor: Actor;
  readonly joinedOn?: CalendarDay | undefined;
}

const STATE_LABELS = {
  pending: 'ждёт вашего одобрения',
  suspended: 'доступ на паузе',
  revoked: 'доступ отозван',
} as const;

/** The owner — the first operator (D-103) — and the people of the team, in the order they came. */
async function people(database: Database, owner: Actor): Promise<Person[]> {
  const members = await database.repositories.principals.listMembers();
  const signatures = await Promise.all(
    members.map((member) => database.outreach.sender(member.actor, owner)),
  );
  return [
    {
      code: OWNER_CODE,
      name: 'Вы',
      role: 'владелец и первый оператор писем',
      active: true,
      actor: owner,
    },
    ...members.map((member, index) => ({
      code: member.actor.id,
      name: signatures[index]?.name ?? member.displayName,
      role: shorten(member.purpose, 120),
      active: member.status === 'active',
      ...(member.status === 'active' ? {} : { state: STATE_LABELS[member.status] }),
      actor: member.actor,
      joinedOn: lettersDay(member.createdAt),
    })),
  ];
}

const everyone = (count: number): PanelTeamItem => ({
  code: EVERYONE,
  name: 'Вся команда',
  role: `людей: ${String(count)}`,
  active: true,
});

/** Whose cards the panel shows; everyone together only when there is somebody besides the owner. */
export async function panelTeam(database: Database, owner: Actor): Promise<PanelTeamItem[]> {
  const list = (await people(database, owner)).map(({ code, name, role, active, state }) => ({
    code,
    name,
    role,
    active,
    ...(state === undefined ? {} : { state }),
  }));
  return list.length < 2 ? list : [everyone(list.length), ...list];
}

export interface PanelTotals extends WorkNumbers {
  /** Letters of the chains, all steps. */
  readonly letters: number;
  /** The plan up to now. */
  readonly plan: number;
  readonly speed: AnswerSpeed;
}

export interface PanelScore {
  readonly key: WorkScoreKey;
  readonly title: string;
  readonly text: string;
  readonly level?: ScoreLevel | undefined;
  /** Why there is no colour yet. */
  readonly note?: string | undefined;
}

export interface PanelChange {
  readonly key: 'letters' | 'replied' | 'interested' | 'deals' | 'money';
  readonly before: number;
  readonly after: number;
  readonly direction: 'up' | 'down' | 'flat';
}

export interface PanelBucket extends WorkRange {
  readonly letters: number;
  readonly plan: number;
  readonly replied: number;
  readonly deals: number;
  readonly moneyCents: number;
}

/** One person's line on the card of everyone. */
export interface PanelPersonRow {
  readonly code: string;
  readonly name: string;
  readonly letters: number;
  readonly plan: number;
  readonly level?: ScoreLevel | undefined;
  readonly replied: number;
  readonly deals: number;
  readonly moneyCents: number;
}

/** What the company paid and owes (§2.10): the owner approves every payout and pays it himself. */
export interface PanelPayouts {
  /** All time. */
  readonly paidCents: number;
  /** Approved and not paid yet. */
  readonly dueCents: number;
  /** Waits for the owner's decision. */
  readonly askedCents: number;
  /** Paid in the period of the card. */
  readonly periodCents: number;
  /** The latest first. */
  readonly items: readonly {
    readonly on: CalendarDay;
    readonly amountCents: number;
    readonly state: string;
    readonly note?: string | undefined;
  }[];
}

export interface PanelCard extends PanelTeamItem {
  /** The clients' day the numbers are counted by. */
  readonly today: CalendarDay;
  /** Whether letters go out today: not on the clients' days off. */
  readonly workingDay: boolean;
  readonly startedOn?: CalendarDay | undefined;
  /** The day of work and the next check of the trial; members only. */
  readonly trial?: TrialDay | undefined;
  /** The plan of the day, the week and the month — of today, whatever the period. */
  readonly progress: readonly PlanProgress[];
  /** Clients who wait for an answer now. */
  readonly waiting: { readonly count: number; readonly longest?: string | undefined };
  readonly period: WorkRange & {
    readonly key: WorkPeriod;
    readonly step: WorkStep;
    /** The steps this period can be shown by. */
    readonly steps: readonly WorkStep[];
    readonly before?: WorkRange | undefined;
  };
  readonly totals: PanelTotals;
  /** Against the period before; empty when there is nothing to compare. */
  readonly changes: readonly PanelChange[];
  readonly buckets: readonly PanelBucket[];
  readonly scores: readonly PanelScore[];
  /** The one thing for the week; absent when nothing is below «хорошо». */
  readonly focus?: { readonly title: string; readonly text: string } | undefined;
  /** Only on the card of everyone. */
  readonly people?: readonly PanelPersonRow[] | undefined;
  /** Absent for the owner, who is not paid by the system. */
  readonly payouts?: PanelPayouts | undefined;
  readonly mailboxes: readonly {
    readonly code: string;
    readonly active: boolean;
    readonly cap: number;
    readonly firstSentOn?: CalendarDay | undefined;
  }[];
}

const SCORE_TITLES: Readonly<Record<WorkScoreKey, string>> = {
  complaints: 'Жалобы и правила',
  speed: 'Ответ клиенту за час',
  letters: 'Письма по плану',
  replies: 'Ответы на письма',
  deals: 'Сделки',
};

const FOCUS_TEXTS: Readonly<Record<WorkScoreKey, string>> = {
  complaints:
    'Сначала правила: писать только из /queue, адреса — в пределах лимита дня, «стоп» и жалобу отмечать сразу в /reply.',
  speed: 'Отвечать клиенту в течение часа. Кто ждёт дольше всех — в /reply.',
  letters: 'Отправлять все письма из /queue каждый рабочий день клиентов.',
  replies:
    'Сравнить письма, на которые ответили, с остальными: версии и причины правок — в /outreach.',
  deals: 'Тем, кто ответил с интересом, предлагать следующий шаг в тот же день.',
};

function scoreText(
  key: WorkScoreKey,
  { numbers, plan, speed, own, others }: WorkFacts,
): { readonly text: string; readonly note: string } {
  const letters = lettersOf(numbers);
  switch (key) {
    case 'complaints': {
      const found = [
        ...(numbers.complaints === 0 ? [] : [`жалоб ${String(numbers.complaints)}`]),
        ...(numbers.refusals === 0 ? [] : [`адресов сверх лимита ${String(numbers.refusals)}`]),
      ];
      return {
        text: found.length === 0 ? 'нарушений нет' : found.join(', '),
        note: 'писем за период не было',
      };
    }
    case 'speed': {
      const usual =
        speed.medianMinutes === undefined ? '' : `, обычно за ${waitText(speed.medianMinutes)}`;
      return {
        text:
          speed.total === 0
            ? 'клиентам ещё не отвечали'
            : `за час — ${String(speed.inTime)} из ${String(speed.total)}${usual}`,
        note: `цвет — после ${String(SPEED_MIN_ANSWERS)} ответов`,
      };
    }
    case 'letters':
      return {
        text:
          plan === 0
            ? `отправлено ${String(letters)}`
            : `${String(letters)} из ${String(plan)} — ${String(Math.round((letters / plan) * 100))} %`,
        note: 'план начнётся с первого письма',
      };
    case 'replies': {
      const compared =
        others.finished === 0
          ? ''
          : `, у остальных ${sharePercent(others.replied, others.finished)}`;
      return {
        text:
          own.finished === 0
            ? 'цепочки писем ещё не закончились'
            : `${String(own.replied)} из ${String(own.finished)} компаний — ${sharePercent(own.replied, own.finished)}${compared}`,
        note:
          own.finished < REPLIES_MIN_COMPANIES
            ? `цвет — после ${String(REPLIES_MIN_COMPANIES)} компаний`
            : 'сравнить пока не с кем',
      };
    }
    case 'deals':
      return {
        text: `${String(numbers.deals)}, оплачено ${formatUsd(usd(numbers.money))}`,
        note: 'цвет — когда будет план сделок на месяц',
      };
  }
}

const earliest = (...days: readonly (CalendarDay | undefined)[]): CalendarDay | undefined =>
  days.filter((day): day is CalendarDay => day !== undefined).sort()[0];

const inside = (day: CalendarDay, range: WorkRange): boolean =>
  range.from <= day && day <= range.to;

function rangeOf(
  query: WorkQuery,
  today: CalendarDay,
  startedOn: CalendarDay | undefined,
): WorkRange {
  if (query.period !== 'custom') return workRange(query.period, today, startedOn);
  const from = query.from ?? today;
  const to = query.to ?? today;
  // The days ahead have nothing to show.
  return { from: from > today ? today : from, to: to > today ? today : to };
}

/** What one person did, with their own plan: a group's plan is the sum of its people's. */
interface Work {
  readonly days: readonly WorkDay[];
  readonly waits: readonly AnswerWait[];
  readonly mailboxes: readonly WorkMailbox[];
  readonly shares: { readonly own: ReplyShare; readonly others: ReplyShare };
  readonly plan: (day: CalendarDay) => number;
}

/** What a person did from `from` to today, and how long clients waited since `waitsFrom`. */
async function workOf(
  { workStats }: Pick<Database, 'workStats'>,
  person: Actor,
  { from, now, waitsFrom }: { from: CalendarDay; now: Timestamp; waitsFrom: CalendarDay },
  reader: Actor,
): Promise<Work> {
  const today = lettersDay(now);
  const [days, waits, mailboxes, queue, shares] = await Promise.all([
    workStats.days(person, { from, to: today }, reader),
    workStats.waits(person, { from: waitsFrom, to: today }, now, reader),
    workStats.mailboxes(person, reader),
    workStats.queue(person, reader),
    workStats.replyShares(person, chainsFinishedBefore(now), reader),
  ]);
  const plan = (day: CalendarDay): number => plannedLetters(day, today, mailboxes, queue);
  return { days, waits, mailboxes, shares, plan };
}

const addShares = (left: ReplyShare, right: ReplyShare): ReplyShare => ({
  finished: left.finished + right.finished,
  replied: left.replied + right.replied,
});

/** The group's share of answers and everybody else's. */
function groupShares(work: readonly Work[]): { own: ReplyShare; others: ReplyShare } {
  const none: ReplyShare = { finished: 0, replied: 0 };
  const own = work.reduce((sum, item) => addShares(sum, item.shares.own), none);
  const [first] = work;
  const all = first === undefined ? none : addShares(first.shares.own, first.shares.others);
  return {
    own,
    others: { finished: all.finished - own.finished, replied: all.replied - own.replied },
  };
}

function factsOf(
  work: readonly Work[],
  range: WorkRange,
  today: CalendarDay,
): WorkFacts & { readonly days: readonly WorkDay[] } {
  const days = work.flatMap((item) => item.days);
  return {
    days,
    numbers: sumWork(days.filter((item) => inside(item.day, range))),
    plan: work.reduce((sum, item) => sum + planSoFar(range, today, item.days, item.plan), 0),
    speed: answerSpeed(
      work.flatMap((item) => item.waits).filter((wait) => inside(wait.day, range)),
    ),
    ...groupShares(work),
  };
}

const PAYOUT_STATES: Readonly<Record<RewardStatus, string>> = {
  calculated: 'ждёт вашего решения',
  approved: 'к выплате',
  payable: 'к выплате',
  paid: 'выплачено',
  cancelled: 'отменено',
};

async function payoutsOf(
  database: Database,
  persons: readonly Person[],
  range: WorkRange,
): Promise<PanelPayouts> {
  const rewards: Reward[] = [];
  for (const status of REWARD_STATUSES) {
    rewards.push(...(await database.repositories.rewards.listByStatus(status, { limit: 1_000 })));
  }
  const own = rewards.filter((reward) =>
    persons.some((person) => sameActor(person.actor, reward.contributor)),
  );
  const happenedAt = (reward: Reward): Timestamp => reward.payment?.paidAt ?? reward.createdAt;
  const sum = (picked: readonly Reward[]): number =>
    picked.reduce((total, reward) => total + reward.amount.amountCents, 0);
  const paid = own.filter((reward) => reward.status === 'paid');
  return {
    paidCents: sum(paid),
    dueCents: sum(own.filter((item) => item.status === 'approved' || item.status === 'payable')),
    askedCents: sum(own.filter((item) => item.status === 'calculated')),
    periodCents: sum(paid.filter((reward) => inside(lettersDay(happenedAt(reward)), range))),
    items: [...own]
      .sort((left, right) => happenedAt(right).localeCompare(happenedAt(left)))
      .slice(0, MAX_PAYOUTS)
      .map((reward) => ({
        on: lettersDay(happenedAt(reward)),
        amountCents: reward.amount.amountCents,
        state: PAYOUT_STATES[reward.status],
        ...(reward.note === undefined ? {} : { note: shorten(reward.note, 80) }),
      })),
  };
}

/** The card of a person or of everyone for the period; undefined when there is no such person. */
export async function panelCard(
  database: Database,
  owner: Actor,
  query: WorkQuery,
  nowMs: number,
): Promise<PanelCard | undefined> {
  const all = await people(database, owner);
  const group = query.code === EVERYONE;
  const chosen = group ? all : all.filter((person) => person.code === query.code);
  const [first] = chosen;
  if (first === undefined) return undefined;
  const now = toTimestamp(new Date(nowMs));
  const today = lettersDay(now);

  const starts = await Promise.all(
    chosen.map(async (person) =>
      earliest(person.joinedOn, await database.workStats.startedOn(person.actor, owner)),
    ),
  );
  const startedOn = earliest(...starts);
  const range = rangeOf(query, today, startedOn);
  const before = previousRange(query.period, range, startedOn);
  // Everything the card needs: the period, the one before it, this week and this month.
  const from =
    earliest(range.from, before?.from, stepStart(today, 'week'), stepStart(today, 'month')) ??
    range.from;
  const waitsFrom = earliest(from, startedOn) ?? from;
  const work = await Promise.all(
    chosen.map(async (person) => ({
      person,
      ...(await workOf(database, person.actor, { from, now, waitsFrom }, owner)),
    })),
  );

  const { days, ...facts } = factsOf(work, range, today);
  const plan = (day: CalendarDay): number => work.reduce((sum, item) => sum + item.plan(day), 0);
  const waits = work.flatMap((item) => item.waits);
  const { numbers } = facts;
  const scores = workScores(facts);
  const focus = workFocus(scores);
  const steps = stepsOf(range);
  const step =
    query.step !== undefined && steps.includes(query.step) ? query.step : usualStep(range);
  const open = waits.filter((wait) => wait.open).map((wait) => wait.minutes);

  const earlier =
    before === undefined ? undefined : sumWork(days.filter((item) => inside(item.day, before)));
  const change = (
    key: PanelChange['key'],
    value: (numbers: WorkNumbers) => number,
  ): PanelChange[] =>
    earlier === undefined ? [] : [{ key, ...workChange(value(earlier), value(numbers)) }];

  const item: PanelTeamItem = group ? everyone(all.length) : first;
  return {
    code: item.code,
    name: item.name,
    role: item.role,
    active: item.active,
    ...(item.state === undefined ? {} : { state: item.state }),
    today,
    workingDay: isBusinessDay(today),
    ...(startedOn === undefined ? {} : { startedOn }),
    ...(group || first.joinedOn === undefined ? {} : { trial: trialDay(first.joinedOn, today) }),
    progress: WORK_STEPS.map((part) => planProgress(part, today, days, plan)),
    waiting: {
      count: open.length,
      ...(open.length === 0 ? {} : { longest: waitText(Math.max(...open)) }),
    },
    period: {
      key: query.period,
      ...range,
      step,
      steps,
      ...(before === undefined ? {} : { before }),
    },
    totals: { ...numbers, letters: lettersOf(numbers), plan: facts.plan, speed: facts.speed },
    changes: [
      ...change('letters', lettersOf),
      ...change('replied', (sum) => sum.replied),
      ...change('interested', (sum) => sum.interested),
      ...change('deals', (sum) => sum.deals),
      ...change('money', (sum) => sum.money),
    ],
    buckets: workBuckets({ range, step, days, waits, plan }).map((bucket) => ({
      from: bucket.from,
      to: bucket.to,
      letters: lettersOf(bucket.numbers),
      plan: bucket.plan,
      replied: bucket.numbers.replied,
      deals: bucket.numbers.deals,
      moneyCents: bucket.numbers.money,
    })),
    scores: scores.map(({ key, level }) => {
      const { text, note } = scoreText(key, facts);
      return {
        key,
        title: SCORE_TITLES[key],
        text,
        ...(level === undefined ? { note } : { level }),
      };
    }),
    ...(focus === undefined
      ? {}
      : { focus: { title: SCORE_TITLES[focus], text: FOCUS_TEXTS[focus] } }),
    ...(group
      ? {
          people: work.map((one) => {
            const { days: _days, ...own } = factsOf([one], range, today);
            const level = workScores(own).find((score) => score.key === 'letters')?.level;
            return {
              code: one.person.code,
              name: one.person.name,
              letters: lettersOf(own.numbers),
              plan: own.plan,
              ...(level === undefined ? {} : { level }),
              replied: own.numbers.replied,
              deals: own.numbers.deals,
              moneyCents: own.numbers.money,
            };
          }),
        }
      : {}),
    ...(query.code === OWNER_CODE ? {} : { payouts: await payoutsOf(database, chosen, range) }),
    mailboxes: work.flatMap((one) =>
      one.mailboxes.map(({ code, active, firstSentOn }) => ({
        code,
        active,
        cap: mailboxDailyCap(firstSentOn, today),
        ...(firstSentOn === undefined ? {} : { firstSentOn }),
      })),
    ),
  };
}

/** What is weakest now, by the rules of the card. */
export interface WeekFocus {
  readonly title: string;
  /** The number itself. */
  readonly text: string;
  readonly advice: string;
}

/**
 * The weakest number of the last seven finished days of everyone who writes letters, for the
 * weekly improvement (D-117); none when nothing is below «хорошо» or there is too little to judge.
 */
export async function weekFocus(
  database: Database,
  nowMs: number,
  reader: Actor,
): Promise<WeekFocus | undefined> {
  const now = toTimestamp(new Date(nowMs));
  const today = lettersDay(now);
  const range = { from: addDays(today, -7), to: addDays(today, -1) };
  const mailboxes = await database.repositories.outreachMailboxes.listAll();
  const sellers = new Map(mailboxes.map(({ seller }) => [actorKey(seller), seller]));
  const work = await Promise.all(
    [...sellers.values()].map((seller) =>
      workOf(database, seller, { from: range.from, now, waitsFrom: range.from }, reader),
    ),
  );
  const facts = factsOf(work, range, today);
  const key = workFocus(workScores(facts));
  if (key === undefined) return undefined;
  return { title: SCORE_TITLES[key], text: scoreText(key, facts).text, advice: FOCUS_TEXTS[key] };
}
