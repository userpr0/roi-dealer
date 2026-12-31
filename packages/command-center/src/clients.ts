import { randomBytes } from 'node:crypto';
import {
  clientCode,
  clientCodeSchema,
  clientIdSchema,
  clientLifecycle,
  createClient,
  createEngagement,
  engagementIdSchema,
  engagementLifecycle,
  formatUsd,
  hasContactOrLink,
  MAX_ENGAGEMENT_PRICE_CENTS,
  moveClient,
  moveEngagement,
  newClientSchema,
  startOfUtcMonth,
  timestampMs,
  toTimestamp,
  usd,
  type Actor,
  type Client,
  type ClientChannel,
  type ClientContactSource,
  type ClientMarket,
  type ClientStatus,
  type Engagement,
  type EngagementStatus,
  type NewClient,
  type Timestamp,
} from '@roi-dealer/domain';
import type { ClientContact, Database } from '@roi-dealer/database';
import { uuidv7 } from '@roi-dealer/shared';
import {
  callbackButton,
  type CallbackContext,
  type CommandContext,
  type InlineKeyboard,
  type InlineKeyboardButton,
} from '@roi-dealer/telegram';
import { nextThingButton } from './day-button.js';
import { CONFIRMATION_TTL_MS } from './kill-switch.js';
import type { ChatMessage } from './letter-variants.js';
import { shorten } from './texts.js';

/*
 * Agency clients in the bot (phase 20c, ADR-0020): /client adds one from a pasted form, /clients
 * shows the funnel, the month's money per client and buttons, /work adds and moves the work.
 * Every change is confirmed and runs as one idempotent owner command. Cards, logs and events show
 * only the client's code: the contact is shown on «👤 Контакт» and lives in `client_contacts`.
 */

/** Buttons: `cl:<action>:…` (statuses, contacts, refusal, work, confirmations). */
export const CLIENTS_PREFIX = 'cl';
const MAX_PENDING = 30;
const DAY_MS = 86_400_000;
const SHOWN_CLIENTS = 8;

export const CLIENT_STATUS_LABELS: Readonly<Record<ClientStatus, string>> = {
  prospect: 'потенциальный',
  contacted: 'связались',
  proposal: 'предложение',
  won: 'сделка',
  active: 'в работе',
  done: 'сдано',
  lost: 'потерян',
};

export const CLIENT_CHANNEL_LABELS: Readonly<Record<ClientChannel, string>> = {
  fiverr: 'Fiverr',
  upwork: 'Upwork',
  direct: 'прямой',
  referral: 'рекомендация',
  inbound: 'сам пришёл',
};

const ENGAGEMENT_STATUS_LABELS: Readonly<Record<EngagementStatus, string>> = {
  proposed: 'предложена',
  active: 'в работе',
  delivered: 'сдана',
  cancelled: 'отменена',
};

/** One letter per status in the button data. */
const STATUS_CODES: Readonly<Record<ClientStatus, string>> = {
  prospect: 'p',
  contacted: 'c',
  proposal: 'o',
  won: 'w',
  active: 'a',
  done: 'd',
  lost: 'l',
};
const ENGAGEMENT_CODES: Readonly<Record<EngagementStatus, string>> = {
  proposed: 'p',
  active: 'a',
  delivered: 'd',
  cancelled: 'x',
};
const statusByCode = (code: string | undefined): ClientStatus | undefined =>
  (Object.keys(STATUS_CODES) as ClientStatus[]).find((status) => STATUS_CODES[status] === code);
const engagementStatusByCode = (code: string | undefined): EngagementStatus | undefined =>
  (Object.keys(ENGAGEMENT_CODES) as EngagementStatus[]).find(
    (status) => ENGAGEMENT_CODES[status] === code,
  );

