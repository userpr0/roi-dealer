import { randomBytes } from 'node:crypto';
import type {
  AddressViewOutcome,
  Database,
  LetterFacts,
  LetterText,
  LetterVariants,
  TransactionScope,
} from '@roi-dealer/database';
import {
  ADDRESS_VIEWS_PER_DAY,
  ASKS_PER_LETTER,
  cancelLetter,
  companyCodeSchema,
  createMailbox,
  draftLetter,
  EDIT_REASONS,
  giftOfferLine,
  introOffer,
  introOfferLine,
  lettersDay,
  mailboxCode,
  mailboxCodeSchema,
  mailboxDailyCap,
  moveCompany,
  nextStepDue,
  outreachAreaKey,
  outreachLetterIdSchema,
  outreachMailboxIdSchema,
  outreachNicheKey,
  outreachSenderSchema,
  pauseMailbox,
  REFUSALS_BEFORE_LOCK,
  REPEAT_WINDOW_DAYS,
  resumeMailbox,
  sendLetter,
  timestampMs,
  toTimestamp,
  type Actor,
  type CalendarDay,
  type EditReason,
  type OutreachLetter,
  type OutreachLetterId,
  type OutreachMailbox,
  type OutreachSenderProfile,
  type Timestamp,
} from '@roi-dealer/domain';
import {
  CHAIN_TEMPLATE,
  checkFollowUp,
  checkMailDomain,
  checkOutreachLetter,
  composeFollowUp,
  composeOutreach,
  followUpBody,
  namesGiftPictures,
  OUTREACH_PLANNER,
  outreachFacts,
  outreachMaterial,
  selfCheckLine,
  type OutreachMaterial,
  type ResolveMx,
} from '@roi-dealer/outreach';
import { agentModuleKey, moduleStateOf } from '@roi-dealer/modules';
import { uuidv7 } from '@roi-dealer/shared';
import {
  callbackButton,
  type CallbackContext,
  type CommandContext,
  type InlineKeyboard,
  type InlineKeyboardButton,
} from '@roi-dealer/telegram';
import { areaLabel, FINDING_LABELS, nicheLabel } from './companies.js';
import { CONFIRMATION_TTL_MS, loadAutomationControl } from './kill-switch.js';
import { authorsLine, variantLabel, variantName } from './letter-variants.js';
import { OUTREACH_OUTCOMES_PREFIX } from './outreach-outcomes.js';

/*
 * The seller's queue of letters in the bot (phase 44 part 2b, step 2b-3; D-068, D-086, D-093):
 * /signature — how the seller signs; /mailbox — their mailboxes and today's room; /queue — the next
 * letter, composed by code with the offer (D-105), the signature, the P.S. and the opt-out; /edit — the
 * seller's own words, checked by code again. The address opens only at the moment of sending,
 * after the daily limit, `do_not_contact` and the mail server checks; every opening is logged.
 * Until the mailboxes are connected (2b-4) the seller sends from Gmail and marks the letter sent;
 * code then drafts the next letter of the chain. Every change is confirmed and runs as one
 * idempotent command. Whoever changes a letter or sends it back to the writer says why with one
 * button — a code, never text (step 2b-3b). «Спросить другую AI» (D-109) asks another model for the
 * same first letter: the worker writes it, every variant stays until the letter leaves, and the
 * card says which model was and which one replaced it. A seller sees only their own letters: the
 * database checks it too.
 */

export const OUTREACH_QUEUE_PREFIX = 'oq';
/** How many due letters a seller's queue reads at once. */
const QUEUE_LIMIT = 20;
const MAX_PENDING = 30;

const STEP_COUNT = 3;
const DAY_MS = 86_400_000;
const STALE = '⌛ Подтверждение устарело. Откройте /queue снова.';
/** The switch of the agent that writes the letters. */
const WRITER_MODULE = agentModuleKey('outreach-writer');
const OTHER_AI_WRITES = '⏳ Другая AI уже пишет свой вариант — пришлю его сюда.';
const ASKS_SPENT = `Другие AI уже ответили ${String(ASKS_PER_LETTER)} раза. Дело не в модели: нажмите «🔄 Переписать» и назовите причину.`;

/** Why a person changed a letter: the buttons of /edit and «Переписать», the weekly review. */
export const EDIT_REASON_LABELS: Readonly<Record<EditReason, string>> = {
  facts: 'неверные факты',
  tone: 'не тот тон',
  language: 'язык, ошибки',
  generic: 'слишком общее',
  offer: 'предложение',
  length: 'длина',
  other: 'просто хочу иначе',
};

const FIELD_LABELS: Readonly<Record<string, string>> = {
  name: 'Name — имя',
  role: 'Role — должность',
  company: 'Company — компания',
  postalAddress: 'Address — почтовый адрес',
  site: 'Site — сайт',
};

const SIGNATURE_KEYS: Readonly<Record<string, keyof OutreachSenderProfile>> = {
  name: 'name',
  имя: 'name',
  role: 'role',
  должность: 'role',
  company: 'company',
  компания: 'company',
  address: 'postalAddress',
  адрес: 'postalAddress',
  site: 'site',
  сайт: 'site',
};

export const SIGNATURE_USAGE = [
  '✍️ Подпись писем — на английском, как её увидит клиент. Пришлите одним сообщением:',
  '',
  '/signature',
  'Name: John Smith',
  'Role: Web consultant',
  'Company: AI Zone',
  'Address: 123 Main St, Suite 4, Tampa, FL 33602',
  'Site: aizone.pro',
  '',
  'Имя — ваше настоящее. Адрес — настоящий почтовый: его требует закон США о письмах. Сайт ставится в подпись со второго письма.',
].join('\n');

const MAILBOX_USAGE =
  'Добавить ящик: /mailbox add имя@aizonehq.com. Пауза: /mailbox pause M-01, снять: /mailbox resume M-01.';

