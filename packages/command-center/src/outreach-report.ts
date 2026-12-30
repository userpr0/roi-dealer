import type {
  AnswerKind,
  AnswerKindCount,
  Database,
  IntroResult,
  OutreachCut,
  OutreachCutRow,
  OutreachNumbers,
} from '@roi-dealer/database';
import {
  addDays,
  answerSpeed,
  BOOKING_TEST_COMPANIES,
  bookingTest,
  CHAIN_ALARM_COMPANIES,
  CHAIN_ALARM_REPLY_SHARE,
  chainAlarms,
  formatUsd,
  INTRO_FIXED_CENTS,
  INTRO_MIN_CENTS,
  lettersDay,
  mailboxDailyCap,
  replyWait,
  toTimestamp,
  usd,
  type Actor,
  type AnswerSpeed,
  type CalendarDay,
  type CompanyStatus,
  type ReasonGroup,
  type Timestamp,
} from '@roi-dealer/domain';
import { chainsFinishedBefore, OUTREACH_GUARD } from '@roi-dealer/outreach';
import { areaLabel, COMPANY_STATUS_LABELS, nicheLabel } from './companies.js';
import { formatKyivDate } from './kyiv-time.js';
import { waitText } from './outreach-marks.js';

/*
 * The letters in numbers (phase 44 part 2b, step 2b-3b; D-073, D-086, D-100): /outreach for the
 * owner — the week and all time, who waits for an answer, the mailboxes, the cuts, the two tests —
 * the Monday lines and the early alarm of a niche or a letter's version. Numbers and codes only,
 * from the database, never AI; the owner decides.
 */

const DAY_MS = 86_400_000;
const WEEK_DAYS = 7;
/** Rows of a cut, so the report always fits one message of Telegram. */
const MAX_ROWS: Readonly<Record<OutreachCut, number>> = {
  niche: 6,
  area: 9,
  template: 4,
  mailbox: 6,
  seller: 4,
};
const MAX_WAITING = 5;
const MAX_MAILBOXES = 8;

const iso = (ms: number): Timestamp => toTimestamp(new Date(ms));

/** «2,5 %» */
export function sharePercent(part: number, whole: number): string {
  const value = whole === 0 ? 0 : (part / whole) * 100;
  return `${(Math.round(value * 10) / 10).toString().replace('.', ',')} %`;
}

export const PAUSE_LABELS = {
  bounces: 'возвраты писем',
  complaint: 'жалоба на спам',
  owner: 'поставили вы',
} as const;

/** `write-outreach@2` as people call it: the letter's version. */
function templateLabel(template: string): string {
  const version = /@(\d+)$/.exec(template)?.[1];
  return version === undefined ? template : `версия ${version}`;
}

export function cutLabel(row: Pick<OutreachCutRow, 'cut' | 'key'>): string {
  switch (row.cut) {
    case 'niche':
      return nicheLabel(row.key);
    case 'area':
      return areaLabel(row.key);
    case 'template':
      return templateLabel(row.key);
    case 'seller':
      return row.key.startsWith('owner:') ? 'вы' : row.key.slice(row.key.indexOf(':') + 1);
    case 'mailbox':
      return row.key;
  }
}

export const CUT_TITLES: Readonly<Record<OutreachCut, string>> = {
  niche: 'Ниши',
  area: 'Районы',
  template: 'Версии письма',
  mailbox: 'Ящики',
  seller: 'Продавцы',
};

/** A cut worth showing: sellers and mailboxes only when there is something to compare. */
function cutLines(cuts: readonly OutreachCutRow[]): string[] {
  const lines: string[] = [];
  for (const cut of ['niche', 'area', 'template', 'mailbox', 'seller'] as const) {
    const rows = cuts.filter((row) => row.cut === cut);
    if (rows.length === 0 || ((cut === 'mailbox' || cut === 'seller') && rows.length < 2)) continue;
    lines.push('', `${CUT_TITLES[cut]}:`);
    for (const row of rows.slice(0, MAX_ROWS[cut])) {
      lines.push(
        `• ${cutLabel(row)}: ${String(row.written)} → ${String(row.replied)} (${sharePercent(row.replied, row.written)}) → ${String(row.interested)} → ${String(row.deals)}`,
      );
    }
    if (rows.length > MAX_ROWS[cut]) {
      lines.push(`• и ещё ${String(rows.length - MAX_ROWS[cut])}`);
    }
  }
  return lines.length === 0
    ? []
    : ['', 'Дальше: написали компаний → ответили → с интересом → сделки', ...lines.slice(1)];
}

