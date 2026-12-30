import type { Database } from '@roi-dealer/database';
import {
  assertAutomationRunning,
  DomainError,
  isBusinessDay,
  lettersDay,
  replyWait,
  toTimestamp,
  type Actor,
  type CompanyId,
  type Timestamp,
} from '@roi-dealer/domain';
import type { Logger } from '@roi-dealer/observability';
import type { InlineKeyboard, InlineKeyboardButton } from '@roi-dealer/telegram';
import { createBotLoop, type BotLoop } from './bot-loop.js';
import { nicheLabel } from './companies.js';
import { actorKey } from './confirmations.js';
import { LETTERS_HOUR } from './day.js';
import { loadAutomationControl } from './kill-switch.js';
import { kyivDate, kyivTimeToday } from './kyiv-time.js';
import type { ChatMessage } from './letter-variants.js';
import { answersUnseen, deskState } from './mail-desk-state.js';
import { companyButton, markButton, WAIT_MARKS, waitText } from './outreach-marks.js';

/*
 * What the bot reminds of by itself (phase 44 part 2b, step 2b-3c; D-086): a client who waits an
 * hour — the seller, two hours — the owner; «Мой день» when the clients' morning comes and there are
 * letters to send; and once an hour of an evening of letters — a look into a mailbox the system does
 * not read itself (step 2b-4). Until team members work in the bot (phase 40) the owner is the seller
 * too, so everything comes to one chat. Codes only: no name, address or word of a client. The kill
 * switch stops it like every automation.
 */

const REMINDERS: Actor = { type: 'system', id: 'reply-reminders' };
export const REMINDERS_INTERVAL_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Nobody is woken up: a client of the night is reminded of in the morning (Kyiv time). */
const DAY_STARTS = 9;
const DAY_ENDS = 22;
/** The clients' business hours meet the seller's evening: 9–14 in New York is 16–21 in Kyiv. */
const MAIL_HOURS = [16, 17, 18, 19, 20, 21] as const;
/** Answers to a letter come within two weeks. */
const ANSWERS_COME_DAYS = 14;
/** A reminder of an hour is not sent after a restart half an hour later. */
const WINDOW_MS = 30 * 60_000;
const WAITING_LIMIT = 50;

export interface ReplyRemindersOptions {
  readonly database: Database;
  readonly logger: Logger;
  /** Sends to the seller — the owner until phase 40; must throw when it fails. */
  readonly deliver: (text: string, keyboard?: InlineKeyboard) => Promise<void>;
  /** The first buttons of a waiting company: its draft and the ready lines. */
  readonly offer: (companyId: CompanyId, seller: Actor) => Promise<readonly InlineKeyboardButton[]>;
  /** «Мой день» of a seller when the clients' morning comes; none without letters to work on. */
  readonly morning: (seller: Actor) => Promise<ChatMessage | undefined>;
  readonly now?: (() => number) | undefined;
  readonly intervalMs?: number | undefined;
}

export interface ReplyReminders extends BotLoop {
  /** Sends every reminder whose time has come; returns how many were sent. */
  runOnce(): Promise<number>;
}

