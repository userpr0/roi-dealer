import { randomBytes } from 'node:crypto';
import type {
  Conversation,
  ConversationSearch,
  Database,
  TransactionScope,
} from '@roi-dealer/database';
import {
  cancelLetter,
  clientCode,
  clientIdSchema,
  COMPANY_AFTER_OUTCOME,
  companyCode,
  companyIdSchema,
  createClient,
  createEngagement,
  draftLetter,
  engagementIdSchema,
  GIFT_ITEMS,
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
  type OutreachLetter,
  type OutreachMailbox,
  type Timestamp,
} from '@roi-dealer/domain';
import { KNOWN_MAIL_DOMAINS, OUTREACH_GUARD } from '@roi-dealer/outreach';
import { uuidv7 } from '@roi-dealer/shared';
import {
  callbackButton,
  type CallbackContext,
  type CommandContext,
  type InlineKeyboard,
  type InlineKeyboardButton,
} from '@roi-dealer/telegram';
import { areaLabel, COMPANY_STATUS_LABELS, nicheLabel } from './companies.js';
import { CONFIRMATION_TTL_MS } from './kill-switch.js';
import { formatKyivDate } from './kyiv-time.js';
import {
  bundleHelp,
  firstPrices,
  parseDeal,
  quoteDeal,
  type DealTerms,
  type DealWork,
} from './outreach-deals.js';
import { shorten } from './texts.js';

/*
 * What a company answered (phase 44 part 2b, step 2b-3b; D-068, D-086): /reply finds the company of
 * a seller's own letter by its address, site, code or name and shows the buttons of an answer —
 * they answered, I answered them, not interested, do not write, a complaint, a returned letter, a
 * deal. Every mark is confirmed and runs as one idempotent command; any of them stops the chain. A
 * refusal deletes the address for good, a complaint or returned letters pause the mailbox at once.
 * After a "yes" the bot says how the gift is prepared (D-105: a review of the site and five
 * pictures) and gives the line of the first paid job. A deal makes the client and their work with
 * the price from code (/deal). Only codes are stored: never the words of an answer.
 */

/** Buttons: `oo:<action>:<company>:<version>`, `oo:<y|c>:<nonce>`. */
export const OUTREACH_OUTCOMES_PREFIX = 'oo';
const MAX_PENDING = 30;
const MAX_MATCHES = 5;
const MAX_WAITING = 10;
const CHAIN_LETTERS = 3;

const STALE = '⌛ Карточка устарела. Откройте /reply снова.';

export const REPLY_USAGE = [
  'Компания ответила? Пришлите /reply и её почту, сайт, код или название:',
  '/reply info@acme.com',
  '/reply P-000123',
].join('\n');

/** What a seller marks, by the letter of its button. */
const MARKS = {
  r: 'replied',
  a: 'answered',
  i: 'not_interested',
  s: 'stop',
  p: 'complaint',
  b: 'bounced',
} as const;
type Mark = (typeof MARKS)[keyof typeof MARKS];

const MARK_BUTTONS: Readonly<Record<Mark, { readonly action: string; readonly label: string }>> = {
  replied: { action: 'r', label: '💬 Ответили' },
  answered: { action: 'a', label: '✅ Ответил клиенту' },
  not_interested: { action: 'i', label: '🙅 Не интересно' },
  stop: { action: 's', label: '🚫 Не пишите' },
  complaint: { action: 'p', label: '⚠️ Жалоба на спам' },
  bounced: { action: 'b', label: '↩️ Вернулось' },
};

/** The marks a company may get now; a client and a refusal get none. */
const MARKS_OF: Readonly<Partial<Record<CompanyStatus, readonly Mark[]>>> = {
  contacted: ['replied', 'bounced', 'not_interested', 'stop', 'complaint'],
  replied: ['answered', 'not_interested', 'stop', 'complaint'],
  lost: ['replied', 'stop', 'complaint'],
};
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

/** «12 мин», «2 ч 10 мин», «3 дн.» */
export function waitText(minutes: number): string {
  if (minutes < 60) return `${String(minutes)} мин`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 48) return `${String(Math.floor(hours / 24))} дн.`;
  const rest = minutes % 60;
  return rest === 0 ? `${String(hours)} ч` : `${String(hours)} ч ${String(rest)} мин`;
}

const WAIT_MARKS = { ok: '💬', nudge: '⏰', escalate: '🔴' } as const;

interface View {
  readonly text: string;
  readonly keyboard: InlineKeyboard;
}

type Pending =
  | {
      readonly kind: 'mark';
      readonly mark: Mark;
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
    };

interface Remembered {
  readonly item: Pending;
  readonly seller: string;
  readonly expiresAtMs: number;
}

