import type { Database, MailboxNews } from '@roi-dealer/database';
import {
  assertAutomationRunning,
  DomainError,
  SIGN_IN_MINUTES,
  toTimestamp,
  type Actor,
  type CompanyId,
  type OutreachLetterId,
  type SendFailure,
  type SignInFailure,
  type Timestamp,
} from '@roi-dealer/domain';
import type { Logger } from '@roi-dealer/observability';
import { callbackButton, linkButton, type InlineKeyboard } from '@roi-dealer/telegram';
import { createBotLoop, type BotLoop } from './bot-loop.js';
import { nextThingButton } from './day-button.js';
import { loadAutomationControl } from './kill-switch.js';
import type { ChatMessage } from './letter-variants.js';
import { connectButton, mailboxesButton } from './outreach-mailboxes.js';
import { bouncesPauseText, companyButton } from './outreach-marks.js';
import { openLetterButton } from './outreach-queue.js';
import { openDraftButton } from './outreach-replies.js';

/*
 * What the worker did with the mailboxes, told to their sellers (phase 44, step 2b-4; ADR-0031): the
 * link to Google, a mailbox connected or lost, a client's letter with its card, a plain «do not
 * write», an answer that left, a letter that could not leave and why. The worker leaves codes in
 * `mailbox_news`, the bot turns them into words and brings each one once, inside an idempotent command
 * that keeps only the time of sending: neither the link nor a word of a client is stored with it. News
 * nobody needs any more is only marked. The kill switch stops it like every automation.
 */

const NEWS_BRINGER: Actor = { type: 'system', id: 'mailbox-news' };
export const MAILBOX_NEWS_INTERVAL_MS = 5_000;
const NEWS_BATCH = 10;

const SIGN_IN_FAILED: Readonly<Record<SignInFailure, string>> = {
  declined: 'вы не дали доступ. Нажмите «Разрешить» на странице Google.',
  other_address: 'вошли в другой ящик. Выберите на странице Google именно этот адрес.',
  no_rights: 'стоят не обе галочки. Нужны чтение и отправка писем.',
  expired: `ссылка живёт ${String(SIGN_IN_MINUTES)} минут, она устарела.`,
  settings:
    'Google не принял наше приложение. Проверьте GMAIL_CLIENT_ID и GMAIL_CLIENT_SECRET в Railway — шаги в /todo, «Google Cloud».',
  google: 'Google не выдал постоянный ключ. Попробуйте ещё раз.',
};

const NOT_SENT: Readonly<Record<SendFailure, string>> = {
  mailbox_off: 'ящик отключён или на паузе',
  refused: 'эта почта просила нам не писать',
  no_address: 'у компании нет делового адреса',
  no_mail_server: 'у домена компании нет почтового сервера',
  no_thread: 'в ящике нет письма, на которое отвечать. Отправьте его из Gmail сами',
  rejected: 'Google не принял письмо',
  late: 'вы одобрили его больше пяти дней назад',
  no_text: 'пропал текст письма или ваша подпись (/signature)',
  unknown:
    'ящик отключился в те же секунды. Письмо могло уйти: сначала посмотрите «Отправленные» в Gmail',
  returned: 'письмо вернулось — почта клиента его не приняла. Проверьте адрес в переписке',
};

