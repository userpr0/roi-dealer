import { describe, expect, it } from 'vitest';
import { clientCard, parseClientForm, parseIncomeReport } from '@roi-dealer/command-center';

const FORM = [
  'Вертикаль: AI-инструменты и деньги малого бизнеса',
  'Страна: США',
  'Канал: fiverr',
  'Бизнес: Joe’s Coffee',
  'Почта: Joe@JoesCoffee.com',
  'Телефон: +1 415 555 0134',
  'Заказ: https://www.fiverr.com/orders/FO123',
].join('\n');

describe('the pasted form of /client (phase 20c)', () => {
  it('reads the client and keeps the contact apart, with a lawful source', () => {
    const form = parseClientForm(FORM);
    if (!form.ok) throw new Error(form.errors.join('; '));
    expect(form.data.client).toEqual({
      vertical: 'AI-инструменты и деньги малого бизнеса',
      market: 'US',
      channel: 'fiverr',
    });
    expect(form.data.contact).toEqual({
      source: 'platform',
      business: 'Joe’s Coffee',
      email: 'joe@joescoffee.com',
      phone: '+14155550134',
      orderLink: 'https://www.fiverr.com/orders/FO123',
    });
  });

  it('shows on the card which contact fields there are, never their values', () => {
    const form = parseClientForm(FORM);
    if (!form.ok) throw new Error('form');
    const card = clientCard(form.data);
    expect(card).toContain('Контакты: бизнес, почта, телефон, заказ');
    for (const value of ['Joe', 'joescoffee', '415', 'FO123']) expect(card).not.toContain(value);
  });

  it('names every field to fix', () => {
    const form = parseClientForm(
      [
        'Вертикаль: см. https://x.com',
        'Страна: Germany',
        'Канал: telegram',
        'Почта: joe',
        'Телефон: 415 555',
      ].join('\n'),
    );
    expect(form.ok ? [] : form.errors).toEqual([
      'Вертикаль: до 60 знаков, без контактов и ссылок.',
      'Страна: US, GB, CA или AU.',
      'Канал: fiverr, upwork, прямой, рекомендация или сам пришёл.',
      'Почта: адрес вида name@example.com.',
      'Телефон: международный формат с «+», например +1 415 555 0134.',
    ]);
  });

  it('lets /income name the client by its code', () => {
    expect(parseIncomeReport('120 fiverr c-0001 лендинг')).toMatchObject({
      clientCode: 'C-0001',
      description: 'лендинг',
    });
    expect(parseIncomeReport('120 fiverr лендинг')).not.toHaveProperty('clientCode');
  });
});
