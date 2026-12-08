import { randomBytes } from 'node:crypto';
import {
  addMoney,
  clientCodeSchema,
  formatUsd,
  hasContactOrLink,
  recordRevenueEntry,
  revenueEntryIdSchema,
  startOfUtcMonth,
  timestampMs,
  toTimestamp,
  usd,
  type Actor,
  type ClientId,
  type Money,
  type Timestamp,
} from '@roi-dealer/domain';
import type { Database } from '@roi-dealer/database';
import { uuidv7 } from '@roi-dealer/shared';
import { callbackButton, type CallbackContext, type CommandContext } from '@roi-dealer/telegram';
import { shorten } from './texts.js';

/*
 * /income (D-044, the first step of the strategy): money the owner received outside the tests —
 * a Fiverr or Upwork order, a direct client, an affiliate payout. It is a `payment` line of the
 * revenue ledger without an allocation, so the month report and ROI count it. The owner confirms
 * first; the write is one idempotent owner command. No client data: names, emails, phones and
 * links stay out of the description (§2.12).
 */

/** Buttons of /income confirmations: `in:<y|n>:<nonce>`. */
export const INCOME_PREFIX = 'in';
/** The most one /income may record. */
export const MAX_RECORDED_INCOME_USD = 10_000;
const CONFIRMATION_TTL_MS = 10 * 60_000;
const MAX_PENDING = 50;

export const INCOME_CHANNELS = ['fiverr', 'upwork', 'direct', 'affiliate', 'other'] as const;
export type IncomeChannel = (typeof INCOME_CHANNELS)[number];

export const INCOME_CHANNEL_LABELS: Readonly<Record<IncomeChannel, string>> = {
  fiverr: 'Fiverr',
  upwork: 'Upwork',
  direct: 'Прямой клиент',
  affiliate: 'Партнёрка',
  other: 'Другое',
};

const CHANNEL_WORDS: Readonly<Record<string, IncomeChannel>> = {
  fiverr: 'fiverr',
  upwork: 'upwork',
  прямой: 'direct',
  клиент: 'direct',
  direct: 'direct',
  партнёрка: 'affiliate',
  партнерка: 'affiliate',
  affiliate: 'affiliate',
  другое: 'other',
  other: 'other',
};

export const INCOME_USAGE = [
  '💰 Записать доход: /income <сумма> <канал> [код клиента] <за что>',
  'Например: /income 120 fiverr лендинг для кофейни или /income 120 fiverr C-0001 лендинг',
  'Каналы: fiverr, upwork, прямой, партнёрка, другое.',
  'Сумма — сколько пришло вам в $, после комиссии площадки.',
  'Без имён, почты, телефонов и ссылок клиента.',
].join('\n');

export interface IncomeReport {
  readonly amount: Money;
  readonly channel: IncomeChannel;
  readonly description: string;
  /** The agency client this money came from (phase 20c), when the owner named one. */
  readonly clientCode?: string | undefined;
}

/** Parses `/income` arguments, or explains what is wrong (in Russian, for the owner). */
export function parseIncomeReport(args: string): IncomeReport | string {
  const [rawAmount, rawChannel, ...rest] = args.trim().split(/\s+/);
  if (rawAmount === undefined || rawAmount === '') return INCOME_USAGE;
  const value = Number(rawAmount.replace(/^\$/, '').replace(',', '.'));
  if (!Number.isFinite(value) || value <= 0 || value > MAX_RECORDED_INCOME_USD) {
    return `Сумма — от $0.01 до $${String(MAX_RECORDED_INCOME_USD)}.\n\n${INCOME_USAGE}`;
  }
  const channel = rawChannel === undefined ? undefined : CHANNEL_WORDS[rawChannel.toLowerCase()];
  if (channel === undefined) {
    return `Не знаю канал «${shorten(rawChannel ?? '', 30)}».\n\n${INCOME_USAGE}`;
  }
  const code = clientCodeSchema.safeParse((rest[0] ?? '').toUpperCase());
  const words = code.success ? rest.slice(1) : rest;
  const description = words.join(' ').trim();
  if (description === '') return `Напишите, за что доход.\n\n${INCOME_USAGE}`;
  if (hasContactOrLink(description)) {
    return `Без почты, телефонов и ссылок клиента — это персональные данные.\n\n${INCOME_USAGE}`;
  }
  return {
    amount: usd(Math.round(value * 100)),
    channel,
    description: shorten(description, 400),
    ...(code.success ? { clientCode: code.data } : {}),
  };
}

