/*
 * How the panel writes numbers, money and days. Pure functions without imports: the tests of the
 * repository read them as they are.
 */

const NARROW_SPACE = '\u202f';
const NB_SPACE = '\u00a0';
const MINUS = '\u2212';

const grouped = (whole: string): string => whole.replace(/\B(?=(\d{3})+$)/g, NARROW_SPACE);

export function count(value: number): string {
  return `${value < 0 ? MINUS : ''}${grouped(String(Math.abs(Math.round(value))))}`;
}

/** `4,2`, `1 240`: at most two decimals, with a comma. */
export function decimal(value: number): string {
  const [whole = '0', part] = String(Math.abs(Math.round(value * 100) / 100)).split('.');
  return `${value < 0 ? MINUS : ''}${grouped(whole)}${part === undefined ? '' : `,${part}`}`;
}

/** `$36`, `$12.50`, `−$1 240`: whole dollars go without cents. */
export function usd(cents: number): string {
  const amount = Math.abs(Math.round(cents));
  const [whole = '0', part = '00'] = (amount / 100).toFixed(2).split('.');
  const sign = cents < 0 && amount !== 0 ? MINUS : '';
  return `${sign}$${grouped(whole)}${part === '00' ? '' : `.${part}`}`;
}

/** AI money: millionths of a dollar. */
export function microUsd(micro: number): string {
  if (micro > 0 && micro < 10_000) return '<$0.01';
  return usd(micro / 10_000);
}

/** The price of one call, usually far below a cent. */
export function callPrice(micro: number): string {
  if (micro === 0) return '$0';
  return micro < 100 ? '<$0.0001' : `$${(micro / 1_000_000).toFixed(4)}`;
}

/** Share of `part` in `whole` for a bar, 0–100. */
export function share(part: number, whole: number): number {
  if (whole <= 0) return part > 0 ? 100 : 0;
  return Math.min(100, Math.max(0, (part / whole) * 100));
}

/** `7 %`, `0,6 %` below ten: a share of answers is small, its tenths matter. */
export function percentOf(part: number, whole: number): string {
  if (whole <= 0) return '—';
  const value = (part / whole) * 100;
  const text =
    value > 0 && value < 10 ? value.toFixed(1).replace('.', ',') : String(Math.round(value));
  return `${text.replace(/,0$/, '')}${NB_SPACE}%`;
}

/** The form of a Russian noun after a number: `plural(3, 'письмо', 'письма', 'писем')`. */
export function plural(value: number, one: string, few: string, many: string): string {
  const last = Math.abs(value) % 100;
  if (last >= 11 && last <= 14) return many;
  if (last % 10 === 1) return one;
  return last % 10 >= 2 && last % 10 <= 4 ? few : many;
}

export type Step = 'day' | 'week' | 'month';

const utc = (day: string): Date => new Date(`${day}T00:00:00Z`);
const format = (day: string, options: Intl.DateTimeFormatOptions): string =>
  new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: 'UTC' }).format(utc(day));

/** `5 января`. */
export function dayText(day: string): string {
  return format(day, { day: 'numeric', month: 'long' });
}