const MARKET_WORDS: Readonly<Record<string, ClientMarket>> = {
  us: 'US',
  usa: 'US',
  сша: 'US',
  gb: 'GB',
  uk: 'GB',
  великобритания: 'GB',
  ca: 'CA',
  канада: 'CA',
  au: 'AU',
  австралия: 'AU',
};

const CHANNEL_WORDS: Readonly<Record<string, ClientChannel>> = {
  fiverr: 'fiverr',
  upwork: 'upwork',
  прямой: 'direct',
  direct: 'direct',
  рекомендация: 'referral',
  referral: 'referral',
  'сам пришёл': 'inbound',
  'сам пришел': 'inbound',
  inbound: 'inbound',
};

const SOURCE_WORDS: Readonly<Record<string, ClientContactSource>> = {
  площадка: 'platform',
  platform: 'platform',
  'сам пришёл': 'inbound',
  'сам пришел': 'inbound',
  inbound: 'inbound',
  рекомендация: 'referral',
  referral: 'referral',
  'сайт бизнеса': 'public_site',
  public_site: 'public_site',
};

const DEFAULT_SOURCE: Readonly<Record<ClientChannel, ClientContactSource>> = {
  fiverr: 'platform',
  upwork: 'platform',
  direct: 'public_site',
  referral: 'referral',
  inbound: 'inbound',
};

export const CLIENT_FORM = [
  '👥 Новый клиент: /client и анкета, каждое поле с новой строки.',
  '',
  'Вертикаль: AI-инструменты и деньги малого бизнеса',
  'Страна: US (или GB, CA, AU)',
  'Канал: fiverr, upwork, прямой, рекомендация или сам пришёл',
  '',
  'Необязательно — контакты, хранятся отдельно и удаляются по срокам:',
  'Бизнес: название',
  'Сайт: example.com',
  'Контакт: имя',
  'Почта: name@example.com',
  'Телефон: +1 415 555 0134',
  'Заказ: https://… (ссылка на заказ площадки)',
  'Источник: площадка, сам пришёл, рекомендация или сайт бизнеса',
  '',
  'Контакты — только законные: клиент пришёл сам или вы нашли рабочий контакт на сайте бизнеса.',
].join('\n');

export interface ClientForm {
  readonly client: Omit<NewClient, 'code'>;
  readonly contact?: Omit<ClientContact, 'clientId'> | undefined;
}

