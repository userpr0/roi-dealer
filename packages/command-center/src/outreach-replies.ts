import { modelName } from '@roi-dealer/ai-runtime';
import type {
  Conversation,
  Database,
  LetterVariants,
  TransactionScope,
  VariantAnswer,
} from '@roi-dealer/database';
import {
  ASKS_PER_LETTER,
  companyIdSchema,
  EDIT_REASONS,
  outreachLetterIdSchema,
  REPLY_TOPICS,
  replyWait,
  timestampMs,
  type Actor,
  type CompanyId,
  type EditReason,
  type OutreachLetterId,
  type ReplyIntent,
  type ReplyNote,
  type ReplyTopic,
  type Timestamp,
} from '@roi-dealer/domain';
import {
  cancelOpenLetters,
  clientText,
  composeAnswer,
  draftAnswer,
  NO_WORDS,
  openConversation,
  REPLY_KNOWLEDGE,
  replyEntry,
  stopWaiting,
} from '@roi-dealer/outreach';
import {
  callbackButton,
  copyButtons,
  type CallbackButton,
  type CallbackContext,
  type InlineKeyboard,
  type TextContext,
} from '@roi-dealer/telegram';
import { ownAnswer } from './answer-words.js';
import { areaLabel, nicheLabel } from './companies.js';
import { actorKey, createConfirmations } from './confirmations.js';
import { nextThingButton } from './day-button.js';
import {
  agentStopped,
  authorsLine,
  variantLabel,
  variantName,
  type ChatMessage,
} from './letter-variants.js';
import {
  companyButton,
  editReasonRows,
  markButton,
  WAIT_MARKS,
  waitText,
} from './outreach-marks.js';
import {
  answerRoute,
  approve,
  leavingAnswer,
  takeBack,
  textMark,
  type Approval,
  type Pressed,
} from './outreach-sending.js';
import { shorten } from './texts.js';

/*
 * The answer to a client in the bot (phase 44 part 2b, steps 2b-3c and 2b-4; D-086, D-090, D-109).
 * The client's letter comes by itself from a connected mailbox, or the seller sends it as a plain
 * message; the worker's agent reads it, chooses the ready lines and writes a sentence around them.
 * From a connected mailbox the answer leaves by one button of its card: «Отправить», «Изменить» or
 * the seller's own words, «Не отвечать». Without it the draft comes as two messages — the English
 * text alone, so copying the message takes exactly the letter, and its card — and the seller sends
 * it from Gmail and presses «✅ Ответил клиенту» (`outreach-outcomes.ts`). «📚 Готовые строки» gives
 * every line of the base without AI. The client's words live only in `outreach_client_texts`, until
 * the answer leaves and a day at the latest; the bot never logs them and keeps them in memory only
 * while it asks whose letter it is.
 */

/** Buttons: `or:<action>:<company or letter>`, `or:<y|c>:<key>`. */
export const OUTREACH_REPLIES_PREFIX = 'or';

/** The agent that drafts the answers: its access and its switch. */
const REPLY_WRITER: Actor = { type: 'agent', id: 'reply-writer' };

/** How long the bot waits for the client's letter it asked for. */
const WINDOW_MS = 30 * 60_000;
/** Telegram splits a longer paste: the rest follows in the next messages. */
const LONG_MESSAGE = 4_000;
const REST_MS = 15_000;
/** «Ok» is the shortest letter of a client. */
const MIN_LETTERS = 2;
const MAX_ASKED_COMPANIES = 6;
/** Two titles of ready lines share a row up to this length. */
const SHORT_TITLE = 20;
/** So much of a client's letter fits into one message with its card. */
const MAX_SHOWN_WORDS = 3_000;

const ANSWER_WAITS = '⏳ Черновик уже готовится — пришлю его сюда.';
const ANSWER_GONE =
  'Этого черновика уже нет: он удаляется после ответа и через сутки. Пришлите письмо клиента ещё раз.';
const ASKS_SPENT = `Другие AI уже ответили ${String(ASKS_PER_LETTER)} раза. Дело не в модели: возьмите «📚 Готовые строки» и напишите сами.`;
const WITHOUT_AI = 'Ждать не нужно: «📚 Готовые строки» работают без AI.';
const EXPIRED = '⌛ Кнопка устарела. Откройте компанию: /reply.';
const NOT_WAITING = 'Компания уже не ждёт ответа. Напишут снова — придёт новая карточка.';
const LEAVES = '📤 Ваш ответ одобрен и уходит сам. Напишу, когда уйдёт.';
const WRITER_NOT_ALLOWED =
  '⏳ Агент «Черновики ответов клиентам» ждёт вашего «да» в /decisions — черновик придёт после него.';

/** What the client's letter means, in the seller's words. */
const INTENT_LABELS: Readonly<Record<ReplyIntent, string>> = {
  interested: 'интересно, готов продолжать',
  question: 'спрашивает',
  later: 'просит вернуться позже',
  not_interested: 'отказался',
  stop: 'просит не писать',
  other: 'непонятно — прочитайте письмо внимательно',
};

export interface OutreachRepliesDeps {
  readonly database: Database;
  readonly now: () => Timestamp;
  /** The seller who writes: the owner now; team members with phase 40. */
  readonly seller: (telegramUserId: number) => Actor;
}

export interface OutreachRepliesFlow {
  /** A plain message of a seller; false when it is not a client's letter. */
  readonly text: (context: TextContext) => Promise<boolean>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
  /** Waits for the client's letter: the seller's next plain message. Returns what to tell them. */
  readonly askForLetter: (
    company: Pick<Conversation, 'companyId' | 'companyCode'>,
    seller: Actor,
  ) => Promise<string[]>;
  /** What a company's card offers first: the draft and the ready lines, once it has answered. */
  readonly offer: (item: OfferTarget, seller: Actor) => Promise<ReplyOffer>;
  /** The card of a letter that came to a connected mailbox; none when nobody waits any more. */
  readonly letterArrived: (
    letterId: OutreachLetterId,
    seller: Actor,
  ) => Promise<ChatMessage | undefined>;
  /** What a press brought, for the person who asked: a draft, or why there is none. */
  readonly answerMessages: (answer: VariantAnswer) => Promise<readonly ChatMessage[]>;
}

