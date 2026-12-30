import { describe, expect, it } from 'vitest';
import {
  agoText,
  callPrice,
  changeText,
  columnAt,
  count,
  decimal,
  initials,
  kyivDayText,
  kyivTimeText,
  microUsd,
  monthText,
  niceTop,
  ownDates,
  percentOf,
  plural,
  rangeText,
  share,
  tickIndexes,
  tickText,
  usd,
} from '../../../apps/miniapp/src/format.js';

/** Narrow and non-breaking spaces read as plain ones. */
const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

describe('numbers of the panel', () => {
  it('writes money without empty cents and with a real minus', () => {
    expect(usd(3_600)).toBe('$36');
    expect(usd(1_250)).toBe('$12.50');
    expect(plain(usd(12_345_600))).toBe('$123 456');
    expect(plain(usd(-124_000))).toBe('−$1 240');
    expect(usd(-0.4)).toBe('$0');
    expect(plain(count(1_234_567))).toBe('1 234 567');
    expect([4.2, 20, 0.054, 1_240.5, -3.333].map((value) => plain(decimal(value)))).toEqual([
      '4,2',
      '20',
      '0,05',
      '1 240,5',
      '−3,33',
    ]);
  });

  it('writes AI money: a tiny sum is not zero', () => {
    expect(microUsd(0)).toBe('$0');
    expect(microUsd(9_000)).toBe('<$0.01');
    expect(microUsd(1_250_000)).toBe('$1.25');
    expect(callPrice(4_434)).toBe('$0.0044');
    expect(callPrice(40)).toBe('<$0.0001');
    expect(callPrice(0)).toBe('$0');
  });

  it('writes shares and changes', () => {
    expect(plain(percentOf(19, 340))).toBe('5,6 %');
    expect(plain(percentOf(6, 100))).toBe('6 %');
    expect(plain(percentOf(3, 4))).toBe('75 %');
    expect(percentOf(0, 0)).toBe('—');
    expect(plain(changeText(100, 143))).toBe('43 %');
    expect(plain(changeText(100, 86))).toBe('14 %');
    expect(changeText(0, 5)).toBe('раньше — 0');
    expect(changeText(5, 5)).toBe('без изменений');
    expect(changeText(1_000, 1_001)).toBe('почти без изменений');
    expect([share(5, 0), share(0, 0), share(15, 10), share(1, 4)]).toEqual([100, 0, 100, 25]);
  });

  it('declines Russian nouns', () => {
    const letters = (value: number) => plural(value, 'письмо', 'письма', 'писем');
    expect([1, 2, 5, 11, 12, 21, 22, 111, 101].map(letters)).toEqual([
      'письмо',
      'письма',
      'писем',
      'писем',
      'писем',
      'письмо',
      'письма',
      'писем',
      'письмо',
    ]);
  });
});

describe('days of the panel', () => {
  it('writes a period, a month by its name', () => {
    expect(rangeText('2027-01-05', '2027-01-05')).toBe('5 января');
    expect(rangeText('2027-01-05', '2027-01-11')).toBe('5–11 января');
    expect(rangeText('2026-12-29', '2027-01-04')).toBe('29 декабря – 4 января');
    expect(plain(rangeText('2027-02-01', '2027-02-28', 'month'))).toBe('февраль 2027');
    expect(plain(monthText('2027-02'))).toBe('Февраль 2027');
  });

  it('shows the owner’s own clock, Kyiv', () => {
    // 23:30 UTC is already the next day in Kyiv.
    expect(kyivDayText('2027-02-09T23:30:00.000Z')).toBe('Среда, 10 февраля');
    expect(kyivTimeText('2027-02-09T23:30:00.000Z')).toBe('10 февраля, 01:30');
    const now = Date.parse('2027-02-10T12:00:00.000Z');
    expect(agoText('2027-02-10T11:59:30.000Z', now)).toBe('только что');
    expect(agoText('2027-02-10T11:20:00.000Z', now)).toBe('40 мин назад');
    expect(agoText('2027-02-10T07:00:00.000Z', now)).toBe('5 ч назад');
    expect(agoText('2027-02-01T07:00:00.000Z', now)).toBe('1 февраля');
  });

  it('keeps one’s own dates in order and inside two years', () => {
    expect(ownDates('from', '2027-02-05', '2027-02-10')).toEqual({
      from: '2027-02-05',
      to: '2027-02-10',
    });
    expect(ownDates('from', '2027-02-12', '2027-02-10')).toEqual({
      from: '2027-02-12',
      to: '2027-02-12',
    });
    expect(ownDates('to', '2027-02-12', '2027-02-10')).toEqual({
      from: '2027-02-10',
      to: '2027-02-10',
    });
    expect(ownDates('from', '2020-01-01', '2027-02-10').to).toBe('2021-12-31');
    expect(ownDates('to', '2020-01-01', '2027-02-10').from).toBe('2025-02-10');
  });

  it('takes the letters for the round mark from words only', () => {
    expect(initials('Вы')).toBe('В');
    expect(initials('Anna de Vries')).toBe('AD');
    expect(initials('Оператор 1')).toBe('О');
  });
});

describe('the chart of the panel', () => {
  it('picks an even top the highest column fits under', () => {
    expect([0, 1, 2, 3, 5, 7, 9, 10, 11, 30, 41, 90, 14_900].map(niceTop)).toEqual([
      2, 2, 2, 4, 6, 8, 10, 10, 20, 40, 60, 100, 20_000,
    ]);
  });

  it('marks the last column and a few before it', () => {
    expect(tickIndexes(30)).toEqual([4, 9, 14, 19, 24, 29]);
    expect(tickIndexes(7)).toEqual([0, 2, 4, 6]);
    expect(tickIndexes(3)).toEqual([0, 1, 2]);
    expect(tickIndexes(0)).toEqual([]);
    expect(tickText('2027-02-01', 'day', 7)).toBe('пн');
    expect(plain(tickText('2027-02-01', 'week', 7))).toBe('1 февр');
    expect(tickText('2027-01-01', 'month', 3)).toBe('янв');
  });

  it('finds the column under a finger, even outside the plot', () => {
    expect(columnAt(0, 300, 30)).toBe(0);
    expect(columnAt(155, 300, 30)).toBe(15);
    expect(columnAt(400, 300, 30)).toBe(29);
    expect(columnAt(-5, 300, 30)).toBe(0);
    expect(columnAt(5, 0, 0)).toBe(0);
  });
});