export const lettersSent = (numbers: OutreachNumbers): number =>
  numbers.sent[0] + numbers.sent[1] + numbers.sent[2];

function numbersLines(title: string, numbers: OutreachNumbers): string[] {
  return [
    `${title}: писем ${String(lettersSent(numbers))} (первых ${String(numbers.sent[0])}, вторых ${String(numbers.sent[1])}, третьих ${String(numbers.sent[2])})`,
    `  ответили компаний ${String(numbers.replied)} · с интересом ${String(numbers.interested)} · сделки ${String(numbers.deals)} · вернулось ${String(numbers.returned)} · жалобы ${String(numbers.complaints)} · ваших ответов ${String(numbers.answers)}`,
  ];
}

/** What the companies answered, in the owner's words. */
const ANSWER_LABELS: Readonly<Record<AnswerKind, string>> = {
  question: 'спрашивают',
  interested: 'интересно',
  later: 'позже',
  other: 'другое',
  not_interested: 'отказ',
  stop: '«не пишите»',
  complaint: 'жалоба',
  auto_reply: 'автоответ',
};

/** The answers of a week by kind and how fast we answered; nothing while nobody wrote. */
export function answersLines(kinds: readonly AnswerKindCount[], speed: AnswerSpeed): string[] {
  const { inTime, medianMinutes, total } = speed;
  return [
    ...(kinds.length === 0
      ? []
      : [
          `  что отвечают: ${kinds.map(({ kind, companies }) => `${ANSWER_LABELS[kind]} ${String(companies)}`).join(' · ')}`,
        ]),
    ...(total === 0
      ? []
      : [
          `  ⏱ за час ответили ${String(inTime)} из ${String(total)}${medianMinutes === undefined ? '' : `, обычно через ${waitText(medianMinutes)}`}`,
        ]),
  ];
}

/** The two reasons to write among companies without online booking (D-100). */
export function bookingLines(booking: ReasonGroup, usual: ReasonGroup): string[] {
  if (booking.finished + usual.finished === 0) return [];
  const test = bookingTest(booking, usual);
  const likely = `${String(Math.round(test.bookingBetter * 100))} %`;
  const group = (label: string, item: ReasonGroup): string =>
    `• ${label}: ${String(item.replied)} из ${String(item.finished)} (${sharePercent(item.replied, item.finished)})`;
  const verdict = {
    running: `Итог — после ${String(BOOKING_TEST_COMPANIES)} компаний, прошли пока ${String(test.finished)}.`,
    booking: `Итог: на «запись» отвечают чаще — вероятность ${likely}. Решаете вы: оставить её всем — напишите Claude.`,
    usual: `Итог: обычный повод лучше — «запись» выигрывает с вероятностью ${likely}. Решаете вы: убрать «запись» — напишите Claude.`,
    unclear: `Итог: разница может быть случайной («запись» лучше с вероятностью ${likely}). Решаете вы.`,
  }[test.state];
  return [
    '',
    'Повод письма — компании без онлайн-записи, ответили:',
    group('запись через Google', booking),
    group('обычный повод', usual),
    verdict,
  ];
}

export interface OutreachAlarm {
  readonly by: 'niche' | 'template';
  readonly key: string;
  readonly finished: number;
  readonly replied: number;
}

/**
 * Niches and versions of the letter with too few replies (D-086): fewer than 2 % of the companies
 * after 300 finished chains.
 */
export async function outreachAlarms(
  database: Pick<Database, 'outreach'>,
  at: Timestamp,
): Promise<OutreachAlarm[]> {
  const stats = await database.outreach.replyStats(chainsFinishedBefore(at), OUTREACH_GUARD);
  return (['niche', 'template'] as const).flatMap((by) => {
    const groups = new Map<string, { finished: number; replied: number }>();
    for (const row of stats) {
      const group = groups.get(row[by]) ?? { finished: 0, replied: 0 };
      group.finished += row.finished;
      group.replied += row.replied;
      groups.set(row[by], group);
    }
    return chainAlarms([...groups].map(([key, group]) => ({ key, ...group }))).map((alarm) => ({
      by,
      ...alarm,
    }));
  });
}

export const alarmName = (alarm: OutreachAlarm): string =>
  alarm.by === 'niche' ? `ниша «${nicheLabel(alarm.key)}»` : `письмо, ${templateLabel(alarm.key)}`;

/** One notice per alarm and per 300 more companies: the key of its command. */
export function alarmKey(alarm: OutreachAlarm): string {
  const key = alarm.key.replace(/[^A-Za-z0-9._-]+/g, '-');
  const round = Math.floor(alarm.finished / CHAIN_ALARM_COMPANIES);
  return `chain-alarm-${alarm.by}-${key}-${String(round)}`;
}

