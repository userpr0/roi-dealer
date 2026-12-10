import { verticalOf, VERTICAL_RULE_TEXTS, VERTICALS, type Vertical } from '@roi-dealer/domain';
import type { Database } from '@roi-dealer/database';
import { shorten } from './texts.js';

/*
 * /radar <market> <vertical> (phase 06b, ADR-0017 §7): the vertical's risk and rules, its scout
 * topics with what they brought, and the strongest open pains whose evidence came from those
 * topics — numbers from the database only, never AI.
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
const SHOWN_TOPICS = 8;

const FREQUENCY_LABELS: Readonly<Record<string, string>> = {
  rare: 'редко',
  occasional: 'иногда',
  frequent: 'часто',
  constant: 'постоянно',
};

export const RADAR_USAGE = [
  '📡 Радар: /radar <страна> <вертикаль>, например /radar us small-business-ai.',
  `Вертикали: ${VERTICALS.map((vertical) => vertical.key).join(', ')}.`,
  'Темы ищеек — /seek <вертикаль> <слова>.',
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

export async function radarText(
  database: Pick<Database, 'verticals'>,
  args: string,
): Promise<string> {
  const request = parseRadar(args);
  if (request === undefined) {
    const topics = await database.verticals.topics();
    const counts = new Map<string, number>();
    for (const topic of topics) counts.set(topic.vertical, (counts.get(topic.vertical) ?? 0) + 1);
    return [
      '📡 Вертикали и ищейки:',
      ...VERTICALS.map(
        (vertical) =>
          `• ${vertical.key} — ${vertical.name}${vertical.risk === 'restricted' ? ' ⚠️' : ''} · тем ${String(counts.get(vertical.key) ?? 0)}`,
      ),
      '',
      RADAR_USAGE,
    ].join('\n');
  }
  const { vertical, market } = request;
  const [topics, pains] = await Promise.all([
    database.verticals.topics({ vertical: vertical.key, market }),
    database.verticals.radarPains(vertical.key, market, SHOWN_PAINS),
  ]);
  const lines = [`📡 Радар ${market} · ${vertical.name} (${vertical.key})`, riskLine(vertical), ''];
  if (topics.length === 0) {
    lines.push(
      `Ищеек нет. Добавьте тему: /seek ${vertical.key} ${market.toLowerCase()} <2–5 английских слов>.`,
    );
  } else {
    lines.push(
      `🐕 Ищейки: ${String(topics.length)}, найдено ${String(topics.reduce((sum, topic) => sum + topic.evidence, 0))}`,
      ...topics
        .slice(0, SHOWN_TOPICS)
        .map(
          (topic) =>
            `• «${topic.query}» — поисков ${String(topic.runs)}, найдено ${String(topic.evidence)}${topic.lastRunDay === undefined ? '' : `, последний ${topic.lastRunDay}`}`,
        ),
    );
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
  lines.push('', 'Поиск решений, удобство и впечатления — после распознавания видов (06b, шаг 2).');
  return lines.join('\n');
}
