import type { Database, TransactionScope } from '@roi-dealer/database';
import {
  createMailbox,
  disconnectMailbox,
  lettersDay,
  mailboxCode,
  mailboxCodeSchema,
  outreachMailboxIdSchema,
  pauseMailbox,
  resumeMailbox,
  sameActor,
  timestampMs,
  type Actor,
  type OutreachMailbox,
  type OutreachMailboxId,
  type Timestamp,
} from '@roi-dealer/domain';
import { returnApproved } from '@roi-dealer/outreach';
import { uuidv7 } from '@roi-dealer/shared';
import {
  callbackButton,
  type CallbackButton,
  type CallbackContext,
  type CommandContext,
} from '@roi-dealer/telegram';
import { createConfirmations } from './confirmations.js';
import type { ChatMessage } from './letter-variants.js';
import { deskState, isConnected, mailboxRooms, type MailboxRoom } from './mail-desk-state.js';

/*
 * /mailbox — the seller's mailboxes for letters (phase 44 part 2b; D-068, D-086, ADR-0031): today's
 * room, a new mailbox, a pause, and the connection to the system. A connected mailbox sends the
 * letters its seller approved and brings the answers by itself. The seller connects their own mailbox:
 * the worker makes a link to Google, the bot brings it (`mailbox-news.ts`), the key stays with the
 * worker. Only the owner adds, pauses and disconnects a mailbox. Every change is confirmed and runs as
 * one idempotent command.
 */

/** Buttons: `mb:v`, `mb:g:<mailbox>`, `mb:<d|p|r>:<mailbox>:<version>`, `mb:<y|c>:<key>`. */
export const MAILBOXES_PREFIX = 'mb';

export const MAILBOX_USAGE =
  'Добавить ящик: /mailbox add имя@tryaizone.com. Пауза: /mailbox pause M-01, снять: /mailbox resume M-01.';

const ADDRESS_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const MAX_ADDRESS = 254;
const STALE = '⌛ Подтверждение устарело. Откройте /mailbox снова.';
const OWNER_ONLY = 'Ящики добавляет, ставит на паузу и отключает только владелец.';
const DESK_NOT_READY =
  'Подключить ящик к системе пока нельзя: сначала проект в Google Cloud — шаги в /todo.';

const PAUSED_BY = {
  owner: 'вами',
  bounces: 'возвраты писем',
  complaint: 'жалоба на спам',
} as const;

/** The button that starts the connection of a mailbox; `mailbox-news.ts` offers it again. */
export const connectButton = (label: string, mailboxId: OutreachMailboxId): CallbackButton =>
  callbackButton(label, `${MAILBOXES_PREFIX}:g:${String(mailboxId)}`);

export const mailboxesButton = callbackButton('📫 Ящики', `${MAILBOXES_PREFIX}:v`);

type Pending =
  | { readonly kind: 'mailbox_add'; readonly address: string }
  | { readonly kind: 'mailbox_connect'; readonly mailboxId: OutreachMailboxId }
  | {
      readonly kind: 'mailbox_pause' | 'mailbox_resume' | 'mailbox_disconnect';
      readonly mailboxId: OutreachMailboxId;
      readonly version: number;
    };

type Change = 'mailbox_pause' | 'mailbox_resume' | 'mailbox_disconnect';

const CHANGES: Readonly<Record<string, Change>> = {
  p: 'mailbox_pause',
  r: 'mailbox_resume',
  d: 'mailbox_disconnect',
};

export interface OutreachMailboxesDeps {
  readonly database: Database;
  readonly now: () => Timestamp;
  /** The seller who pressed: the owner now; team members with phase 40. */
  readonly seller: (telegramUserId: number) => Actor;
}

export interface OutreachMailboxesFlow {
  readonly mailbox: (context: CommandContext) => Promise<void>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
}

/** «работает · сегодня 3 из 10 · ждут отправки 2». */
function stateText({ cap, load, mailbox }: MailboxRoom): string {
  if (mailbox.status !== 'active') {
    return `на паузе: ${PAUSED_BY[mailbox.pauseReason ?? 'owner']}`;
  }
  const waiting = load.approved === 0 ? '' : ` · ждут отправки ${String(load.approved)}`;
  return `работает · сегодня ${String(load.sentToday)} из ${String(cap)}${waiting}`;
}

const lettersBack = (count: number): string =>
  count === 0 ? '' : ` Одобренные письма (${String(count)}) снова в черновиках.`;