const ADDRESS_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** The seller's signature from the lines of /signature, or what to fix. */
export function parseSignature(
  text: string,
): { readonly sender: OutreachSenderProfile } | { readonly error: string } {
  const values: Partial<Record<keyof OutreachSenderProfile, string>> = {};
  for (const line of text.split('\n')) {
    const match = /^\s*([^:]+):\s*(.*)$/.exec(line);
    const label = match?.[1]?.trim().toLowerCase();
    const key = label === undefined ? undefined : SIGNATURE_KEYS[label];
    if (key !== undefined) values[key] = match?.[2]?.trim() ?? '';
  }
  if (values.site === '') delete values.site;
  const parsed = outreachSenderSchema.safeParse(values);
  if (parsed.success) return { sender: parsed.data };
  const fields = [
    ...new Set(
      parsed.error.issues.map((issue) => {
        const key = String(issue.path[0] ?? '');
        return FIELD_LABELS[key] ?? key;
      }),
    ),
  ];
  return {
    error: `Проверьте: ${fields.join('; ')}. Только английские буквы, цифры и простые знаки; в адресе — номер дома или индекс.`,
  };
}

export function signatureText(sender: OutreachSenderProfile): string {
  return [
    sender.name,
    `${sender.role}, ${sender.company}`,
    ...(sender.site === undefined ? [] : [`${sender.site} — со второго письма`]),
    sender.postalAddress,
  ].join('\n');
}

/**
 * The new text of a letter from /edit: a first letter needs its `Subject:` line, a later one is a
 * body only. The text is checked as the writer's letters are.
 */
export function parseEdit(
  lines: readonly string[],
  step: number,
  material: OutreachMaterial,
): { readonly text: LetterText } | { readonly issues: readonly string[] } {
  if (step === 1) {
    // The card says «Тема:», the ready text «Subject:»: a seller may copy either.
    const label = /^\s*(?:subject|тема)\s*:/i;
    const at = lines.findIndex((line) => label.test(line));
    if (at < 0) return { issues: ['first line: "Subject: …"'] };
    const subject = (lines[at] ?? '').replace(label, '').trim();
    const body = lines
      .slice(at + 1)
      .join('\n')
      .trim();
    const checked = checkOutreachLetter(material, { subject, body });
    if ('issues' in checked) return { issues: checked.issues };
    return { text: { subject: checked.letter.subject, body: checked.letter.body } };
  }
  const checked = checkFollowUp(lines.join('\n'), { source: outreachFacts(material) });
  if ('issues' in checked) return { issues: checked.issues };
  return { text: { body: checked.body } };
}

/**
 * The facts of a letter as the writer had them; `undefined` when the company's data is not usable.
 * The kind stored with the letter keeps its chain on one reason (D-100).
 */
export function letterMaterial(
  facts: LetterFacts,
  letter: Pick<OutreachLetter, 'offerKind'>,
): OutreachMaterial | undefined {
  const niche = outreachNicheKey(facts.niche);
  const area = outreachAreaKey(facts.area);
  const company = facts.business?.trim() ?? '';
  if (niche === undefined || area === undefined || company === '') return undefined;
  return outreachMaterial({
    company,
    niche,
    area,
    description: facts.description ?? '',
    findings: facts.findings,
    note: '',
    bookingLead: letter.offerKind === 'booking',
  });
}

/**
 * The letter as the company will read it: the words, then code's lines (D-077, D-086, D-095). The
 * lines follow the words: a draft written before the gift (D-105) offers no pictures, so it keeps
 * the offer it was written for.
 */
export function composedLetter(
  letter: Pick<OutreachLetter, 'step' | 'offerKind'>,
  text: LetterText,
  material: OutreachMaterial | undefined,
  sender: OutreachSenderProfile,
  companyCode: string,
): { readonly subject?: string; readonly text: string } {
  if (letter.step === 1) {
    const composed = composeOutreach(
      { subject: text.subject ?? '', body: text.body },
      {
        offerLine: namesGiftPictures(text.body)
          ? giftOfferLine(letter.offerKind)
          : introOfferLine(introOffer(companyCode, letter.offerKind)),
        sender,
        postscript: selfCheckLine(material?.findings[0]),
      },
    );
    return { subject: composed.subject, text: composed.text };
  }
  return { text: composeFollowUp(text.body, { sender }) };
}

/** The variant a letter reads now; a letter without known authors reads its first text. */
const variantOf = ({ current }: LetterVariants): number => current ?? 1;

interface MailboxRoom {
  readonly mailbox: OutreachMailbox;
  readonly sent: number;
  readonly cap: number;
}

const left = (room: MailboxRoom): number => Math.max(0, room.cap - room.sent);

type Pending =
  | { readonly kind: 'signature'; readonly sender: OutreachSenderProfile }
  | { readonly kind: 'mailbox_add'; readonly address: string }
  | {
      readonly kind: 'mailbox_pause' | 'mailbox_resume';
      readonly mailboxId: string;
      readonly version: number;
    }
  | {
      readonly kind: 'sent';
      readonly letterId: string;
      readonly version: number;
      readonly mailboxId: string;
      /** The variant whose text the person saw with the address. */
      readonly variant: number;
    }
  | {
      readonly kind: 'edit';
      readonly letterId: string;
      readonly version: number;
      readonly text: LetterText;
      /** The variant these words correct. */
      readonly variant: number;
    }
  | {
      readonly kind: 'rewrite' | 'drop' | 'ask_model';
      readonly letterId: string;
      readonly version: number;
    }
  | {
      readonly kind: 'choose';
      readonly letterId: string;
      readonly version: number;
      readonly variant: number;
    };

interface Remembered {
  readonly item: Pending;
  readonly seller: string;
  readonly expiresAtMs: number;
}