const EMAIL_SHAPE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Reads the pasted form of /client; lists every field to fix (in Russian, for the owner). */
export function parseClientForm(
  text: string,
):
  | { readonly ok: true; readonly data: ClientForm }
  | { readonly ok: false; readonly errors: string[] } {
  const fields = new Map<string, string>();
  for (const line of text.split('\n')) {
    const match = /^\s*([^:]{2,20}):\s*(.*)$/.exec(line);
    if (match?.[1] !== undefined)
      fields.set(match[1].trim().toLowerCase(), (match[2] ?? '').trim());
  }
  const errors: string[] = [];
  const vertical = fields.get('вертикаль') ?? '';
  const market = MARKET_WORDS[(fields.get('страна') ?? '').toLowerCase()];
  const channel = CHANNEL_WORDS[(fields.get('канал') ?? '').toLowerCase()];
  if (vertical === '' || vertical.length > 60 || hasContactOrLink(vertical)) {
    errors.push('Вертикаль: до 60 знаков, без контактов и ссылок.');
  }
  if (market === undefined) errors.push('Страна: US, GB, CA или AU.');
  if (channel === undefined) {
    errors.push('Канал: fiverr, upwork, прямой, рекомендация или сам пришёл.');
  }

  const optional = (key: string, max: number): string | undefined => {
    const value = fields.get(key);
    if (value === undefined || value === '') return undefined;
    if (value.length > max)
      errors.push(`${key[0]?.toUpperCase() ?? ''}${key.slice(1)}: до ${String(max)} знаков.`);
    return value;
  };
  const business = optional('бизнес', 120);
  const site = optional('сайт', 200);
  const person = optional('контакт', 80);
  const email = optional('почта', 254)?.toLowerCase();
  if (email !== undefined && !EMAIL_SHAPE.test(email))
    errors.push('Почта: адрес вида name@example.com.');
  const rawPhone = optional('телефон', 30);
  const phone = rawPhone === undefined ? undefined : `+${rawPhone.replace(/\D/g, '')}`;
  if (
    rawPhone !== undefined &&
    (!rawPhone.trim().startsWith('+') || !/^\+\d{10,15}$/.test(phone ?? ''))
  ) {
    errors.push('Телефон: международный формат с «+», например +1 415 555 0134.');
  }
  const orderLink = optional('заказ', 300);
  if (orderLink !== undefined && !orderLink.startsWith('https://')) {
    errors.push('Заказ: ссылка, начинается с https://.');
  }
  const rawSource = fields.get('источник');
  const source =
    rawSource === undefined || rawSource === ''
      ? channel === undefined
        ? undefined
        : DEFAULT_SOURCE[channel]
      : SOURCE_WORDS[rawSource.toLowerCase()];
  if (rawSource !== undefined && rawSource !== '' && source === undefined) {
    errors.push('Источник: площадка, сам пришёл, рекомендация или сайт бизнеса.');
  }
  if (errors.length > 0 || market === undefined || channel === undefined) {
    return { ok: false, errors };
  }
  const client = { vertical, market, channel };
  const parsed = newClientSchema.omit({ code: true }).safeParse(client);
  if (!parsed.success) return { ok: false, errors: ['Вертикаль: одна строка, без контактов.'] };
  const hasContact = [business, site, person, email, phone, orderLink].some(
    (value) => value !== undefined,
  );
  return {
    ok: true,
    data: {
      client: parsed.data,
      ...(hasContact && source !== undefined
        ? {
            contact: {
              source,
              ...(business === undefined ? {} : { business }),
              ...(site === undefined ? {} : { site }),
              ...(person === undefined ? {} : { person }),
              ...(email === undefined ? {} : { email }),
              ...(phone === undefined ? {} : { phone }),
              ...(orderLink === undefined ? {} : { orderLink }),
            },
          }
        : {}),
    },
  };
}

const CONTACT_FIELD_LABELS: ReadonlyArray<
  [keyof Omit<ClientContact, 'clientId' | 'source'>, string]
> = [
  ['business', 'бизнес'],
  ['site', 'сайт'],
  ['person', 'контакт'],
  ['email', 'почта'],
  ['phone', 'телефон'],
  ['orderLink', 'заказ'],
];

/** The card of a new client: no contact values, only which fields there are. */
export function clientCard(form: ClientForm): string {
  const { client, contact } = form;
  const fields =
    contact === undefined
      ? []
      : CONTACT_FIELD_LABELS.filter(([key]) => contact[key] !== undefined).map(
          ([, label]) => label,
        );
  return [
    '👥 Новый клиент',
    `${client.vertical} · ${client.market} · ${CLIENT_CHANNEL_LABELS[client.channel]}`,
    fields.length === 0
      ? 'Контактов нет.'
      : `Контакты: ${fields.join(', ')} — хранятся отдельно, в логи и уведомления не попадают.`,
  ].join('\n');
}

export const WORK_USAGE = [
  '🧾 Работы клиента: /work C-0001 — список и кнопки.',
  'Новая работа: /work C-0001 <цена в $> <что делаем>, например /work C-0001 450 лендинг и автоответы.',
].join('\n');

export interface ClientsFlowDeps {
  readonly database: Database;
  readonly now: () => Timestamp;
  readonly owner: (telegramUserId: number) => Actor;
}

export interface ClientsFlow {
  readonly client: (context: CommandContext) => Promise<void>;
  readonly clients: (context: CommandContext) => Promise<void>;
  readonly work: (context: CommandContext) => Promise<void>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
  /** The works that wait for a person now, with the next step of each (/day). */
  readonly openWorks: () => Promise<ChatMessage>;
}

