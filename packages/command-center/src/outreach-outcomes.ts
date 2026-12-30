import type {
  Conversation,
  ConversationSearch,
  Database,
  TransactionScope,
} from '@roi-dealer/database';
import {
  clientCode,
  clientIdSchema,
  COMPANY_AFTER_OUTCOME,
  companyCode,
  companyIdSchema,
  createClient,
  createEngagement,
  draftLetter,
  EDIT_REASONS,
  engagementIdSchema,
  introOffer,
  introOfferLine,
  lettersDay,
  mailboxPauseReason,
  markLetter,
  moveClient,
  moveCompany,
  outreachLetterIdSchema,
  pauseMailbox,
  replyWait,
  sendLetter,
  timestampMs,
  type Actor,
  type Company,
  type CompanyId,
  type CompanyStatus,
  type EditReason,
  type OutreachLetter,
  type OutreachLetterId,
  type OutreachMailbox,
  type Timestamp,
} from '@roi-dealer/domain';
import { KNOWN_MAIL_DOMAINS, OUTREACH_GUARD } from '@roi-dealer/outreach';
import { uuidv7 } from '@roi-dealer/shared';
import {
  callbackButton,
  type CallbackContext,
  type CallbackButton,
  type CommandContext,
  type InlineKeyboard,
  type InlineKeyboardButton,
} from '@roi-dealer/telegram';
import { areaLabel, COMPANY_STATUS_LABELS, nicheLabel } from './companies.js';
import { createConfirmations } from './confirmations.js';
import { nextThingButton } from './day-button.js';
import { formatKyivDate } from './kyiv-time.js';
import type { ChatMessage } from './letter-variants.js';
import {
  bundleHelp,
  firstPrices,
  parseDeal,
  quoteDeal,
  type DealTerms,
  type DealWork,
} from './outreach-deals.js';
import {
  cancelDrafts,
  companyButton,
  dealButton,
  editReasonRows,
  MARKS,
  markButton,
  MARKS_OF,
  OUTREACH_OUTCOMES_PREFIX,
  WAIT_MARKS,
  waitText,
  type Mark,
} from './outreach-marks.js';
import type { OutreachRepliesFlow } from './outreach-replies.js';
import { shorten } from './texts.js';

/*
 * What a company answered (phase 44 part 2b, step 2b-3b; D-068, D-086): /reply finds the company of
 * a seller's own letter by its address, site, code or name and shows the buttons of an answer —
 * they answered, I answered them, not interested, do not write, a complaint, a returned letter, a
 * deal. Every mark is confirmed and runs as one idempotent command; any of them stops the chain. A
 * refusal deletes the address for good, a complaint or returned letters pause the mailbox at once.
 * After «Ответили» the bot waits for the client's letter and drafts the answer (`outreach-replies.ts`,
 * step 2b-3c); «Ответил клиенту» asks whether the draft went out as it was, corrected or in the
 * seller's own words — whose text people send and why they change it is what the letters learn from.
 * A deal makes the client and their work with the price from code (/deal). Only codes are stored
 * here: never the words of an answer.
 */

const MAX_MATCHES = 5;
const MAX_WAITING = 10;
const CHAIN_LETTERS = 3;

const STALE = '⌛ Карточка устарела. Откройте /reply снова.';

export const REPLY_USAGE = [
  'Компания ответила? Пришлите /reply и её почту, сайт, код или название:',
  '/reply info@acme.com',
  '/reply P-000123',
].join('\n');

const DEAL_FROM: readonly CompanyStatus[] = ['contacted', 'replied'];