type OfferTarget = Pick<Conversation, 'companyId' | 'status' | 'answeredAt'>;

export interface ReplyOffer {
  readonly lines: readonly string[];
  readonly buttons: readonly CallbackButton[];
}

/** The client's words, as the draft is written from them. */
interface ClientLetter {
  readonly text: string;
  readonly clipped: boolean;
}

type Question =
  | { readonly kind: 'ask_model'; readonly letterId: OutreachLetterId }
  | { readonly kind: 'choose'; readonly letterId: OutreachLetterId; readonly number: number }
  /** A letter the bot did not ask for: from which company? */
  | { readonly kind: 'whose'; readonly letter: ClientLetter }
  /** The seller corrected a text they had: why? */
  | { readonly kind: 'edit'; readonly companyId: CompanyId; readonly body: string }
  | { readonly kind: 'drop'; readonly companyId: CompanyId }
  | ({ readonly kind: 'send' } & Approval)
  | { readonly kind: 'take_back'; readonly letterId: OutreachLetterId };

/** What the seller's next plain message is: the client's letter, or their own answer to it. */
interface Awaited {
  readonly what: 'client' | 'answer';
  readonly companyId: CompanyId;
  readonly companyCode: string;
  readonly untilMs: number;
}

const button = (label: string, ...parts: readonly string[]): CallbackButton =>
  callbackButton(label, [OUTREACH_REPLIES_PREFIX, ...parts].join(':'));

const linesButton = (companyId: CompanyId): CallbackButton =>
  button('📚 Готовые строки', 'l', String(companyId));
/** Opens the draft of an answer to a company: its card here, the news of the mailboxes. */
export const openDraftButton = (companyId: CompanyId): CallbackButton =>
  button('📄 Черновик ответа', 'd', String(companyId));
const prepareButton = (companyId: CompanyId): CallbackButton =>
  button('✍️ Подготовить ответ', 'p', String(companyId));
const ownWordsButton = (companyId: CompanyId): CallbackButton =>
  button('✏️ Написать самому', 'w', String(companyId));
const returnButton = (letterId: OutreachLetterId): CallbackButton =>
  button('↩️ Вернуть', 'g', String(letterId));

const lettersOf = (text: string, script: RegExp): number => text.match(script)?.length ?? 0;

/** Our clients write in English: a text without it is the seller talking to the bot. */
export function looksEnglish(text: string): boolean {
  const latin = lettersOf(text, /\p{Script=Latin}/gu);
  return latin >= MIN_LETTERS && latin > lettersOf(text, /\p{Script=Cyrillic}/gu);
}

