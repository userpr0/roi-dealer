import type { Database } from '@roi-dealer/database';
import {
  addDays,
  approvalRoom,
  formatUsd,
  isBusinessDay,
  lettersDay,
  lettersOf,
  plannedLetters,
  planProgress,
  replyWait,
  stepStart,
  sumWork,
  timestampMs,
  toTimestamp,
  usd,
  type Actor,
  type CompanyId,
  type PlanProgress,
  type ReplyWait,
  type Timestamp,
  type WorkNumbers,
} from '@roi-dealer/domain';
import { monthReport } from '@roi-dealer/economics';
import {
  callbackButton,
  type CallbackContext,
  type CommandContext,
  type InlineKeyboard,
} from '@roi-dealer/telegram';
import { decidableRequests } from './approvals.js';
import { listOpenWorks } from './clients.js';
import { nicheLabel } from './companies.js';
import { actorKey } from './confirmations.js';
import { DAY_PREFIX, nextThingButton } from './day-button.js';
import { loadAutomationControl } from './kill-switch.js';
import { formatKyivDay, kyivTimeToday, nextKyivTime } from './kyiv-time.js';
import type { ChatMessage } from './letter-variants.js';
import {
  answersUnseen,
  deskState,
  deskWorks,
  isConnected,
  mailboxRooms,
  placesLeft,
  type MailboxRoom,
} from './mail-desk-state.js';
import { reviewCount } from './opportunity-cards.js';
import { WAIT_MARKS, waitText } from './outreach-marks.js';
import { stageGoal, type PanelSnapshot } from './panel.js';
import { readyNow, todoCard, type TodoLine } from './todo.js';

/*
 * /day — «Мой день» (phase 40, items 25 and 26; D-104, D-112; step 2b-3c): what to do now, the
 * closest money first — clients who wait, deals and work, the letters of the day, decisions, the
 * owner's open items — and under it the plan of the week and the month. «▶️ Следующее дело» opens
 * the first of them with its own buttons, «⏭ Другое дело» sets it aside for a while. The list is
 * what the system sees itself: a sent letter or an answer leaves it without a mark. Numbers come
 * from the database and are counted by code, never by AI. It changes nothing: every card it opens
 * asks for its own confirmation. A team member (phase 40) sees only the clients, the letters and
 * the plan: decisions, open items and money are the owner's.
 */

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** Letters go out from 15:00 in Kyiv: it is morning in New York. */
export const LETTERS_HOUR = 15;
/** What is set aside till tomorrow comes back with the morning. */
const MORNING_HOUR = 6;
/** Answers to a letter come within two weeks. */
const ANSWERS_COME_DAYS = 14;
const MAX_WAITING = 100;
const MAX_READY = 200;
const MAX_ASIDE = 200;

export interface DayLetters {
  readonly mailboxes: number;
  /** Mailboxes that may send now. */
  readonly active: number;
  readonly sent: number;
  /** Letters the person approved: they leave by themselves in the clients' working hours. */
  readonly approved: number;
  /** What the working mailboxes may send today, and what of it is left. */
  readonly cap: number;
  readonly left: number;
  /** Letters that may get their «Отправить» right now: a connected mailbox takes them at any hour. */
  readonly open: number;
  /** Drafts for today, and the second and third letters among them. */
  readonly ready: number;
  readonly repeated: number;
}

/** What only the owner sees. */
export interface DayCompany {
  /** Works that wait for the contract and the prepayment. */
  readonly bills: number;
  /** Works in progress, and how long the oldest of them lasts. */
  readonly works: number;
  readonly oldestWorkDays: number;
  readonly decisions: number;
  readonly goal: PanelSnapshot['goal'];
}

export interface DayFacts {
  readonly nowMs: number;
  readonly paused: boolean;
  /** The clients work today, and their morning has come. */
  readonly workingDay: boolean;
  readonly lettersTime: boolean;
  /** The longest wait first. */
  readonly waiting: readonly {
    readonly companyId: CompanyId;
    readonly code: string;
    readonly niche: string;
    readonly wait?: ReplyWait | undefined;
  }[];
  /** Letters of the last two weeks may have answers the bot does not know of yet. */
  readonly answersMayCome: boolean;
  readonly letters: DayLetters;
  readonly today: WorkNumbers;
  readonly month: WorkNumbers;
  readonly weekPlan: PlanProgress;
  readonly monthPlan: PlanProgress;
  readonly company?: DayCompany | undefined;
}