export function capital(text: string): string {
  return `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;
}

/** `Среда, 30 декабря`: the day of a moment by Kyiv time, as the bot counts it. */
export function kyivDayText(at: string): string {
  const options = { weekday: 'long', day: 'numeric', month: 'long' } as const;
  return capital(
    new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: 'Europe/Kyiv' }).format(new Date(at)),
  );
}

/** `30 декабря, 01:15` by Kyiv time. */
export function kyivTimeText(at: string): string {
  const options = { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' } as const;
  return new Intl.DateTimeFormat('ru-RU', { ...options, timeZone: 'Europe/Kyiv' })
    .format(new Date(at))
    .replace(' в ', ', ');
}

/** The month of `2026-12` as `Декабрь 2026`. */
export function monthText(month: string): string {
  return capital(format(`${month}-01`, { month: 'long', year: 'numeric' }).replace(' г.', ''));
}

/** `5 января`, `5–11 января`, `29 декабря – 4 января`; a whole month by its name. */
export function rangeText(from: string, to: string, step?: Step): string {
  if (from === to) return dayText(from);
  if (step === 'month') return format(from, { month: 'long', year: 'numeric' }).replace(' г.', '');
  if (from.slice(0, 7) === to.slice(0, 7)) return `${String(Number(from.slice(8)))}–${dayText(to)}`;
  return `${dayText(from)} – ${dayText(to)}`;
}

/** The mark under a column: `5`, `5 янв`, `янв`; days of one week by their names. */
export function tickText(from: string, step: Step, columns: number): string {
  if (step === 'month') return format(from, { month: 'short' }).replace('.', '');
  if (step === 'day' && columns <= 7) return format(from, { weekday: 'short' });
  return format(from, { day: 'numeric', month: 'short' }).replace('.', '');
}

/** `только что`, `5 мин назад`, `3 ч назад`, then the day. */
export function agoText(at: string, nowMs: number): string {
  const minutes = Math.floor((nowMs - Date.parse(at)) / 60_000);
  if (minutes < 1) return 'только что';
  if (minutes < 60) return `${String(minutes)} мин назад`;
  if (minutes < 24 * 60) return `${String(Math.floor(minutes / 60))} ч назад`;
  return dayText(at.slice(0, 10));
}

/** `30 %`: how far a number moved from the period before; the arrow beside it says where. */
export function changeText(before: number, after: number): string {
  if (before === after) return 'без изменений';
  if (before === 0) return 'раньше — 0';
  const value = Math.round((Math.abs(after - before) / Math.abs(before)) * 100);
  return value === 0 ? 'почти без изменений' : `${count(value)}${NB_SPACE}%`;
}

const DAY_MS = 86_400_000;
/** The api shows at most two years at once. */
const LONGEST_DAYS = 730;

const moved = (day: string, days: number): string =>
  new Date(utc(day).getTime() + days * DAY_MS).toISOString().slice(0, 10);

/** One's own dates in order: the changed end stays, the other one follows it. */
export function ownDates(
  changed: 'from' | 'to',
  from: string,
  to: string,
): { readonly from: string; readonly to: string } {
  if (changed === 'from') {
    const last = moved(from, LONGEST_DAYS);
    return { from, to: to < from ? from : to > last ? last : to };
  }
  const first = moved(to, -LONGEST_DAYS);
  return { from: from > to ? to : from < first ? first : from, to };
}

/** Up to two letters for the round mark beside a name. */
export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter((word) => /^\p{L}/u.test(word))
    .slice(0, 2)
    .map((word) => word.slice(0, 1).toUpperCase())
    .join('');
}

// ---------------------------------------------------------------- the scale of a chart

/** The top of a chart: the nearest round number the highest column fits under. */
export function niceTop(highest: number): number {
  if (highest <= 0) return 2;
  const power = 10 ** Math.floor(Math.log10(highest));
  // The half is marked too, so a small count gets an even top.
  for (const factor of [1, 2, 4, 6, 8]) {
    const top = factor * power;
    if (top >= highest && top >= 2) return top;
  }
  return 10 * power;
}

/** Which columns get a mark under them: the last one always, others evenly, at most `most`. */
export function tickIndexes(columns: number, most = 6): number[] {
  if (columns <= 0) return [];
  const every = Math.max(1, Math.ceil(columns / most));
  const indexes: number[] = [];
  for (let index = columns - 1; index >= 0; index -= every) indexes.unshift(index);
  return indexes;
}

/** The column under a finger: `offset` pixels from the left of a plot `width` pixels wide. */
export function columnAt(offset: number, width: number, columns: number): number {
  if (columns <= 0 || width <= 0) return 0;
  return Math.min(columns - 1, Math.max(0, Math.floor((offset / width) * columns)));
}
