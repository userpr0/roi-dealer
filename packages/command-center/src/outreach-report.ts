import type { Database, OutreachCut, OutreachCutRow, OutreachNumbers } from '@roi-dealer/database';
import {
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
  type CompanyStatus,
  type ReasonGroup,
  type Timestamp,
} from '@roi-dealer/domain';
import { chainsFinishedBefore, OUTREACH_GUARD } from '@roi-dealer/outreach';
import { areaLabel, COMPANY_STATUS_LABELS, nicheLabel } from './companies.js';
import { formatKyivDate } from './kyiv-time.js';
import { waitText } from './outreach-outcomes.js';
import { EDIT_REASON_LABELS } from './outreach-queue.js';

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

const PAUSE_LABELS = {
  bounces: 'возвраты писем',
  complaint: 'жалоба на спам',
  owner: 'поставили вы',
} as const;

/** `write-outreach@2` as people call it: the letter's version. */
function templateLabel(template: string): string {
  const version = /@(\d+)$/.exec(template)?.[1];
  return version === undefined ? template : `версия ${version}`;
}

function cutLabel(row: Pick<OutreachCutRow, 'cut' | 'key'>): string {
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

const CUT_TITLES: Readonly<Record<OutreachCut, string>> = {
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

const total = (numbers: OutreachNumbers): number =>
  numbers.sent[0] + numbers.sent[1] + numbers.sent[2];

function numbersLines(title: string, numbers: OutreachNumbers): string[] {
  return [
    `${title}: писем ${String(total(numbers))} (первых ${String(numbers.sent[0])}, вторых ${String(numbers.sent[1])}, третьих ${String(numbers.sent[2])})`,
    `  ответили компаний ${String(numbers.replied)} · с интересом ${String(numbers.interested)} · сделки ${String(numbers.deals)} · вернулось ${String(numbers.returned)} · жалобы ${String(numbers.complaints)} · ваших ответов ${String(numbers.answers)}`,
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

const alarmName = (alarm: OutreachAlarm): string =>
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

/** /outreach: the letters in numbers. */
export async function outreachText(
  database: Database,
  owner: Actor,
  nowMs: number,
): Promise<string> {
  const now = iso(nowMs);
  const until = iso(nowMs + 1);
  const results = database.outreachResults;
  const all = await results.numbers({ from: iso(0), to: until }, owner);
  const mailboxes = await database.repositories.outreachMailboxes.listAll();
  if (total(all) === 0) {
    return [
      '📊 Писем компаниям ещё не было.',
      mailboxes.length === 0
        ? 'Начало: /signature — подпись, /mailbox add — ящик, потом /queue — первые письма.'
        : 'Черновики ждут в /queue.',
    ].join('\n');
  }
  const [week, counts, waiting, cuts, reasons, prices, alarms] = await Promise.all([
    results.numbers({ from: iso(nowMs - WEEK_DAYS * DAY_MS), to: until }, owner),
    database.companies.counts(owner),
    results.conversations({ by: 'waiting' }, 100, owner),
    results.cuts(owner),
    results.bookingReasons(chainsFinishedBefore(now), owner),
    results.introResults(owner),
    outreachAlarms(database, now),
  ]);
  const inWork = (['queued', 'contacted', 'replied', 'won', 'lost', 'do_not_contact'] as const)
    .map((status: CompanyStatus) => {
      const count = counts
        .filter((row) => row.status === status)
        .reduce((sum, row) => sum + row.count, 0);
      return `${COMPANY_STATUS_LABELS[status]} ${String(count)}`;
    })
    .join(' · ');

  const today = lettersDay(now);
  const boxes: string[] = [];
  for (const mailbox of mailboxes.slice(0, MAX_MAILBOXES)) {
    const day = await database.outreach.mailboxDay(mailbox.id, today, owner);
    boxes.push(
      mailbox.status === 'active'
        ? `• ${mailbox.code}: работает, сегодня ${String(day.sentToday)} из ${String(mailboxDailyCap(day.firstSentOn, today))}`
        : `• ${mailbox.code}: на паузе (${PAUSE_LABELS[mailbox.pauseReason ?? 'owner']})`,
    );
  }
  const price = (cents: number): string => `$${String(cents / 100)}`;
  return [
    `📊 Письма компаниям · ${formatKyivDate(nowMs)}`,
    ...numbersLines(`За ${String(WEEK_DAYS)} дней`, week),
    ...numbersLines('За всё время', all),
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
            item.answeredAt === undefined
              ? item.companyCode
              : `${item.companyCode} — ${waitText(replyWait(item.answeredAt, now).minutes)}`,
          )
          .join(', ')}${waiting.length > MAX_WAITING ? '…' : ''} → /reply`,
    '📫 Ящики:',
    ...boxes,
    ...(mailboxes.length > MAX_MAILBOXES
      ? [`• и ещё ${String(mailboxes.length - MAX_MAILBOXES)}`]
      : []),
    ...cutLines(cuts),
    ...bookingLines(reasons.booking, reasons.usual),
    ...(prices.length === 0
      ? []
      : [
          '',
          'Первая работа — две цены (написали → сделки → деньги):',
          ...prices.map(
            (row) =>
              `• ${row.variant === 'fixed' ? `ровно ${price(INTRO_FIXED_CENTS)}` : `сколько хочет, от ${price(INTRO_MIN_CENTS)}`}: ${String(row.written)} → ${String(row.deals)} → ${formatUsd(usd(row.moneyCents))}`,
          ),
        ]),
  ].join('\n');
}

/** The letters in the Monday review: the week, why people changed letters, the spam rate. */
export async function outreachWeekLines(database: Database, nowMs: number): Promise<string[]> {
  if ((await database.repositories.outreachMailboxes.listAll()).length === 0) return [];
  const period = { from: iso(nowMs - WEEK_DAYS * DAY_MS), to: iso(nowMs + 1) };
  const [week, edits] = await Promise.all([
    database.outreachResults.numbers(period, OUTREACH_GUARD),
    database.outreachResults.editStats(period, OUTREACH_GUARD),
  ]);
  const [top] = edits.reasons;
  return [
    `✉️ Письма недели: отправлено ${String(total(week))}, ответили ${String(week.replied)}, сделки ${String(week.deals)} → /outreach`,
    top === undefined
      ? '✏️ Правки недели: писем никто не менял.'
      : `✏️ Правки недели: писем ${String(edits.changed)} (отправлено ${String(edits.sent)}); чаще всего — «${EDIT_REASON_LABELS[top.reason]}» (${String(top.count)})`,
    '📬 Раз в неделю: postmaster.google.com → Spam rate должен быть ниже 0,1 %. Пока писем мало, там пусто — это нормально.',
  ];
}