/** A work that waits for a person: for the contract and the prepayment, or for the work itself. */
export interface OpenWork {
  readonly client: Client;
  readonly work: Engagement;
}

/** The open works of the clients of a deal, the longest wait first. */
export async function listOpenWorks({
  repositories,
}: Pick<Database, 'repositories'>): Promise<OpenWork[]> {
  const clients = new Map(
    (await repositories.clients.listByStatuses(['won', 'active'])).map((client) => [
      client.id,
      client,
    ]),
  );
  const works = await repositories.engagements.listByClients([...clients.keys()]);
  return works
    .flatMap((work) => {
      const client = clients.get(work.clientId);
      const open = work.status === 'proposed' || work.status === 'active';
      return client === undefined || !open ? [] : [{ client, work }];
    })
    .sort((one, other) => timestampMs(one.work.updatedAt) - timestampMs(other.work.updatedAt));
}

type Pending =
  | { readonly kind: 'add'; readonly form: ClientForm; readonly expiresAtMs: number }
  | {
      readonly kind: 'status';
      readonly clientId: string;
      readonly version: number;
      readonly status: ClientStatus;
      readonly expiresAtMs: number;
    }
  | {
      readonly kind: 'refuse';
      readonly clientId: string;
      readonly version: number;
      readonly expiresAtMs: number;
    }
  | { readonly kind: 'erase'; readonly clientId: string; readonly expiresAtMs: number }
  | {
      readonly kind: 'work';
      readonly clientId: string;
      readonly packageText: string;
      readonly priceCents: number;
      readonly expiresAtMs: number;
    }
  | {
      readonly kind: 'workStatus';
      readonly engagementId: string;
      readonly version: number;
      readonly status: EngagementStatus;
      readonly expiresAtMs: number;
    };

const STALE = '⌛ Подтверждение устарело. Повторите /clients.';

