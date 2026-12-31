import type {
  AddressViewOutcome,
  Database,
  LetterText,
  LetterVariants,
  TransactionScope,
} from '@roi-dealer/database';
import {
  ADDRESS_VIEWS_PER_DAY,
  ASKS_PER_LETTER,
  cancelLetter,
  companyCodeSchema,
  EDIT_REASONS,
  lettersDay,
  mailboxDailyCap,
  moveCompany,
  outreachLetterIdSchema,
  outreachMailboxIdSchema,
  outreachSenderSchema,
  REFUSALS_BEFORE_LOCK,
  REPEAT_WINDOW_DAYS,
  sameActor,
  timestampMs,
  toTimestamp,
  type Actor,
  type EditReason,
  type OutreachLetter,
  type OutreachLetterId,
  type OutreachSenderProfile,
  type Timestamp,
} from '@roi-dealer/domain';
import {
  chainLetterLeft,
  checkFollowUp,
  checkOutreachLetter,
  composedLetter,
  letterMaterial,
  namesGiftPictures,
  OUTREACH_LIMITS,
  outreachFacts,
  type ChainStep,
  type OutreachMaterial,
  type ResolveMx,
} from '@roi-dealer/outreach';
import {
  callbackButton,
  copyButtons,
  type CallbackContext,
  type CommandContext,
  type InlineKeyboard,
  type InlineKeyboardButton,
} from '@roi-dealer/telegram';
import { areaLabel, FINDING_LABELS, nicheLabel } from './companies.js';
import { createConfirmations } from './confirmations.js';
import { nextThingButton } from './day-button.js';
import {
  agentStopped,
  authorsLine,
  variantLabel,
  variantName,
  type ChatMessage,
} from './letter-variants.js';
import { mailboxRooms, placesLeft } from './mail-desk-state.js';
import { MAILBOX_USAGE } from './outreach-mailboxes.js';
import { companyButton, EDIT_REASON_LABELS, editReasonRows } from './outreach-marks.js';
import {
  addressProblem,
  approve,
  leavesText,
  letterRoute,
  takeBack,
  textMark,
  type Approval,
  type LetterRoute,
  type Pressed,
} from './outreach-sending.js';

/*
 * The seller's queue of letters in the bot (phase 44 part 2b, step 2b-3; D-068, D-086, D-093):
 * /signature — how the seller signs; /queue — the next letter, composed by code with the offer
 * (D-105), the signature, the P.S. and the opt-out; /edit — the seller's own words, checked by code
 * again. From a connected mailbox the letter leaves by one button (step 2b-4, D-090): the seller
 * approves exactly the text of the card, the worker sends it in the companies' working hours, and
 * until then it can be taken back; the address is not shown. Without a connected mailbox the seller
 * sends from Gmail and marks the letter sent: the address opens only at the moment of sending, after
 * the daily limit, `do_not_contact` and the mail server checks, and every opening is logged. Either
 * way code drafts the next letter of the chain. Every change is confirmed and runs as one idempotent
 * command. Whoever changes a letter or sends it back to the writer says why with one button — a code,
 * never text (step 2b-3b). «Спросить другую AI» (D-109) asks another model for the same first letter:
 * the worker writes it, every variant stays until the letter leaves, and the card says which model
 * was and which one replaced it. A seller sees only their own letters: the database checks it too.
 */

export const OUTREACH_QUEUE_PREFIX = 'oq';
/** How many due letters a seller's queue reads at once. */
const QUEUE_LIMIT = 20;

const STEP_COUNT = 3;
const DAY_MS = 86_400_000;
const STALE = '⌛ Подтверждение устарело. Откройте /queue снова.';
/** The agent that writes the letters. */
const WRITER = 'outreach-writer';
const OTHER_AI_WRITES = '⏳ Другая AI уже пишет свой вариант — пришлю его сюда.';
const ASKS_SPENT = `Другие AI уже ответили ${String(ASKS_PER_LETTER)} раза. Дело не в модели: нажмите «🔄 Переписать» и назовите причину.`;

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

/** What the chain does after a letter left, in the seller's words. */
function chainText(next: ChainStep): string {
  switch (next.kind) {
    case 'next':
      return `Письмо ${String(next.step)} встанет в очередь ${next.dueOn}, если компания не ответит.`;
    case 'last':
      return 'Это было последнее письмо цепочки.';
    case 'answered':
      return 'Компания уже ответила — следующих писем цепочки не будет.';
    case 'no_data':
      return 'Следующее письмо не готовится: у компании нет данных для него.';
  }
}

