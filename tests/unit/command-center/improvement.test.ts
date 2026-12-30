import { describe, expect, it } from 'vitest';
import { improvementText, type ImprovementFacts } from '@roi-dealer/command-center';

/*
 * «Что улучшить» (D-117): the numbers of the week in words and the one change — a worse version
 * goes back first, then what is corrected most, then the weakest number; with too little data the
 * message says so.
 */

const facts = (more: Partial<ImprovementFacts> = {}): ImprovementFacts => ({
  corrections: {
    chain: [
      {
        taskVersion: 4,
        handled: 60,
        changed: 14,
        reasons: [
          { reason: 'other', count: 11 },
          { reason: 'generic', count: 10 },
          { reason: 'tone', count: 2 },
        ],
      },
      { taskVersion: 3, handled: 60, changed: 25, reasons: [{ reason: 'offer', count: 20 }] },
      // Letters no AI wrote say nothing about an instruction.
      { handled: 90, changed: 30, reasons: [{ reason: 'length', count: 30 }] },
    ],
    answer: [{ taskVersion: 1, handled: 9, changed: 3, reasons: [{ reason: 'tone', count: 2 }] }],
  },
  replies: [
    { taskVersion: 4, finished: 140, replied: 4 },
    { taskVersion: 3, finished: 310, replied: 9 },
  ],
  choices: [
    { kind: 'chain', model: 'claude-haiku-5-5', offered: 22, taken: 14 },
    { kind: 'chain', model: 'gpt-5.4-mini', offered: 22, taken: 8 },
  ],
  focus: {
    title: 'Ответ клиенту за час',
    text: 'за час — 3 из 8, обычно за 2 ч 10 мин',
    advice: 'Отвечать клиенту в течение часа. Кто ждёт дольше всех — в /reply.',
  },
  ...more,
});
const change = (more: Partial<ImprovementFacts>): string =>
  improvementText(facts(more)).split('👉 Одно изменение недели: ')[1] ?? '';
const nothing = { chain: [], answer: [] };

describe('the weekly improvement in words', () => {
  it('shows what is corrected, before and after, the choices and the weak place', () => {
    expect(improvementText(facts())).toBe(
      [
        '🔧 Что улучшить',
        '',
        '✏️ Первые письма, инструкция 4: исправили 14 из 60. Чаще всего — «слишком общее»: 10.',
        '   Было → стало: 41,7 % с инструкцией 3 → 23,3 % — лучше, вероятность 98 %.',
        '✏️ Ответы клиентам, инструкция 1: исправили 3 из 9. Чаще всего — «не тот тон»: 2. Рано судить: нужно 10 с одной причиной.',
        '💬 Ответили на письма: 9 из 310 (2,9 %) с инструкцией 3 → 4 из 140 (2,9 %) с инструкцией 4 — рано сравнивать, нужно по 300 компаний.',
        '🤖 Чей вариант берут, первые письма: Claude Haiku 5.5 — 14 из 22, GPT-5.4 mini — 8 из 22. Рано судить: выборов 22 из 30.',
        '📉 Слабое место недели — «Ответ клиенту за час»: за час — 3 из 8, обычно за 2 ч 10 мин. Отвечать клиенту в течение часа. Кто ждёт дольше всех — в /reply.',
        '',
        '👉 Одно изменение недели: «Первые письма» — «слишком общее». Скопируйте это сообщение Claude: он поменяет инструкцию и проверит её экзаменом, включаете вы.',
      ].join('\n'),
    );
  });

  it('takes a worse version back before anything else', () => {
    const replies = [
      { taskVersion: 4, finished: 320, replied: 3 },
      { taskVersion: 3, finished: 310, replied: 12 },
    ];
    expect(change({ replies })).toBe(
      'новая инструкция хуже прежней — «Первые письма». Скопируйте это сообщение Claude: он вернёт инструкцию 3, включаете вы.',
    );
  });

  it('works on the weak place while there are too few corrections of one kind', () => {
    const corrections = {
      ...nothing,
      chain: [{ taskVersion: 4, handled: 20, changed: 9, reasons: [{ reason: 'tone', count: 9 }] }],
    } as const;
    expect(change({ corrections, replies: [] })).toBe(
      'слабое место выше. Инструкции AI не трогаем: данных мало.',
    );
    expect(change({ corrections, replies: [], focus: undefined })).toBe(
      'менять рано, копим данные.',
    );
  });

  it('never takes «просто хочу иначе» for a change', () => {
    const corrections = {
      ...nothing,
      chain: [
        { taskVersion: 4, handled: 40, changed: 15, reasons: [{ reason: 'other', count: 15 }] },
      ],
    } as const;
    const text = improvementText(facts({ corrections, focus: undefined }));
    expect(text).toContain('исправили 15 из 40.\n');
    expect(text).toContain('менять рано, копим данные.');
  });
});