async function companyFacts(database: Database, now: Timestamp): Promise<DayCompany> {
  const nowMs = timestampMs(now);
  const [open, requests, opportunities, month] = await Promise.all([
    listOpenWorks(database),
    decidableRequests(database.repositories, now),
    reviewCount(database.repositories),
    monthReport(database, nowMs),
  ]);
  const active = open.filter(({ work }) => work.status === 'active');
  const oldest = Math.min(nowMs, ...active.map(({ work }) => timestampMs(work.updatedAt)));
  return {
    bills: open.length - active.length,
    works: active.length,
    oldestWorkDays: Math.floor((nowMs - oldest) / DAY_MS),
    decisions: requests.length + opportunities,
    goal: stageGoal(month, now),
  };
}

/** The person's day as the database knows it: nothing outside is asked. */
export async function dayFacts(
  database: Database,
  person: Actor,
  nowMs: number,
): Promise<DayFacts> {
  const now = toTimestamp(new Date(nowMs));
  const today = lettersDay(now);
  const month = stepStart(today, 'month');
  const { workStats } = database;
  const [from = today] = [
    addDays(today, -ANSWERS_COME_DAYS),
    stepStart(today, 'week'),
    month,
  ].sort();
  const [control, waiting, rooms, desk, ready, days, mailboxes, queue, company] = await Promise.all(
    [
      loadAutomationControl(database.repositories),
      database.outreachResults.conversations({ by: 'waiting' }, MAX_WAITING, person),
      mailboxRooms(database, person, today),
      deskState(database),
      database.outreach.queue(person, today, MAX_READY, person),
      workStats.days(person, { from, to: today }, person),
      workStats.mailboxes(person, person),
      workStats.queue(person, person),
      person.type === 'owner' ? companyFacts(database, now) : undefined,
    ],
  );
  const plan = (day: string): number => plannedLetters(day, today, mailboxes, queue);
  const working = rooms.filter((room) => room.mailbox.status === 'active');
  const since = addDays(today, -ANSWERS_COME_DAYS);
  const lettersTime = isBusinessDay(today) && nowMs >= kyivTimeToday(nowMs, LETTERS_HOUR);
  const openIn = (room: MailboxRoom): number => {
    if (isConnected(room.mailbox) && deskWorks(desk)) return approvalRoom(room.load, now);
    return lettersTime ? placesLeft(room) : 0;
  };
  return {
    nowMs,
    paused: control.status === 'paused',
    workingDay: isBusinessDay(today),
    lettersTime,
    waiting: waiting
      // An approved answer leaves within seconds: the next press must not bring its company again.
      .filter((item) => !(item.answerLeaves && deskWorks(desk)))
      .map((item) => ({
        companyId: item.companyId,
        code: item.companyCode,
        niche: item.niche,
        ...(item.answeredAt === undefined ? {} : { wait: replyWait(item.answeredAt, now) }),
      })),
    answersMayCome:
      answersUnseen(rooms, desk) &&
      lettersOf(sumWork(days.filter((item) => item.day >= since))) > 0,
    letters: {
      mailboxes: rooms.length,
      active: working.length,
      sent: rooms.reduce((sum, room) => sum + room.load.sentToday, 0),
      approved: rooms.reduce((sum, room) => sum + room.load.approved, 0),
      cap: working.reduce((sum, room) => sum + room.cap, 0),
      left: working.reduce((sum, room) => sum + placesLeft(room), 0),
      open: working.reduce((sum, room) => sum + openIn(room), 0),
      ready: ready.length,
      repeated: ready.filter((item) => item.step > 1).length,
    },
    today: sumWork(days.filter((item) => item.day === today)),
    month: sumWork(days.filter((item) => item.day >= month)),
    weekPlan: planProgress('week', today, days, plan),
    monthPlan: planProgress('month', today, days, plan),
    ...(company === undefined ? {} : { company }),
  };
}

// ---------------------------------------------------------------- the things to do

