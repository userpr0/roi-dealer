import { describe, expect, it } from 'vitest';
import { INCOME_USAGE, incomeDescription, parseIncomeReport } from '@roi-dealer/command-center';

describe('/income arguments (D-044)', () => {
  it('reads the amount in dollars, the channel and what the money was for', () => {
    expect(parseIncomeReport('120 fiverr лендинг для кофейни')).toEqual({
      amount: { amountCents: 12_000, currency: 'USD' },
      channel: 'fiverr',
      description: 'лендинг для кофейни',
    });
    expect(parseIncomeReport('$49,5 Прямой настройка автоответов')).toMatchObject({
      amount: { amountCents: 4_950 },
      channel: 'direct',
    });
    expect(parseIncomeReport('30 партнерка AI-сервис за ноябрь')).toMatchObject({
      channel: 'affiliate',
    });
  });

  it('explains what is wrong instead of guessing', () => {
    expect(parseIncomeReport('')).toBe(INCOME_USAGE);
    expect(parseIncomeReport('0 fiverr сайт')).toContain('Сумма — от $0.01 до $10000.');
    expect(parseIncomeReport('20000 fiverr сайт')).toContain('Сумма — от $0.01');
    expect(parseIncomeReport('100 etsy сайт')).toContain('Не знаю канал «etsy».');
    expect(parseIncomeReport('100 upwork')).toContain('Напишите, за что доход.');
  });

  it('keeps client contacts out of the ledger (§2.12)', () => {
    for (const words of [
      'сайт для john@cafe.com',
      'бот, клиент +1 415 555 0134',
      'лендинг https://cafe.example.com',
    ]) {
      expect(parseIncomeReport(`100 upwork ${words}`), words).toContain(
        'Без почты, телефонов и ссылок клиента',
      );
    }
  });

  it('writes the channel into the ledger line', () => {
    const report = parseIncomeReport('120 upwork автоматизация заявок');
    if (typeof report === 'string') throw new Error(report);
    expect(incomeDescription(report)).toBe('Upwork: автоматизация заявок');
  });
});