export function alarmText(alarm: OutreachAlarm): string {
  return [
    `🔔 Мало ответов на письма: ${alarmName(alarm)}`,
    `Всю цепочку прошли ${String(alarm.finished)} компаний, ответили ${String(alarm.replied)} — ${sharePercent(alarm.replied, alarm.finished)}. Граница — ${sharePercent(CHAIN_ALARM_REPLY_SHARE, 1)}.`,
    alarm.by === 'niche'
      ? 'Пора менять предложение или нишу. Напишите Claude: «разбери нишу» — он сравнит находки, письма и правки. Цифры — /outreach.'
      : 'Пора менять письмо. Напишите Claude: «разбери письма» — он сравнит версии и правки. Цифры — /outreach.',
  ].join('\n');
}

/** A mailbox today: how many letters it sent and how many it may. */
export interface MailboxToday {
  readonly code: string;
  readonly active: boolean;
  /** Why it stands still. */
  readonly pause?: string | undefined;
  readonly sentToday: number;
  readonly cap: number;
}

/** The letters in numbers: what /outreach writes and the panel shows. */
export interface OutreachReport {
  /** The clients' day. */
  readonly today: CalendarDay;
  /** The length of `week`. */
  readonly days: number;
  readonly week: OutreachNumbers;
  /** What the companies answered in the week, and how fast they got our answers. */
  readonly answers: { readonly kinds: readonly AnswerKindCount[]; readonly speed: AnswerSpeed };
  readonly all: OutreachNumbers;
  readonly companies: readonly { readonly status: CompanyStatus; readonly count: number }[];
  /** Companies that wait for an answer, the longest wait first. */
  readonly waiting: readonly {
    readonly companyCode: string;
    readonly minutes?: number | undefined;
  }[];
  readonly mailboxes: readonly MailboxToday[];
  readonly cuts: readonly OutreachCutRow[];
  readonly reasons: { readonly booking: ReasonGroup; readonly usual: ReasonGroup };
  readonly prices: readonly IntroResult[];
  readonly alarms: readonly OutreachAlarm[];
}

const IN_WORK = ['queued', 'contacted', 'replied', 'won', 'lost', 'do_not_contact'] as const;

/** How fast all sellers together answered the clients of the last week. */
async function weekSpeed(
  database: Database,
  sellers: readonly Actor[],
  owner: Actor,
  now: Timestamp,
): Promise<AnswerSpeed> {
  const today = lettersDay(now);
  const range = { from: addDays(today, 1 - WEEK_DAYS), to: today };
  const people = new Map(sellers.map((seller) => [`${seller.type}:${seller.id}`, seller]));
  const waits = await Promise.all(
    [...people.values()].map((seller) => database.workStats.waits(seller, range, now, owner)),
  );
  return answerSpeed(waits.flat());
}

export async function outreachReport(
  database: Database,
  owner: Actor,
  nowMs: number,
): Promise<OutreachReport> {
  const now = iso(nowMs);
  const until = iso(nowMs + 1);
  const today = lettersDay(now);
  const results = database.outreachResults;
  const lastWeek = { from: iso(nowMs - WEEK_DAYS * DAY_MS), to: until };
  const [week, kinds, all, counts, waiting, cuts, reasons, prices, alarms, boxes] =
    await Promise.all([
      results.numbers(lastWeek, owner),
      results.answerKinds(lastWeek, owner),
      results.numbers({ from: iso(0), to: until }, owner),
      database.companies.counts(owner),
      results.conversations({ by: 'waiting' }, 100, owner),
      results.cuts(owner),
      results.bookingReasons(chainsFinishedBefore(now), owner),
      results.introResults(owner),
      outreachAlarms(database, now),
      database.repositories.outreachMailboxes.listAll(),
    ]);
  const mailboxes: MailboxToday[] = [];
  for (const mailbox of boxes) {
    const day = await database.outreach.mailboxDay(mailbox.id, today, owner);
    const active = mailbox.status === 'active';
    mailboxes.push({
      code: mailbox.code,
      active,
      ...(active ? {} : { pause: PAUSE_LABELS[mailbox.pauseReason ?? 'owner'] }),
      sentToday: day.sentToday,
      cap: mailboxDailyCap(day.firstSentOn, today),
    });
  }
  return {
    today,
    days: WEEK_DAYS,
    week,
    answers: {
      kinds,
      speed: await weekSpeed(
        database,
        boxes.map((mailbox) => mailbox.seller),
        owner,
        now,
      ),
    },
    all,
    companies: IN_WORK.map((status) => ({
      status,
      count: counts.filter((row) => row.status === status).reduce((sum, row) => sum + row.count, 0),
    })),
    waiting: waiting.map((item) => ({
      companyCode: item.companyCode,
      ...(item.answeredAt === undefined
        ? {}
        : { minutes: replyWait(item.answeredAt, now).minutes }),
    })),
    mailboxes,
    cuts,
    reasons,
    prices,
    alarms,
  };
}