/** Something to do now. Its key stands in the button that sets it aside. */
type DayThing = { readonly key: string; readonly title: string } & (
  | { readonly kind: 'client'; readonly companyId: CompanyId }
  | { readonly kind: 'mail' | 'works' | 'letters' | 'decisions' }
  | { readonly kind: 'todo'; readonly line: TodoLine }
);

/** Letters a press lets out right now. */
const lettersNow = ({ letters }: DayFacts): number => Math.min(letters.open, letters.ready);

/**
 * The closest money first: a client who waits, an answer the bot does not know of yet, a deal and
 * the work, the letters of the day, then decisions. The owner's open items come after them.
 */
export function dayThings(facts: DayFacts): DayThing[] {
  const { company, waiting } = facts;
  const letters = lettersNow(facts);
  return [
    ...waiting.map(({ companyId, code, niche, wait }) => ({
      kind: 'client' as const,
      key: `c:${String(companyId)}`,
      title: `ответить ${code} · ${nicheLabel(niche)}${
        wait === undefined ? '' : ` — ждёт ${waitText(wait.minutes)}`
      }`,
      companyId,
    })),
    // Only a person sees a new answer in a mailbox the system does not read (step 2b-4).
    ...(facts.answersMayCome
      ? [{ kind: 'mail' as const, key: 'm', title: 'почта писем — нет ли новых ответов' }]
      : []),
    ...(company !== undefined && company.bills + company.works > 0
      ? [{ kind: 'works' as const, key: 'w', title: 'клиенты: договор, оплата, работа' }]
      : []),
    ...(letters === 0
      ? []
      : [{ kind: 'letters' as const, key: 'l', title: `письма — ещё ${String(letters)}` }]),
    ...(company !== undefined && company.decisions > 0
      ? [
          {
            kind: 'decisions' as const,
            key: 'd',
            title: `решения — ${String(company.decisions)}`,
          },
        ]
      : []),
  ];
}

const todoThings = (lines: readonly TodoLine[]): DayThing[] =>
  readyNow(lines).map((line) => ({
    kind: 'todo',
    key: `t:${line.item.key}`,
    title: line.item.short,
    line,
  }));

// ---------------------------------------------------------------- the text

function waitingLine(waiting: DayFacts['waiting']): string[] {
  const [first] = waiting;
  if (first === undefined) return [];
  const longest = first.wait === undefined ? '' : `, дольше всех ${waitText(first.wait.minutes)}`;
  return [
    `${WAIT_MARKS[first.wait?.level ?? 'ok']} Ждут вашего ответа: ${String(waiting.length)}${longest} → /reply`,
  ];
}

function worksLine({ bills, oldestWorkDays, works }: DayCompany): string[] {
  const parts = [
    ...(bills === 0 ? [] : [`договор и предоплата — ${String(bills)}`]),
    ...(works === 0
      ? []
      : [
          `в работе — ${String(works)}${oldestWorkDays === 0 ? '' : `, дольше всех ${String(oldestWorkDays)} дн.`}`,
        ]),
  ];
  return parts.length === 0 ? [] : [`🧾 Клиенты: ${parts.join(' · ')} → /clients`];
}

function lettersLine({ letters, lettersTime, workingDay }: DayFacts): string[] {
  const { active, approved, cap, left, mailboxes, open, ready, repeated, sent } = letters;
  // Without a mailbox the open items say what to do first.
  if (mailboxes === 0) return [];
  if (active === 0) return ['⏸ Письма: ящики на паузе → /mailbox'];
  const waiting = approved === 0 ? '' : `, ждут отправки ${String(approved)}`;
  if (!workingDay && open === 0) {
    return [`💤 Письма: у клиентов выходной, сегодня не пишем${waiting}`];
  }
  const done = `${workingDay ? `${String(sent)} из ${String(cap)}` : 'у клиентов выходной'}${waiting}`;
  if (left === 0 && open === 0) return [`✅ Письма: ${done}, на сегодня всё`];
  if (ready === 0) {
    return [`✉️ Письма: ${done}, готовых пока нет — агент пишет их раз в полчаса`];
  }
  const drafts = `готово ${String(ready)}${repeated === 0 ? '' : `, из них повторных ${String(repeated)}`}`;
  if (lettersTime) return [`✉️ Письма: ${done}, ${drafts} → /queue`];
  if (open > 0) {
    return [
      `✉️ Письма: ${done}, ${drafts} → /queue: одобрите сейчас, уйдут в рабочие часы клиентов`,
    ];
  }
  return [
    `✉️ Письма: ${sent === 0 ? '' : `${done}, `}${drafts}; отправлять с ${String(LETTERS_HOUR)}:00, когда у клиентов утро`,
  ];
}

