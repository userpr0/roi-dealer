import { describe, expect, it } from 'vitest';
import {
  alarmKey,
  alarmText,
  bookingLines,
  dealUsage,
  parseDeal,
  quoteDeal,
  replySearch,
  sharePercent,
  waitText,
  type DealTerms,
} from '@roi-dealer/command-center';
import {
  INTRO_FIXED_CENTS,
  INTRO_MIN_CENTS,
  INTRO_SCOPES,
  SERVICES,
  type IntroOffer,
} from '@roi-dealer/domain';

/*
 * The pure parts of the answers of companies (phase 44 part 2b, step 2b-3b): what /reply looks for,
 * the price of a deal from the code's list, and the words of the numbers and alarms.
 */

const FIXED: IntroOffer = {
  variant: 'fixed',
  scope: INTRO_SCOPES.fixes,
  priceCents: INTRO_FIXED_CENTS,
};
const FAIR: IntroOffer = {
  variant: 'pay_what_you_want',
  scope: INTRO_SCOPES.fixes,
  priceCents: INTRO_MIN_CENTS,
};

function termsOf(text: string): DealTerms {
  const parsed = parseDeal(text);
  if ('error' in parsed || parsed.terms === undefined) throw new Error('no terms');
  return parsed.terms;
}

function errorOf(text: string): string {
  const parsed = parseDeal(text);
  return 'error' in parsed ? parsed.error : '';
}

describe('what /reply looks for', () => {
  it('knows a code, an address, a site and a name', () => {
    expect(replySearch('p-123')).toEqual({ by: 'code', value: 'P-000123' });
    expect(replySearch('P-000123')).toEqual({ by: 'code', value: 'P-000123' });
    expect(replySearch('  Info@Acme.com ')).toEqual({ by: 'email', value: 'info@acme.com' });
    expect(replySearch('John Doe <John@acme.com>')).toEqual({
      by: 'email',
      value: 'john@acme.com',
    });
    expect(replySearch('https://www.Acme.com/contact?x=1')).toEqual({
      by: 'domain',
      value: 'acme.com',
    });
    expect(replySearch('Sunny   Roofing')).toEqual({ by: 'name', value: 'Sunny Roofing' });
  });

  it('asks again for too little and for a mail service of many companies', () => {
    expect(replySearch('ab')).toBeUndefined();
    expect(replySearch('p-0')).toEqual({ by: 'name', value: 'p-0' });
    expect(replySearch('gmail.com')).toBeUndefined();
  });

  it('tells a wait in plain words', () => {
    expect([0, 59, 60, 130, 2_879, 2_880].map(waitText)).toEqual([
      '0 мин',
      '59 мин',
      '1 ч',
      '2 ч 10 мин',
      '47 ч 59 мин',
      '2 дн.',
    ]);
  });
});