export interface MailboxNewsOptions {
  readonly database: Database;
  readonly logger: Logger;
  /** The card of a client's letter; none when nobody waits for an answer any more. */
  readonly letterArrived: (
    letterId: OutreachLetterId,
    seller: Actor,
  ) => Promise<ChatMessage | undefined>;
  /** What to do after an answer left: the gift the client was promised. */
  readonly afterAnswer: (seller: Actor, companyId: CompanyId) => Promise<ChatMessage>;
  /** Sends to the seller — the owner until phase 40; must throw when it fails. */
  readonly deliver: (text: string, keyboard?: InlineKeyboard) => Promise<void>;
  readonly intervalMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface MailboxNewsLoop extends BotLoop {
  /** Brings every piece of news not told yet; returns how many messages were sent. */
  runOnce(): Promise<number>;
}

const reasonIn = <Reason extends string>(
  texts: Readonly<Record<Reason, string>>,
  reason: string | undefined,
): string => (reason !== undefined && reason in texts ? texts[reason as Reason] : 'причина неясна');

export function createMailboxNews(options: MailboxNewsOptions): MailboxNewsLoop {
  const { database, logger } = options;
  const at = (): Timestamp => toTimestamp(new Date((options.now ?? Date.now)()));

  const addressOf = async (item: MailboxNews): Promise<string> =>
    (await database.outreach.mailboxAddress(item.mailboxId, item.seller)) ?? 'адрес ящика';

  async function signInMessage(item: MailboxNews): Promise<ChatMessage | undefined> {
    const url = await database.mailboxes.signInLink(item.mailboxId, item.seller, at());
    if (url === undefined) return undefined;
    return {
      text: [
        `🔗 ${item.mailboxCode}: войдите в Google и разрешите доступ.`,
        `1. Выберите ${await addressOf(item)}.`,
        '2. Поставьте обе галочки: чтение и отправка писем.',
        '3. Нажмите «Продолжить» и вернитесь сюда.',
        '',
        `Ссылка только для вас, на один раз и на ${String(SIGN_IN_MINUTES)} минут. Google ругается на браузер? Откройте её в Chrome или Safari.`,
      ].join('\n'),
      keyboard: [[linkButton('🔗 Войти в Google', url)]],
    };
  }

  /** An answer left: from the bot, or from Gmail by the seller's own hand. */
  async function answerSentMessage(item: MailboxNews): Promise<ChatMessage> {
    const { companyCode = '', companyId, mailboxCode } = item;
    const after =
      companyId === undefined ? undefined : await options.afterAnswer(item.seller, companyId);
    return {
      text: [
        item.reason === 'by_hand'
          ? `✅ ${companyCode}: вижу ваш ответ в Gmail, отметил сам. Черновик удалён.`
          : `✅ ${companyCode}: ответ ушёл с ${mailboxCode}.`,
        ...(after === undefined || after.text === '' ? [] : ['', after.text]),
      ].join('\n'),
      keyboard: after?.keyboard ?? [],
    };
  }

  function notSentMessage(item: MailboxNews): ChatMessage {
    const { companyCode = '', companyId, letterId, letterKind, reason } = item;
    const why = reasonIn(NOT_SENT, reason);
    if (letterKind === 'answer') {
      const back =
        reason === 'returned'
          ? `↩️ ${companyCode}: ${why}.`
          : `⚠️ ${companyCode}: ответ не ушёл — ${why}. Он снова в черновиках, клиент ждёт.`;
      const row =
        companyId === undefined
          ? []
          : [
              ...(reason === 'returned' ? [] : [openDraftButton(companyId)]),
              companyButton(`💬 ${companyCode}`, companyId),
            ];
      return { text: back, keyboard: row.length === 0 ? [] : [row] };
    }
    return {
      text: `⚠️ ${companyCode}: письмо не ушло — ${why}. Оно снова в черновиках.`,
      keyboard:
        letterId === undefined
          ? []
          : [[callbackButton('✉️ Открыть письмо', openLetterButton(letterId))]],
    };
  }

  /** The words of a piece of news; none when it is out of date. */
  async function messageOf(item: MailboxNews): Promise<ChatMessage | undefined> {
    const { companyCode = '', companyId, letterId, mailboxCode: code, mailboxId } = item;
    const company: InlineKeyboard =
      companyId === undefined ? [] : [[companyButton(`💬 ${companyCode}`, companyId)]];
    switch (item.kind) {
      case 'sign_in':
        return signInMessage(item);
      case 'connected':
        return {
          text: `✅ ${code} подключён. Письма из /queue уходят кнопкой «✉️ Отправить», а ответы компаний придут сюда сами. Сначала прочитаю ответы за последние две недели.`,
          keyboard: [[nextThingButton()]],
        };
      case 'not_connected':
        return {
          text: `⚠️ ${code} не подключён: ${reasonIn(SIGN_IN_FAILED, item.reason)}`,
          keyboard: [[connectButton('🔗 Ещё раз', mailboxId)]],
        };
      case 'disconnected':
        return {
          text: [
            item.reason === 'secret'
              ? `🔌 ${code} отключился: в Railway сменился секрет приложения, старый ключ больше не читается.`
              : `🔌 ${code} отключился: Google больше не пускает систему — сменили пароль или убрали доступ.`,
            'Письма с него не уходят, ответы сюда не приходят. Одобренные письма снова в черновиках. Подключите его заново.',
          ].join('\n'),
          keyboard: [[connectButton(`🔗 Подключить ${code}`, mailboxId)]],
        };
      case 'reply':
        return letterId === undefined ? undefined : options.letterArrived(letterId, item.seller);
      case 'auto_reply':
        return {
          text: `🤖 ${companyCode}: пришло письмо, похожее на автоответ. Загляните в ${code}. Пишет человек — откройте компанию и нажмите «💬 Ответили»; автоответ — делать ничего не нужно.`,
          keyboard: company,
        };
      case 'stop':
        return {
          text: `🚫 ${companyCode} просит не писать. Адрес удалён и навсегда в списке «не писать», писем больше не будет. Отвечать не нужно.`,
          keyboard: [],
        };
      case 'client':
        return {
          text: `📨 ${companyCode} написала снова — это клиент или компания, с которой переписка закрыта. Откройте письмо в ${code}.`,
          keyboard: company,
        };
      case 'answer_sent':
        return answerSentMessage(item);
      case 'not_sent':
        return notSentMessage(item);
      case 'paused':
        return { text: bouncesPauseText(code), keyboard: [[mailboxesButton]] };
    }
  }

  async function bring(item: MailboxNews): Promise<boolean> {
    const message = await messageOf(item);
    const key = `mailbox-news-${String(item.id)}`;
    const { outcome } = await database.command(
      { name: 'outreach.mailbox_news', idempotencyKey: key, correlationId: key },
      async (scope) => {
        const sentAt = at();
        if (message !== undefined) await options.deliver(message.text, message.keyboard);
        await scope.mailboxes.newsShown(item.id, NEWS_BRINGER, sentAt);
        return { sentAt };
      },
    );
    return outcome === 'executed' && message !== undefined;
  }

  async function runOnce(): Promise<number> {
    try {
      assertAutomationRunning(await loadAutomationControl(database.repositories));
    } catch (error) {
      if (error instanceof DomainError && error.code === 'automation_paused') return 0;
      throw error;
    }
    let sent = 0;
    for (const item of await database.mailboxes.unshownNews(NEWS_BATCH, NEWS_BRINGER)) {
      if (await bring(item)) sent += 1;
    }
    if (sent > 0) logger.info('mailbox news told', { sent });
    return sent;
  }

  const loop = createBotLoop({
    logger,
    intervalMs: options.intervalMs ?? MAILBOX_NEWS_INTERVAL_MS,
    run: runOnce,
    failure: 'mailbox news not told',
  });
  return { ...loop, runOnce };
}