function todoText(lines: readonly TodoLine[]): string[] {
  const ready = readyNow(lines);
  const upwork = lines.some((line) => line.item.key === 'upwork' && line.state === 'done');
  return [
    ...(ready.length === 0
      ? []
      : [
          `📌 Ваши дела, можно сейчас: ${String(ready.length)} — ${ready
            .slice(0, 3)
            .map((line) => line.item.short)
            .join('; ')} → /todo`,
        ]),
    // The bot does not see Upwork (D-100): Claude looks for jobs only when the owner asks.
    ...(upwork ? ['🔎 Upwork: напишите Claude «найди заказы» — три заявки'] : []),
  ];
}

/** «🎯 Неделя: 13 из 50 писем · сегодня ещё 7, потом по 10 в день». */
export function goalLine(label: string, progress: PlanProgress): string {
  const { ahead, plan, room, sent, today } = progress;
  const missing = Math.max(0, plan - sent);
  const done = `🎯 ${label}: ${String(sent)} из ${String(plan)} писем`;
  if (missing === 0) return `${done} · план выполнен`;
  const daily =
    ahead === undefined
      ? undefined
      : `по ${ahead.least === ahead.most ? String(ahead.most) : `${String(ahead.least)}–${String(ahead.most)}`} в день`;
  const next = [
    ...(today === 0 ? [] : [`сегодня ещё ${String(today)}`]),
    ...(daily === undefined ? [] : [today === 0 ? `дальше ${daily}` : `потом ${daily}`]),
  ].join(', ');
  const lost = missing - Math.min(missing, room);
  return [
    done,
    ...(next === '' ? [] : [next]),
    // A missed day is not made up: more than the limit would lead the letters to spam.
    ...(lost === 0 ? [] : [`${String(lost)} уже не догнать: больше лимита ящики не отправляют`]),
  ].join(' · ');
}

const counted = (parts: readonly (readonly [label: string, value: number])[]): string[] =>
  parts.filter(([, value]) => value > 0).map(([label, value]) => `${label} ${String(value)}`);

const paid = (cents: number): string[] =>
  cents === 0 ? [] : [`оплатили ${formatUsd(usd(cents))}`];

function resultLines({ company, month, monthPlan, today, weekPlan }: DayFacts): string[] {
  const plans =
    monthPlan.plan === 0
      ? ['🎯 План недели и месяца начнётся с первым письмом.']
      : [
          ...(weekPlan.plan === 0 ? [] : [goalLine('Неделя', weekPlan)]),
          goalLine('Месяц', monthPlan),
        ];
  const monthly = [
    ...counted([
      ['ответили', month.replied],
      ['с интересом', month.interested],
      ['сделок', month.deals],
    ]),
    ...paid(month.money),
  ];
  const daily = [
    ...counted([
      ['писем', lettersOf(today)],
      ['ответов клиентам', today.answers],
      ['сделок', today.deals],
    ]),
    ...paid(today.money),
  ];
  return [
    ...plans,
    ...(monthly.length === 0 ? [] : [`📈 За месяц: ${monthly.join(' · ')}`]),
    ...(daily.length === 0 ? [] : [`✅ Сегодня: ${daily.join(' · ')}`]),
    ...(company === undefined
      ? []
      : [
          `💵 Чистыми в день, в среднем за месяц: ${formatUsd(usd(company.goal.perDayCents))} · цель ${formatUsd(usd(company.goal.targetPerDayCents))}`,
        ]),
  ];
}

/** Nothing is left to do now. */
function restText({ letters, lettersTime, workingDay }: DayFacts): string {
  return workingDay && !lettersTime && letters.left > 0 && letters.ready > 0
    ? `всё сделано, письма — с ${String(LETTERS_HOUR)}:00`
    : 'всё сделано';
}

