import { randomBytes } from 'node:crypto';
import {
  timestampMs,
  topicState,
  utcDay,
  verticalOf,
  VERTICALS,
  type Actor,
  type Timestamp,
  type TopicShelf,
  type TopicState,
} from '@roi-dealer/domain';
import type { Database } from '@roi-dealer/database';
import { callbackButton, type CallbackContext, type CommandContext } from '@roi-dealer/telegram';
import { CONFIRMATION_TTL_MS } from './kill-switch.js';

/*
 * /seek: the owner gives a topic in plain English words; the research agent searches it on its
 * allowed source in its next run (kill switch, catalog, the source's grant, redaction — as for
 * every search). The evidence then goes the usual way: pains, assessment, the owner decides.
 */

export const SEEK_PREFIX = 'sk';
export const SEEK_USAGE = [
  'Тема поиска: /seek escrow for freelancers — 2–5 английских слов (источники англоязычные), один поиск.',
  `Тема ищейки: /seek <вертикаль> [us|gb|ca|au] [сейчас] <слова>. Без «сейчас» — вечная (поиск раз в 7 дней), со «сейчас» — горячая (каждый день, свежие посты за 30 дней). Например /seek small-business-ai сейчас invoice reminders. Вертикали: ${VERTICALS.map((vertical) => vertical.key).join(', ')}.`,
].join('\n');
/** The shelf words of /seek (D-052): «сейчас» — hot, «всегда» — evergreen (the default). */
const SHELF_WORDS: Readonly<Record<string, TopicShelf>> = {
  сейчас: 'hot',
  now: 'hot',
  hot: 'hot',
  всегда: 'evergreen',
  always: 'evergreen',
};
const MARKETS: Readonly<Record<string, string>> = {
  us: 'US',
  gb: 'GB',
  uk: 'GB',
  ca: 'CA',
  au: 'AU',
};

export interface SeekRequest {
  readonly query: string;
  /** A scout topic of a vertical (phase 06b); absent for a one-off topic. */
  readonly vertical?: string | undefined;
  readonly market?: string | undefined;
  /** The shelf of a scout topic (D-052); evergreen unless «сейчас». */
  readonly shelf?: TopicShelf | undefined;
}

/**
 * The owner's /seek words: a vertical scout topic when the first word is a vertical key, then an
 * optional market and shelf word in any order.
 */
export function parseSeek(text: string): SeekRequest | undefined {
  const [first = '', ...rest] = text.trim().split(/\s+/);
  const vertical = verticalOf(first.toLowerCase());
  if (vertical === undefined) {
    const query = seekQuery(text);
    return query === undefined ? undefined : { query };
  }
  let words = rest;
  let market: string | undefined;
  let shelf: TopicShelf | undefined;
  for (let leading = 0; leading < 2; leading += 1) {
    const word = (words[0] ?? '').toLowerCase();
    if (market === undefined && MARKETS[word] !== undefined) market = MARKETS[word];
    else if (shelf === undefined && SHELF_WORDS[word] !== undefined) shelf = SHELF_WORDS[word];
    else break;
    words = words.slice(1);
  }
  const query = seekQuery(words.join(' '));
  return query === undefined
    ? undefined
    : { query, vertical: vertical.key, market: market ?? 'US', shelf: shelf ?? 'evergreen' };
}
const MIN_WORDS = 2;
const MAX_WORDS = 5;
const MAX_CHARS = 60;
const SHOWN = 10;
const MAX_PENDING = 20;

/** The owner's words reduced to a search query, or undefined when they do not fit. */
export function seekQuery(text: string): string | undefined {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((word) => word !== '');
  const query = words.join(' ');
  return words.length < MIN_WORDS || words.length > MAX_WORDS || query.length > MAX_CHARS
    ? undefined
    : query;
}

/** The current shelf and state of a scout topic as one mark. */
export function shelfMark(state: TopicState): string {
  if (state.shelf === 'evergreen') return '🌲';
  return state.status === 'active' ? '🔥' : state.status === 'fading' ? '↘' : '🗄';
}

export async function seekListText(
  database: Pick<Database, 'seek' | 'verticals'>,
  nowMs: number,
): Promise<string> {
  const day = utcDay(nowMs);
  const [topics, scouts] = await Promise.all([
    database.seek.list(SHOWN),
    database.verticals.topics({ day }),
  ]);
  if (topics.length === 0 && scouts.length === 0) return `🔎 Тем поиска нет.\n${SEEK_USAGE}`;
  const lines: string[] = [];
  if (scouts.length > 0) {
    lines.push(
      `🐕 Темы ищеек: ${String(scouts.length)} (🔥 горячая, ↘ угасает, 🌲 вечная, 🗄 архив)`,
      ...scouts
        .slice(0, SHOWN)
        .map(
          (topic) =>
            `• ${shelfMark(topicState(topic, day))} ${topic.vertical} · ${topic.market} · «${topic.query}» — поисков ${String(topic.runs)}, найдено ${String(topic.evidence)}`,
        ),
    );
  }
  if (topics.length > 0) {
    lines.push(
      '🔎 Разовые темы:',
      ...topics.map(
        (topic) =>
          `• «${topic.query}» — ${topic.evidence === undefined ? 'ждёт агента исследований' : `найдено ${String(topic.evidence)}`}`,
      ),
    );
  }
  lines.push('Найденное идёт обычным путём: боли → оценка → ваше решение. Радар — /radar.');
  return lines.join('\n');
}