/** The introductory price of a letter as people say it. */
export function introVariantLabel(variant: IntroResult['variant']): string {
  const price = (cents: number): string => `$${String(cents / 100)}`;
  return variant === 'fixed'
    ? `ровно ${price(INTRO_FIXED_CENTS)}`
    : `сколько хочет, от ${price(INTRO_MIN_CENTS)}`;
}

/** /outreach: the letters in numbers. */
export async function outreachText(
  database: Database,
  owner: Actor,
  nowMs: number,
): Promise<string> {
  const report = await outreachReport(database, owner, nowMs);
  const { mailboxes, waiting, alarms, prices, reasons } = report;
  if (lettersSent(report.all) === 0) {
    return [
      '📊 Писем компаниям ещё не было.',
      mailboxes.length === 0
        ? 'Начало: /signature — подпись, /mailbox add — ящик, потом /queue — первые письма.'
        : 'Черновики ждут в /queue.',
    ].join('\n');
  }
  const inWork = report.companies
    .map((item) => `${COMPANY_STATUS_LABELS[item.status]} ${String(item.count)}`)
    .join(' · ');
  return [
    `📊 Письма компаниям · ${formatKyivDate(nowMs)}`,
    ...numbersLines(`За ${String(WEEK_DAYS)} дней`, report.week),
    ...answersLines(report.answers.kinds, report.answers.speed),
    ...numbersLines('За всё время', report.all),
    `Компании: ${inWork}`,
    ...(alarms.length === 0
      ? []
      : [
          '',
          ...alarms.map(
            (alarm) =>
              `🔔 Мало ответов: ${alarmName(alarm)} — ${sharePercent(alarm.replied, alarm.finished)} из ${String(alarm.finished)}`,
          ),
        ]),
    '',
    waiting.length === 0
      ? '💬 Ответа никто не ждёт.'
      : `💬 Ждут ответа ${String(waiting.length)}: ${waiting
          .slice(0, MAX_WAITING)
          .map((item) =>
            item.minutes === undefined
              ? item.companyCode
              : `${item.companyCode} — ${waitText(item.minutes)}`,
          )
          .join(', ')}${waiting.length > MAX_WAITING ? '…' : ''} → /reply`,
    '📫 Ящики:',
    ...mailboxes
      .slice(0, MAX_MAILBOXES)
      .map((mailbox) =>
        mailbox.active
          ? `• ${mailbox.code}: работает, сегодня ${String(mailbox.sentToday)} из ${String(mailbox.cap)}`
          : `• ${mailbox.code}: на паузе (${mailbox.pause ?? PAUSE_LABELS.owner})`,
      ),
    ...(mailboxes.length > MAX_MAILBOXES
      ? [`• и ещё ${String(mailboxes.length - MAX_MAILBOXES)}`]
      : []),
    ...cutLines(report.cuts),
    ...bookingLines(reasons.booking, reasons.usual),
    ...(prices.length === 0
      ? []
      : [
          '',
          'Первая работа — две цены (написали → сделки → деньги):',
          ...prices.map(
            (row) =>
              `• ${introVariantLabel(row.variant)}: ${String(row.written)} → ${String(row.deals)} → ${formatUsd(usd(row.moneyCents))}`,
          ),
        ]),
  ].join('\n');
}

/** The letters in the Monday review: the week and the spam rate; the corrections — `improvement.ts`. */
export async function outreachWeekLines(database: Database, nowMs: number): Promise<string[]> {
  if ((await database.repositories.outreachMailboxes.listAll()).length === 0) return [];
  const week = await database.outreachResults.numbers(
    { from: iso(nowMs - WEEK_DAYS * DAY_MS), to: iso(nowMs + 1) },
    OUTREACH_GUARD,
  );
  return [
    `✉️ Письма недели: отправлено ${String(lettersSent(week))}, ответили ${String(week.replied)}, сделки ${String(week.deals)} → /outreach`,
    '📬 Раз в неделю: postmaster.google.com → Spam rate должен быть ниже 0,1 %. Пока писем мало, там пусто — это нормально.',
  ];
}
