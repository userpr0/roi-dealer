import { modelName } from '@roi-dealer/ai-runtime';
import type { Conversation, Database, LetterVariants, VariantAnswer } from '@roi-dealer/database';
import {
  ASKS_PER_LETTER,
  companyIdSchema,
  draftLetter,
  lettersDay,
  outreachLetterIdSchema,
  REPLY_TOPICS,
  timestampMs,
  type Actor,
  type CompanyId,
  type OutreachLetterId,
  type ReplyIntent,
  type ReplyNote,
  type ReplyTopic,
  type Timestamp,
} from '@roi-dealer/domain';
import {
  clientText,
  composeAnswer,
  REPLY_KNOWLEDGE,
  REPLY_TEMPLATE,
  replyEntry,
} from '@roi-dealer/outreach';
import { uuidv7 } from '@roi-dealer/shared';
import {
  callbackButton,
  copyButtons,
  type CallbackButton,
  type CallbackContext,
  type InlineKeyboard,
  type TextContext,
} from '@roi-dealer/telegram';
import { areaLabel, nicheLabel } from './companies.js';
import { actorKey, createConfirmations } from './confirmations.js';
import {
  agentStopped,
  authorsLine,
  variantLabel,
  variantName,
  type ChatMessage,
} from './letter-variants.js';
import { cancelDrafts, companyButton, markButton } from './outreach-marks.js';
import { shorten } from './texts.js';