export interface SeekFlowDeps {
  readonly database: Database;
  readonly now: () => Timestamp;
  readonly owner: (userId: number) => Actor;
}

export interface SeekFlow {
  readonly seek: (context: CommandContext) => Promise<void>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
}

export function createSeekFlow(deps: SeekFlowDeps): SeekFlow {
  const pending = new Map<string, SeekRequest & { expiresAtMs: number }>();
  const nowMs = (): number => timestampMs(deps.now());

  return {
    async seek(context) {
      if (context.args.trim() === '') {
        await context.reply(await seekListText(deps.database, nowMs()));
        return;
      }
      const request = parseSeek(context.args);
      if (request === undefined) {
        await context.reply(`⛔ ${SEEK_USAGE}`);
        return;
      }
      const current = nowMs();
      for (const [nonce, item] of pending) if (item.expiresAtMs <= current) pending.delete(nonce);
      while (pending.size >= MAX_PENDING) {
        const oldest = pending.keys().next().value;
        if (oldest === undefined) break;
        pending.delete(oldest);
      }
      const nonce = randomBytes(8).toString('hex');
      pending.set(nonce, { ...request, expiresAtMs: current + CONFIRMATION_TTL_MS });
      await context.reply(
        request.vertical === undefined
          ? `🔎 Искать «${request.query}»? Агент исследований поищет в следующий запуск в разрешённых источниках. Подтверждение действует 10 минут.`
          : request.shelf === 'hot'
            ? `🔥 Горячая тема ${request.vertical} · ${request.market ?? 'US'}: «${request.query}» — искать каждый день свежие посты за 30 дней? Без роста 14 дней тема угасает, через 30 — в архиве. Подтверждение действует 10 минут.`
            : `🌲 Вечная тема ${request.vertical} · ${request.market ?? 'US'}: «${request.query}» — искать раз в 7 дней в разрешённых источниках? Подтверждение действует 10 минут.`,
        [
          [
            callbackButton('🔎 Искать', `${SEEK_PREFIX}:y:${nonce}`),
            callbackButton('Отмена', `${SEEK_PREFIX}:n:${nonce}`),
          ],
        ],
      );
    },

    async handleButton(context) {
      // The router passes the data after `sk:`.
      const [action, nonce] = context.data.split(':');
      const confirmation = nonce === undefined ? undefined : pending.get(nonce);
      if (action === 'n' && nonce !== undefined) {
        pending.delete(nonce);
        await context.edit('Отменено. Ничего не записано.');
        return;
      }
      if (action !== 'y' || confirmation === undefined || confirmation.expiresAtMs <= nowMs()) {
        await context.edit('⌛ Подтверждение устарело. Повторите /seek.');
        return;
      }
      const actor = deps.owner(context.userId);
      const { result } = await deps.database.command(
        {
          name: 'seek.add',
          idempotencyKey: `tg-callback-${context.callbackQueryId}`,
          correlationId: `tg-update-${String(context.updateId)}`,
        },
        async (scope) => {
          if (confirmation.vertical !== undefined) {
            const added = await scope.verticals.addTopic({
              vertical: confirmation.vertical,
              market: confirmation.market ?? 'US',
              query: confirmation.query,
              shelf: confirmation.shelf ?? 'evergreen',
              origin: 'owner',
              at: deps.now(),
              actorId: actor.id,
              correlationId: `tg-update-${String(context.updateId)}`,
            });
            return { added };
          }
          await scope.seek.add({
            query: confirmation.query,
            actorId: actor.id,
            correlationId: `tg-update-${String(context.updateId)}`,
          });
          return { added: true };
        },
      );
      pending.delete(nonce ?? '');
      await context.edit(
        confirmation.vertical === undefined
          ? `🔎 Тема «${confirmation.query}» записана. Итог — /seek.`
          : `${confirmation.shelf === 'hot' ? '🔥 Горячая' : '🌲 Вечная'} тема ${confirmation.vertical} · ${confirmation.market ?? 'US'}: «${confirmation.query}» ${
              result.added ? 'записана' : 'уже была'
            }. Итог — /seek, радар — /radar.`,
      );
    },
  };
}