/** The variant a letter reads now; a letter without known authors reads its first text. */
const variantOf = ({ current }: LetterVariants): number => current ?? 1;

type Pending =
  | { readonly kind: 'signature'; readonly sender: OutreachSenderProfile }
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

/** «Отправить» and «Вернуть»: their result says whether the letter changed. */
type Sending =
  | ({ readonly kind: 'approve' } & Approval)
  | { readonly kind: 'take_back'; readonly letterId: OutreachLetterId };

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
  readonly queue: (context: CommandContext) => Promise<void>;
  readonly edit: (context: CommandContext) => Promise<void>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
  /** A letter that waits in the queue, outside its turn: an answer of another AI (D-109). */
  readonly letterCard: (seller: Actor, letterId: OutreachLetterId) => Promise<ChatMessage>;
  /** The first letter of the queue, or what is missing for it (/day). */
  readonly nextLetter: (seller: Actor) => Promise<ChatMessage>;
}

/** The button that opens one letter of the queue. */
export const openLetterButton = (letterId: OutreachLetterId): string =>
  `${OUTREACH_QUEUE_PREFIX}:l:${letterId}`;

/** What stands under the result of a confirmed change: the way on without a command. */
function underResult(item: Pending): InlineKeyboard {
  switch (item.kind) {
    case 'sent':
    case 'rewrite':
    case 'drop':
    case 'ask_model':
      return [[nextThingButton()]];
    case 'edit':
      return [
        [
          callbackButton(
            '✉️ Открыть письмо',
            openLetterButton(outreachLetterIdSchema.parse(item.letterId)),
          ),
        ],
      ];
    case 'choose':
    case 'signature':
      return [];
  }
}

/** Takes an approved letter back while it waits to leave. */
const returnButton = (letterId: OutreachLetterId): InlineKeyboardButton =>
  callbackButton('↩️ Вернуть', `${OUTREACH_QUEUE_PREFIX}:b:${letterId}`);