export interface OutreachQueueDeps {
  readonly database: Database;
  readonly now: () => Timestamp;
  /** The seller who pressed: the owner now; team members with phase 40. */
  readonly seller: (telegramUserId: number) => Actor;
  /** The DNS lookup of a company's mail server; tests pass a fake. */
  readonly resolveMx: ResolveMx;
}

export interface OutreachQueueFlow {
  readonly signature: (context: CommandContext) => Promise<void>;
  readonly mailbox: (context: CommandContext) => Promise<void>;
  readonly queue: (context: CommandContext) => Promise<void>;
  readonly edit: (context: CommandContext) => Promise<void>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
  /** A letter that waits in the queue, outside its turn: an answer of another AI (D-109). */
  readonly letterCard: (
    seller: Actor,
    letterId: OutreachLetterId,
  ) => Promise<{ readonly text: string; readonly keyboard: InlineKeyboard }>;
}

/** The button that opens one letter of the queue. */
export const openLetterButton = (letterId: OutreachLetterId): string =>
  `${OUTREACH_QUEUE_PREFIX}:l:${letterId}`;

const actorKey = (actor: Actor): string => `${actor.type}:${actor.id}`;

export function createOutreachQueueFlow(deps: OutreachQueueDeps): OutreachQueueFlow {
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

  const confirm = (nonce: string, yes: string): InlineKeyboard => [
    [
      callbackButton(yes, `${OUTREACH_QUEUE_PREFIX}:y:${nonce}`),
      callbackButton('Отмена', `${OUTREACH_QUEUE_PREFIX}:c:${nonce}`),
    ],
  ];

  /** The reasons of a change: pressing one confirms it. */
  function askReason(
    context: CommandContext | CallbackContext,
    seller: Actor,
    item: Pending,
    question: string,
  ): Promise<void> {
    const nonce = remember(item, seller);
    const buttons = EDIT_REASONS.map((reason) =>
      callbackButton(
        EDIT_REASON_LABELS[reason],
        `${OUTREACH_QUEUE_PREFIX}:r:${nonce}:${String(reason)}`,
      ),
    );
    const rows: InlineKeyboardButton[][] = [];
    for (let index = 0; index < buttons.length; index += 2) {
      rows.push(buttons.slice(index, index + 2));
    }
    rows.push([callbackButton('Отмена', `${OUTREACH_QUEUE_PREFIX}:c:${nonce}`)]);
    return context.reply(`${question}\n\nПодтверждение действует 10 минут.`, rows);
  }

  async function rooms(seller: Actor, today: CalendarDay): Promise<MailboxRoom[]> {
    const mailboxes = await database.repositories.outreachMailboxes.listBySeller(seller);
    const result: MailboxRoom[] = [];
    for (const mailbox of mailboxes) {
      const day = await database.outreach.mailboxDay(mailbox.id, today, seller);
      result.push({ mailbox, sent: day.sentToday, cap: mailboxDailyCap(day.firstSentOn, today) });
    }
    return result;
  }

  async function card(
    seller: Actor,
    letterId: OutreachLetterId,
    position?: { readonly index: number; readonly total: number },
  ): Promise<{ text: string; keyboard: InlineKeyboard }> {
    const sender = await database.outreach.sender(seller, seller);
    const letter = await database.repositories.outreachLetters.getById(letterId);
    if (letter !== undefined && letter.status !== 'draft') {
      return { text: 'Это письмо уже отмечено. Следующее — /queue.', keyboard: [] };
    }
    const [text, facts, variants] = await Promise.all([
      database.outreach.letterText(letterId, seller),
      database.outreach.letterFacts(letterId, seller),
      database.outreachVariants.of(letterId, seller),
    ]);
    if (sender === undefined || letter === undefined || text === undefined || facts === undefined) {
      return { text: 'Письмо не найдено. Откройте /queue снова.', keyboard: [] };
    }
    const material = letterMaterial(facts, letter);
    const composed = composedLetter(letter, text, material, sender, facts.companyCode);
    const step = letter.step ?? 1;
    const beforeGift = step === 1 && !namesGiftPictures(text.body);
    const findings =
      facts.findings.length === 0
        ? 'находок нет — письмо о росте'
        : facts.findings.map((finding) => FINDING_LABELS[finding.code]).join(', ');
    const place =
      position === undefined
        ? ''
        : ` · в очереди ${String(position.index + 1)} из ${String(position.total)}`;
    const authors = authorsLine(variants);
    const lines = [
      `✉️ ${facts.companyCode} · ${nicheLabel(facts.niche)} · ${areaLabel(facts.area)}`,
      `Письмо ${String(step)} из ${String(STEP_COUNT)}${place}`,
      `Находки: ${findings}`,
      ...(authors === undefined ? [] : [authors]),
      ...(variants.waiting ? [OTHER_AI_WRITES] : []),
      ...(beforeGift
        ? ['⚠️ Старый образец, без подарка. «🔄 Переписать» — агент напишет письмо с подарком.']
        : []),
      '',
      ...(composed.subject === undefined
        ? [
            'Ответом в той же переписке, что и первое письмо. Сначала посмотрите, нет ли там ответа.',
          ]
        : [`Тема: ${composed.subject}`]),
      '———',
      composed.text,
    ];
    const id = String(letter.id);
    const version = String(letter.version);
    const keyboard: InlineKeyboardButton[][] = [
      [
        callbackButton(
          '📮 Адрес и отправка',
          `${OUTREACH_QUEUE_PREFIX}:a:${id}:${String(variantOf(variants))}`,
        ),
      ],
      [
        callbackButton('✏️ Изменить', `${OUTREACH_QUEUE_PREFIX}:e:${id}`),
        ...(step === 1
          ? [callbackButton('🔄 Переписать', `${OUTREACH_QUEUE_PREFIX}:w:${id}:${version}`)]
          : []),
      ],
      ...(step === 1 && !variants.waiting && variants.asks < ASKS_PER_LETTER
        ? [[callbackButton('🤖 Спросить другую AI', `${OUTREACH_QUEUE_PREFIX}:m:${id}:${version}`)]]
        : []),
      // Every other variant can be taken back until the letter leaves.
      ...variants.written
        .filter((variant) => variant.number !== variants.current)
        .map((variant) => [
          callbackButton(
            `↩️ Вернуть: ${variantName(variant)}`,
            `${OUTREACH_QUEUE_PREFIX}:u:${id}:${String(variant.number)}`,
          ),
        ]),
      [
        callbackButton('🗑 Не писать', `${OUTREACH_QUEUE_PREFIX}:x:${id}:${version}`),
        callbackButton(
          '⏭ Дальше',
          `${OUTREACH_QUEUE_PREFIX}:n:${String(position === undefined ? 0 : position.index + 1)}`,
        ),
      ],
      // A later letter goes only to a company that kept silent: its answer is marked right here.
      ...(step === 1
        ? []
        : [
            [
              callbackButton(
                '💬 Компания уже ответила',
                `${OUTREACH_OUTCOMES_PREFIX}:v:${String(letter.companyId)}`,
              ),
            ],
          ]),
    ];
    return { text: lines.join('\n'), keyboard };
  }

  async function queueView(
    seller: Actor,
    index: number,
  ): Promise<{ text: string; keyboard: InlineKeyboard }> {
    const sender = await database.outreach.sender(seller, seller);
    if (sender === undefined) {
      return { text: `Сначала подпись писем.\n\n${SIGNATURE_USAGE}`, keyboard: [] };
    }
    const mailboxes = await database.repositories.outreachMailboxes.listBySeller(seller);
    if (mailboxes.length === 0) {
      return { text: `Сначала ящик для писем.\n${MAILBOX_USAGE}`, keyboard: [] };
    }
    const today = lettersDay(deps.now());
    const items = await database.outreach.queue(seller, today, QUEUE_LIMIT, seller);
    if (items.length === 0) {
      return {
        text: [
          '📭 Писем на сегодня нет.',
          'Черновики пишет агент «Черновики писем компаниям» раз в 30 минут — по проверенным роботом компаниям и по месту в ваших ящиках.',
        ].join('\n'),
        keyboard: [],
      };
    }
    const at = index >= items.length ? 0 : index;
    const item = items[at];
    if (item === undefined) return { text: '📭 Писем на сегодня нет.', keyboard: [] };
    return card(seller, item.letterId, { index: at, total: items.length });
  }

  async function addressView(
    context: CallbackContext,
    seller: Actor,
    letterId: OutreachLetterId,
    shown: number,
  ): Promise<void> {
    const at = deps.now();
    const today = lettersDay(at);
    const letter = await database.repositories.outreachLetters.getById(letterId);
    if (letter === undefined || letter.status !== 'draft') {
      await context.answer('Письмо уже отмечено');
      return;
    }
    if (variantOf(await database.outreachVariants.of(letterId, seller)) !== shown) {
      // The card above shows another AI's text: nobody sends one letter and records another.
      const view = await card(seller, letterId);
      await context.reply(`🤖 Текст письма с тех пор сменился:\n\n${view.text}`, view.keyboard);
      await context.answer('Текст сменился');
      return;
    }
    const record = (outcome: AddressViewOutcome) =>
      database.outreach.recordAddressView(
        { seller, companyId: letter.companyId, outcome },
        seller,
        at,
      );
    const dropButton: InlineKeyboard = [
      [
        callbackButton(
          '🗑 Не писать',
          `${OUTREACH_QUEUE_PREFIX}:x:${String(letter.id)}:${String(letter.version)}`,
        ),
      ],
    ];
    const views = await database.outreach.addressViews(seller, today, seller);
    if (views.refusals >= REFUSALS_BEFORE_LOCK) {
      await record('locked');
      await context.reply('🔒 Очередь закрыта до завтра: третий отказ по лимиту за день.');
      await context.answer('Очередь закрыта');
      return;
    }
    const open = (await rooms(seller, today)).filter(
      (room) => room.mailbox.status === 'active' && left(room) > 0,
    );
    if (views.shown >= ADDRESS_VIEWS_PER_DAY || open.length === 0) {
      await record('limit');
      const locked = views.refusals + 1 >= REFUSALS_BEFORE_LOCK;
      await context.reply(
        [
          views.shown >= ADDRESS_VIEWS_PER_DAY
            ? `⛔ За день открыто ${String(ADDRESS_VIEWS_PER_DAY)} адресов — это предел.`
            : '⛔ Ящики на сегодня заполнены или на паузе. Лимит растёт с прогревом: 10 → 20 → 30 писем в день.',
          locked ? '🔒 Это третий отказ за день — очередь закрыта до завтра.' : '',
        ]
          .filter((line) => line !== '')
          .join('\n'),
      );
      await context.answer('Лимит');
      return;
    }
    const address = await database.outreach.letterAddress(letterId, seller);
    if (address?.email === undefined) {
      await record('no_address');
      await context.reply(
        'У компании нет делового адреса. Уберите письмо кнопкой «Не писать».',
        dropButton,
      );
      await context.answer('Нет адреса');
      return;
    }
    if (address.refused) {
      await record('do_not_contact');
      await context.reply(
        'Адрес в списке «не писать»: эта почта просила нам не писать. Уберите письмо кнопкой «Не писать».',
        dropButton,
      );
      await context.answer('Не писать');
      return;
    }
    if ((await checkMailDomain(address.email, deps.resolveMx)) === 'no_mail_server') {
      await record('no_mail_server');
      await context.reply(
        'У домена этого адреса нет почтового сервера — письмо вернётся и навредит ящику. Уберите письмо кнопкой «Не писать».',
        dropButton,
      );
      await context.answer('Нет почтового сервера');
      return;
    }
    await record('shown');
    const step = letter.step ?? 1;
    await context.reply(
      [
        `📮 ${address.email}`,
        step === 1
          ? 'Отправьте письмо выше с одного из ящиков и нажмите кнопку под ним.'
          : 'Отправьте его ответом в той же переписке, что и первое письмо, и нажмите кнопку.',
        `Открыто адресов сегодня: ${String(views.shown + 1)} из ${String(ADDRESS_VIEWS_PER_DAY)}.`,
      ].join('\n'),
      open.map((room) => [
        callbackButton(
          `✅ Отправил с ${room.mailbox.code} (осталось ${String(left(room))})`,
          // Telegram keeps at most 64 bytes of a button: the letter and the mailbox wait by a key.
          `${OUTREACH_QUEUE_PREFIX}:s:${remember(
            {
              kind: 'sent',
              letterId: String(letter.id),
              version: letter.version,
              mailboxId: String(room.mailbox.id),
              variant: shown,
            },
            seller,
          )}`,
        ),
      ]),
    );
    await context.answer('Адрес');
  }

  /** The confirmed change in one idempotent command; returns what to tell the seller. */
  async function runConfirmed(
    context: CallbackContext,
    seller: Actor,
    item: Pending,
    reason: EditReason = 'other',
  ): Promise<string> {
    const { result } = await database.command(
      {
        name: `outreach.${item.kind}`,
        idempotencyKey: `tg-callback-${context.callbackQueryId}`,
        correlationId: `tg-update-${String(context.updateId)}`,
      },
      async (scope) => {
        const at = deps.now();
        const repos = scope.repositories;
        switch (item.kind) {
          case 'signature': {
            await scope.outreach.saveSender(seller, item.sender, seller, at);
            return `✅ Подпись сохранена:\n\n${signatureText(item.sender)}`;
          }
          case 'mailbox_add': {
            const number = await repos.outreachMailboxes.nextNumber();
            const mailbox = createMailbox(
              { code: mailboxCode(number), seller },
              { id: outreachMailboxIdSchema.parse(uuidv7()), actor: seller, at },
            );
            await repos.outreachMailboxes.insert(mailbox);
            await scope.outreach.saveMailboxAddress(mailbox.id, item.address, seller, at);
            return `✅ Ящик ${mailbox.code} добавлен. Первую неделю — до 10 писем в день, вторую — 20, дальше 30.`;
          }
          case 'mailbox_pause':
          case 'mailbox_resume': {
            const mailbox = await repos.outreachMailboxes.getById(
              outreachMailboxIdSchema.parse(item.mailboxId),
            );
            if (mailbox === undefined || mailbox.version !== item.version) return STALE;
            const changed =
              item.kind === 'mailbox_pause'
                ? pauseMailbox(mailbox, 'owner', { actor: seller, at })
                : resumeMailbox(mailbox, { actor: seller, at });
            await repos.outreachMailboxes.update(changed, seller);
            return item.kind === 'mailbox_pause'
              ? `⏸ ${mailbox.code} на паузе.`
              : `▶️ ${mailbox.code} снова работает.`;
          }
          case 'sent': {
            const letter = await repos.outreachLetters.getById(
              outreachLetterIdSchema.parse(item.letterId),
            );
            const mailbox = await repos.outreachMailboxes.getById(
              outreachMailboxIdSchema.parse(item.mailboxId),
            );
            if (letter === undefined || letter.version !== item.version || mailbox === undefined) {
              return STALE;
            }
            const today = lettersDay(at);
            const day = await scope.outreach.mailboxDay(mailbox.id, today, seller);
            if (day.sentToday >= mailboxDailyCap(day.firstSentOn, today)) {
              return `⛔ ${mailbox.code} на сегодня заполнен. Выберите другой ящик или отправьте завтра.`;
            }
            const step = letter.step ?? 1;
            // An answer may have come after the address opened: the letter that left is the shown one.
            if (step === 1) {
              await scope.outreachVariants.choose(letter.id, item.variant, seller, at);
            }
            await repos.outreachLetters.update(
              sendLetter(letter, mailbox, { actor: seller, at }),
              seller,
            );
            if (step === 1) {
              await scope.outreachVariants.take(letter.id, seller, at);
              const company = await repos.companies.getById(letter.companyId);
              if (company?.status === 'queued') {
                await repos.companies.update(
                  moveCompany(company, 'contacted', { actor: seller, at }),
                  seller,
                );
              }
            }
            if (step >= STEP_COUNT) return '✅ Отмечено. Это было последнее письмо цепочки.';
            const facts = await scope.outreach.letterFacts(letter.id, seller);
            const material = facts === undefined ? undefined : letterMaterial(facts, letter);
            if (material === undefined) {
              return '✅ Отмечено. Следующее письмо не готовится: у компании нет данных для него.';
            }
            const letters = await repos.outreachLetters.listByCompany(letter.companyId);
            const firstSent = letters.find((item) => item.step === 1 && item.sentAt !== undefined);
            const first = step === 1 ? today : lettersDay(firstSent?.sentAt ?? at);
            const next = step === 1 ? 2 : 3;
            const dueOn = nextStepDue(next, { first, second: step === 2 ? today : undefined });
            const nextLetter = draftLetter(
              {
                companyId: letter.companyId,
                seller: letter.seller,
                kind: 'chain',
                step: next,
                template: CHAIN_TEMPLATE,
                offerKind: letter.offerKind,
                ...(letter.introVariant === undefined ? {} : { introVariant: letter.introVariant }),
                dueOn,
              },
              { id: outreachLetterIdSchema.parse(uuidv7()), actor: OUTREACH_PLANNER, at },
            );
            await repos.outreachLetters.insert(nextLetter);
            await scope.outreach.saveLetterText(
              nextLetter.id,
              { body: followUpBody(next, material) },
              OUTREACH_PLANNER,
              at,
            );
            return `✅ Отмечено. Письмо ${String(next)} встанет в очередь ${dueOn}, если компания не ответит.`;
          }
          case 'edit': {
            const letter = await repos.outreachLetters.getById(
              outreachLetterIdSchema.parse(item.letterId),
            );
            if (letter === undefined || letter.version !== item.version) return STALE;
            if (letter.status !== 'draft') return 'Письмо уже отмечено — менять поздно.';
            // The person's words correct the variant they read, even if another one came meanwhile.
            if (letter.step === 1) {
              await scope.outreachVariants.choose(letter.id, item.variant, seller, at);
            }
            await scope.outreach.saveLetterText(letter.id, item.text, seller, at);
            await scope.outreachResults.recordEdit(
              { letterId: letter.id, action: 'edit', reason },
              seller,
              at,
            );
            return '✅ Текст сохранён. Откройте /queue — письмо уже в новом виде.';
          }
          case 'ask_model': {
            const letter = await repos.outreachLetters.getById(
              outreachLetterIdSchema.parse(item.letterId),
            );
            if (letter === undefined || letter.version !== item.version) return STALE;
            if (letter.status !== 'draft') return 'Письмо уже отмечено.';
            const { asks } = await scope.outreachVariants.of(letter.id, seller);
            if (asks >= ASKS_PER_LETTER) return ASKS_SPENT;
            if (!(await scope.outreachVariants.ask(letter.id, seller, at))) return OTHER_AI_WRITES;
            return '🤖 Спросил. Другая AI напишет свой вариант, его проверят код и ещё одна модель — пришлю сюда через минуту-две.';
          }
          case 'choose': {
            const letterId = outreachLetterIdSchema.parse(item.letterId);
            const letter = await repos.outreachLetters.getById(letterId);
            if (letter === undefined || letter.version !== item.version) return STALE;
            const text = await scope.outreachVariants.text(letterId, item.variant, seller);
            if (text === undefined) return STALE;
            const repeated = await repeatsAnother(scope, letterId, text, seller);
            if (repeated.length > 0) {
              return `Этот вариант вернуть нельзя: за последние ${String(REPEAT_WINDOW_DAYS)} дней другая компания уже получила такое же — ${repeated.join(' и ')}.`;
            }
            if (!(await scope.outreachVariants.choose(letterId, item.variant, seller, at))) {
              return STALE;
            }
            return '↩️ Вернул. Письмо — ниже.';
          }
          case 'rewrite':
          case 'drop': {
            const letter = await repos.outreachLetters.getById(
              outreachLetterIdSchema.parse(item.letterId),
            );
            if (letter === undefined || letter.version !== item.version) return STALE;
            if (letter.status !== 'draft') return 'Письмо уже отмечено.';
            await repos.outreachLetters.update(cancelLetter(letter, { actor: seller, at }), seller);
            const company = await repos.companies.getById(letter.companyId);
            if (company === undefined) return '✅ Письмо убрано.';
            if (item.kind === 'rewrite') {
              await scope.outreachResults.recordEdit(
                { letterId: letter.id, action: 'rewrite', reason },
                seller,
                at,
              );
              if (company.status === 'queued') {
                await repos.companies.update(
                  moveCompany(company, 'checked', { actor: seller, at }),
                  seller,
                );
              }
              return `🔄 Письмо убрано. Агент напишет его заново при следующем запуске и учтёт: ${EDIT_REASON_LABELS[reason]}.`;
            }
            if (company.status === 'queued' || company.status === 'contacted') {
              await repos.companies.update(
                moveCompany(company, 'lost', { actor: seller, at }),
                seller,
              );
            }
            return `🗑 Компании ${company.code} больше не пишем.`;
          }
        }
      },
    );
    return result;
  }

  async function ask(
    context: CommandContext | CallbackContext,
    seller: Actor,
    item: Pending,
    question: string,
    yes: string,
  ): Promise<void> {
    const nonce = remember(item, seller);
    await context.reply(`${question}\n\nПодтверждение действует 10 минут.`, confirm(nonce, yes));
  }

  /** What a text shares with another company's first letter of the last 30 days (26.12). */
  async function repeatsAnother(
    { outreach }: Pick<TransactionScope, 'outreach'>,
    letterId: OutreachLetterId,
    text: LetterText,
    seller: Actor,
  ): Promise<string[]> {
    const since = toTimestamp(new Date(nowMs() - REPEAT_WINDOW_DAYS * DAY_MS));
    const repeats = await outreach.letterRepeats(text, { since, except: letterId }, seller);
    return [
      ...(repeats.subject ? ['тему письма'] : []),
      ...(repeats.opening ? ['первую фразу после приветствия'] : []),
    ];
  }

  /** Why no AI would answer now, before anybody waits for it. */
  async function writerStopped(): Promise<string | undefined> {
    if ((await loadAutomationControl(database.repositories)).status === 'paused') {
      return '⏸ Автоматика на паузе, AI сейчас не пишет. Включить — /resume.';
    }
    const control = await database.modules.control(WRITER_MODULE);
    return moduleStateOf(control) === 'on'
      ? undefined
      : '⏸ Агент «Черновики писем компаниям» выключен. Включить — /modules.';
  }

  /** «Спросить другую AI»: which model wrote the letter now, and what the press brings. */
  async function askModelView(
    context: CallbackContext,
    seller: Actor,
    letterId: OutreachLetterId,
    version: number,
  ): Promise<void> {
    const [facts, variants, stopped] = await Promise.all([
      database.outreach.letterFacts(letterId, seller),
      database.outreachVariants.of(letterId, seller),
      writerStopped(),
    ]);
    const refusal =
      facts === undefined
        ? 'Письма нет. Откройте /queue снова.'
        : variants.waiting
          ? OTHER_AI_WRITES
          : variants.asks >= ASKS_PER_LETTER
            ? ASKS_SPENT
            : stopped;
    if (facts === undefined || refusal !== undefined) {
      await context.reply(refusal ?? '');
      await context.answer('Сейчас нельзя');
      return;
    }
    const now = variants.written.find((variant) => variant.number === variants.current);
    await ask(
      context,
      seller,
      { kind: 'ask_model', letterId, version },
      [
        `🤖 Спросить другую AI о письме ${facts.companyCode}?`,
        ...(now === undefined ? [] : [`Сейчас его автор — ${variantLabel(now)}.`]),
        'Другая модель напишет своё, этот вариант останется — его можно вернуть.',
        `Попыток осталось: ${String(ASKS_PER_LETTER - variants.asks)}.`,
      ].join('\n'),
      '🤖 Спросить',
    );
    await context.answer('Подтвердите');
  }

  async function chooseView(
    context: CallbackContext,
    seller: Actor,
    letterId: OutreachLetterId,
    number: number,
  ): Promise<void> {
    const letter = await database.repositories.outreachLetters.getById(letterId);
    const facts = await database.outreach.letterFacts(letterId, seller);
    const { written, current } = await database.outreachVariants.of(letterId, seller);
    const wanted = written.find((variant) => variant.number === number);
    const now = written.find((variant) => variant.number === current);
    if (letter === undefined || facts === undefined || wanted === undefined || wanted === now) {
      await context.answer('Кнопка устарела — откройте /queue');
      return;
    }
    await ask(
      context,
      seller,
      { kind: 'choose', letterId, version: letter.version, variant: number },
      [
        `↩️ Вернуть в письмо ${facts.companyCode} вариант ${variantLabel(wanted)}?`,
        ...(now === undefined
          ? []
          : [`Нынешний (${variantName(now)}) останется — его тоже можно вернуть.`]),
      ].join('\n'),
      '↩️ Вернуть',
    );
    await context.answer('Подтвердите');
  }

  return {
    letterCard: (seller, letterId) => card(seller, letterId),

    async signature(context) {
      const seller = deps.seller(context.userId);
      if (context.args.trim() === '') {
        const current = await database.outreach.sender(seller, seller);
        await context.reply(
          current === undefined
            ? SIGNATURE_USAGE
            : `✍️ Ваша подпись:\n\n${signatureText(current)}\n\nИзменить — пришлите заново:\n\n${SIGNATURE_USAGE}`,
        );
        return;
      }
      const parsed = parseSignature(context.args);
      if ('error' in parsed) {
        await context.reply(`${parsed.error}\n\n${SIGNATURE_USAGE}`);
        return;
      }
      await ask(
        context,
        seller,
        { kind: 'signature', sender: parsed.sender },
        `✍️ Подпись писем:\n\n${signatureText(parsed.sender)}\n\nСохранить?`,
        '💾 Сохранить',
      );
    },

    async mailbox(context) {
      const seller = deps.seller(context.userId);
      const [action = '', value = ''] = context.args.trim().split(/\s+/);
      if (action === '') {
        const today = lettersDay(deps.now());
        const list = await rooms(seller, today);
        if (list.length === 0) {
          await context.reply(`📫 Ящиков для писем нет.\n${MAILBOX_USAGE}`);
          return;
        }
        const lines = ['📫 Ящики для писем'];
        for (const room of list) {
          const address = await database.outreach.mailboxAddress(room.mailbox.id, seller);
          const state =
            room.mailbox.status === 'active'
              ? `работает · сегодня ${String(room.sent)} из ${String(room.cap)}`
              : `на паузе: ${room.mailbox.pauseReason === 'owner' ? 'вами' : room.mailbox.pauseReason === 'bounces' ? 'возвраты писем' : 'жалоба на спам'}`;
          lines.push(`${room.mailbox.code} · ${address ?? '—'} · ${state}`);
        }
        lines.push('', MAILBOX_USAGE);
        await context.reply(lines.join('\n'));
        return;
      }
      if (seller.type !== 'owner') {
        await context.reply('Ящики добавляет и ставит на паузу только владелец.');
        return;
      }
      if (action === 'add') {
        const address = value.trim().toLowerCase();
        if (address.length > 254 || !ADDRESS_PATTERN.test(address)) {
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
        await ask(
          context,
          seller,
          {
            kind: action === 'pause' ? 'mailbox_pause' : 'mailbox_resume',
            mailboxId: String(mailbox.id),
            version: mailbox.version,
          },
          action === 'pause'
            ? `⏸ Поставить ${mailbox.code} на паузу?`
            : `▶️ Снять ${mailbox.code} с паузы?`,
          'Да',
        );
        return;
      }
      await context.reply(MAILBOX_USAGE);
    },

    async queue(context) {
      const seller = deps.seller(context.userId);
      const view = await queueView(seller, 0);
      await context.reply(view.text, view.keyboard);
    },

    async edit(context) {
      const seller = deps.seller(context.userId);
      const [first = '', ...rest] = context.args.split('\n');
      const code = first.trim().toUpperCase();
      const usage =
        'Изменить письмо: /edit P-000123, со следующей строки — «Subject: …» и текст. Кнопка «✏️ Изменить» в /queue даёт готовый текст.';
      if (!companyCodeSchema.safeParse(code).success) {
        await context.reply(usage);
        return;
      }
      const company = await database.repositories.companies.getByCode(code);
      const letters =
        company === undefined
          ? []
          : await database.repositories.outreachLetters.listByCompany(company.id);
      const letter = letters.find(
        (item) =>
          item.status === 'draft' &&
          (seller.type === 'owner' ||
            (item.seller.type === seller.type && item.seller.id === seller.id)),
      );
      const facts =
        letter === undefined ? undefined : await database.outreach.letterFacts(letter.id, seller);
      const material =
        letter === undefined || facts === undefined ? undefined : letterMaterial(facts, letter);
      if (letter === undefined || material === undefined) {
        await context.reply(`У ${code} нет вашего письма в очереди.`);
        return;
      }
      const parsed = parseEdit(rest, letter.step ?? 1, material);
      if ('issues' in parsed) {
        await context.reply(
          [
            'Код не принял текст — исправьте и пришлите снова:',
            ...parsed.issues.map((issue) => `• ${issue}`),
          ].join('\n'),
        );
        return;
      }
      if ((letter.step ?? 1) === 1) {
        // Two companies never get the same subject or first sentence within 30 days (26.12).
        const repeated = await repeatsAnother(database, letter.id, parsed.text, seller);
        if (repeated.length > 0) {
          await context.reply(
            [
              `За последние ${String(REPEAT_WINDOW_DAYS)} дней другая компания уже получила такое же — почтовые службы примут это за рассылку. Измените и пришлите снова:`,
              ...repeated.map((part) => `• ${part}`),
            ].join('\n'),
          );
          return;
        }
      }
      await askReason(
        context,
        seller,
        {
          kind: 'edit',
          letterId: String(letter.id),
          version: letter.version,
          text: parsed.text,
          variant: variantOf(await database.outreachVariants.of(letter.id, seller)),
        },
        `✏️ Новый текст письма ${code} прошёл проверку. Что было не так? Кнопка сохранит текст, а причина поможет улучшить письма.`,
      );
    },

    async handleButton(context) {
      const seller = deps.seller(context.userId);
      const [action = '', first = '', second = ''] = context.data.split(':');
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
          await context.edit('Отменено.');
          return;
        }
        await context.edit(await runConfirmed(context, seller, entry.item));
        if (entry.item.kind === 'choose') {
          const view = await card(seller, outreachLetterIdSchema.parse(entry.item.letterId));
          await context.reply(view.text, view.keyboard);
        }
        return;
      }
      if (action === 'r') {
        const entry = pending.get(first);
        pending.delete(first);
        const reason = EDIT_REASONS.find((item) => item === second);
        if (
          entry === undefined ||
          reason === undefined ||
          (entry.item.kind !== 'edit' && entry.item.kind !== 'rewrite') ||
          entry.expiresAtMs <= nowMs() ||
          entry.seller !== actorKey(seller)
        ) {
          await context.edit(STALE);
          return;
        }
        await context.edit(await runConfirmed(context, seller, entry.item, reason));
        return;
      }
      if (action === 'n') {
        const view = await queueView(seller, Number.parseInt(first, 10) || 0);
        await context.reply(view.text, view.keyboard);
        await context.answer('Следующее');
        return;
      }
      if (action === 's') {
        const entry = pending.get(first);
        if (
          entry === undefined ||
          entry.item.kind !== 'sent' ||
          entry.expiresAtMs <= nowMs() ||
          entry.seller !== actorKey(seller)
        ) {
          await context.answer('Кнопка устарела — откройте адрес снова');
          return;
        }
        const item = entry.item;
        const mailbox = await database.repositories.outreachMailboxes.getById(
          outreachMailboxIdSchema.parse(item.mailboxId),
        );
        const facts = await database.outreach.letterFacts(
          outreachLetterIdSchema.parse(item.letterId),
          seller,
        );
        if (mailbox === undefined || facts === undefined) {
          await context.answer('Кнопка устарела');
          return;
        }
        await ask(
          context,
          seller,
          item,
          `✅ Письмо компании ${facts.companyCode} отправлено с ${mailbox.code}?`,
          '✅ Да, отправил',
        );
        await context.answer('Подтвердите');
        return;
      }
      const id = outreachLetterIdSchema.safeParse(first);
      if (!id.success) {
        await context.answer('Неизвестная кнопка.');
        return;
      }
      if (action === 'a') {
        // A card sent before the variants has no number: it shows the first text.
        await addressView(context, seller, id.data, Number.parseInt(second, 10) || 1);
        return;
      }
      if (action === 'l') {
        const view = await card(seller, id.data);
        await context.reply(view.text, view.keyboard);
        await context.answer('Письмо');
        return;
      }
      if (action === 'e') {
        const letter = await database.repositories.outreachLetters.getById(id.data);
        const text = await database.outreach.letterText(id.data, seller);
        const facts = await database.outreach.letterFacts(id.data, seller);
        if (letter === undefined || text === undefined || facts === undefined) {
          await context.answer('Письма нет');
          return;
        }
        await context.reply(
          'Скопируйте сообщение ниже, поправьте текст и пришлите. Подпись, строку с ценой, P.S. и отписку бот добавит сам. Код проверит: английский, до 120 слов, без ссылок и чисел, которых нет в находках.',
        );
        await context.reply(
          [
            `/edit ${facts.companyCode}`,
            ...(text.subject === undefined ? [] : [`Subject: ${text.subject}`]),
            text.body,
          ].join('\n'),
        );
        await context.answer('Изменить');
        return;
      }
      const version = Number.parseInt(second, 10);
      if (action === 'm') {
        await askModelView(context, seller, id.data, version);
        return;
      }
      if (action === 'u') {
        await chooseView(context, seller, id.data, version);
        return;
      }
      if (action === 'w' || action === 'x') {
        const facts = await database.outreach.letterFacts(id.data, seller);
        if (facts === undefined) {
          await context.answer('Письма нет');
          return;
        }
        if (action === 'w') {
          await askReason(
            context,
            seller,
            { kind: 'rewrite', letterId: id.data, version },
            `🔄 Убрать письмо ${facts.companyCode} и написать заново? Выберите, что не так: агент это учтёт.`,
          );
          await context.answer('Что не так?');
          return;
        }
        await ask(
          context,
          seller,
          { kind: 'drop', letterId: id.data, version },
          `🗑 Не писать компании ${facts.companyCode}? Письмо уберётся, компания уйдёт из очереди.`,
          'Да',
        );
        await context.answer('Подтвердите');
        return;
      }
      await context.answer('Неизвестная кнопка.');
    },
  };
}