export function createOutreachRepliesFlow(deps: OutreachRepliesDeps): OutreachRepliesFlow {
  const { database } = deps;
  const nowMs = (): number => timestampMs(deps.now());
  const questions = createConfirmations<Question>(nowMs);
  /** What a seller's next plain message is. */
  const awaited = new Map<string, Awaited>();
  /** Until when the rest of a seller's long paste is dropped. */
  const rests = new Map<string, number>();

  async function conversationOf(
    companyId: CompanyId,
    seller: Actor,
  ): Promise<Conversation | undefined> {
    const [found] = await database.outreachResults.conversations(
      { by: 'company', companyId },
      1,
      seller,
    );
    return found;
  }

  async function askForLetter(
    { companyId, companyCode }: Pick<Conversation, 'companyId' | 'companyCode'>,
    seller: Actor,
  ): Promise<string[]> {
    const stopped = await agentStopped(database, REPLY_WRITER.id);
    if (stopped !== undefined) {
      awaited.delete(actorKey(seller));
      return [stopped, 'Ответить можно и без AI: «📚 Готовые строки».'];
    }
    awaited.set(actorKey(seller), {
      what: 'client',
      companyId,
      companyCode,
      untilMs: nowMs() + WINDOW_MS,
    });
    const principal = await database.repositories.principals.getByActor(REPLY_WRITER);
    return [
      `✍️ ${companyCode}: пришлите сюда письмо клиента следующим сообщением — скопируйте его из Gmail целиком. Черновик ответа придёт через минуту-две, цены и условия в нём ставит код.`,
      'Письмо хранится только до вашего ответа, не дольше суток.',
      ...(principal?.status === 'active' ? [] : [WRITER_NOT_ALLOWED]),
    ];
  }

  /** Keeps the client's words and asks the worker for a draft; an older draft of the company goes. */
  async function draft(
    companyId: CompanyId,
    letter: ClientLetter,
    seller: Actor,
    command: { readonly key: string; readonly updateId: number },
  ): Promise<'asked' | 'not_waiting'> {
    const { result } = await database.command(
      {
        name: 'outreach.client_text',
        idempotencyKey: command.key,
        correlationId: `tg-update-${String(command.updateId)}`,
      },
      async (scope): Promise<'asked' | 'not_waiting'> => {
        const at = deps.now();
        const [conversation] = await scope.outreachResults.conversations(
          { by: 'company', companyId },
          1,
          seller,
        );
        if (conversation?.status !== 'replied') return 'not_waiting';
        const last = await scope.repositories.outreachLetters.getById(conversation.letterId);
        if (last === undefined) return 'not_waiting';
        await draftAnswer(scope, last, letter, { actor: seller, at });
        return 'asked';
      },
    );
    return result;
  }

  /** What became of a client's letter, in words. */
  async function take(
    company: Pick<Conversation, 'companyId' | 'companyCode'>,
    letter: ClientLetter,
    seller: Actor,
    command: { readonly key: string; readonly updateId: number },
  ): Promise<ChatMessage> {
    const { companyId, companyCode } = company;
    if ((await draft(companyId, letter, seller, command)) === 'not_waiting') {
      return {
        text: `${companyCode} сейчас не ждёт ответа. Клиент написал снова? Отметьте «💬 Ответили» на карточке и пришлите письмо ещё раз.`,
        keyboard: [[companyButton(`💬 ${companyCode}`, companyId)]],
      };
    }
    return {
      text: [
        `✍️ ${companyCode}: читаю письмо клиента. Черновик ответа пришлю сюда через минуту-две.`,
        ...(letter.clipped ? ['Письмо очень длинное — прочитаю только начало.'] : []),
      ].join('\n'),
      keyboard: [[linesButton(companyId)]],
    };
  }

  /** Waits for the seller's own answer: their next plain message. Returns what to tell them. */
  function askForAnswer(
    { companyId, companyCode }: Pick<Conversation, 'companyId' | 'companyCode'>,
    seller: Actor,
  ): string {
    awaited.set(actorKey(seller), {
      what: 'answer',
      companyId,
      companyCode,
      untilMs: nowMs() + WINDOW_MS,
    });
    return `✏️ ${companyCode}: пришлите ответ клиенту следующим сообщением, на английском. Подпись добавлю сам и покажу письмо целиком перед отправкой.`;
  }

  /**
   * Keeps the seller's words as the text of the answer; the worker's drafts that still come are not
   * needed. Returns the answer, none when nobody waits for it any more.
   */
  async function saveAnswer(
    { companyId, body }: { readonly companyId: CompanyId; readonly body: string },
    reason: EditReason | undefined,
    seller: Actor,
    command: { readonly key: string; readonly updateId: number },
  ): Promise<OutreachLetterId | undefined> {
    const at = deps.now();
    const doing = { actor: seller, at };
    const answerOf = async (scope: TransactionScope): Promise<OutreachLetterId | undefined> => {
      if ((await leavingAnswer(scope, companyId)) !== undefined) return undefined;
      const open = await scope.outreachReplies.openReply(companyId, seller, at);
      if (open !== undefined) return open.letterId;
      const conversation = await openConversation(scope, companyId, seller);
      if (conversation?.company.status !== 'replied') return undefined;
      // Nobody gave the bot the client's letter, or its day is over: the seller has read it.
      return draftAnswer(scope, conversation.letter, { text: '' }, doing);
    };
    const { result } = await database.command<{ readonly letterId?: string }>(
      {
        name: 'outreach.answer_edit',
        idempotencyKey: command.key,
        correlationId: `tg-update-${String(command.updateId)}`,
      },
      async (scope) => {
        const letterId = await answerOf(scope);
        if (letterId === undefined) return {};
        await scope.outreachVariants.stopAsking(letterId, seller, at);
        const before = await scope.outreach.letterText(letterId, seller);
        await scope.outreach.saveLetterText(
          letterId,
          { body, ...(before?.note === undefined ? {} : { note: before.note }) },
          seller,
          at,
        );
        if (before !== undefined && reason !== undefined) {
          await scope.outreachResults.recordEdit({ letterId, action: 'edit', reason }, seller, at);
        }
        return { letterId: String(letterId) };
      },
    );
    return result.letterId === undefined
      ? undefined
      : outreachLetterIdSchema.parse(result.letterId);
  }

  /** The seller's own words came: they are the answer now, or replace a text — then why. */
  async function takeAnswer(context: TextContext, seller: Actor, company: Awaited): Promise<void> {
    const own = ownAnswer(context.text, await database.outreach.sender(seller, seller));
    if ('issue' in own) {
      await context.reply(own.issue, [[button('Отмена', 'c')]]);
      return;
    }
    const { companyId, companyCode } = company;
    awaited.delete(actorKey(seller));
    const open = await database.outreachReplies.openReply(companyId, seller, deps.now());
    if (open?.written === true) {
      const key = questions.remember({ kind: 'edit', companyId, body: own.body }, seller);
      await context.reply(
        `✏️ ${companyCode}: что было не так в прежнем тексте? Кнопка поставит ваш, а причина поможет AI писать лучше.`,
        editReasonRows(
          (reason) => `${OUTREACH_REPLIES_PREFIX}:r:${key}:${reason}`,
          `${OUTREACH_REPLIES_PREFIX}:c:${key}`,
        ),
      );
      return;
    }
    const letterId = await saveAnswer({ companyId, body: own.body }, undefined, seller, {
      key: `tg-text-${String(context.updateId)}`,
      updateId: context.updateId,
    });
    await showDraft(context, letterId, seller);
  }

  /** The answer's card, or that nobody waits for it. */
  async function showDraft(
    context: Pick<CallbackContext, 'reply'>,
    letterId: OutreachLetterId | undefined,
    seller: Actor,
  ): Promise<void> {
    const messages =
      letterId === undefined
        ? [{ text: NOT_WAITING, keyboard: [[nextThingButton()]] }]
        : await draftMessages(letterId, seller);
    for (const message of messages) await context.reply(message.text, message.keyboard);
  }

  /** A plain message nobody asked for: when clients wait, it may be the letter of one of them. */
  async function askWhose(context: TextContext, seller: Actor): Promise<boolean> {
    // One word is a mistyped command; the letter of a client the bot asked for may be one word.
    if (!looksEnglish(context.text) || !/\S\s+\S/.test(context.text)) return false;
    const letter = clientText(context.text);
    if (letter.text === '') return false;
    const waiting = await database.outreachResults.conversations(
      { by: 'waiting' },
      MAX_ASKED_COMPANIES,
      seller,
    );
    if (waiting.length === 0) return false;
    const key = questions.remember({ kind: 'whose', letter }, seller);
    await context.reply('✍️ Это письмо клиента? От какой компании?', [
      ...waiting.map((item) => [
        button(
          `${item.companyCode} · ${shorten(item.business ?? nicheLabel(item.niche), 30)}`,
          'k',
          key,
          String(item.companyId),
        ),
      ]),
      [button('Это не письмо клиента', 'c', key)],
    ]);
    return true;
  }

  async function text(context: TextContext): Promise<boolean> {
    const seller = deps.seller(context.userId);
    const person = actorKey(seller);
    const long = context.text.length >= LONG_MESSAGE;
    if ((rests.get(person) ?? 0) > nowMs()) {
      if (long) rests.set(person, nowMs() + REST_MS);
      return true;
    }
    rests.delete(person);
    const company = awaited.get(person);
    if (company === undefined || company.untilMs <= nowMs()) {
      awaited.delete(person);
      const asked = await askWhose(context, seller);
      if (asked && long) rests.set(person, nowMs() + REST_MS);
      return asked;
    }
    if (company.what === 'answer') {
      if (long) rests.set(person, nowMs() + REST_MS);
      await takeAnswer(context, seller, company);
      return true;
    }
    const cancel: InlineKeyboard = [[button('Отмена', 'c')]];
    if (!looksEnglish(context.text)) {
      await context.reply(
        `Это не похоже на письмо клиента. Жду письмо ${company.companyCode} на английском.`,
        cancel,
      );
      return true;
    }
    const letter = clientText(context.text);
    if (letter.text === '') {
      await context.reply(
        'В этом сообщении только наше письмо из цитаты. Скопируйте слова клиента — они над цитатой или под ней.',
        cancel,
      );
      return true;
    }
    if (long) rests.set(person, nowMs() + REST_MS);
    const answer = await take(company, letter, seller, {
      key: `tg-text-${String(context.updateId)}`,
      updateId: context.updateId,
    });
    awaited.delete(person);
    await context.reply(answer.text, answer.keyboard);
    return true;
  }

  async function offer(
    { companyId, status, answeredAt }: OfferTarget,
    seller: Actor,
  ): Promise<ReplyOffer> {
    if (status !== 'replied') {
      // Between two answers: the gift goes out, or the client asks something small again.
      const talks = status === 'contacted' && answeredAt !== undefined;
      return { lines: [], buttons: talks ? [linesButton(companyId)] : [] };
    }
    const leaving = await leavingAnswer(database, companyId);
    if (leaving !== undefined) return { lines: [LEAVES], buttons: [returnButton(leaving.id)] };
    const open = await database.outreachReplies.openReply(companyId, seller, deps.now());
    const waiting =
      open !== undefined && (await database.outreachVariants.of(open.letterId, seller)).waiting;
    return {
      lines: waiting ? [ANSWER_WAITS] : [],
      buttons: [
        open?.written === true ? openDraftButton(companyId) : prepareButton(companyId),
        linesButton(companyId),
      ],
    };
  }

  /** «Написать самому»: only where the bot can send the words. */
  async function ownWordsRow(item: Conversation): Promise<CallbackButton[][]> {
    if (item.status !== 'replied') return [];
    const { kind } = await answerRoute(database, item.mailboxId);
    return kind === 'desk' ? [[ownWordsButton(item.companyId)]] : [];
  }

  /** The ready lines of the base: the seller chooses what the client asked about. */
  async function linesView(item: Conversation): Promise<ChatMessage> {
    const { companyId, companyCode } = item;
    const rows: CallbackButton[][] = [];
    let halfRow: CallbackButton[] | undefined;
    for (const { topic, title } of REPLY_KNOWLEDGE) {
      const line = button(title, 't', String(companyId), topic);
      if (title.length > SHORT_TITLE) {
        rows.push([line]);
      } else if (halfRow === undefined) {
        halfRow = [line];
        rows.push(halfRow);
      } else {
        halfRow.push(line);
        halfRow = undefined;
      }
    }
    return {
      text: `📚 Готовые строки для ${companyCode}: уже на английском, цены и условия ставит код. О чём спросил клиент?`,
      keyboard: [...rows, ...(await ownWordsRow(item))],
    };
  }

  async function lineView(item: Conversation, topic: ReplyTopic): Promise<ChatMessage> {
    const { title, line, note } = replyEntry(topic);
    const words = line(item);
    return {
      text: [
        `${title} · ${item.companyCode}`,
        '',
        words,
        ...(note === undefined ? [] : ['', `⚠️ ${note}`]),
      ].join('\n'),
      keyboard: [
        copyButtons('📋 Скопировать', words),
        ...(await ownWordsRow(item)),
        [linesButton(item.companyId), companyButton(`💬 ${item.companyCode}`, item.companyId)],
      ].filter((row) => row.length > 0),
    };
  }

  /** What the seller should know before sending the draft; `after` — when the gift's line comes. */
  function noteLines(note: ReplyNote | undefined, after: string): string[] {
    if (note === undefined) return [];
    const entries = note.topics.map(replyEntry);
    return [
      `Клиент: ${INTENT_LABELS[note.intent]}.`,
      ...(entries.length === 0
        ? []
        : [`В ответе: ${entries.map((entry) => entry.title).join(' · ')}`]),
      ...note.unknown.map((question) => `❓ В базе нет ответа, допишите сами: «${question}»`),
      ...entries.flatMap((entry) => (entry.note === undefined ? [] : [`⚠️ ${entry.note}`])),
      ...(note.topics.includes('gift')
        ? [`🎁 Обещаем разбор и картинки за один рабочий день: ${after} дам строку для Claude.`]
        : []),
    ];
  }

  /**
   * The draft for the seller. From a connected mailbox it leaves by a button of its card; without it
   * the text comes alone first, so copying the message takes exactly the letter, then the card.
   */
  async function draftMessages(
    letterId: OutreachLetterId,
    seller: Actor,
  ): Promise<readonly ChatMessage[]> {
    const [letter, words, facts, variants, sender, client] = await Promise.all([
      database.repositories.outreachLetters.getById(letterId),
      database.outreach.letterText(letterId, seller),
      database.outreach.letterFacts(letterId, seller),
      database.outreachVariants.of(letterId, seller),
      database.outreach.sender(seller, seller),
      database.outreachReplies.clientText(letterId, seller, deps.now()),
    ]);
    const item = facts === undefined ? undefined : await conversationOf(facts.companyId, seller);
    if (letter?.status === 'approved') {
      return [{ text: LEAVES, keyboard: [[returnButton(letterId)]] }];
    }
    if (letter?.status !== 'draft' || words === undefined || item === undefined) {
      return [{ text: ANSWER_GONE, keyboard: [] }];
    }
    const id = String(letterId);
    const { companyCode, companyId } = item;
    const route = await answerRoute(database, item.mailboxId);
    const authors = authorsLine(variants);
    const others = variants.written.filter((variant) => variant.number !== variants.current);
    const text = sender === undefined ? words.body.trim() : composeAnswer(words.body, sender);
    const place = `Ответ для ${companyCode} · ${nicheLabel(item.niche)} · ${areaLabel(item.area)}`;
    const about = (after: string): string[] => [
      ...(authors === undefined ? [] : [authors]),
      ...(variants.waiting ? [ANSWER_WAITS] : []),
      ...noteLines(words.note, after),
      ...(sender === undefined ? ['⚠️ Нет подписи: /signature.'] : []),
    ];
    const rest: InlineKeyboard = [
      // A model has nothing to read when only the seller has seen the client's letter.
      ...(variants.waiting || variants.asks >= ASKS_PER_LETTER || client?.text === NO_WORDS
        ? []
        : [[button('🤖 Спросить другую AI', 'm', id)]]),
      // Every other variant can be taken back until the answer leaves.
      ...others.map((variant) => [
        button(`↩️ Вернуть: ${variantName(variant)}`, 'b', id, String(variant.number)),
      ]),
      [linesButton(companyId), companyButton(`💬 ${companyCode}`, companyId)],
    ];
    if (route.kind === 'desk') {
      return [
        {
          text: [`✉️ ${place}`, ...about('когда ответ уйдёт,'), '———', text].join('\n'),
          keyboard: [
            ...(sender === undefined
              ? []
              : [[button('✉️ Отправить клиенту', 's', id, textMark(words))]]),
            [
              button('✏️ Изменить', 'e', String(companyId)),
              button('🙅 Не отвечать', 'x', String(companyId)),
            ],
            ...rest,
          ],
        },
      ];
    }
    return [
      { text, keyboard: [] },
      {
        text: [
          `👆 ${place}`,
          ...about('после «✅ Ответил клиенту»'),
          ...(route.note === undefined ? [] : [route.note]),
          '',
          'Скопируйте сообщение выше, вставьте в Gmail ответом в той же переписке, прочитайте и отправьте. Потом — «✅ Ответил клиенту».',
        ].join('\n'),
        keyboard: [[markButton('answered', item, variants.current)], ...rest],
      },
    ];
  }

  /** What the writer of drafts does about a letter that came by itself, in words. */
  async function draftComes(letterId: OutreachLetterId, seller: Actor): Promise<string> {
    const { waiting, written } = await database.outreachVariants.of(letterId, seller);
    if (written.length > 0) return '✍️ Черновик ответа уже готов — пришлю его следом.';
    if (!waiting) return 'Черновика от AI не будет: в письме нет слов. Откройте его в Gmail.';
    const stopped = await agentStopped(database, REPLY_WRITER.id);
    if (stopped !== undefined) return stopped;
    const principal = await database.repositories.principals.getByActor(REPLY_WRITER);
    return principal?.status === 'active'
      ? '✍️ Черновик ответа пришлю сюда через минуту-две.'
      : WRITER_NOT_ALLOWED;
  }

  /** A client's letter came to a connected mailbox: their words and what the seller can do at once. */
  async function letterArrived(
    letterId: OutreachLetterId,
    seller: Actor,
  ): Promise<ChatMessage | undefined> {
    const now = deps.now();
    const letter = await database.repositories.outreachLetters.getById(letterId);
    if (letter?.status !== 'draft') return undefined;
    const item = await conversationOf(letter.companyId, seller);
    const client = await database.outreachReplies.clientText(letterId, seller, now);
    if (item?.status !== 'replied' || client === undefined) return undefined;
    const { business, companyCode, companyId } = item;
    const wait = item.answeredAt === undefined ? undefined : replyWait(item.answeredAt, now);
    const words = client.text;
    return {
      text: [
        `${WAIT_MARKS[wait?.level ?? 'ok']} ${companyCode} ответила${business === undefined ? '' : ` · ${shorten(business, 60)}`}`,
        `${nicheLabel(item.niche)} · ${areaLabel(item.area)}${wait === undefined ? '' : ` · ждёт ${waitText(wait.minutes)}`}`,
        '———',
        words.length > MAX_SHOWN_WORDS
          ? `${words.slice(0, MAX_SHOWN_WORDS).trimEnd()}… (дальше — в Gmail)`
          : words,
        '———',
        await draftComes(letterId, seller),
      ].join('\n'),
      keyboard: [
        [ownWordsButton(companyId), linesButton(companyId)],
        [markButton('not_interested', item), markButton('stop', item)],
        [companyButton(`💬 ${companyCode}`, companyId)],
      ],
    };
  }

  /** Why a press brought no draft, and what the seller can do. */
  function failureLines(answer: VariantAnswer, variants: LetterVariants): string[] {
    const code = answer.companyCode;
    const first = variants.written.length === 0;
    switch (answer.failure) {
      case 'refusal':
        return answer.intent === 'stop'
          ? [
              `🚫 ${code}: клиент просит больше не писать — отвечать не нужно.`,
              'Проверьте письмо сами и нажмите «🚫 Не пишите»: адрес удалится навсегда.',
            ]
          : [
              `🙅 ${code}: похоже, клиент отказался — отвечать не нужно.`,
              'Проверьте письмо сами. Вежливый отказ — «Не интересно»; «no», «stop», «remove» — «Не пишите».',
            ];
      case 'no_model':
        return first
          ? [
              `🤖 ${code}: черновика не будет — модели ещё не сдали экзамен на ответы (/models).`,
              WITHOUT_AI,
            ]
          : [
              `🤖 ${code}: других моделей, которые сдали экзамен на ответы, сейчас нет.`,
              `Писали: ${variants.written.map(variantName).join(', ')}.`,
            ];
      case 'budget':
        return [`🤖 ${code}: лимит AI на сегодня исчерпан, попытка не потрачена.`, WITHOUT_AI];
      case 'rejected':
        return [
          `🤖 ${code}: ${answer.author === undefined ? 'AI' : modelName(answer.author.model)} написала ответ, но проверка его не приняла.`,
          first ? WITHOUT_AI : 'Прежний черновик остался.',
        ];
      case 'failed':
      case 'closed':
      case undefined:
        return [
          `🤖 ${code}: модели сейчас не отвечают, попытка не потрачена. Спросите ещё раз через несколько минут.`,
          ...(first ? [WITHOUT_AI] : ['Прежний черновик остался.']),
        ];
    }
  }

  async function answerMessages(answer: VariantAnswer): Promise<readonly ChatMessage[]> {
    const seller = answer.askedBy;
    if (answer.failure === undefined) return draftMessages(answer.letterId, seller);
    const [variants, facts] = await Promise.all([
      database.outreachVariants.of(answer.letterId, seller),
      database.outreach.letterFacts(answer.letterId, seller),
    ]);
    const item = facts === undefined ? undefined : await conversationOf(facts.companyId, seller);
    const again =
      variants.waiting || variants.asks >= ASKS_PER_LETTER
        ? []
        : [
            button(
              answer.failure === 'refusal' || variants.written.length > 0
                ? '🤖 Спросить другую AI'
                : '🤖 Спросить ещё раз',
              'm',
              String(answer.letterId),
            ),
          ];
    return [
      {
        text: failureLines(answer, variants).join('\n'),
        keyboard:
          item === undefined
            ? []
            : [
                answer.failure === 'refusal'
                  ? [markButton('not_interested', item), markButton('stop', item)]
                  : [],
                again,
                variants.written.length > 0 ? [openDraftButton(item.companyId)] : [],
                ...(await ownWordsRow(item)),
                [
                  linesButton(item.companyId),
                  companyButton(`💬 ${item.companyCode}`, item.companyId),
                ],
              ].filter((row) => row.length > 0),
      },
    ];
  }

  async function ask(
    context: CallbackContext,
    seller: Actor,
    question: Question,
    lines: readonly string[],
    yes: string,
  ): Promise<void> {
    const key = questions.remember(question, seller);
    await context.reply([...lines, '', 'Подтверждение действует 10 минут.'].join('\n'), [
      [button(yes, 'y', key), button('Отмена', 'c', key)],
    ]);
    await context.answer('Подтвердите');
  }

  /** «Спросить другую AI» about an answer: who wrote it now, and what the press brings. */
  async function askModel(
    context: CallbackContext,
    seller: Actor,
    letterId: OutreachLetterId,
  ): Promise<void> {
    const facts = await database.outreach.letterFacts(letterId, seller);
    const open =
      facts === undefined
        ? undefined
        : await database.outreachReplies.openReply(facts.companyId, seller, deps.now());
    if (facts === undefined || open?.letterId !== letterId) {
      await context.reply(ANSWER_GONE);
      await context.answer('Черновика нет');
      return;
    }
    const variants = await database.outreachVariants.of(letterId, seller);
    const client = await database.outreachReplies.clientText(letterId, seller, deps.now());
    const refusal = variants.waiting
      ? ANSWER_WAITS
      : variants.asks >= ASKS_PER_LETTER
        ? ASKS_SPENT
        : client?.text === NO_WORDS
          ? 'AI нечего прочитать: в письме клиента нет слов.'
          : await agentStopped(database, REPLY_WRITER.id);
    if (refusal !== undefined) {
      await context.reply(refusal, [[linesButton(facts.companyId)]]);
      await context.answer('Сейчас нельзя');
      return;
    }
    const now = variants.written.find((variant) => variant.number === variants.current);
    await ask(
      context,
      seller,
      { kind: 'ask_model', letterId },
      [
        `🤖 Спросить другую AI об ответе ${facts.companyCode}?`,
        ...(now === undefined
          ? []
          : [
              `Сейчас его автор — ${variantLabel(now)}. Другая модель напишет своё, этот вариант останется — его можно вернуть.`,
            ]),
        `Попыток осталось: ${String(ASKS_PER_LETTER - variants.asks)}.`,
      ],
      '🤖 Спросить',
    );
  }

  async function askChoose(
    context: CallbackContext,
    seller: Actor,
    letterId: OutreachLetterId,
    number: number,
  ): Promise<void> {
    const variants = await database.outreachVariants.of(letterId, seller);
    const wanted = variants.written.find((variant) => variant.number === number);
    if (wanted === undefined || number === variants.current) {
      await context.answer('Кнопка устарела');
      return;
    }
    await ask(
      context,
      seller,
      { kind: 'choose', letterId, number },
      [`↩️ Вернуть вариант ${variantLabel(wanted)}? Нынешний останется.`],
      '↩️ Вернуть',
    );
  }

  /** «Отправить клиенту»: what stops the answer, else the question before it leaves by itself. */
  async function askSend(
    context: CallbackContext,
    seller: Actor,
    letterId: OutreachLetterId,
    mark: string,
  ): Promise<void> {
    const letter = await database.repositories.outreachLetters.getById(letterId);
    const words = await database.outreach.letterText(letterId, seller);
    const item = letter === undefined ? undefined : await conversationOf(letter.companyId, seller);
    if (letter?.status !== 'draft' || words === undefined || item === undefined) {
      await showDraft(context, letterId, seller);
      await context.answer('Черновика уже нет');
      return;
    }
    if (textMark(words) !== mark) {
      await context.reply('🤖 Текст ответа с тех пор сменился. Прочитайте новый:');
      await showDraft(context, letterId, seller);
      await context.answer('Текст сменился');
      return;
    }
    const route = await answerRoute(database, item.mailboxId);
    if (route.kind === 'hand') {
      await showDraft(context, letterId, seller);
      await context.answer('Сейчас сам не уйдёт');
      return;
    }
    const { code, id: mailboxId } = route.mailbox;
    await ask(
      context,
      seller,
      { kind: 'send', letterId, version: letter.version, mailboxId, mark },
      [`✉️ Отправить ответ ${item.companyCode} с ${code}? Уйдёт сразу, в той же переписке.`],
      '✉️ Да, отправить',
    );
  }

  /** «Отправить» or «Вернуть», confirmed: the result, then the way on. */
  async function runSending(
    context: CallbackContext,
    seller: Actor,
    item: Extract<Question, { readonly kind: 'send' | 'take_back' }>,
  ): Promise<void> {
    const doing = { actor: seller, at: deps.now() };
    const { result } = await database.command<Pressed>(
      {
        name: `outreach.answer_${item.kind}`,
        idempotencyKey: `tg-callback-${context.callbackQueryId}`,
        correlationId: `tg-update-${String(context.updateId)}`,
      },
      (scope) =>
        item.kind === 'send' ? approve(scope, item, doing) : takeBack(scope, item.letterId, doing),
    );
    if (item.kind === 'send' && result.done) {
      // Words the bot still waited for would come too late.
      awaited.delete(actorKey(seller));
      await context.edit(result.text, [[returnButton(item.letterId), nextThingButton()]]);
      return;
    }
    await context.edit(result.text);
    const letter = await database.repositories.outreachLetters.getById(item.letterId);
    if (letter?.status === 'draft') await showDraft(context, item.letterId, seller);
  }

  /** «Не отвечать»: the draft and the client's words go, the company waits no more. */
  async function runDrop(
    context: CallbackContext,
    seller: Actor,
    companyId: CompanyId,
  ): Promise<string> {
    awaited.delete(actorKey(seller));
    const { result } = await database.command(
      {
        name: 'outreach.answer_drop',
        idempotencyKey: `tg-callback-${context.callbackQueryId}`,
        correlationId: `tg-update-${String(context.updateId)}`,
      },
      async (scope) => {
        if ((await leavingAnswer(scope, companyId)) !== undefined) return LEAVES;
        const doing = { actor: seller, at: deps.now() };
        await cancelOpenLetters(scope, companyId, doing, ['answer']);
        await stopWaiting(scope, companyId, doing);
        return '🙅 Не отвечаем. Напишут снова — карточка придёт снова.';
      },
    );
    return result;
  }

  /** The confirmed question in one idempotent command; returns what to tell the seller. */
  async function runConfirmed(
    context: CallbackContext,
    seller: Actor,
    question: Extract<Question, { readonly kind: 'ask_model' | 'choose' }>,
  ): Promise<string> {
    const { result } = await database.command(
      {
        name: `outreach.answer_${question.kind}`,
        idempotencyKey: `tg-callback-${context.callbackQueryId}`,
        correlationId: `tg-update-${String(context.updateId)}`,
      },
      async ({ outreachVariants }) => {
        const at = deps.now();
        const { letterId } = question;
        if (question.kind === 'choose') {
          const chosen = await outreachVariants.choose(letterId, question.number, seller, at);
          return chosen ? '↩️ Вернул. Ответ — ниже.' : ANSWER_GONE;
        }
        const { asks, waiting } = await outreachVariants.of(letterId, seller);
        if (asks >= ASKS_PER_LETTER) return ASKS_SPENT;
        if (waiting) return ANSWER_WAITS;
        return (await outreachVariants.ask(letterId, seller, at))
          ? '🤖 Спросил. Другая AI напишет свой ответ, его проверят код и ещё одна модель — пришлю сюда через минуту-две.'
          : ANSWER_GONE;
      },
    );
    return result;
  }

  /** The buttons with a key: a confirmation, or the company of a letter. */
  async function handleQuestion(
    context: CallbackContext,
    seller: Actor,
    action: 'y' | 'c' | 'k',
    key: string,
    company: string,
  ): Promise<void> {
    if (action === 'c') {
      // Without a key it is the «Отмена» of the invitation: the bot waits for no letter any more.
      if (key === '') awaited.delete(actorKey(seller));
      else questions.take(key, seller);
      await context.edit('Отменено. Ничего не изменено.');
      return;
    }
    const question = questions.take(key, seller);
    if (question === undefined) {
      await context.edit(EXPIRED);
      return;
    }
    if (question.kind === 'whose') {
      const id = companyIdSchema.safeParse(company);
      const item = id.success ? await conversationOf(id.data, seller) : undefined;
      if (action !== 'k' || item === undefined) {
        await context.edit(EXPIRED);
        return;
      }
      const answer = await take(item, question.letter, seller, {
        key: `tg-callback-${context.callbackQueryId}`,
        updateId: context.updateId,
      });
      await context.edit(answer.text, answer.keyboard);
      return;
    }
    switch (question.kind) {
      case 'send':
      case 'take_back':
        await runSending(context, seller, question);
        return;
      case 'drop':
        await context.edit(await runDrop(context, seller, question.companyId), [
          [nextThingButton()],
        ]);
        return;
      case 'edit':
        // Its buttons are the reasons.
        await context.edit(EXPIRED);
        return;
      case 'ask_model':
      case 'choose':
        await context.edit(await runConfirmed(context, seller, question));
        if (question.kind === 'choose') await showDraft(context, question.letterId, seller);
    }
  }

  /** The reason of a change: pressing it puts the seller's words into the answer. */
  async function handleReason(
    context: CallbackContext,
    seller: Actor,
    key: string,
    value: string,
  ): Promise<void> {
    const question = questions.take(key, seller);
    const reason = EDIT_REASONS.find((item) => item === value);
    if (question?.kind !== 'edit' || reason === undefined) {
      await context.edit(EXPIRED);
      return;
    }
    const letterId = await saveAnswer(question, reason, seller, {
      key: `tg-callback-${context.callbackQueryId}`,
      updateId: context.updateId,
    });
    await context.edit(letterId === undefined ? NOT_WAITING : '✅ Ваш текст стоит в ответе.');
    if (letterId !== undefined) await showDraft(context, letterId, seller);
  }

  return {
    text,
    askForLetter,
    offer,
    letterArrived,
    answerMessages,

    async handleButton(context) {
      const seller = deps.seller(context.userId);
      const [action = '', first = '', second = ''] = context.data.split(':');
      if (action === 'y' || action === 'c' || action === 'k') {
        await handleQuestion(context, seller, action, first, second);
        return;
      }
      if (action === 'r') {
        await handleReason(context, seller, first, second);
        return;
      }
      if (action === 'm' || action === 'b' || action === 's' || action === 'g') {
        const letterId = outreachLetterIdSchema.safeParse(first);
        if (!letterId.success) {
          await context.answer('Неизвестная кнопка.');
          return;
        }
        if (action === 'm') await askModel(context, seller, letterId.data);
        else if (action === 's') await askSend(context, seller, letterId.data, second);
        else if (action === 'b') {
          await askChoose(context, seller, letterId.data, Number.parseInt(second, 10));
        } else {
          await ask(
            context,
            seller,
            { kind: 'take_back', letterId: letterId.data },
            ['↩️ Вернуть ответ в черновики? Он не уйдёт, пока вы не отправите его снова.'],
            '↩️ Вернуть',
          );
        }
        return;
      }
      const companyId = companyIdSchema.safeParse(first);
      const item = companyId.success ? await conversationOf(companyId.data, seller) : undefined;
      if (item === undefined) {
        await context.answer('Компания не найдена');
        return;
      }
      if (action === 'l') {
        const view = await linesView(item);
        await context.reply(view.text, view.keyboard);
        await context.answer('Готовые строки');
        return;
      }
      if (action === 't') {
        const topic = REPLY_TOPICS.find((value) => value === second);
        if (topic === undefined) {
          await context.answer('Такой строки больше нет');
          return;
        }
        const view = await lineView(item, topic);
        await context.reply(view.text, view.keyboard);
        await context.answer(replyEntry(topic).title);
        return;
      }
      if (action === 'd') {
        const open = await database.outreachReplies.openReply(item.companyId, seller, deps.now());
        if (open?.written !== true) {
          await context.reply(open === undefined ? ANSWER_GONE : ANSWER_WAITS, [
            [prepareButton(item.companyId)],
          ]);
          await context.answer('Черновик');
          return;
        }
        await showDraft(context, open.letterId, seller);
        await context.answer('Черновик');
        return;
      }
      if (action === 'e' || action === 'w' || action === 'x') {
        if (item.status !== 'replied' || (await leavingAnswer(database, item.companyId))) {
          const { lines, buttons } = await offer(item, seller);
          await context.reply(lines[0] ?? NOT_WAITING, [
            ...(buttons.length === 0 ? [] : [buttons]),
            [nextThingButton()],
          ]);
          await context.answer('Уже не нужно');
          return;
        }
        if (action === 'x') {
          await ask(
            context,
            seller,
            { kind: 'drop', companyId: item.companyId },
            [
              `🙅 Не отвечать ${item.companyCode}? Черновик и письмо клиента удалятся, компания уйдёт из ожидающих.`,
            ],
            'Не отвечать',
          );
          return;
        }
        if (action === 'e') {
          const open = await database.outreachReplies.openReply(item.companyId, seller, deps.now());
          const words =
            open === undefined
              ? undefined
              : await database.outreach.letterText(open.letterId, seller);
          // The words alone: copying the message takes exactly them.
          if (words !== undefined) await context.reply(words.body.trim());
        }
        await context.reply(askForAnswer(item, seller), [[button('Отмена', 'c')]]);
        await context.answer(action === 'e' ? 'Изменить' : 'Жду ответ');
        return;
      }
      if (action === 'p') {
        if (item.status !== 'replied') {
          await context.reply(
            `${item.companyCode} сейчас не ждёт ответа. Клиент написал снова? Отметьте «💬 Ответили» на карточке.`,
            [[companyButton(`💬 ${item.companyCode}`, item.companyId)]],
          );
          await context.answer('Не ждёт ответа');
          return;
        }
        const lines = await askForLetter(item, seller);
        await context.reply(lines.join('\n'), [
          [linesButton(item.companyId), button('Отмена', 'c')],
        ]);
        await context.answer('Жду письмо');
        return;
      }
      await context.answer('Неизвестная кнопка.');
    },
  };
}