export function createClientsFlow(deps: ClientsFlowDeps): ClientsFlow {
  const { database } = deps;
  const pending = new Map<string, Pending>();
  const nowMs = (): number => timestampMs(deps.now());

  function remember(item: Pending): string {
    const current = nowMs();
    for (const [nonce, entry] of pending) if (entry.expiresAtMs <= current) pending.delete(nonce);
    while (pending.size >= MAX_PENDING) {
      const oldest = pending.keys().next().value;
      if (oldest === undefined) break;
      pending.delete(oldest);
    }
    const nonce = randomBytes(8).toString('hex');
    pending.set(nonce, item);
    return nonce;
  }

  const confirm = (nonce: string, yes: string): InlineKeyboard => [
    [
      callbackButton(yes, `${CLIENTS_PREFIX}:y:${nonce}`),
      callbackButton('Отмена', `${CLIENTS_PREFIX}:n:${nonce}`),
    ],
  ];
  const expires = (): number => nowMs() + CONFIRMATION_TTL_MS;

  /** The next states of a work, each on its button. */
  const workMoves = (work: Engagement, name: string): InlineKeyboardButton[] =>
    engagementLifecycle
      .nextStates(work.status)
      .map((status) =>
        callbackButton(
          `${name} → ${ENGAGEMENT_STATUS_LABELS[status]}`,
          `${CLIENTS_PREFIX}:w:${work.id}:${String(work.version)}:${ENGAGEMENT_CODES[status]}`,
        ),
      );

  async function openWorksView(): Promise<ChatMessage> {
    const works = await listOpenWorks(database);
    if (works.length === 0) return { text: '🧾 Открытых работ нет.', keyboard: [] };
    const shown = works.slice(0, SHOWN_CLIENTS);
    const lines = ['🧾 Работы клиентов, дольше всех ждут — первыми'];
    for (const { client, work } of shown) {
      const days = Math.floor((nowMs() - timestampMs(work.updatedAt)) / DAY_MS);
      lines.push(
        `${client.code} · ${shorten(work.package, 60)} · ${formatUsd(usd(work.priceCents))}`,
        `   ${
          work.status === 'proposed'
            ? `ждёт договора и предоплаты. Деньги пришли — /income <сумма> прямой ${client.code} предоплата`
            : 'в работе. Готово — отдайте клиенту и нажмите «сдана»'
        }${days === 0 ? '' : ` · ${String(days)} дн.`}`,
      );
    }
    if (works.length > shown.length) {
      lines.push(`… и ещё ${String(works.length - shown.length)} — в /clients.`);
    }
    return {
      text: lines.join('\n'),
      keyboard: shown.map(({ client, work }) => workMoves(work, client.code)),
    };
  }

  async function clientsView(actor: Actor): Promise<ChatMessage> {
    const current = nowMs();
    const [funnel, money, open] = await Promise.all([
      database.clients.funnel(actor),
      database.clients.revenue(
        {
          from: toTimestamp(new Date(startOfUtcMonth(current))),
          to: toTimestamp(new Date(current + 1)),
        },
        actor,
      ),
      database.repositories.clients.listByStatuses([
        'prospect',
        'contacted',
        'proposal',
        'won',
        'active',
      ]),
    ]);
    if (funnel.length === 0) {
      return { text: `👥 Клиентов пока нет.\n\n${CLIENT_FORM}`, keyboard: [] };
    }
    const byStatus = new Map<ClientStatus, number>();
    const byChannel = new Map<ClientChannel, number>();
    for (const row of funnel) {
      byStatus.set(row.status, (byStatus.get(row.status) ?? 0) + row.count);
      byChannel.set(row.channel, (byChannel.get(row.channel) ?? 0) + row.count);
    }
    const codes = new Map<string, string>();
    for (const id of money.map((row) => row.clientId)) {
      const client = await database.repositories.clients.getById(id);
      if (client !== undefined) codes.set(id, client.code);
    }
    const total = money.reduce((sum, row) => sum + row.amountCents, 0);
    const lines = [
      '👥 Клиенты агентства',
      `Воронка: ${(Object.keys(CLIENT_STATUS_LABELS) as ClientStatus[])
        .map((status) => `${CLIENT_STATUS_LABELS[status]} ${String(byStatus.get(status) ?? 0)}`)
        .join(' · ')}`,
      `Каналы: ${[...byChannel]
        .map(([channel, count]) => `${CLIENT_CHANNEL_LABELS[channel]} ${String(count)}`)
        .join(' · ')}`,
      money.length === 0
        ? 'Оплат клиентов за месяц нет — /income <сумма> <канал> C-0001 <за что>.'
        : `Оплаты за месяц: ${formatUsd(usd(total))} — ${money
            .slice(0, 5)
            .map((row) => `${codes.get(row.clientId) ?? '?'} ${formatUsd(usd(row.amountCents))}`)
            .join(' · ')}`,
    ];
    const shown = open.slice(0, SHOWN_CLIENTS);
    const keyboard: InlineKeyboardButton[][] = [];
    if (shown.length > 0) lines.push('');
    for (const client of shown) {
      lines.push(
        `${client.code} · ${shorten(client.vertical, 40)} · ${client.market} · ${CLIENT_CHANNEL_LABELS[client.channel]} · ${CLIENT_STATUS_LABELS[client.status]}`,
      );
      const moves = clientLifecycle
        .nextStates(client.status)
        .filter((status) => status !== 'lost')
        .slice(0, 3)
        .map((status) =>
          callbackButton(
            `${client.code} → ${CLIENT_STATUS_LABELS[status]}`,
            `${CLIENTS_PREFIX}:s:${client.id}:${String(client.version)}:${STATUS_CODES[status]}`,
          ),
        );
      if (moves.length > 0) keyboard.push(moves);
      keyboard.push([
        callbackButton(`👤 ${client.code}`, `${CLIENTS_PREFIX}:c:${client.id}`),
        callbackButton(
          '✖️ Потерян',
          `${CLIENTS_PREFIX}:s:${client.id}:${String(client.version)}:l`,
        ),
        callbackButton('🚫 Отказ', `${CLIENTS_PREFIX}:r:${client.id}:${String(client.version)}`),
      ]);
    }
    if (open.length > shown.length) {
      lines.push(`… и ещё ${String(open.length - shown.length)}.`);
    }
    lines.push('', 'Работы клиента — /work C-0001. Удалить контакт по просьбе — /forget <почта>.');
    return { text: lines.join('\n'), keyboard };
  }

  async function workView(client: Client): Promise<ChatMessage> {
    const works = await database.repositories.engagements.listByClients([client.id]);
    if (works.length === 0) {
      return { text: `🧾 У ${client.code} работ нет.\n\n${WORK_USAGE}`, keyboard: [] };
    }
    const keyboard: InlineKeyboardButton[][] = [];
    const lines = [`🧾 Работы ${client.code}`];
    for (const work of works) {
      lines.push(
        `${shorten(work.package, 60)} · ${formatUsd(usd(work.priceCents))} · ${ENGAGEMENT_STATUS_LABELS[work.status]}`,
      );
      const moves = workMoves(work, shorten(work.package, 18));
      if (moves.length > 0) keyboard.push(moves);
    }
    return { text: lines.join('\n'), keyboard };
  }

  async function runConfirmed(context: CallbackContext, item: Pending): Promise<string> {
    const actor = deps.owner(context.userId);
    const { result } = await database.command(
      {
        name: item.kind === 'workStatus' ? 'client.work_status' : `client.${item.kind}`,
        idempotencyKey: `tg-callback-${context.callbackQueryId}`,
        correlationId: `tg-update-${String(context.updateId)}`,
      },
      async (scope) => {
        const at = deps.now();
        const repos = scope.repositories;
        switch (item.kind) {
          case 'add': {
            const code = clientCode(await repos.clients.nextNumber());
            const client = createClient(
              { ...item.form.client, code },
              { id: clientIdSchema.parse(uuidv7()), actor, at },
            );
            await repos.clients.insert(client);
            if (item.form.contact !== undefined) {
              await scope.clients.saveContact(
                { ...item.form.contact, clientId: client.id },
                actor,
                at,
              );
            }
            return { text: `👥 Записан клиент ${client.code}. Список — /clients.` };
          }
          case 'status': {
            const client = await repos.clients.getById(clientIdSchema.parse(item.clientId));
            if (client === undefined || client.version !== item.version) return { text: STALE };
            const moved = moveClient(client, item.status, { actor, at });
            await repos.clients.update(moved, actor);
            return {
              text: `👥 ${client.code}: ${CLIENT_STATUS_LABELS[item.status]}. Список — /clients.`,
            };
          }
          case 'refuse': {
            const client = await repos.clients.getById(clientIdSchema.parse(item.clientId));
            if (client === undefined || client.version !== item.version) return { text: STALE };
            const contact = await scope.clients.contact(client.id, actor);
            if (contact?.email !== undefined) await scope.clients.refuse(contact.email, actor, at);
            await scope.clients.eraseContact(client.id, actor);
            if (client.status !== 'lost') {
              await repos.clients.update(moveClient(client, 'lost', { actor, at }), actor);
            }
            return {
              text: `🚫 ${client.code}: отказ записан — контакт удалён, писем больше не будет.`,
            };
          }
          case 'erase': {
            const erased = await scope.clients.eraseContact(
              clientIdSchema.parse(item.clientId),
              actor,
            );
            return { text: erased ? '🗑 Контакт клиента удалён.' : 'Контакта уже нет.' };
          }
          case 'work': {
            const work = createEngagement(
              {
                clientId: clientIdSchema.parse(item.clientId),
                package: item.packageText,
                priceCents: item.priceCents,
              },
              { id: engagementIdSchema.parse(uuidv7()), actor, at },
            );
            await repos.engagements.insert(work);
            return { text: `🧾 Работа записана: ${formatUsd(usd(work.priceCents))}.` };
          }
          case 'workStatus': {
            const work = await repos.engagements.getById(
              engagementIdSchema.parse(item.engagementId),
            );
            if (work === undefined || work.version !== item.version) return { text: STALE };
            await repos.engagements.update(moveEngagement(work, item.status, { actor, at }), actor);
            return { text: `🧾 Работа: ${ENGAGEMENT_STATUS_LABELS[item.status]}.` };
          }
        }
      },
    );
    return result.text;
  }

  return {
    openWorks: openWorksView,

    async client(context) {
      if (context.args.trim() === '') {
        await context.reply(CLIENT_FORM);
        return;
      }
      const form = parseClientForm(context.args);
      if (!form.ok) {
        await context.reply(
          ['⛔ Не сохранено — поправьте анкету:', ...form.errors.map((error) => `• ${error}`)].join(
            '\n',
          ),
        );
        return;
      }
      const nonce = remember({ kind: 'add', form: form.data, expiresAtMs: expires() });
      await context.reply(
        `${clientCard(form.data)}\n\nСохранить? Подтверждение действует 10 минут.`,
        confirm(nonce, '💾 Сохранить'),
      );
    },

    async clients(context) {
      const view = await clientsView(deps.owner(context.userId));
      await context.reply(view.text, view.keyboard);
    },

    async work(context) {
      const [rawCode, rawPrice, ...rest] = context.args.trim().split(/\s+/);
      const code = clientCodeSchema.safeParse((rawCode ?? '').toUpperCase());
      if (!code.success) {
        await context.reply(WORK_USAGE);
        return;
      }
      const client = await database.repositories.clients.getByCode(code.data);
      if (client === undefined) {
        await context.reply(`Клиента ${code.data} нет. Список — /clients.`);
        return;
      }
      if (rawPrice === undefined || rawPrice === '') {
        const view = await workView(client);
        await context.reply(view.text, view.keyboard);
        return;
      }
      const price = Number(rawPrice.replace(/^\$/, '').replace(',', '.'));
      const priceCents = Math.round(price * 100);
      const packageText = rest.join(' ').trim();
      if (!Number.isFinite(price) || priceCents < 1 || priceCents > MAX_ENGAGEMENT_PRICE_CENTS) {
        await context.reply(`Цена — от $0.01 до $1 000 000.\n\n${WORK_USAGE}`);
        return;
      }
      if (packageText === '' || packageText.length > 120 || hasContactOrLink(packageText)) {
        await context.reply(`Что делаем — до 120 знаков, без контактов и ссылок.\n\n${WORK_USAGE}`);
        return;
      }
      const nonce = remember({
        kind: 'work',
        clientId: client.id,
        packageText,
        priceCents,
        expiresAtMs: expires(),
      });
      await context.reply(
        `🧾 Новая работа ${client.code}: «${packageText}» за ${formatUsd(usd(priceCents))}. Записать? Подтверждение действует 10 минут.`,
        confirm(nonce, '🧾 Записать'),
      );
    },

    async handleButton(context) {
      // The router passes the data after `cl:`.
      const [action, first, second, third] = context.data.split(':');

      if (action === 'y' || action === 'n') {
        const item = first === undefined ? undefined : pending.get(first);
        if (action === 'n' && first !== undefined) {
          pending.delete(first);
          await context.edit('Отменено. Ничего не изменено.');
          return;
        }
        if (item === undefined || item.expiresAtMs <= nowMs()) {
          await context.edit(STALE);
          return;
        }
        const text = await runConfirmed(context, item);
        pending.delete(first ?? '');
        context.logger.info('owner client command', { kind: item.kind });
        await context.edit(text, [[nextThingButton()]]);
        await context.answer('Готово');
        return;
      }

      if (action === 'c') {
        const id = clientIdSchema.safeParse(first);
        const actor = deps.owner(context.userId);
        const client = id.success
          ? await database.repositories.clients.getById(id.data)
          : undefined;
        const contact =
          client === undefined ? undefined : await database.clients.contact(client.id, actor);
        if (client === undefined || contact === undefined) {
          await context.answer('Контакта нет.');
          return;
        }
        const lines = [`👤 ${client.code}`];
        for (const [key, label] of CONTACT_FIELD_LABELS) {
          const value = contact[key];
          if (value !== undefined) lines.push(`${label}: ${value}`);
        }
        await context.reply(lines.join('\n'), [
          [callbackButton('🗑 Удалить контакт', `${CLIENTS_PREFIX}:e:${client.id}`)],
        ]);
        await context.answer('Контакт');
        return;
      }

      if (action === 'e') {
        const id = clientIdSchema.safeParse(first);
        const client = id.success
          ? await database.repositories.clients.getById(id.data)
          : undefined;
        if (client === undefined) {
          await context.answer('Клиент не найден.');
          return;
        }
        const nonce = remember({ kind: 'erase', clientId: client.id, expiresAtMs: expires() });
        await context.edit(
          `🗑 Удалить контакт ${client.code}? Вернуть будет нельзя. Подтверждение действует 10 минут.`,
          confirm(nonce, '🗑 Да, удалить'),
        );
        return;
      }

      if (action === 's' || action === 'r') {
        const id = clientIdSchema.safeParse(first);
        const client = id.success
          ? await database.repositories.clients.getById(id.data)
          : undefined;
        const status = action === 'r' ? 'lost' : statusByCode(third);
        if (
          client === undefined ||
          status === undefined ||
          String(client.version) !== second ||
          (action === 's' && !clientLifecycle.nextStates(client.status).includes(status))
        ) {
          await context.edit('Карточка устарела. Повторите /clients.');
          return;
        }
        const nonce =
          action === 'r'
            ? remember({
                kind: 'refuse',
                clientId: client.id,
                version: client.version,
                expiresAtMs: expires(),
              })
            : remember({
                kind: 'status',
                clientId: client.id,
                version: client.version,
                status,
                expiresAtMs: expires(),
              });
        await context.edit(
          action === 'r'
            ? `🚫 ${client.code} отказался? Статус — «потерян», контакт удаляется, почта — в список «не писать». Подтверждение действует 10 минут.`
            : `${client.code} → ${CLIENT_STATUS_LABELS[status]}? Подтверждение действует 10 минут.`,
          confirm(nonce, 'Да'),
        );
        return;
      }

      if (action === 'w') {
        const id = engagementIdSchema.safeParse(first);
        const work: Engagement | undefined = id.success
          ? await database.repositories.engagements.getById(id.data)
          : undefined;
        const status = engagementStatusByCode(third);
        if (
          work === undefined ||
          status === undefined ||
          String(work.version) !== second ||
          !engagementLifecycle.nextStates(work.status).includes(status)
        ) {
          await context.edit('Карточка устарела. Повторите /work.');
          return;
        }
        const nonce = remember({
          kind: 'workStatus',
          engagementId: work.id,
          version: work.version,
          status,
          expiresAtMs: expires(),
        });
        await context.edit(
          `«${shorten(work.package, 60)}» → ${ENGAGEMENT_STATUS_LABELS[status]}? Подтверждение действует 10 минут.`,
          confirm(nonce, 'Да'),
        );
        return;
      }

      await context.answer('Неизвестная кнопка.');
    },
  };
}