/** What to look for, from the seller's words after /reply. */
export function replySearch(text: string): ConversationSearch | undefined {
  const words = text.replace(/\s+/g, ' ').trim();
  const code = /^p-?(\d{1,6})$/i.exec(words)?.[1];
  if (code !== undefined && Number(code) > 0) {
    return { by: 'code', value: companyCode(Number(code)) };
  }
  // «John <john@acme.com>» is how Gmail shows a sender.
  const email = /[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+/.exec(words)?.[0];
  if (email !== undefined) return { by: 'email', value: email.toLowerCase() };
  const site = /^(?:https?:\/\/)?(?:www\.)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)(?:[/?#]\S*)?$/i.exec(
    words,
  );
  const domain = site?.[1]?.toLowerCase();
  if (domain !== undefined) {
    // «gmail.com» is the mail of many companies: ask for the whole address or a name.
    return KNOWN_MAIL_DOMAINS.has(domain) ? undefined : { by: 'domain', value: domain };
  }
  return words.length < 3 ? undefined : { by: 'name', value: words };
}

type Pending =
  | {
      readonly kind: 'mark';
      readonly mark: Exclude<Mark, 'answered'>;
      readonly companyId: string;
      readonly version: number;
    }
  | {
      readonly kind: 'deal';
      readonly companyId: string;
      readonly version: number;
      readonly works: readonly DealWork[];
      /** A payment at will for the gift: the work is already with the client (D-105). */
      readonly gift: boolean;
    }
  | {
      readonly kind: 'answered';
      readonly companyId: string;
      readonly version: number;
      /** The draft of the answer in the bot. */
      readonly draft?: SeenDraft | undefined;
    };

interface SeenDraft {
  readonly letterId: OutreachLetterId;
  /** The variant whose text the person saw. */
  readonly variant: number;
}

/** What the seller sent to the client: the draft, corrected or not, or their own words. */
type SentAnswer = 'own' | { readonly draft: SeenDraft; readonly edited?: EditReason | undefined };

export interface OutreachOutcomesDeps {
  readonly database: Database;
  readonly now: () => Timestamp;
  /** The seller who pressed: the owner now; team members with phase 40. */
  readonly seller: (telegramUserId: number) => Actor;
  /** The drafts of answers to clients (step 2b-3c). */
  readonly replies: Pick<OutreachRepliesFlow, 'askForLetter' | 'offer'>;
}

export interface OutreachOutcomesFlow {
  readonly reply: (context: CommandContext) => Promise<void>;
  readonly deal: (context: CommandContext) => Promise<void>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
  /** The card of a company that waits for an answer; none once it does not wait (/day). */
  readonly waitingCard: (seller: Actor, companyId: CompanyId) => Promise<ChatMessage | undefined>;
}

/** What a confirmed mark works on, read again inside its transaction. */
interface Marked {
  readonly company: Company;
  readonly conversation: Conversation;
  readonly letter: OutreachLetter;
  readonly mailbox: OutreachMailbox;
}

/** The company said no: its address goes to «do not write», every contact with it is deleted. */
async function forgetAddress(
  scope: TransactionScope,
  { company, letter }: Marked,
  actor: Actor,
  at: Timestamp,
): Promise<void> {
  const address = await scope.outreach.letterAddress(letter.id, actor);
  if (address?.email !== undefined) {
    await scope.clients.refuse(address.email, actor, at);
    await scope.companies.forgetEmail(address.email, actor);
  }
  await scope.companies.eraseContact(company.id, actor);
}

export function createOutreachOutcomesFlow(deps: OutreachOutcomesDeps): OutreachOutcomesFlow {
  const { database, replies } = deps;
  const nowMs = (): number => timestampMs(deps.now());
  const pending = createConfirmations<Pending>(nowMs);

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
        callbackButton(yes, `${OUTREACH_OUTCOMES_PREFIX}:y:${key}`),
        callbackButton('Отмена', `${OUTREACH_OUTCOMES_PREFIX}:c:${key}`),
      ],
    ]);
  }

  /**
   * «Ответил клиенту». With a draft in the bot one press says what went out: whose words people send
   * and why they change them is what the instructions learn from.
   */
  async function askAnswered(
    context: CallbackContext,
    seller: Actor,
    item: Conversation,
    shown: number,
  ): Promise<void> {
    const answered = {
      kind: 'answered' as const,
      companyId: String(item.companyId),
      version: item.version,
    };
    const open = await database.outreachReplies.openReply(item.companyId, seller, deps.now());
    if (open?.written !== true) {
      await ask(
        context,
        seller,
        answered,
        `✅ Вы ответили ${companyName(item)} в той же переписке?`,
        'Да',
      );
      return;
    }
    // The card of a draft names the variant it shows; from the company's card the last one counts.
    const { current = 1 } = await database.outreachVariants.of(open.letterId, seller);
    const variant = shown > 0 ? shown : current;
    const key = pending.remember(
      { ...answered, draft: { letterId: open.letterId, variant } },
      seller,
    );
    await context.reply(
      `✅ Что вы отправили ${companyName(item)}?\n\nПосле ответа письмо клиента и черновик удалятся. Кнопки действуют 10 минут.`,
      [
        [callbackButton('📋 Черновик как есть', `${OUTREACH_OUTCOMES_PREFIX}:k:${key}`)],
        [callbackButton('✏️ Черновик с правками', `${OUTREACH_OUTCOMES_PREFIX}:e:${key}`)],
        [callbackButton('🙋 Написал сам', `${OUTREACH_OUTCOMES_PREFIX}:w:${key}`)],
        [callbackButton('Отмена', `${OUTREACH_OUTCOMES_PREFIX}:c:${key}`)],
      ],
    );
  }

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

  /** The buttons of a company's card; `first` — the draft of an answer, when it waits for one. */
  function buttonsOf(
    item: Conversation,
    first: readonly InlineKeyboardButton[] = [],
  ): InlineKeyboard {
    const buttons: CallbackButton[] = (MARKS_OF[item.status] ?? []).map((mark) =>
      markButton(mark, item),
    );
    if (DEAL_FROM.includes(item.status)) buttons.splice(1, 0, dealButton(item));
    const rows: (readonly InlineKeyboardButton[])[] = first.length === 0 ? [] : [first];
    for (let index = 0; index < buttons.length; index += 2) {
      rows.push(buttons.slice(index, index + 2));
    }
    return rows;
  }

  /**
   * The line for Claude after the client agreed to the gift (D-105). Shown and never stored with a
   * command: it names the company's site.
   */
  async function giftLine(item: Conversation, seller: Actor): Promise<string> {
    const site = (await database.companies.contact(item.companyId, seller))?.site;
    return `«подарок для ${item.companyCode}, ${site === undefined ? 'сайта нет' : `сайт ${site}`}»`;
  }

  async function card(item: Conversation, seller: Actor): Promise<ChatMessage> {
    const mailbox = await database.repositories.outreachMailboxes.getById(item.mailboxId);
    const offer = introOffer(item.companyCode, item.offerKind);
    const least = `$${String(offer.priceCents / 100)}`;
    const wait =
      item.status === 'replied' && item.answeredAt !== undefined
        ? replyWait(item.answeredAt, deps.now())
        : undefined;
    const answer = await replies.offer(item, seller);
    const lines = [
      `💬 ${item.companyCode}${item.business === undefined ? '' : ` · ${shorten(item.business, 60)}`}`,
      `${nicheLabel(item.niche)} · ${areaLabel(item.area)} · ${COMPANY_STATUS_LABELS[item.status]}`,
      `Письмо ${String(item.step)} из ${String(CHAIN_LETTERS)} ушло ${formatKyivDate(timestampMs(item.sentAt))} с ${mailbox?.code ?? '—'}`,
      `Первая работа: ${offer.variant === 'fixed' ? `ровно ${least}` : `сколько клиент сочтёт честным, от ${least}`}`,
      ...(wait === undefined
        ? []
        : [
            `${WAIT_MARKS[wait.level]} Ждёт вашего ответа ${waitText(wait.minutes)}.`,
            ...answer.lines,
            '',
            `🎁 Согласились на разбор и картинки? Напишите Claude: ${await giftLine(item, seller)}. Срок — один рабочий день.`,
          ]),
      '',
    ];
    if (item.status === 'won') {
      const code = item.clientCode ?? 'C-…';
      lines.push(`Это уже клиент ${code}: /clients, работы — /work ${code}.`);
    } else if (item.status === 'do_not_contact') {
      lines.push('Просила не писать: адрес удалён, писем больше не будет.');
    } else if (MARKS_OF[item.status] !== undefined) {
      lines.push(
        'Что ответила компания? «No», «stop», «unsubscribe», «remove» — это «Не пишите». Автоответ («out of office») — не ответ.',
      );
    }
    return { text: lines.join('\n').trimEnd(), keyboard: buttonsOf(item, answer.buttons) };
  }

  async function waitingView(seller: Actor): Promise<ChatMessage> {
    const waiting = await database.outreachResults.conversations(
      { by: 'waiting' },
      MAX_WAITING,
      seller,
    );
    if (waiting.length === 0) {
      return { text: `💬 Никто не ждёт вашего ответа.\n\n${REPLY_USAGE}`, keyboard: [] };
    }
    const lines = [
      `💬 Ждут вашего ответа: ${String(waiting.length)}${waiting.length === MAX_WAITING ? '+' : ''}`,
    ];
    const rows: InlineKeyboardButton[][] = [];
    for (const item of waiting) {
      const wait =
        item.answeredAt === undefined ? undefined : replyWait(item.answeredAt, deps.now());
      const name =
        item.business === undefined ? nicheLabel(item.niche) : shorten(item.business, 40);
      lines.push(
        `${WAIT_MARKS[wait?.level ?? 'ok']} ${item.companyCode} · ${name}${wait === undefined ? '' : ` · ${waitText(wait.minutes)}`}`,
      );
      const button = companyButton(item.companyCode, item.companyId);
      const last = rows.at(-1);
      if (last === undefined || last.length >= 3) rows.push([button]);
      else last.push(button);
    }
    lines.push(
      '',
      'Нажмите код компании: пришлёте письмо клиента — подготовлю ответ. Лучше ответить за час.',
      '',
      REPLY_USAGE,
    );
    return { text: lines.join('\n'), keyboard: rows };
  }

  /** The seller's companies for the words of /reply, one more than the bot shows. */
  async function find(search: ConversationSearch, seller: Actor): Promise<Conversation[]> {
    const lookUp = (words: ConversationSearch): Promise<Conversation[]> =>
      database.outreachResults.conversations(words, MAX_MATCHES + 1, seller);
    const found = await lookUp(search);
    if (found.length > 0) return found;
    // People answer from another address of the same company: owner@ instead of info@.
    if (search.by === 'email') {
      const domain = search.value.slice(search.value.lastIndexOf('@') + 1);
      return KNOWN_MAIL_DOMAINS.has(domain) ? [] : lookUp({ by: 'domain', value: domain });
    }
    // «J.R.Roofing» looks like a site but is a name.
    return search.by === 'domain' ? lookUp({ by: 'name', value: search.value }) : [];
  }

  /** The prices of the first job, for «Договорились» and a bare /deal. */
  function dealView(item: Conversation): ChatMessage {
    const offer = introOffer(item.companyCode, item.offerKind);
    const target = `${String(item.companyId)}:${String(item.version)}`;
    return {
      text: [
        `🤝 ${item.companyCode}: на сколько договорились за первую работу?`,
        offer.variant === 'fixed'
          ? 'Этой компании называем точную цену: идёт тест двух цен.'
          : `Этой компании называем «сколько сочтёте честным», от $${String(offer.priceCents / 100)}. Другая сумма: /deal ${item.companyCode} первая 85`,
        `Заплатили за разбор и картинки: /deal ${item.companyCode} подарок 40`,
        '',
        bundleHelp(item.companyCode),
      ].join('\n'),
      keyboard: [
        firstPrices(offer).map((cents) =>
          callbackButton(
            `$${String(cents / 100)}`,
            `${OUTREACH_OUTCOMES_PREFIX}:m:${target}:${String(cents)}`,
          ),
        ),
      ],
    };
  }

  async function askDeal(
    context: CommandContext | CallbackContext,
    seller: Actor,
    item: Conversation,
    terms: DealTerms,
  ): Promise<void> {
    const result = quoteDeal(terms, introOffer(item.companyCode, item.offerKind), item.offerKind);
    if ('error' in result) {
      await context.reply(result.error);
      return;
    }
    const { quote } = result;
    if (quote.needsOwner && seller.type !== 'owner') {
      await context.reply(
        [...quote.lines, '', 'Такую скидку даёт только владелец — напишите ему.'].join('\n'),
      );
      return;
    }
    await ask(
      context,
      seller,
      {
        kind: 'deal',
        companyId: String(item.companyId),
        version: item.version,
        works: quote.works,
        gift: terms.kind === 'gift',
      },
      [
        `🤝 Сделка с ${item.companyCode}${item.business === undefined ? '' : ` · ${shorten(item.business, 60)}`}`,
        ...quote.lines,
        '',
        'Запишу клиента с контактом и работу?',
      ].join('\n'),
      '🤝 Записать',
    );
  }

  /**
   * The seller answered the client: the draft they sent, or an answer in their own words, is a sent
   * letter now; the client's words and every draft are deleted with it.
   */
  async function applyAnswered(
    scope: TransactionScope,
    { company, conversation, letter, mailbox }: Marked,
    sent: SentAnswer,
    actor: Actor,
    at: Timestamp,
  ): Promise<string> {
    const { companies, outreachLetters } = scope.repositories;
    // A draft whose day is over cannot be chosen any more: the answer counts as the seller's own.
    const draft =
      sent !== 'own' &&
      (await scope.outreachVariants.choose(sent.draft.letterId, sent.draft.variant, actor, at))
        ? await outreachLetters.getById(sent.draft.letterId)
        : undefined;
    if (sent === 'own' || draft === undefined) {
      await cancelDrafts(scope, company.id, { actor, at }, ['answer']);
      const answer = draftLetter(
        {
          companyId: company.id,
          seller: letter.seller,
          kind: 'answer',
          template: 'reply',
          offerKind: letter.offerKind,
          ...(letter.introVariant === undefined ? {} : { introVariant: letter.introVariant }),
          dueOn: lettersDay(at),
        },
        { id: outreachLetterIdSchema.parse(uuidv7()), actor, at },
      );
      await outreachLetters.insert(answer);
      await outreachLetters.update(sendLetter(answer, mailbox, { actor, at }), actor);
    } else {
      await outreachLetters.update(sendLetter(draft, mailbox, { actor, at }), actor);
      await scope.outreachVariants.take(draft.id, actor, at);
      if (sent.edited !== undefined) {
        await scope.outreachResults.recordEdit(
          { letterId: draft.id, action: 'edit', reason: sent.edited },
          actor,
          at,
        );
      }
      await scope.outreachReplies.forgetTexts(draft.id, actor);
    }
    await companies.update(moveCompany(company, 'contacted', { actor, at }), actor);
    const waited =
      conversation.answeredAt === undefined
        ? ''
        : ` через ${waitText(replyWait(conversation.answeredAt, at).minutes)}`;
    return `✅ ${company.code}: вы ответили${waited}. Напишут снова — кнопка ниже.`;
  }

  /** What the confirmed mark changes; returns the words for the seller. */
  async function applyMark(
    scope: TransactionScope,
    marked: Marked,
    mark: Exclude<Mark, 'answered'>,
    actor: Actor,
    at: Timestamp,
  ): Promise<string> {
    const { company, letter, mailbox } = marked;
    const { companies, outreachLetters, outreachMailboxes } = scope.repositories;
    const code = company.code;
    const move = (status: CompanyStatus) =>
      companies.update(moveCompany(company, status, { actor, at }), actor);
    const record = (outcome: 'replied' | 'not_interested' | 'stop' | 'complaint') =>
      scope.outreachResults.recordOutcome({ letterId: letter.id, outcome }, actor, at);
    const pause = async (reason: 'bounces' | 'complaint'): Promise<boolean> => {
      if (mailbox.status !== 'active') return false;
      await outreachMailboxes.update(
        pauseMailbox(mailbox, reason, { actor: OUTREACH_GUARD, at }),
        OUTREACH_GUARD,
      );
      return true;
    };

    await cancelDrafts(scope, company.id, { actor, at });
    if (mark === 'bounced') {
      await outreachLetters.update(markLetter(letter, 'bounced', { actor, at }), actor);
      await move('lost');
      const recent = await scope.outreach.mailboxRecent(mailbox.id, mailbox.updatedAt, actor);
      const reason = mailboxPauseReason(recent.letters, recent.complaints);
      const paused = reason !== undefined && (await pause(reason));
      return [
        `↩️ ${code}: письмо вернулось, этот адрес больше не берём.`,
        ...(paused
          ? [
              `⛔ ${mailbox.code} на паузе: вернулось больше 2 % последних писем. Не отправляйте с него ничего и напишите Claude — разберём базу. Снимает паузу владелец: /mailbox resume ${mailbox.code}.`,
            ]
          : []),
      ].join('\n');
    }
    if (mark === 'replied') {
      await record('replied');
      await move(COMPANY_AFTER_OUTCOME.replied);
      return `💬 ${code}: ответили. Других писем цепочки не будет.`;
    }
    if (mark === 'not_interested') {
      await record('not_interested');
      await move(COMPANY_AFTER_OUTCOME.not_interested);
      return `🙅 ${code}: не интересно. Больше не пишем.`;
    }
    if (mark === 'complaint' && letter.status === 'sent') {
      await outreachLetters.update(markLetter(letter, 'complained', { actor, at }), actor);
    }
    await forgetAddress(scope, marked, actor, at);
    await record(mark);
    await move(COMPANY_AFTER_OUTCOME[mark]);
    if (mark === 'stop') {
      return `🚫 ${code}: адрес удалён и в списке «не писать» навсегда.`;
    }
    await pause('complaint');
    return [
      `⚠️ ${code}: жалоба записана, адрес удалён и в списке «не писать» навсегда.`,
      `⛔ ${mailbox.code} на паузе: не отправляйте с него новых писем. Напишите Claude — разберём, что пошло не так. Снимает паузу владелец: /mailbox resume ${mailbox.code}.`,
    ].join('\n');
  }

  /** The company became a client: the client with its contact, the works and the journal's line. */
  async function applyDeal(
    scope: TransactionScope,
    { company, letter }: Marked,
    { works, gift }: { readonly works: readonly DealWork[]; readonly gift: boolean },
    actor: Actor,
    at: Timestamp,
  ): Promise<string> {
    const repos = scope.repositories;
    await cancelDrafts(scope, company.id, { actor, at });
    let current = company;
    for (const status of ['replied', 'won'] as const) {
      if (current.status === status) continue;
      current = moveCompany(current, status, { actor, at });
      await repos.companies.update(current, actor);
    }
    const client = createClient(
      {
        code: clientCode(await repos.clients.nextNumber()),
        vertical: nicheLabel(company.niche),
        market: 'US',
        channel: 'direct',
      },
      { id: clientIdSchema.parse(uuidv7()), actor, at },
    );
    await repos.clients.insert(client);
    await repos.clients.update(moveClient(client, 'won', { actor, at }), actor);
    const contact = await scope.companies.contact(company.id, actor);
    const business = contact?.business?.trim().slice(0, 120).trim();
    const site = (contact?.site?.length ?? 0) > 200 ? undefined : contact?.site;
    if ([business, site, contact?.email, contact?.phone].some((value) => value !== undefined)) {
      await scope.clients.saveContact(
        {
          clientId: client.id,
          source: 'public_site',
          business,
          site,
          email: contact?.email,
          phone: contact?.phone,
        },
        actor,
        at,
      );
    }
    for (const work of works) {
      await repos.engagements.insert(
        createEngagement(
          { clientId: client.id, ...work },
          { id: engagementIdSchema.parse(uuidv7()), actor, at },
        ),
      );
    }
    await scope.outreachResults.recordOutcome(
      { letterId: letter.id, outcome: 'deal', clientId: client.id },
      actor,
      at,
    );
    return [
      `🤝 ${company.code} → клиент ${client.code}. Работа записана: /work ${client.code}`,
      '',
      'Дальше:',
      ...(gift
        ? [
            '1. Счёт на эту сумму — клиенту в той же переписке.',
            `2. Деньги пришли: /income <сумма> прямой ${client.code} разбор и картинки — и работу в /work ${client.code} «в работе», потом «сдана».`,
            '3. Поблагодарите и предложите первую работу:',
            introOfferLine(introOffer(company.code, letter.offerKind)),
            `Согласятся — /work ${client.code} <цена> первая работа.`,
          ]
        : [
            '1. Договор и счёт на предоплату — клиенту в той же переписке.',
            `2. Деньги пришли: /income <сумма> прямой ${client.code} предоплата — и работу в /work ${client.code} «в работе».`,
            `3. Напишите Claude «готовим работу для ${client.code}».`,
          ]),
    ].join('\n');
  }

  /** The confirmed change in one idempotent command; returns what to tell the seller. */
  async function runConfirmed(
    context: CallbackContext,
    seller: Actor,
    item: Pending,
    sent: SentAnswer = 'own',
  ): Promise<string> {
    const { result } = await database.command(
      {
        name: `outreach.${item.kind === 'mark' ? item.mark : item.kind}`,
        idempotencyKey: `tg-callback-${context.callbackQueryId}`,
        correlationId: `tg-update-${String(context.updateId)}`,
      },
      async (scope) => {
        const at = deps.now();
        const companyId = companyIdSchema.parse(item.companyId);
        const [conversation] = await scope.outreachResults.conversations(
          { by: 'company', companyId },
          1,
          seller,
        );
        if (conversation === undefined || conversation.version !== item.version) return STALE;
        const [company, letter, mailbox] = [
          await scope.repositories.companies.getById(companyId),
          await scope.repositories.outreachLetters.getById(conversation.letterId),
          await scope.repositories.outreachMailboxes.getById(conversation.mailboxId),
        ];
        if (company === undefined || letter === undefined || mailbox === undefined) return STALE;
        const marked: Marked = { company, conversation, letter, mailbox };
        if (item.kind === 'deal') {
          return DEAL_FROM.includes(company.status)
            ? applyDeal(scope, marked, item, seller, at)
            : STALE;
        }
        const mark = item.kind === 'answered' ? item.kind : item.mark;
        if (MARKS_OF[company.status]?.includes(mark) !== true) return STALE;
        return mark === 'answered'
          ? applyAnswered(scope, marked, sent, seller, at)
          : applyMark(scope, marked, mark, seller, at);
      },
    );
    return result;
  }

  /** What stands under the result: the next step with the same company. */
  async function nextStep(companyId: string, seller: Actor): Promise<ChatMessage> {
    const item = await conversationOf(companyIdSchema.parse(companyId), seller);
    if (item?.status === 'replied') {
      const { buttons } = await replies.offer(item, seller);
      return {
        text: `\n\n${(await replies.askForLetter(item, seller)).join('\n')}`,
        keyboard: buttonsOf(item, buttons),
      };
    }
    if (item?.status !== 'contacted') return { text: '', keyboard: [[nextThingButton()]] };
    return {
      text: `\n\n🎁 Обещали разбор и картинки? Напишите Claude: ${await giftLine(item, seller)}. Срок — один рабочий день. К подарку приложите строку «🔧 Первая работа» из «📚 Готовых строк».`,
      keyboard: [
        [companyButton(`💬 ${item.companyCode}: написали снова`, item.companyId)],
        [nextThingButton()],
      ],
    };
  }

  const companyName = (item: Conversation): string =>
    `${item.companyCode}${item.business === undefined ? '' : ` (${shorten(item.business, 60)})`}`;

  function markQuestion(
    item: Conversation,
    mark: Exclude<Mark, 'answered'>,
    mailbox: string,
  ): string {
    const code = companyName(item);
    switch (mark) {
      case 'replied':
        return `💬 ${code} ответила — человек, а не автоответ? Других писем цепочки не будет, пойдёт счёт времени до вашего ответа.`;
      case 'not_interested':
        return `🙅 ${code} вежливо отказалась: «не сейчас», «уже есть подрядчик»? Больше не пишем.\nЕсли в ответе «no», «stop», «unsubscribe» или «remove» — отмените и нажмите «Не пишите»: так мы обещали в письме.`;
      case 'stop':
        return `🚫 ${code} просит не писать? Адрес удалится и навсегда попадёт в список «не писать». Вернуть нельзя.`;
      case 'complaint':
        return `⚠️ ${code} пожаловалась на спам? Адрес удалится навсегда, ${mailbox} сразу встанет на паузу.`;
      case 'bounced':
        return `↩️ Письмо ${code} вернулось («Address not found», «Delivery failed»)? Адрес больше не берём. Два возврата из последних 50 писем ставят ${mailbox} на паузу.`;
    }
  }

  /** The buttons with a key: yes, no, or what went out to the client. */
  async function handleAnswer(
    context: CallbackContext,
    seller: Actor,
    action: 'y' | 'c' | 'k' | 'e' | 'w',
    key: string,
    reasonKey: string,
  ): Promise<void> {
    const reason = EDIT_REASONS.find((value) => value === reasonKey);
    const asked = pending.peek(key, seller);
    if (action === 'e' && reason === undefined && asked?.kind === 'answered') {
      await context.edit(
        '✏️ Что пришлось поправить? По причинам улучшаем инструкцию AI.',
        editReasonRows(
          (value) => `${OUTREACH_OUTCOMES_PREFIX}:e:${key}:${value}`,
          `${OUTREACH_OUTCOMES_PREFIX}:c:${key}`,
        ),
      );
      return;
    }
    const item = pending.take(key, seller);
    if (item === undefined) {
      await context.edit(STALE);
      return;
    }
    if (action === 'c') {
      await context.edit('Отменено. Ничего не изменено.');
      return;
    }
    const draft = item.kind === 'answered' ? item.draft : undefined;
    const sent: SentAnswer =
      draft === undefined || action === 'w' || action === 'y'
        ? 'own'
        : { draft, ...(action === 'e' ? { edited: reason } : {}) };
    const text = await runConfirmed(context, seller, item, sent);
    context.logger.info('outreach outcome', {
      kind: item.kind === 'mark' ? item.mark : item.kind,
    });
    const next = await nextStep(item.companyId, seller);
    await context.edit(`${text}${text === STALE ? '' : next.text}`, next.keyboard);
  }

  return {
    async waitingCard(seller, companyId) {
      const item = await conversationOf(companyId, seller);
      return item?.status === 'replied' ? card(item, seller) : undefined;
    },

    async reply(context) {
      const seller = deps.seller(context.userId);
      if (context.args.trim() === '') {
        const view = await waitingView(seller);
        await context.reply(view.text, view.keyboard);
        return;
      }
      const search = replySearch(context.args);
      if (search === undefined) {
        await context.reply(REPLY_USAGE);
        return;
      }
      const found = await find(search, seller);
      const [only] = found;
      if (only === undefined) {
        await context.reply(
          [
            'Не нашёл такой компании среди ваших писем.',
            'Отвечают часто с другой почты — пришлите название: оно в первой строке нашего письма, после «Hi».',
          ].join('\n'),
        );
        return;
      }
      if (found.length === 1) {
        const view = await card(only, seller);
        await context.reply(view.text, view.keyboard);
        return;
      }
      const shown = found.slice(0, MAX_MATCHES);
      await context.reply(
        [
          found.length > shown.length
            ? `Нашлось много, показываю ${String(shown.length)}. Уточните или выберите:`
            : 'Нашлось несколько — выберите:',
          ...shown.map(
            (item) =>
              `${item.companyCode} · ${shorten(item.business ?? nicheLabel(item.niche), 50)} · ${areaLabel(item.area)} · ${COMPANY_STATUS_LABELS[item.status]}`,
          ),
        ].join('\n'),
        shown.map((item) => [
          companyButton(
            `${item.companyCode} · ${shorten(item.business ?? nicheLabel(item.niche), 30)}`,
            item.companyId,
          ),
        ]),
      );
    },

    async deal(context) {
      const seller = deps.seller(context.userId);
      const parsed = parseDeal(context.args);
      if ('error' in parsed) {
        await context.reply(parsed.error);
        return;
      }
      const [item] = await find({ by: 'code', value: parsed.code }, seller);
      if (item === undefined) {
        await context.reply(`${parsed.code}: ваших писем этой компании нет.`);
        return;
      }
      if (parsed.terms === undefined || !DEAL_FROM.includes(item.status)) {
        const view = DEAL_FROM.includes(item.status) ? dealView(item) : await card(item, seller);
        await context.reply(view.text, view.keyboard);
        return;
      }
      await askDeal(context, seller, item, parsed.terms);
    },

    async handleButton(context) {
      const seller = deps.seller(context.userId);
      const [action = '', first = '', second = '', third = ''] = context.data.split(':');
      if (action === 'y' || action === 'c' || action === 'k' || action === 'e' || action === 'w') {
        await handleAnswer(context, seller, action, first, second);
        return;
      }
      const id = companyIdSchema.safeParse(first);
      const item = id.success ? await conversationOf(id.data, seller) : undefined;
      if (item === undefined) {
        await context.answer('Компания не найдена');
        return;
      }
      const mark = Object.hasOwn(MARKS, action) ? MARKS[action as keyof typeof MARKS] : undefined;
      const allowed =
        mark === undefined
          ? DEAL_FROM.includes(item.status)
          : MARKS_OF[item.status]?.includes(mark) === true;
      if (action === 'v' || String(item.version) !== second || !allowed) {
        const view = await card(item, seller);
        await context.reply(view.text, view.keyboard);
        await context.answer(action === 'v' ? item.companyCode : 'Карточка обновилась');
        return;
      }
      if (mark === 'answered') {
        await askAnswered(context, seller, item, Number.parseInt(third, 10) || 0);
        await context.answer('Подтвердите');
        return;
      }
      if (mark !== undefined) {
        const mailbox = await database.repositories.outreachMailboxes.getById(item.mailboxId);
        await ask(
          context,
          seller,
          { kind: 'mark', mark, companyId: String(item.companyId), version: item.version },
          markQuestion(item, mark, mailbox?.code ?? 'ящик'),
          'Да',
        );
        await context.answer('Подтвердите');
        return;
      }
      if (action === 'd') {
        const view = dealView(item);
        await context.reply(view.text, view.keyboard);
        await context.answer('Сделка');
        return;
      }
      if (action === 'm') {
        await askDeal(context, seller, item, { kind: 'first', priceCents: Number(third) });
        await context.answer('Подтвердите');
        return;
      }
      await context.answer('Неизвестная кнопка.');
    },
  };
}
