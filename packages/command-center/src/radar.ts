import {
  daysBetween,
  topicState,
  utcDay,
  verticalOf,
  VERTICAL_RULE_TEXTS,
  VERTICALS,
  TRACKING_LIMITS,
  type TopicOrigin,
  type TopicState,
  type Vertical,
} from '@roi-dealer/domain';
import type { Database, VerticalTopicStat } from '@roi-dealer/database';
import { shorten } from './texts.js';

/*
 * /radar <market> <vertical> (phase 06b, ADR-0017 §7, D-052): the vertical's risk and rules, its
 * two shelves — «Сейчас» (hot, with why: calendar, growth, new) and «Всегда» (evergreen) — what
 * fades and what is new this week, and the strongest open pains whose evidence came from its
 * topics. The weekly radar goes with the Monday review. Numbers from the database and states
 * computed in code (`topicState`) only, never AI.
 */

const MARKETS: Readonly<Record<string, string>> = {
  us: 'US',
  usa: 'US',
  gb: 'GB',
  uk: 'GB',
  ca: 'CA',
  au: 'AU',
};
const SHOWN_PAINS = 5;
const SHOWN_TOPICS = 5;
const SHOWN_WEEKLY_HOT = 3;

const FREQUENCY_LABELS: Readonly<Record<string, string>> = {
  rare: 'редко',
  occasional: 'иногда',
  frequent: 'часто',
  constant: 'постоянно',
};

const ORIGIN_LABELS: Readonly<Record<TopicOrigin, string>> = {
  owner: 'ваши',
  seed: 'стартовый список',
  calendar: 'календарь',
};

export const RADAR_USAGE = [
  '📡 Радар: /radar <страна> <вертикаль>, например /radar us small-business-ai.',
  `Вертикали: ${VERTICALS.map((vertical) => vertical.key).join(', ')}.`,
  'Темы календаря и стартового списка ищейки добавляют сами; свою — /seek <вертикаль> [сейчас] <слова>.',
].join('\n');

const riskLine = (vertical: Vertical): string =>
  vertical.risk === 'restricted'
    ? `⚠️ Ограниченная вертикаль: ${vertical.rules.map((rule) => VERTICAL_RULE_TEXTS[rule]).join('; ')}.`
    : 'Обычная вертикаль: общие правила раздела 6.';

export function parseRadar(
  text: string,
): { readonly vertical: Vertical; readonly market: string } | undefined {
  const words = text.trim().toLowerCase().split(/\s+/);
  const market = words.map((word) => MARKETS[word]).find((value) => value !== undefined) ?? 'US';
  const vertical = words.map((word) => verticalOf(word)).find((value) => value !== undefined);
  return vertical === undefined ? undefined : { vertical, market };
}

interface Tracked {
  readonly topic: VerticalTopicStat;
  readonly state: TopicState;
}

const tracked = (topics: readonly VerticalTopicStat[], day: string): Tracked[] =>
  topics.map((topic) => ({ topic, state: topicState(topic, day) }));

const isHot = (item: Tracked): boolean =>
  item.state.shelf === 'hot' && item.state.status === 'active';
const isFading = (item: Tracked): boolean =>
  item.state.shelf === 'hot' && item.state.status === 'fading';
const isEvergreen = (item: Tracked): boolean => item.state.shelf === 'evergreen';

/** Growth first, then the nearest calendar events, then new topics; more found first. */
function byHeat(a: Tracked, b: Tracked): number {
  const rank = (item: Tracked): number =>
    item.state.reason === 'growth' ? 0 : item.state.reason === 'calendar' ? 1 : 2;
  return (
    rank(a) - rank(b) ||
    (a.state.event?.inDays ?? 0) - (b.state.event?.inDays ?? 0) ||
    b.topic.recentEvidence - a.topic.recentEvidence ||
    a.topic.id - b.topic.id
  );
}

const shortDay = (day: string): string => `${day.slice(8, 10)}.${day.slice(5, 7)}`;

function why(item: Tracked): string {
  const { state, topic } = item;
  if (state.reason === 'calendar' && state.event !== undefined) {
    const when = state.event.inDays === 0 ? 'сегодня' : `через ${String(state.event.inDays)} дн.`;
    return `${state.event.title} ${shortDay(state.event.on)}, ${when}`;
  }
  if (state.reason === 'growth')
    return `рост упоминаний: ${String(topic.mentions[0] ?? 0)} за 7 дн.`;
  return topic.origin === 'owner' ? 'ваша тема' : 'новая тема';
}