export interface IncomeFlowDeps {
  readonly database: Database;
  readonly now: () => Timestamp;
  readonly owner: (telegramUserId: number) => Actor;
}

export interface IncomeFlow {
  readonly income: (context: CommandContext) => Promise<void>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
}

interface PendingIncome {
  readonly report: IncomeReport;
  readonly clientId?: ClientId | undefined;
  readonly expiresAtMs: number;
}

/** The ledger description: the channel and the owner's words. */
export function incomeDescription(report: IncomeReport): string {
  return `${INCOME_CHANNEL_LABELS[report.channel]}: ${report.description}`;
}

export function createIncomeFlow(deps: IncomeFlowDeps): IncomeFlow {
  const pending = new Map<string, PendingIncome>();
  const nowMs = (): number => timestampMs(deps.now());

  function remember(report: IncomeReport, clientId?: ClientId): string {
    const current = nowMs();
    for (const [nonce, item] of pending) {
      if (item.expiresAtMs <= current) pending.delete(nonce);
    }
    while (pending.size >= MAX_PENDING) {
      const oldest = pending.keys().next().value;
      if (oldest === undefined) break;
      pending.delete(oldest);
    }
    const nonce = randomBytes(8).toString('hex');
    pending.set(nonce, { report, clientId, expiresAtMs: current + CONFIRMATION_TTL_MS });
    return nonce;
  }

  async function monthReceived(): Promise<Money> {
    const current = nowMs();
    const revenue = await deps.database.economics.revenue({
      from: toTimestamp(new Date(startOfUtcMonth(current))),
      to: toTimestamp(new Date(current + 1)),
    });
    return revenue.payments;
  }

  return {
    async income(context) {
      const report = parseIncomeReport(context.args);
      if (typeof report === 'string') {
        await context.reply(report);
        return;
      }
      const client =
        report.clientCode === undefined
          ? undefined
          : await deps.database.repositories.clients.getByCode(report.clientCode);
      if (report.clientCode !== undefined && client === undefined) {
        await context.reply(`Клиента ${report.clientCode} нет. Список — /clients.`);
        return;
      }
      const after = addMoney(await monthReceived(), report.amount);
      const nonce = remember(report, client?.id);
      await context.reply(
        [
          '💰 Записать доход?',
          `${INCOME_CHANNEL_LABELS[report.channel]}${report.clientCode === undefined ? '' : ` · ${report.clientCode}`} · ${formatUsd(report.amount)} · «${shorten(report.description, 120)}»`,
          `Оплат за месяц станет ${formatUsd(after)}.`,
          '',
          'Подтверждение действует 10 минут.',
        ].join('\n'),
        [
          [
            callbackButton('💰 Записать', `${INCOME_PREFIX}:y:${nonce}`),
            callbackButton('Отмена', `${INCOME_PREFIX}:n:${nonce}`),
          ],
        ],
      );
    },

    async handleButton(context) {
      const [answer, nonce] = context.data.split(':');
      const confirmation = nonce === undefined ? undefined : pending.get(nonce);
      if (answer === 'n' && nonce !== undefined) {
        pending.delete(nonce);
        await context.edit('Отменено. Ничего не записано.');
        return;
      }
      if (answer !== 'y' || confirmation === undefined || confirmation.expiresAtMs <= nowMs()) {
        await context.edit('⌛ Подтверждение устарело. Повторите /income.');
        return;
      }
      const actor = deps.owner(context.userId);
      const { report, clientId } = confirmation;
      const { outcome } = await deps.database.command(
        {
          name: 'economics.income',
          idempotencyKey: `tg-callback-${context.callbackQueryId}`,
          correlationId: `tg-update-${String(context.updateId)}`,
        },
        async ({ repositories }) => {
          const at = deps.now();
          const entry = recordRevenueEntry(
            {
              kind: 'payment',
              amount: report.amount,
              customers: 1,
              description: incomeDescription(report),
              receivedAt: at,
              allocation: clientId === undefined ? {} : { clientId },
            },
            { id: revenueEntryIdSchema.parse(uuidv7()), actor, at },
          );
          await repositories.revenueEntries.insert(entry);
          return { id: entry.id };
        },
      );
      pending.delete(nonce ?? '');
      context.logger.info('owner income recorded', { outcome, channel: report.channel });
      await context.edit(
        `💰 Записано: ${INCOME_CHANNEL_LABELS[report.channel]} ${formatUsd(report.amount)}. Месяц — /economics.`,
      );
      await context.answer('Записано');
    },
  };
}