export function createOutreachMailboxesFlow(deps: OutreachMailboxesDeps): OutreachMailboxesFlow {
  const { database } = deps;
  const pending = createConfirmations<Pending>(() => timestampMs(deps.now()));

  async function listView(seller: Actor): Promise<ChatMessage> {
    const rooms = await mailboxRooms(database, seller, lettersDay(deps.now()));
    if (rooms.length === 0) {
      return { text: `📫 Ящиков для писем нет.\n${MAILBOX_USAGE}`, keyboard: [] };
    }
    const desk = await deskState(database);
    const lines = ['📫 Ящики для писем'];
    const keyboard: CallbackButton[][] = [];
    for (const room of rooms) {
      const { mailbox } = room;
      const { code } = mailbox;
      const address = await database.outreach.mailboxAddress(mailbox.id, seller);
      const connected = isConnected(mailbox);
      lines.push(
        `${code} · ${address ?? '—'} · ${stateText(room)}${connected ? ' · 🔗 подключён' : ''}`,
      );
      const change = (label: string, action: keyof typeof CHANGES): CallbackButton =>
        callbackButton(
          label,
          `${MAILBOXES_PREFIX}:${action}:${String(mailbox.id)}:${String(mailbox.version)}`,
        );
      const row = [
        ...(connected || !desk.ready ? [] : [connectButton(`🔗 Подключить ${code}`, mailbox.id)]),
        ...(seller.type !== 'owner'
          ? []
          : [
              ...(connected ? [change(`🔌 Отключить ${code}`, 'd')] : []),
              mailbox.status === 'active'
                ? change(`⏸ Пауза ${code}`, 'p')
                : change(`▶️ Снять паузу ${code}`, 'r'),
            ]),
      ];
      if (row.length > 0) keyboard.push(row);
    }
    if (desk.stopped !== undefined) lines.push('', desk.stopped);
    if (rooms.some(({ mailbox }) => !isConnected(mailbox))) {
      lines.push(
        '',
        desk.ready
          ? '🔗 Подключённый ящик отправляет письма одной кнопкой и сам приносит ответы компаний.'
          : DESK_NOT_READY,
      );
    }
    lines.push('', MAILBOX_USAGE);
    return { text: lines.join('\n'), keyboard };
  }

  async function ask(
    context: CommandContext | CallbackContext,
    seller: Actor,
    item: Pending,
    question: string,
    yes: string,
  ): Promise<void> {
    const key = pending.remember(item, seller);
    await context.reply(`${question}\n\nПодтверждение действует 10 минут.`, [
      [
        callbackButton(yes, `${MAILBOXES_PREFIX}:y:${key}`),
        callbackButton('Отмена', `${MAILBOXES_PREFIX}:c:${key}`),
      ],
    ]);
  }

  async function askConnect(
    context: CallbackContext,
    seller: Actor,
    mailbox: OutreachMailbox,
  ): Promise<void> {
    const { code } = mailbox;
    const desk = await deskState(database);
    const refusal = isConnected(mailbox)
      ? `🔗 ${code} уже подключён.`
      : !desk.ready
        ? DESK_NOT_READY
        : desk.stopped;
    if (refusal !== undefined) {
      await context.reply(refusal);
      await context.answer('Сейчас нельзя');
      return;
    }
    const address = await database.outreach.mailboxAddress(mailbox.id, seller);
    await ask(
      context,
      seller,
      { kind: 'mailbox_connect', mailboxId: mailbox.id },
      [
        `🔗 Подключить ${code}${address === undefined ? '' : ` (${address})`}?`,
        'Пришлю ссылку на вход в Google. Система будет отправлять письма, которые вы одобрили, и читать ответы на них. Остальную почту она не открывает.',
      ].join('\n'),
      '🔗 Подключить',
    );
    await context.answer('Подтвердите');
  }

  /** The question before a change only the owner makes. */
  async function askChange(
    context: CommandContext | CallbackContext,
    seller: Actor,
    kind: Change,
    mailbox: OutreachMailbox,
  ): Promise<void> {
    const { code } = mailbox;
    const item = { kind, mailboxId: mailbox.id, version: mailbox.version };
    switch (kind) {
      case 'mailbox_pause':
        return ask(context, seller, item, `⏸ Поставить ${code} на паузу?`, 'Да');
      case 'mailbox_resume':
        return ask(context, seller, item, `▶️ Снять ${code} с паузы?`, 'Да');
      case 'mailbox_disconnect':
        return ask(
          context,
          seller,
          item,
          `🔌 Отключить ${code}? Система сразу перестанет отправлять с него и читать его, одобренные письма вернутся в черновики, ключ у Google отзовётся.`,
          '🔌 Отключить',
        );
    }
  }

  /** What a confirmed change does; returns what to tell the seller — codes only. */
  async function apply(scope: TransactionScope, item: Pending, seller: Actor): Promise<string> {
    const doing = { actor: seller, at: deps.now() };
    const { outreachMailboxes } = scope.repositories;
    if (item.kind === 'mailbox_add') {
      const mailbox = createMailbox(
        { code: mailboxCode(await outreachMailboxes.nextNumber()), seller },
        { id: outreachMailboxIdSchema.parse(uuidv7()), ...doing },
      );
      await outreachMailboxes.insert(mailbox);
      await scope.outreach.saveMailboxAddress(mailbox.id, item.address, seller, doing.at);
      return `✅ Ящик ${mailbox.code} добавлен. Первую неделю — до 10 писем в день, вторую — 20, дальше 30.`;
    }
    const mailbox = await outreachMailboxes.getById(item.mailboxId);
    if (mailbox === undefined) return STALE;
    const { code } = mailbox;
    if (item.kind === 'mailbox_connect') {
      if (isConnected(mailbox)) return `🔗 ${code} уже подключён.`;
      await scope.mailboxes.askSignIn(mailbox.id, seller, doing.at);
      return `⏳ ${code}: готовлю ссылку на вход в Google — пришлю через несколько секунд.`;
    }
    if (mailbox.version !== item.version) return STALE;
    switch (item.kind) {
      case 'mailbox_pause': {
        // Answers to clients leave from a paused mailbox too.
        const back = await returnApproved(scope, mailbox.id, doing, ['chain']);
        await outreachMailboxes.update(pauseMailbox(mailbox, 'owner', doing), seller);
        return `⏸ ${code} на паузе.${lettersBack(back)}`;
      }
      case 'mailbox_resume':
        await outreachMailboxes.update(resumeMailbox(mailbox, doing), seller);
        return `▶️ ${code} снова работает.`;
      case 'mailbox_disconnect': {
        const back = await returnApproved(scope, mailbox.id, doing);
        await outreachMailboxes.update(disconnectMailbox(mailbox, doing), seller);
        return `🔌 ${code} отключён: система больше не отправляет с него и не читает его.${lettersBack(back)}`;
      }
    }
  }

  async function runConfirmed(
    context: CallbackContext,
    seller: Actor,
    item: Pending,
  ): Promise<string> {
    const { result } = await database.command(
      {
        name: `outreach.${item.kind}`,
        idempotencyKey: `tg-callback-${context.callbackQueryId}`,
        correlationId: `tg-update-${String(context.updateId)}`,
      },
      (scope) => apply(scope, item, seller),
    );
    return result;
  }

  return {
    async mailbox(context) {
      const seller = deps.seller(context.userId);
      const [action = '', value = ''] = context.args.trim().split(/\s+/);
      if (action === '') {
        const view = await listView(seller);
        await context.reply(view.text, view.keyboard);
        return;
      }
      if (seller.type !== 'owner') {
        await context.reply(OWNER_ONLY);
        return;
      }
      if (action === 'add') {
        const address = value.trim().toLowerCase();
        if (address.length > MAX_ADDRESS || !ADDRESS_PATTERN.test(address)) {
          await context.reply(`Адрес не похож на почту.\n${MAILBOX_USAGE}`);
          return;
        }
        await ask(
          context,
          seller,
          { kind: 'mailbox_add', address },
          `📫 Добавить ящик ${address}? С него будете отправлять письма вы.`,
          '📫 Добавить',
        );
        return;
      }
      if (action === 'pause' || action === 'resume') {
        const code = value.trim().toUpperCase();
        const mailbox = mailboxCodeSchema.safeParse(code).success
          ? await database.repositories.outreachMailboxes.getByCode(code)
          : undefined;
        if (mailbox === undefined) {
          await context.reply(`Ящика ${code || '—'} нет. ${MAILBOX_USAGE}`);
          return;
        }
        await askChange(
          context,
          seller,
          action === 'pause' ? 'mailbox_pause' : 'mailbox_resume',
          mailbox,
        );
        return;
      }
      await context.reply(MAILBOX_USAGE);
    },

    async handleButton(context) {
      const seller = deps.seller(context.userId);
      const [action = '', first = '', version = ''] = context.data.split(':');
      if (action === 'v') {
        const view = await listView(seller);
        await context.reply(view.text, view.keyboard);
        await context.answer('Ящики');
        return;
      }
      if (action === 'y' || action === 'c') {
        const item = pending.take(first, seller);
        if (item === undefined || action === 'c') {
          await context.edit(item === undefined ? STALE : 'Отменено.');
          return;
        }
        const text = await runConfirmed(context, seller, item);
        // The link to Google comes by itself: there is nothing to press meanwhile.
        await context.edit(text, item.kind === 'mailbox_connect' ? [] : [[mailboxesButton]]);
        return;
      }
      const id = outreachMailboxIdSchema.safeParse(first);
      const mailbox = id.success
        ? await database.repositories.outreachMailboxes.getById(id.data)
        : undefined;
      // A mailbox of another seller is nobody's business here; the owner works with every one.
      if (
        mailbox === undefined ||
        (seller.type !== 'owner' && !sameActor(mailbox.seller, seller))
      ) {
        await context.answer('Ящика нет');
        return;
      }
      if (action === 'g') {
        await askConnect(context, seller, mailbox);
        return;
      }
      const kind = CHANGES[action];
      if (kind === undefined) {
        await context.answer('Неизвестная кнопка.');
        return;
      }
      if (seller.type !== 'owner') {
        await context.answer(OWNER_ONLY);
        return;
      }
      if (String(mailbox.version) !== version) {
        const view = await listView(seller);
        await context.reply(view.text, view.keyboard);
        await context.answer('Список обновился');
        return;
      }
      await askChange(context, seller, kind, mailbox);
      await context.answer('Подтвердите');
    },
  };
}