export async function radarText(
  database: Pick<Database, 'verticals'>,
  args: string,
  nowMs: number,
): Promise<string> {
  const day = utcDay(nowMs);
  const request = parseRadar(args);
  if (request === undefined) {
    const topics = tracked(await database.verticals.topics({ day }), day);
    return [
      '📡 Вертикали и ищейки:',
      ...VERTICALS.map((vertical) => {
        const own = topics.filter((item) => item.topic.vertical === vertical.key);
        return `• ${vertical.key} — ${vertical.name}${vertical.risk === 'restricted' ? ' ⚠️' : ''} · 🔥 ${String(own.filter(isHot).length)} · 🌲 ${String(own.filter(isEvergreen).length)}`;
      }),
      '',
      RADAR_USAGE,
    ].join('\n');
  }
  const { vertical, market } = request;
  const [topics, pains] = await Promise.all([
    database.verticals.topics({ vertical: vertical.key, market, day }),
    database.verticals.radarPains(vertical.key, market, SHOWN_PAINS),
  ]);
  const items = tracked(topics, day);
  const lines = [`📡 Радар ${market} · ${vertical.name} (${vertical.key})`, riskLine(vertical), ''];
  if (items.length === 0) {
    lines.push(
      'Тем пока нет. Календарь и стартовый список ищейки добавят сами в следующий запуск агента исследований.',
      `Своя тема: /seek ${vertical.key} ${market.toLowerCase()} [сейчас] <2–5 английских слов>.`,
    );
  } else {
    const hot = items.filter(isHot).sort(byHeat);
    lines.push(`🔥 Сейчас — ${String(hot.length)}`);
    if (hot.length === 0) lines.push('Горячих тем нет.');
    lines.push(
      ...hot
        .slice(0, SHOWN_TOPICS)
        .map(
          (item) =>
            `• «${item.topic.query}» — ${why(item)} · найдено ${String(item.topic.evidence)}, за 7 дн. ${String(item.topic.recentEvidence)}`,
        ),
    );
    const fading = items.filter(isFading);
    if (fading.length > 0) {
      lines.push(
        `↘ Угасает: ${fading
          .slice(0, SHOWN_TOPICS)
          .map((item) => `«${item.topic.query}»`)
          .join(', ')}`,
      );
    }
    const evergreen = items
      .filter(isEvergreen)
      .sort(
        (a, b) =>
          b.state.steadyWindows - a.state.steadyWindows ||
          b.topic.evidence - a.topic.evidence ||
          a.topic.id - b.topic.id,
      );
    lines.push(`🌲 Всегда — ${String(evergreen.length)}`);
    lines.push(
      ...evergreen
        .slice(0, SHOWN_TOPICS)
        .map(
          (item) =>
            `• «${item.topic.query}» — недель с упоминаниями ${String(item.state.steadyWindows)}/${String(TRACKING_LIMITS.windows)} · найдено ${String(item.topic.evidence)}`,
        ),
    );
    const fresh = items.filter((item) => daysBetween(item.topic.createdOn, day) < 7);
    if (fresh.length > 0) {
      const byOrigin = (['calendar', 'seed', 'owner'] as const)
        .map((origin) => ({
          origin,
          count: fresh.filter((item) => item.topic.origin === origin).length,
        }))
        .filter(({ count }) => count > 0)
        .map(({ origin, count }) => `${ORIGIN_LABELS[origin]} ${String(count)}`);
      lines.push(`🆕 Новых тем за 7 дней: ${String(fresh.length)} (${byOrigin.join(', ')})`);
    }
  }
  lines.push('');
  if (pains.length === 0) {
    lines.push('Болей из тем ищеек пока нет: их найдёт аналитик болей после поиска.');
  } else {
    lines.push(
      '😣 Главные боли:',
      ...pains.map(
        (pain, index) =>
          `${String(index + 1)}. ${shorten(pain.title, 90)} — сила ${String(pain.severity)}/5, ${FREQUENCY_LABELS[pain.frequency] ?? pain.frequency}, сигналов ${String(pain.signals)}, источников ${String(pain.sources)}${pain.status === 'validated' ? ' ✅' : ''}`,
      ),
    );
  }
  lines.push(
    '',
    'Поиск решений, удобство и впечатления — после распознавания видов (06b, часть 4).',
  );
  return lines.join('\n');
}

/**
 * The weekly radar of the US market (D-051, D-052) for the Monday review: per vertical with
 * topics — hot, evergreen and new topics, evidence found this week, the hottest topics.
 * Undefined while there are no topics.
 */
export async function weeklyRadarText(
  database: Pick<Database, 'verticals'>,
  nowMs: number,
): Promise<string | undefined> {
  const day = utcDay(nowMs);
  const topics = await database.verticals.topics({ market: 'US', day });
  if (topics.length === 0) return undefined;
  const lines = ['📡 Радар недели · US'];
  for (const vertical of VERTICALS) {
    const own = tracked(
      topics.filter((topic) => topic.vertical === vertical.key),
      day,
    );
    if (own.length === 0) continue;
    const hot = own.filter(isHot).sort(byHeat);
    const fresh = own.filter((item) => daysBetween(item.topic.createdOn, day) < 7).length;
    const found = own.reduce((sum, item) => sum + item.topic.recentEvidence, 0);
    lines.push(
      `• ${vertical.key} — 🔥 ${String(hot.length)} · 🌲 ${String(own.filter(isEvergreen).length)} · 🆕 ${String(fresh)} · найдено за неделю ${String(found)}`,
    );
    if (hot.length > 0) {
      lines.push(
        `  🔥 ${hot
          .slice(0, SHOWN_WEEKLY_HOT)
          .map((item) => `«${item.topic.query}»`)
          .join(', ')}`,
      );
    }
  }
  lines.push('Подробно: /radar us <вертикаль>.');
  return lines.join('\n');
}