export function dayText(
  facts: DayFacts,
  options: {
    /** What to do first. */
    readonly now: string;
    /** The owner's open items; absent when they were not checked. */
    readonly todo?: readonly TodoLine[] | undefined;
  },
): string {
  const { company } = facts;
  const work = [
    ...(facts.paused ? ['⏸ Автоматика на паузе: агенты и напоминания стоят → /resume'] : []),
    ...waitingLine(facts.waiting),
    ...(facts.answersMayCome
      ? ['📬 Новые ответы в почте бот пока не видит: отмечайте их в /reply']
      : []),
    ...(company === undefined ? [] : worksLine(company)),
    ...lettersLine(facts),
    ...(company === undefined || company.decisions === 0
      ? []
      : [`⚖️ Решения: ${String(company.decisions)} → /decisions`]),
    ...todoText(options.todo ?? []),
  ];
  return [
    `☀️ Мой день · ${formatKyivDay(facts.nowMs)}`,
    '',
    `👉 Сейчас: ${options.now}`,
    ...(work.length === 0 ? [] : ['', ...work]),
    '',
    ...resultLines(facts),
  ].join('\n');
}

// ---------------------------------------------------------------- the flow

export interface DayFlowDeps {
  readonly database: Database;
  readonly now: () => Timestamp;
  /** The owner now; team members with phase 40. */
  readonly person: (telegramUserId: number) => Actor;
  /** What a thing opens: the cards of the other commands, with their own buttons. */
  readonly cards: {
    readonly client: (person: Actor, companyId: CompanyId) => Promise<ChatMessage | undefined>;
    readonly letter: (person: Actor) => Promise<ChatMessage>;
    readonly works: () => Promise<ChatMessage>;
    readonly decisions: (
      reply: (text: string, keyboard?: InlineKeyboard) => Promise<void>,
    ) => Promise<void>;
  };
  /** The owner's open items, checked from outside. */
  readonly todo: () => Promise<readonly TodoLine[]>;
}

export interface DayFlow {
  readonly day: (context: CommandContext) => Promise<void>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
  /**
   * The message of 15:00 (`reply-reminders.ts`): the day without the owner's open items; none when
   * nobody waits and no letter can go out.
   */
  readonly lettersMorning: (person: Actor) => Promise<ChatMessage | undefined>;
}

/** What a person set aside and until when: the memory of the process, a restart forgets it. */
function createAside(nowMs: () => number) {
  const until = new Map<string, number>();
  const idOf = (person: Actor, key: string): string => `${actorKey(person)} ${key}`;
  return {
    has: (person: Actor, key: string): boolean => (until.get(idOf(person, key)) ?? 0) > nowMs(),
    add(person: Actor, key: string, untilMs: number): void {
      for (const [id, time] of until) if (time <= nowMs()) until.delete(id);
      const [oldest] = until.keys();
      if (until.size >= MAX_ASIDE && oldest !== undefined) until.delete(oldest);
      until.set(idOf(person, key), untilMs);
    },
    clear(person: Actor): void {
      for (const id of [...until.keys()]) if (id.startsWith(idOf(person, ''))) until.delete(id);
    },
  };
}

const dayButton = callbackButton('📋 Мой день', `${DAY_PREFIX}:v`);
const backButton = callbackButton('🔁 Вернуть отложенное', `${DAY_PREFIX}:r`);
/** These come back in an hour: a client and the evening of letters do not wait till tomorrow. */
const comesBackSoon = (key: string): boolean => key === 'm' || key === 'l' || key.startsWith('c:');

const MAIL_TEXT = [
  '📬 Загляните в почту писем: нет ли новых ответов.',
  '',
  'Есть ответ — /reply и почта, с которой написали. «No», «stop» — туда же: адрес удалится, писем больше не будет.',
  'Ответов нет — нажмите «Посмотрел», через час напомню снова.',
].join('\n');