describe('the price of a deal (D-082, D-084, D-105)', () => {
  it('reads a thank-you for the gift, the first job and a set of services', () => {
    expect(termsOf('P-000123 подарок 40')).toEqual({ kind: 'gift', priceCents: 4_000 });
    expect(termsOf('P-000123 gift $25')).toEqual({ kind: 'gift', priceCents: 2_500 });
    expect(parseDeal('p-000123')).toEqual({ code: 'P-000123' });
    expect(parseDeal('P-000123 первая')).toEqual({ code: 'P-000123' });
    expect(termsOf('P-000123 первая $85')).toEqual({ kind: 'first', priceCents: 8_500 });
    expect(termsOf('P-000123 сайт 499, запись, старт 49, скидка 5%')).toEqual({
      kind: 'bundle',
      items: [
        { service: 'site', priceCents: 49_900 },
        { service: 'google_booking', priceCents: 24_900 },
        { service: 'plan_start', priceCents: 4_900 },
      ],
      personalDiscountPct: 5,
    });
    // The keys of the price list work too.
    expect(termsOf('P-000123 ai_helper 49')).toMatchObject({
      items: [{ service: 'ai_helper', priceCents: 4_900 }],
    });
  });

  it('explains every mistake in words', () => {
    expect(errorOf('')).toBe(dealUsage());
    expect(errorOf('сайт 499')).toBe(dealUsage());
    expect(errorOf('P-000123 первая сто')).toContain('Не понял цену «сто»');
    expect(errorOf('P-000123 первая 99, сайт 499')).toContain('отдельной сделкой');
    expect(errorOf('P-000123 подарок')).toContain('Сколько заплатили?');
    expect(errorOf('P-000123 подарок много')).toContain('Не понял сумму «много»');
    expect(errorOf('P-000123 подарок 40, сайт 499')).toContain('отдельно, без других услуг');
    expect(errorOf('P-000123 сайт 100')).toContain('сайт: цена по прайсу $499–999');
    expect(errorOf('P-000123 сайт')).toContain('Напишите её после названия');
    expect(errorOf('P-000123 разбор')).toContain('Разбор сайта бесплатный');
    expect(errorOf('P-000123 запись, запись')).toContain('названа дважды');
    expect(errorOf('P-000123 вертолёт 5')).toContain('Не понял «вертолёт 5»');
    expect(errorOf('P-000123 скидка 5')).toContain('Назовите услуги');
    expect(errorOf('P-000123 запись, скидка 101')).toContain('от 0 до 100');
  });

  it('names every paid service of the price list', () => {
    const usage = dealUsage();
    const words = usage.split('\n').filter((line) => /^(?:Разовые|В месяц)/.test(line));
    const named = words.join(', ').match(/\$/g)?.length ?? 0;
    expect(named).toBe(SERVICES.filter((item) => item.maxCents > 0).length);
    expect(usage.length).toBeLessThan(1_500);
  });

  it('keeps the test of two first prices: exact $149, or a fair price from $49', () => {
    const quote = (cents: number, offer: IntroOffer) =>
      quoteDeal({ kind: 'first', priceCents: cents }, offer, 'booking');
    expect(quote(14_900, FIXED)).toEqual({
      quote: {
        works: [
          { package: 'Первая работа: онлайн-запись на сайте и в Google', priceCents: 14_900 },
        ],
        lines: [
          'Первая работа: онлайн-запись на сайте и в Google — $149, предоплата 50 % — $74.50',
        ],
        needsOwner: false,
      },
    });
    expect(quote(9_900, FIXED)).toEqual({ error: expect.stringContaining('ровно $149') as string });
    expect(quote(8_500, FAIR)).toMatchObject({ quote: { works: [{ priceCents: 8_500 }] } });
    expect(quote(4_800, FAIR)).toEqual({
      error: expect.stringContaining('от $49 до $1000') as string,
    });
  });

  it('takes any thank-you Payoneer takes, whole and at once (D-105)', () => {
    const gift = (cents: number) => quoteDeal({ kind: 'gift', priceCents: cents }, FIXED, 'fixes');
    expect(gift(4_000)).toEqual({
      quote: {
        works: [{ package: 'Разбор сайта и 5 картинок, оплата по желанию', priceCents: 4_000 }],
        lines: [
          'Разбор сайта и 5 картинок, оплата по желанию — $40, сразу вся сумма: работа уже у клиента',
        ],
        needsOwner: false,
      },
    });
    expect(gift(1_500)).toEqual({ error: expect.stringContaining('от $20 до $1000') as string });
  });

  it('adds up a set with the discounts of code, apart for one-time and monthly work', () => {
    const result = quoteDeal(
      termsOf('P-000123 сайт 499, запись, старт 49, скидка 5'),
      FIXED,
      'fixes',
    );
    if ('error' in result) throw new Error(result.error);
    // 15 % for the first order, 10 % for three services, 5 % personal.
    expect(result.quote).toEqual({
      works: [
        { package: 'Сайт до 5 страниц + Онлайн-запись на сайте и в Google', priceCents: 52_360 },
        { package: 'В месяц: Подписка «Старт»', priceCents: 3_430 },
      ],
      lines: [
        '• Сайт до 5 страниц — $499',
        '• Онлайн-запись на сайте и в Google — $249',
        '• Подписка «Старт» — $49 в месяц',
        'Скидка 30 %: первый заказ, набор, личная 5 %',
        'Разовая работа: $523.60, предоплата 50 % — $261.80',
        'Подписка: $34.30 в месяц',
      ],
      needsOwner: false,
    });
    const deep = quoteDeal(termsOf('P-000123 запись, скидка 20'), FIXED, 'fixes');
    expect(deep).toMatchObject({ quote: { needsOwner: true } });
    const free = quoteDeal(termsOf('P-000123 запись, скидка 85'), FIXED, 'fixes');
    expect(free).toEqual({ error: expect.stringContaining('бесплатная') as string });
  });
});

describe('the numbers in words', () => {
  it('shows a share with one digit and a comma', () => {
    expect(sharePercent(0, 0)).toBe('0 %');
    expect(sharePercent(1, 40)).toBe('2,5 %');
    expect(sharePercent(1, 3)).toBe('33,3 %');
    expect(sharePercent(5, 5)).toBe('100 %');
  });

  it('gives the verdict of two reasons only after 150 companies', () => {
    expect(bookingLines({ finished: 0, replied: 0 }, { finished: 0, replied: 0 })).toEqual([]);
    const running = bookingLines({ finished: 20, replied: 2 }, { finished: 30, replied: 0 });
    expect(running).toContain('• запись через Google: 2 из 20 (10 %)');
    expect(running.at(-1)).toBe('Итог — после 150 компаний, прошли пока 50.');
    const booking = bookingLines({ finished: 80, replied: 9 }, { finished: 80, replied: 2 });
    expect(booking.at(-1)).toMatch(/^Итог: на «запись» отвечают чаще — вероятность 9\d %/);
    const usual = bookingLines({ finished: 80, replied: 2 }, { finished: 80, replied: 9 });
    expect(usual.at(-1)).toMatch(/^Итог: обычный повод лучше/);
    const unclear = bookingLines({ finished: 80, replied: 3 }, { finished: 80, replied: 3 });
    expect(unclear.at(-1)).toContain('разница может быть случайной');
  });

  it('names an alarm once per 300 more companies', () => {
    const niche = { by: 'niche', key: 'roofing', finished: 310, replied: 4 } as const;
    expect(alarmKey(niche)).toBe('chain-alarm-niche-roofing-1');
    expect(alarmKey({ ...niche, finished: 599 })).toBe('chain-alarm-niche-roofing-1');
    expect(alarmKey({ ...niche, finished: 600 })).toBe('chain-alarm-niche-roofing-2');
    expect(alarmText(niche)).toContain('ниша «кровля»');
    expect(alarmText(niche)).toContain('310 компаний, ответили 4 — 1,3 %. Граница — 2 %.');
    const template = {
      by: 'template',
      key: 'write-outreach@2',
      finished: 300,
      replied: 1,
    } as const;
    // A command's key takes only letters, digits and «._:-».
    expect(alarmKey(template)).toBe('chain-alarm-template-write-outreach-2-1');
    expect(alarmText(template)).toContain('письмо, версия 2');
  });
});