/*
 * The answer to a client in the bot (phase 44 part 2b, step 2b-3c; D-086, D-109). The seller sends
 * what the client wrote as a plain message; the worker's agent reads it, chooses the ready lines and
 * writes a sentence around them. The draft comes back as two messages: the English text alone, so
 * copying the message takes exactly the letter, and its card — who wrote it, what the client wants,
 * what the base cannot answer, the buttons. «📚 Готовые строки» gives every line of the base without
 * AI. The seller sends the answer from Gmail and presses «✅ Ответил клиенту» (`outreach-outcomes.ts`).
 * The client's words live only in `outreach_client_texts`, until the answer leaves and a day at the
 * latest; the bot never logs them and keeps them in memory only while it asks whose letter it is.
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

const ANSWER_WAITS = '⏳ Черновик уже готовится — пришлю его сюда.';
const ANSWER_GONE =
  'Этого черновика уже нет: он удаляется после ответа и через сутки. Пришлите письмо клиента ещё раз.';
const ASKS_SPENT = `Другие AI уже ответили ${String(ASKS_PER_LETTER)} раза. Дело не в модели: возьмите «📚 Готовые строки» и напишите сами.`;
const WITHOUT_AI = 'Ждать не нужно: «📚 Готовые строки» работают без AI.';
const EXPIRED = '⌛ Кнопка устарела. Откройте компанию: /reply.';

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
  | { readonly kind: 'whose'; readonly letter: ClientLetter };

interface AwaitedLetter {
  readonly companyId: CompanyId;
  readonly companyCode: string;
  readonly untilMs: number;
}

const button = (label: string, ...parts: readonly string[]): CallbackButton =>
  callbackButton(label, [OUTREACH_REPLIES_PREFIX, ...parts].join(':'));

const linesButton = (companyId: CompanyId): CallbackButton =>
  button('📚 Готовые строки', 'l', String(companyId));
const draftButton = (companyId: CompanyId): CallbackButton =>
  button('📄 Черновик ответа', 'd', String(companyId));
const prepareButton = (companyId: CompanyId): CallbackButton =>
  button('✍️ Подготовить ответ', 'p', String(companyId));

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
  /** Whose letter a seller's next plain message is. */
  const awaited = new Map<string, AwaitedLetter>();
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
    awaited.set(actorKey(seller), { companyId, companyCode, untilMs: nowMs() + WINDOW_MS });
    const principal = await database.repositories.principals.getByActor(REPLY_WRITER);
    return [
      `✍️ ${companyCode}: пришлите сюда письмо клиента следующим сообщением — скопируйте его из Gmail целиком. Черновик ответа придёт через минуту-две, цены и условия в нём ставит код.`,
      'Письмо хранится только до вашего ответа, не дольше суток.',
      ...(principal?.status === 'active'
        ? []
        : [
            '⏳ Агент «Черновики ответов клиентам» ждёт вашего «да» в /decisions — черновик придёт после него.',
          ]),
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
        const { outreachLetters } = scope.repositories;
        const last = await outreachLetters.getById(conversation.letterId);
        if (last === undefined) return 'not_waiting';
        await cancelDrafts(scope, companyId, { actor: seller, at }, ['answer']);
        const answer = draftLetter(
          {
            companyId,
            seller: last.seller,
            kind: 'answer',
            template: REPLY_TEMPLATE,
            offerKind: last.offerKind,
            ...(last.introVariant === undefined ? {} : { introVariant: last.introVariant }),
            dueOn: lettersDay(at),
          },
          { id: outreachLetterIdSchema.parse(uuidv7()), actor: seller, at },
        );
        await outreachLetters.insert(answer);
        await scope.outreachReplies.saveClientText(answer.id, letter.text, seller, at);
        await scope.outreachVariants.ask(answer.id, seller, at);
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
    const open = await database.outreachReplies.openReply(companyId, seller, deps.now());
    const waiting =
      open !== undefined && (await database.outreachVariants.of(open.letterId, seller)).waiting;
    return {
      lines: waiting ? [ANSWER_WAITS] : [],
      buttons: [
        open?.written === true ? draftButton(companyId) : prepareButton(companyId),
        linesButton(companyId),
      ],
    };
  }

  /** The ready lines of the base: the seller chooses what the client asked about. */
  function linesView({ companyId, companyCode }: Conversation): ChatMessage {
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
      keyboard: rows,
    };
  }

  function lineView(item: Conversation, topic: ReplyTopic): ChatMessage {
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
        [linesButton(item.companyId), companyButton(`💬 ${item.companyCode}`, item.companyId)],
      ].filter((row) => row.length > 0),
    };
  }

  /** What the seller should know before sending the draft. */
  function noteLines(note: ReplyNote | undefined): string[] {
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
        ? [
            '🎁 Обещаем разбор и картинки за один рабочий день: после «✅ Ответил клиенту» дам строку для Claude.',
          ]
        : []),
    ];
  }

  /** The draft as two messages: the text alone, so copying takes exactly it, then its card. */
  async function draftMessages(
    letterId: OutreachLetterId,
    seller: Actor,
  ): Promise<readonly ChatMessage[]> {
    const [letter, words, facts, variants, sender] = await Promise.all([
      database.repositories.outreachLetters.getById(letterId),
      database.outreach.letterText(letterId, seller),
      database.outreach.letterFacts(letterId, seller),
      database.outreachVariants.of(letterId, seller),
      database.outreach.sender(seller, seller),
    ]);
    const item = facts === undefined ? undefined : await conversationOf(facts.companyId, seller);
    if (letter?.status !== 'draft' || words === undefined || item === undefined) {
      return [{ text: ANSWER_GONE, keyboard: [] }];
    }
    const id = String(letterId);
    const authors = authorsLine(variants);
    const others = variants.written.filter((variant) => variant.number !== variants.current);
    return [
      {
        text: sender === undefined ? words.body.trim() : composeAnswer(words.body, sender),
        keyboard: [],
      },
      {
        text: [
          `👆 Ответ для ${item.companyCode} · ${nicheLabel(item.niche)} · ${areaLabel(item.area)}`,
          ...(authors === undefined ? [] : [authors]),
          ...(variants.waiting ? [ANSWER_WAITS] : []),
          ...noteLines(words.note),
          ...(sender === undefined ? ['⚠️ Нет подписи: /signature.'] : []),
          '',
          'Скопируйте сообщение выше, вставьте в Gmail ответом в той же переписке, прочитайте и отправьте. Потом — «✅ Ответил клиенту».',
        ].join('\n'),
        keyboard: [
          [markButton('answered', item, variants.current)],
          ...(variants.waiting || variants.asks >= ASKS_PER_LETTER
            ? []
            : [[button('🤖 Спросить другую AI', 'm', id)]]),
          // Every other variant can be taken back until the answer leaves.
          ...others.map((variant) => [
            button(`↩️ Вернуть: ${variantName(variant)}`, 'b', id, String(variant.number)),
          ]),
          [linesButton(item.companyId), companyButton(`💬 ${item.companyCode}`, item.companyId)],
        ],
      },
    ];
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
                variants.written.length > 0 ? [draftButton(item.companyId)] : [],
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
    const refusal = variants.waiting
      ? ANSWER_WAITS
      : variants.asks >= ASKS_PER_LETTER
        ? ASKS_SPENT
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

  /** The confirmed question in one idempotent command; returns what to tell the seller. */
  async function runConfirmed(
    context: CallbackContext,
    seller: Actor,
    question: Exclude<Question, { readonly kind: 'whose' }>,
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
    await context.edit(await runConfirmed(context, seller, question));
    if (question.kind === 'choose') {
      for (const message of await draftMessages(question.letterId, seller)) {
        await context.reply(message.text, message.keyboard);
      }
    }
  }

  return {
    text,
    askForLetter,
    offer,
    answerMessages,

    async handleButton(context) {
      const seller = deps.seller(context.userId);
      const [action = '', first = '', second = ''] = context.data.split(':');
      if (action === 'y' || action === 'c' || action === 'k') {
        await handleQuestion(context, seller, action, first, second);
        return;
      }
      if (action === 'm' || action === 'b') {
        const letterId = outreachLetterIdSchema.safeParse(first);
        if (!letterId.success) {
          await context.answer('Неизвестная кнопка.');
          return;
        }
        if (action === 'm') await askModel(context, seller, letterId.data);
        else await askChoose(context, seller, letterId.data, Number.parseInt(second, 10));
        return;
      }
      const companyId = companyIdSchema.safeParse(first);
      const item = companyId.success ? await conversationOf(companyId.data, seller) : undefined;
      if (item === undefined) {
        await context.answer('Компания не найдена');
        return;
      }
      if (action === 'l') {
        const view = linesView(item);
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
        const view = lineView(item, topic);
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
        for (const message of await draftMessages(open.letterId, seller)) {
          await context.reply(message.text, message.keyboard);
        }
        await context.answer('Черновик');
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