export interface OutreachOutcomesDeps {
  readonly database: Database;
  readonly now: () => Timestamp;
  /** The seller who pressed: the owner now; team members with phase 40. */
  readonly seller: (telegramUserId: number) => Actor;
}

export interface OutreachOutcomesFlow {
  readonly reply: (context: CommandContext) => Promise<void>;
  readonly deal: (context: CommandContext) => Promise<void>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
}

const actorKey = (actor: Actor): string => `${actor.type}:${actor.id}`;

/** What a confirmed mark works on, read again inside its transaction. */
interface Marked {
  readonly company: Company;
  readonly conversation: Conversation;
  readonly letter: OutreachLetter;
  readonly mailbox: OutreachMailbox;
}

/** No more letters of the chain: its drafts are cancelled. */
async function stopChain(
  scope: TransactionScope,
  companyId: CompanyId,
  actor: Actor,
  at: Timestamp,
): Promise<void> {
  const letters = await scope.repositories.outreachLetters.listByCompany(companyId);
  for (const letter of letters) {
    if (letter.status !== 'draft') continue;
    await scope.repositories.outreachLetters.update(cancelLetter(letter, { actor, at }), actor);
  }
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
  const { database } = deps;
  const pending = new Map<string, Remembered>();
  const nowMs = (): number => timestampMs(deps.now());

  function remember(item: Pending, seller: Actor): string {
    const current = nowMs();
    for (const [nonce, entry] of pending) if (entry.expiresAtMs <= current) pending.delete(nonce);
    while (pending.size >= MAX_PENDING) {
      const oldest = pending.keys().next().value;
      if (oldest === undefined) break;
      pending.delete(oldest);
    }
    const nonce = randomBytes(8).toString('hex');
    pending.set(nonce, {
      item,
      seller: actorKey(seller),
      expiresAtMs: current + CONFIRMATION_TTL_MS,
    });
    return nonce;
  }

  async function ask(
    context: CommandContext | CallbackContext,
    seller: Actor,
    item: Pending,
    question: string,
    yes: string,
  ): Promise<void> {
    const nonce = remember(item, seller);
    await context.reply(`${question}\n\nПодтверждение действует 10 минут.`, [
      [
        callbackButton(yes, `${OUTREACH_OUTCOMES_PREFIX}:y:${nonce}`),
        callbackButton('Отмена', `${OUTREACH_OUTCOMES_PREFIX}:c:${nonce}`),
      ],
    ]);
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

  function buttonsOf(item: Conversation): InlineKeyboard {
    const target = `${String(item.companyId)}:${String(item.version)}`;
    const buttons: InlineKeyboardButton[] = (MARKS_OF[item.status] ?? []).map((mark) =>
      callbackButton(
        MARK_BUTTONS[mark].label,
        `${OUTREACH_OUTCOMES_PREFIX}:${MARK_BUTTONS[mark].action}:${target}`,
      ),
    );
    if (DEAL_FROM.includes(item.status)) {
      buttons.splice(
        1,
        0,
        callbackButton('🤝 Договорились', `${OUTREACH_OUTCOMES_PREFIX}:d:${target}`),
      );
    }
    const rows: InlineKeyboardButton[][] = [];
    for (let index = 0; index < buttons.length; index += 2) {
      rows.push(buttons.slice(index, index + 2));
    }
    return rows;
  }

  /**
   * What to do after a "yes" (D-105): the answer first, then the gift and the first paid job.
   * Shown and never stored with a command: it names the company's site.
   */
  async function giftLines(item: Conversation, seller: Actor): Promise<string[]> {
    const site = (await database.companies.contact(item.companyId, seller))?.site;
    return [
      '🎁 Согласились на разбор и картинки? Ответьте сразу:',
      `Thank you! I will send the ${GIFT_ITEMS[item.offerKind].name} and the five pictures within one business day.`,
      `Потом напишите Claude: «подарок для ${item.companyCode}, ${site === undefined ? 'сайта нет' : `сайт ${site}`}» — он всё сделает.`,
      'К подарку добавьте строку о первой работе:',
      introOfferLine(introOffer(item.companyCode, item.offerKind)),
    ];
  }

  async function card(item: Conversation, seller: Actor): Promise<View> {
    const mailbox = await database.repositories.outreachMailboxes.getById(item.mailboxId);
    const offer = introOffer(item.companyCode, item.offerKind);
    const least = `$${String(offer.priceCents / 100)}`;
    const wait =
      item.status === 'replied' && item.answeredAt !== undefined
        ? replyWait(item.answeredAt, deps.now())
        : undefined;
    const lines = [
      `💬 ${item.companyCode}${item.business === undefined ? '' : ` · ${shorten(item.business, 60)}`}`,
      `${nicheLabel(item.niche)} · ${areaLabel(item.area)} · ${COMPANY_STATUS_LABELS[item.status]}`,
      `Письмо ${String(item.step)} из ${String(CHAIN_LETTERS)} ушло ${formatKyivDate(timestampMs(item.sentAt))} с ${mailbox?.code ?? '—'}`,
      `Первая работа: ${offer.variant === 'fixed' ? `ровно ${least}` : `сколько клиент сочтёт честным, от ${least}`}`,
      ...(wait === undefined
        ? []
        : [
            `${WAIT_MARKS[wait.level]} Ждёт вашего ответа ${waitText(wait.minutes)}.`,
            '',
            ...(await giftLines(item, seller)),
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
    return { text: lines.join('\n').trimEnd(), keyboard: buttonsOf(item) };
  }

  async function waitingView(seller: Actor): Promise<View> {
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
      const button = callbackButton(
        item.companyCode,
        `${OUTREACH_OUTCOMES_PREFIX}:v:${String(item.companyId)}`,
      );
      const last = rows.at(-1);
      if (last === undefined || last.length >= 3) rows.push([button]);
      else last.push(button);
    }
    lines.push(
      '',
      'Ответьте в Gmail в той же переписке, лучше за час, и нажмите код компании → «Ответил клиенту».',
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
  function dealView(item: Conversation): View {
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

  /** What the confirmed mark changes; returns the words for the seller. */
  async function applyMark(
    scope: TransactionScope,
    marked: Marked,
    mark: Mark,
    actor: Actor,
    at: Timestamp,
  ): Promise<string> {
    const { company, conversation, letter, mailbox } = marked;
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

    if (mark === 'answered') {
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
      await move('contacted');
      const waited =
        conversation.answeredAt === undefined
          ? ''
          : ` через ${waitText(replyWait(conversation.answeredAt, at).minutes)}`;
      return `✅ ${code}: вы ответили${waited}. Напишут снова — кнопка ниже.`;
    }

    await stopChain(scope, company.id, actor, at);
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
      return [
        `💬 ${code}: ответили. Других писем цепочки не будет.`,
        'Ответьте в Gmail в той же переписке — лучше за час. Текст компании без имени и почты можно прислать Claude: он подготовит ответ.',
        'Отправили — нажмите «Ответил клиенту».',
      ].join('\n');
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
    await stopChain(scope, company.id, actor, at);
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
  ): Promise<string> {
    const { result } = await database.command(
      {
        name: item.kind === 'deal' ? 'outreach.deal' : `outreach.${item.mark}`,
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
        return MARKS_OF[company.status]?.includes(item.mark) === true
          ? applyMark(scope, marked, item.mark, seller, at)
          : STALE;
      },
    );
    return result;
  }

  /** What stands under the result: the next step with the same company. */
  async function nextStep(companyId: string, seller: Actor): Promise<View> {
    const item = await conversationOf(companyIdSchema.parse(companyId), seller);
    if (item?.status === 'replied') {
      return {
        text: `\n\n${(await giftLines(item, seller)).join('\n')}`,
        keyboard: buttonsOf(item),
      };
    }
    if (item?.status !== 'contacted') return { text: '', keyboard: [] };
    return {
      text: '',
      keyboard: [
        [
          callbackButton(
            `💬 ${item.companyCode}: написали снова`,
            `${OUTREACH_OUTCOMES_PREFIX}:v:${String(item.companyId)}`,
          ),
        ],
      ],
    };
  }

  function markQuestion(item: Conversation, mark: Mark, mailbox: string): string {
    const code = `${item.companyCode}${item.business === undefined ? '' : ` (${shorten(item.business, 60)})`}`;
    switch (mark) {
      case 'replied':
        return `💬 ${code} ответила — человек, а не автоответ? Других писем цепочки не будет, пойдёт счёт времени до вашего ответа.`;
      case 'answered':
        return `✅ Вы ответили ${code} в той же переписке?`;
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

  return {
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
          callbackButton(
            `${item.companyCode} · ${shorten(item.business ?? nicheLabel(item.niche), 30)}`,
            `${OUTREACH_OUTCOMES_PREFIX}:v:${String(item.companyId)}`,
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
      if (action === 'y' || action === 'c') {
        const entry = pending.get(first);
        pending.delete(first);
        if (
          entry === undefined ||
          entry.expiresAtMs <= nowMs() ||
          entry.seller !== actorKey(seller)
        ) {
          await context.edit(STALE);
          return;
        }
        if (action === 'c') {
          await context.edit('Отменено. Ничего не изменено.');
          return;
        }
        const text = await runConfirmed(context, seller, entry.item);
        context.logger.info('outreach outcome', {
          kind: entry.item.kind === 'deal' ? 'deal' : entry.item.mark,
        });
        const next = await nextStep(entry.item.companyId, seller);
        await context.edit(`${text}${text === STALE ? '' : next.text}`, next.keyboard);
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