export function createDayFlow(deps: DayFlowDeps): DayFlow {
  const { cards, database } = deps;
  const nowMs = (): number => timestampMs(deps.now());
  const aside = createAside(nowMs);

  const firstOf = (person: Actor, things: readonly DayThing[]): DayThing | undefined =>
    things.find((thing) => !aside.has(person, thing.key));

  function dayView(person: Actor, facts: DayFacts, todo?: readonly TodoLine[]): ChatMessage {
    const things = [...dayThings(facts), ...todoThings(todo ?? [])];
    const first = firstOf(person, things);
    return {
      text: dayText(facts, {
        now: first?.title ?? (things.length === 0 ? restText(facts) : 'остальное вы отложили'),
        todo,
      }),
      keyboard: things.length === 0 ? [] : [[first === undefined ? backButton : nextThingButton()]],
    };
  }

  async function wholeDay(person: Actor): Promise<ChatMessage> {
    const [facts, todo] = await Promise.all([
      dayFacts(database, person, nowMs()),
      person.type === 'owner' ? deps.todo() : undefined,
    ]);
    return dayView(person, facts, todo);
  }

  /** Opens a thing with its own buttons and, under them, the way to the next one. */
  async function open(context: CallbackContext, person: Actor, thing: DayThing): Promise<void> {
    const later = callbackButton(
      thing.kind === 'mail' ? '✅ Посмотрел' : '⏭ Другое дело',
      `${DAY_PREFIX}:s:${thing.key}`,
    );
    const show = (card: ChatMessage): Promise<void> =>
      context.reply(card.text, [...card.keyboard, [later, dayButton]]);
    switch (thing.kind) {
      case 'client': {
        const card = await cards.client(person, thing.companyId);
        await show(card ?? { text: 'Эта компания уже не ждёт ответа.', keyboard: [] });
        return;
      }
      case 'mail':
        await show({ text: MAIL_TEXT, keyboard: [] });
        return;
      case 'works':
        await show(await cards.works());
        return;
      case 'letters':
        await show(await cards.letter(person));
        return;
      case 'decisions':
        await cards.decisions((text, keyboard) => context.reply(text, keyboard));
        await show({ text: '⚖️ Решения — выше, кнопки на каждой карточке.', keyboard: [] });
        return;
      case 'todo':
        await show(todoCard(thing.line));
    }
  }

  /** The outside checks of the open items run only when nothing more important is left. */
  async function openNext(context: CallbackContext, person: Actor): Promise<void> {
    const facts = await dayFacts(database, person, nowMs());
    const things = dayThings(facts);
    const first = firstOf(person, things);
    if (first !== undefined) {
      await open(context, person, first);
      return;
    }
    const items = person.type === 'owner' ? todoThings(await deps.todo()) : [];
    const item = firstOf(person, items);
    if (item !== undefined) {
      await open(context, person, item);
      return;
    }
    const left = things.length + items.length;
    const rest = restText(facts);
    await context.reply(
      left === 0
        ? `🏁 ${rest.charAt(0).toUpperCase()}${rest.slice(1)}.`
        : `🏁 Больше дел нет. Отложено: ${String(left)}.`,
      [left === 0 ? [dayButton] : [backButton, dayButton]],
    );
  }

  return {
    async day(context) {
      const view = await wholeDay(deps.person(context.userId));
      await context.reply(view.text, view.keyboard);
    },

    async lettersMorning(person) {
      const facts = await dayFacts(database, person, nowMs());
      if (facts.waiting.length === 0 && lettersNow(facts) === 0) return undefined;
      const view = dayView(person, facts);
      return { ...view, text: `🕒 У клиентов утро — время писем.\n\n${view.text}` };
    },

    async handleButton(context) {
      // The router passes the data after `dy:`: n — next, s:<thing> — set aside, r — bring back, v — the day.
      const person = deps.person(context.userId);
      const [action = '', ...rest] = context.data.split(':');
      const key = rest.join(':');
      if (action === 'v') {
        const view = await wholeDay(person);
        await context.reply(view.text, view.keyboard);
        await context.answer('Мой день');
        return;
      }
      if (action === 's' && key !== '') {
        const soon = comesBackSoon(key);
        aside.add(person, key, soon ? nowMs() + HOUR_MS : nextKyivTime(nowMs(), MORNING_HOUR));
        await openNext(context, person);
        await context.answer(soon ? 'Вернусь к этому через час' : 'Вернусь к этому завтра');
        return;
      }
      if (action === 'r') aside.clear(person);
      if (action !== 'n' && action !== 'r') {
        await context.answer('Неизвестная кнопка.');
        return;
      }
      await openNext(context, person);
      await context.answer('Следующее дело');
    },
  };
}