export function createReplyReminders(options: ReplyRemindersOptions): ReplyReminders {
  const { database, logger } = options;
  const nowMs = options.now ?? Date.now;
  const at = (ms = nowMs()): Timestamp => toTimestamp(new Date(ms));
  /** The day «Мой день» has gone to each seller: not to build it every minute of the half hour. */
  const shown = new Map<string, string>();

  /** Once per key: a failed delivery stores nothing and is tried again. */
  async function sendOnce(key: string, message: () => Promise<ChatMessage>): Promise<number> {
    const { outcome } = await database.command(
      { name: 'outreach.reminder', idempotencyKey: key, correlationId: key },
      async () => {
        const { text, keyboard } = await message();
        await options.deliver(text, keyboard);
        return { sentAt: at() };
      },
    );
    return outcome === 'executed' ? 1 : 0;
  }

  /** One message at an hour and one at two hours; a client first seen late gets only the second. */
  async function remindOfClients(): Promise<{ readonly sent: number; readonly waiting: number }> {
    const companies = await database.outreachReplies.waiting(WAITING_LIMIT, REMINDERS);
    let sent = 0;
    for (const company of companies) {
      const wait = replyWait(company.answeredAt, at());
      if (wait.level === 'ok') continue;
      const code = company.companyCode;
      const place = `${code} · ${nicheLabel(company.niche)}`;
      sent += await sendOnce(
        `reply-${wait.level}-${String(company.companyId)}-v${String(company.version)}`,
        async () => ({
          text:
            wait.level === 'escalate'
              ? `${WAIT_MARKS.escalate} ${place}: клиент ждёт ответа уже ${waitText(wait.minutes)}. Ответьте сейчас — это главное дело дня.`
              : `${WAIT_MARKS.nudge} ${place}: клиент ждёт ответа ${waitText(wait.minutes)}.`,
          keyboard: [
            [...(await options.offer(company.companyId, company.seller))],
            [markButton('answered', company), companyButton(`💬 ${code}`, company.companyId)],
          ],
        }),
      );
    }
    return { sent, waiting: companies.length };
  }

  /** «Мой день» to every seller with a working mailbox, once on a day the clients work. */
  async function remindOfLetters(): Promise<number> {
    const now = nowMs();
    const due = kyivTimeToday(now, LETTERS_HOUR);
    if (now < due || now >= due + WINDOW_MS || !isBusinessDay(lettersDay(at(now)))) return 0;
    const date = kyivDate(now);
    const mailboxes = await database.repositories.outreachMailboxes.listAll();
    const sellers = new Map(
      mailboxes
        .filter((mailbox) => mailbox.status === 'active')
        .map(({ seller }) => [actorKey(seller), seller]),
    );
    let sent = 0;
    for (const [key, seller] of sellers) {
      if (shown.get(key) === date) continue;
      const morning = await options.morning(seller);
      if (morning === undefined) continue;
      sent += await sendOnce(`my-day-${date}-${key}`, () => Promise.resolve(morning));
      shown.set(key, date);
    }
    return sent;
  }

  /** «Проверьте почту»: every hour of an evening of letters when nothing else happens in the bot. */
  async function remindOfMail(): Promise<number> {
    const now = nowMs();
    if (!isBusinessDay(lettersDay(at(now)))) return 0;
    const hour = MAIL_HOURS.find((value) => {
      const due = kyivTimeToday(now, value);
      return now >= due && now < due + WINDOW_MS;
    });
    if (hour === undefined) return 0;
    const { sent } = await database.outreachResults.numbers(
      { from: at(now - ANSWERS_COME_DAYS * DAY_MS), to: at(now) },
      REMINDERS,
    );
    if (sent.every((count) => count === 0)) return 0;
    // The answers of a connected mailbox come to the bot by themselves.
    const { repositories, outreach } = database;
    const today = lettersDay(at(now));
    const mailboxes = await Promise.all(
      (await repositories.outreachMailboxes.listAll()).map(async (mailbox) => ({
        mailbox,
        load: await outreach.mailboxDay(mailbox.id, today, REMINDERS),
      })),
    );
    if (!answersUnseen(mailboxes, await deskState(database))) return 0;
    // Whoever worked in the bot within the hour sees the mailbox anyway.
    const [last] = await database.access.list({
      from: at(now - HOUR_MS),
      decision: 'allowed',
      limit: 1,
    });
    if (last !== undefined) return 0;
    return sendOnce(`mail-check-${kyivDate(now)}-${String(hour)}`, () =>
      Promise.resolve({
        text: '📬 Загляните в почту писем: сейчас у клиентов рабочий день. Ответили — /reply и их почта, «no» или «stop» — туда же.',
        keyboard: [],
      }),
    );
  }

  async function runOnce(): Promise<number> {
    const now = nowMs();
    if (now < kyivTimeToday(now, DAY_STARTS) || now >= kyivTimeToday(now, DAY_ENDS)) return 0;
    try {
      assertAutomationRunning(await loadAutomationControl(database.repositories));
    } catch (error) {
      if (error instanceof DomainError && error.code === 'automation_paused') return 0;
      throw error;
    }
    const clients = await remindOfClients();
    const letters = await remindOfLetters();
    // A waiting client is more important than a look into the mailbox.
    const mail = clients.waiting === 0 ? await remindOfMail() : 0;
    const sent = clients.sent + letters + mail;
    if (sent > 0) logger.info('reminders sent', { sent });
    return sent;
  }

  const loop = createBotLoop({
    logger,
    intervalMs: options.intervalMs ?? REMINDERS_INTERVAL_MS,
    run: runOnce,
    failure: 'reminders not sent',
  });
  return { ...loop, runOnce };
}