export function createOutreachQueueFlow(deps: OutreachQueueDeps): OutreachQueueFlow {
  const { database } = deps;
  const nowMs = (): number => timestampMs(deps.now());
  const pending = createConfirmations<Pending | Sending>(nowMs);

  const confirm = (key: string, yes: string): InlineKeyboard => [
    [
      callbackButton(yes, `${OUTREACH_QUEUE_PREFIX}:y:${key}`),
      callbackButton('Отмена', `${OUTREACH_QUEUE_PREFIX}:c:${key}`),
    ],
  ];

  /** The reasons of a change: pressing one confirms it. */
  function askReason(
    context: CommandContext | CallbackContext,
    seller: Actor,
    item: Pending,
    question: string,
  ): Promise<void> {
    const key = pending.remember(item, seller);
    return context.reply(
      `${question}\n\nПодтверждение действует 10 минут.`,
      editReasonRows(
        (reason) => `${OUTREACH_QUEUE_PREFIX}:r:${key}:${reason}`,
        `${OUTREACH_QUEUE_PREFIX}:c:${key}`,
      ),
    );
  }

  /** A letter as the company will read it; `undefined` without its text, facts or a signature. */
  async function composedOf(seller: Actor, letter: OutreachLetter) {
    const [sender, text, facts] = await Promise.all([
      database.outreach.sender(seller, seller),
      database.outreach.letterText(letter.id, seller),
      database.outreach.letterFacts(letter.id, seller),
    ]);
    if (sender === undefined || text === undefined || facts === undefined) return undefined;
    const material = letterMaterial(facts, letter);
    return {
      text,
      facts,
      composed: composedLetter(letter, text, material, sender, facts.companyCode),
    };
  }

  /** How the letter leaves: by itself from a connected mailbox, or by hand with the address. */
  function sendRow(
    route: LetterRoute,
    letterId: OutreachLetterId,
    text: LetterText,
    variant: number,
  ): InlineKeyboardButton[][] {
    switch (route.kind) {
      case 'desk':
        return [
          [
            callbackButton(
              `✉️ Отправить с ${route.mailbox.code}`,
              `${OUTREACH_QUEUE_PREFIX}:t:${letterId}:${textMark(text)}`,
            ),
          ],
        ];
      case 'hand':
        return [
          [
            callbackButton(
              '📮 Адрес и отправка',
              `${OUTREACH_QUEUE_PREFIX}:a:${letterId}:${String(variant)}`,
            ),
          ],
        ];
      case 'wait':
        return [];
    }
  }

  async function card(
    seller: Actor,
    letterId: OutreachLetterId,
    position?: { readonly index: number; readonly total: number },
  ): Promise<ChatMessage> {
    const letter = await database.repositories.outreachLetters.getById(letterId);
    if (letter?.status === 'approved') {
      return {
        text: '✉️ Это письмо вы уже одобрили: оно уйдёт само. Пока оно не ушло, его можно вернуть.',
        keyboard: [[returnButton(letter.id)]],
      };
    }
    if (letter !== undefined && letter.status !== 'draft') {
      return { text: 'Это письмо уже отмечено. Следующее — /queue.', keyboard: [] };
    }
    const found = letter === undefined ? undefined : await composedOf(seller, letter);
    if (letter === undefined || found === undefined) {
      return { text: 'Письмо не найдено. Откройте /queue снова.', keyboard: [] };
    }
    const { text, facts, composed } = found;
    const variants = await database.outreachVariants.of(letterId, seller);
    const route = await letterRoute(database, letter, seller, deps.now());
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
      ...(route.kind === 'desk' || route.note === undefined ? [] : [route.note]),
      '',
      ...(composed.subject === undefined
        ? [
            route.kind === 'hand'
              ? 'Ответом в той же переписке, что и первое письмо. Сначала посмотрите, нет ли там ответа.'
              : 'Уйдёт ответом в той же переписке, что и первое письмо.',
          ]
        : [`Тема: ${composed.subject}`]),
      '———',
      composed.text,
    ];
    const id = String(letter.id);
    const version = String(letter.version);
    const keyboard: InlineKeyboardButton[][] = [
      ...sendRow(route, letter.id, text, variantOf(variants)),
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
          '⏭ Другое письмо',
          `${OUTREACH_QUEUE_PREFIX}:n:${String(position === undefined ? 0 : position.index + 1)}`,
        ),
      ],
      // A later letter goes only to a company that kept silent: its answer is marked right here.
      ...(step === 1 ? [] : [[companyButton('💬 Компания уже ответила', letter.companyId)]]),
    ];
    return { text: lines.join('\n'), keyboard };
  }

  async function queueView(seller: Actor, index: number): Promise<ChatMessage> {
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

  /** The button «Не писать» alone: the only way on for a letter nobody may send. */
  const dropRow = (letter: OutreachLetter): InlineKeyboard => [
    [
      callbackButton(
        '🗑 Не писать',
        `${OUTREACH_QUEUE_PREFIX}:x:${String(letter.id)}:${String(letter.version)}`,
      ),
    ],
  ];

  /** The letter as it is now, instead of the card above, which is out of date. */
  async function freshCard(
    context: CallbackContext,
    seller: Actor,
    letterId: OutreachLetterId,
    { why, short }: { readonly why: string; readonly short: string },
  ): Promise<void> {
    const view = await card(seller, letterId);
    await context.reply(`${why}\n\n${view.text}`, view.keyboard);
    await context.answer(short);
  }

  const TEXT_CHANGED = { why: '🤖 Текст письма с тех пор сменился:', short: 'Текст сменился' };

  /** «Отправить с M-01»: what stops the letter, else the question before it leaves by itself. */
  async function sendView(
    context: CallbackContext,
    seller: Actor,
    letterId: OutreachLetterId,
    mark: string,
  ): Promise<void> {
    const at = deps.now();
    const letter = await database.repositories.outreachLetters.getById(letterId);
    const found = letter?.status === 'draft' ? await composedOf(seller, letter) : undefined;
    if (letter === undefined || found === undefined) {
      const view = await card(seller, letterId);
      await context.reply(view.text, view.keyboard);
      await context.answer('Письмо уже отмечено');
      return;
    }
    if (textMark(found.text) !== mark) {
      await freshCard(context, seller, letterId, TEXT_CHANGED);
      return;
    }
    const route = await letterRoute(database, letter, seller, at);
    if (route.kind !== 'desk') {
      await freshCard(context, seller, letterId, {
        why: '✋ Сейчас письмо само не уйдёт:',
        short: 'Само не уйдёт',
      });
      return;
    }
    const address = await database.outreach.letterAddress(letterId, seller);
    const problem = await addressProblem(address, deps.resolveMx);
    if (problem !== undefined) {
      await context.reply(problem.text, dropRow(letter));
      await context.answer(problem.short);
      return;
    }
    const { code, id: mailboxId } = route.mailbox;
    await ask(
      context,
      seller,
      { kind: 'approve', letterId, version: letter.version, mailboxId, mark },
      `✉️ Отправить письмо ${found.facts.companyCode} с ${code}? Оно ${leavesText(at, route.ahead)}.`,
      '✉️ Да, отправить',
    );
    await context.answer('Подтвердите');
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
      await freshCard(context, seller, letterId, TEXT_CHANGED);
      return;
    }
    if ((await letterRoute(database, letter, seller, at)).kind !== 'hand') {
      // The mailbox was connected meanwhile: the letter leaves by itself, nobody needs the address.
      await freshCard(context, seller, letterId, {
        why: '🔗 Ящик подключён, адрес больше не нужен:',
        short: 'Отправляет система',
      });
      return;
    }
    const record = (outcome: AddressViewOutcome) =>
      database.outreach.recordAddressView(
        { seller, companyId: letter.companyId, outcome },
        seller,
        at,
      );
    const views = await database.outreach.addressViews(seller, today, seller);
    if (views.refusals >= REFUSALS_BEFORE_LOCK) {
      await record('locked');
      await context.reply('🔒 Очередь закрыта до завтра: третий отказ по лимиту за день.');
      await context.answer('Очередь закрыта');
      return;
    }
    const open = (await mailboxRooms(database, seller, today)).filter(
      (room) => room.mailbox.status === 'active' && placesLeft(room) > 0,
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
    const problem = await addressProblem(address, deps.resolveMx);
    if (problem !== undefined) {
      await record(problem.outcome);
      await context.reply(problem.text, dropRow(letter));
      await context.answer(problem.short);
      return;
    }
    const email = address?.email;
    const composed = (await composedOf(seller, letter))?.composed;
    if (composed === undefined || email === undefined) {
      await context.answer('Письма нет — откройте /queue');
      return;
    }
    await record('shown');
    // The letter alone: copying the message takes exactly what the company will read.
    await context.reply(composed.text);
    await context.reply(
      [
        `📮 ${email}`,
        ...(composed.subject === undefined ? [] : [`Тема: ${composed.subject}`]),
        (letter.step ?? 1) === 1
          ? 'Скопируйте письмо из сообщения выше, отправьте с одного из ящиков и нажмите кнопку под ним.'
          : 'Скопируйте письмо из сообщения выше, отправьте ответом в той же переписке, что и первое, и нажмите кнопку.',
        `Открыто адресов сегодня: ${String(views.shown + 1)} из ${String(ADDRESS_VIEWS_PER_DAY)}.`,
      ].join('\n'),
      [
        [...copyButtons('📋 Адрес', email), ...copyButtons('📋 Тема', composed.subject)],
        ...open.map((room) => [
          callbackButton(
            `✅ Отправил с ${room.mailbox.code} (осталось ${String(placesLeft(room))})`,
            // Telegram keeps at most 64 bytes of a button: the letter and the mailbox wait by a key.
            `${OUTREACH_QUEUE_PREFIX}:s:${pending.remember(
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
      ],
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
            const load = await scope.outreach.mailboxDay(mailbox.id, today, seller);
            if (placesLeft({ load, cap: mailboxDailyCap(load.firstSentOn, today) }) === 0) {
              return `⛔ ${mailbox.code} на сегодня заполнен. Выберите другой ящик или отправьте завтра.`;
            }
            // An answer may have come after the address opened: the letter that left is the shown one.
            if (letter.step === 1) {
              await scope.outreachVariants.choose(letter.id, item.variant, seller, at);
            }
            const next = await chainLetterLeft(scope, letter, mailbox, { actor: seller, at });
            return `✅ Отмечено. ${chainText(next)}`;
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
            return '✅ Текст сохранён, письмо уже в новом виде.';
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

  /** «Отправить» or «Вернуть», confirmed: the result, then the way on. */
  async function runSending(context: CallbackContext, seller: Actor, item: Sending): Promise<void> {
    const doing = { actor: seller, at: deps.now() };
    const { result } = await database.command<Pressed>(
      {
        name: `outreach.${item.kind}`,
        idempotencyKey: `tg-callback-${context.callbackQueryId}`,
        correlationId: `tg-update-${String(context.updateId)}`,
      },
      (scope) =>
        item.kind === 'approve'
          ? approve(scope, item, doing)
          : takeBack(scope, item.letterId, doing),
    );
    const open = callbackButton('✉️ Открыть письмо', openLetterButton(item.letterId));
    if (item.kind === 'take_back' || !result.done) {
      await context.edit(result.text, [[open], [nextThingButton()]]);
      return;
    }
    await context.edit(result.text, [[returnButton(item.letterId), nextThingButton()]]);
    // The next letter comes by itself: a day of letters is one press after another.
    const today = lettersDay(deps.now());
    const [next] = await database.outreach.queue(seller, today, QUEUE_LIMIT, seller);
    if (next === undefined) return;
    const view = await queueView(seller, 0);
    await context.reply(view.text, view.keyboard);
  }

  async function ask(
    context: CommandContext | CallbackContext,
    seller: Actor,
    item: Pending | Sending,
    question: string,
    yes: string,
  ): Promise<void> {
    const key = pending.remember(item, seller);
    await context.reply(`${question}\n\nПодтверждение действует 10 минут.`, confirm(key, yes));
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
      agentStopped(database, WRITER),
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
    nextLetter: (seller) => queueView(seller, 0),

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
      // The draft of an answer to a client is corrected on its own card, not here.
      const own = letters.filter(
        (item) =>
          item.kind === 'chain' && (seller.type === 'owner' || sameActor(item.seller, seller)),
      );
      const waiting = own.find((item) => item.status === 'approved');
      if (waiting !== undefined) {
        await context.reply(
          `Письмо ${code} уже одобрено. Чтобы изменить текст, сначала верните его.`,
          [[returnButton(waiting.id)]],
        );
        return;
      }
      const letter = own.find((item) => item.status === 'draft');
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
        const item = pending.take(first, seller);
        if (item === undefined) {
          await context.edit(STALE);
          return;
        }
        if (action === 'c') {
          await context.edit('Отменено.');
          return;
        }
        if (item.kind === 'approve' || item.kind === 'take_back') {
          await runSending(context, seller, item);
          return;
        }
        await context.edit(await runConfirmed(context, seller, item), underResult(item));
        if (item.kind === 'choose') {
          const view = await card(seller, outreachLetterIdSchema.parse(item.letterId));
          await context.reply(view.text, view.keyboard);
        }
        return;
      }
      if (action === 'r') {
        const item = pending.take(first, seller);
        const reason = EDIT_REASONS.find((value) => value === second);
        if (reason === undefined || (item?.kind !== 'edit' && item?.kind !== 'rewrite')) {
          await context.edit(STALE);
          return;
        }
        await context.edit(await runConfirmed(context, seller, item, reason), underResult(item));
        return;
      }
      if (action === 'n') {
        const view = await queueView(seller, Number.parseInt(first, 10) || 0);
        await context.reply(view.text, view.keyboard);
        await context.answer('Следующее');
        return;
      }
      if (action === 's') {
        const item = pending.peek(first, seller);
        if (item?.kind !== 'sent') {
          await context.answer('Кнопка устарела — откройте адрес снова');
          return;
        }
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
      if (action === 't') {
        await sendView(context, seller, id.data, second);
        return;
      }
      if (action === 'b') {
        await ask(
          context,
          seller,
          { kind: 'take_back', letterId: id.data },
          '↩️ Вернуть письмо в черновики? Оно не уйдёт, пока вы не отправите его снова.',
          '↩️ Вернуть',
        );
        await context.answer('Подтвердите');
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
          `Скопируйте сообщение ниже, поправьте текст и пришлите. Подпись, строку с ценой, P.S. и отписку бот добавит сам. Код проверит: английский, до ${String(OUTREACH_LIMITS.bodyWords)} слов, без ссылок и чисел, которых нет в находках.`,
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
