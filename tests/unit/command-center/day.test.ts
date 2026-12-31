import { describe, expect, it } from 'vitest';
import {
  dayText,
  dayThings,
  goalLine,
  OWNER_TODO_ITEMS,
  readyNow,
  recentTodoProbes,
  todoCard,
  todoLines,
  type DayCompany,
  type DayFacts,
  type DayLetters,
  type TodoProbes,
} from '@roi-dealer/command-center';
import { companyIdSchema, sumWork, type PlanProgress } from '@roi-dealer/domain';
import { uuidv7 } from '@roi-dealer/shared';

/*
 * «Мой день» in words (phase 40, items 25 and 26; D-112): the closest money first, what the system
 * sees itself, the plan of the week and the month never above the mailboxes' limits.
 */

const plan = (more: Partial<PlanProgress> = {}): PlanProgress => ({
  step: 'week',
  from: '2027-01-04',
  to: '2027-01-10',
  sent: 13,
  plan: 40,
  pace: 13,
  room: 27,
  today: 7,
  ahead: { days: 2, least: 10, most: 10 },
  ...more,
});
const letters: DayLetters = {
  mailboxes: 1,
  active: 1,
  sent: 3,
  approved: 0,
  cap: 10,
  left: 7,
  open: 7,
  ready: 9,
  repeated: 2,
};
const company: DayCompany = {
  bills: 1,
  works: 2,
  oldestWorkDays: 6,
  decisions: 2,
  goal: { stage: 1, perDayCents: -310, targetPerDayCents: 10_000, netCents: -1_550, days: 5 },
};
const client = {
  companyId: companyIdSchema.parse(uuidv7()),
  code: 'P-000012',
  niche: 'roofing',
  wait: { minutes: 80, level: 'nudge' },
} as const;
const facts = (more: Partial<DayFacts> = {}): DayFacts => ({
  // Tuesday 5 January 2027, 16:10 in Kyiv.
  nowMs: Date.parse('2027-01-05T14:10:00.000Z'),
  paused: false,
  workingDay: true,
  lettersTime: true,
  waiting: [client],
  answersMayCome: true,
  letters,
  today: sumWork([{ day: '2027-01-05', numbers: { first: 1, second: 2, answers: 1 } }]),
  month: sumWork([
    { day: '2027-01-05', numbers: { replied: 2, interested: 1, deals: 1, money: 14_900 } },
  ]),
  weekPlan: plan(),
  monthPlan: plan({ step: 'month', plan: 410, ahead: { days: 15, least: 10, most: 30 } }),
  company,
  ...more,
});
const kinds = (more: Partial<DayFacts> = {}) => dayThings(facts(more)).map((thing) => thing.kind);
const lettersLine = (more: Partial<DayFacts>) =>
  dayText(facts(more), { now: '—' })
    .split('\n')
    .find((line) => line.includes('Письма:'));

describe('what to do first', () => {
  it('puts the closest money first: a waiting client, new answers, work, letters, decisions', () => {
    const [first] = dayThings(facts());
    expect(first).toMatchObject({
      key: `c:${client.companyId}`,
      title: 'ответить P-000012 · кровля — ждёт 1 ч 20 мин',
    });
    expect(kinds()).toEqual(['client', 'mail', 'works', 'letters', 'decisions']);
  });

  it('asks for letters only while one may get its «Отправить» and there is one ready', () => {
    expect(kinds({ letters: { ...letters, open: 0 } })).not.toContain('letters');
    expect(kinds({ letters: { ...letters, ready: 0 } })).not.toContain('letters');
    // A connected mailbox takes an approval before the clients' morning, too (step 2b-4).
    expect(kinds({ lettersTime: false })).toContain('letters');
    const few = dayThings(facts({ letters: { ...letters, ready: 2 } }));
    expect(few.find((thing) => thing.kind === 'letters')?.title).toBe('письма — ещё 2');
  });

  it('gives a team member only the clients and the letters', () => {
    expect(kinds({ company: undefined })).toEqual(['client', 'mail', 'letters']);
    const text = dayText(facts({ company: undefined }), { now: '—' });
    for (const line of ['Решения', 'Чистыми', 'Ваши дела', '/clients']) {
      expect(text).not.toContain(line);
    }
  });
});

describe('the message of the day', () => {
  it('shows what waits, the plan and what is done', () => {
    expect(dayText(facts(), { now: 'ответить P-000012' })).toBe(
      [
        '☀️ Мой день · вт, 5 января',
        '',
        '👉 Сейчас: ответить P-000012',
        '',
        '⏰ Ждут вашего ответа: 1, дольше всех 1 ч 20 мин → /reply',
        '📬 Новые ответы в почте бот пока не видит: отмечайте их в /reply',
        '🧾 Клиенты: договор и предоплата — 1 · в работе — 2, дольше всех 6 дн. → /clients',
        '✉️ Письма: 3 из 10, готово 9, из них повторных 2 → /queue',
        '⚖️ Решения: 2 → /decisions',
        '',
        '🎯 Неделя: 13 из 40 писем · сегодня ещё 7, потом по 10 в день',
        '🎯 Месяц: 13 из 410 писем · сегодня ещё 7, потом по 10–30 в день · 370 уже не догнать: больше лимита ящики не отправляют',
        '📈 За месяц: ответили 2 · с интересом 1 · сделок 1 · оплатили $149.00',
        '✅ Сегодня: писем 3 · ответов клиентам 1',
        '💵 Чистыми в день, в среднем за месяц: -$3.10 · цель $100.00',
      ].join('\n'),
    );
  });

  it('says why no letter goes out now', () => {
    expect(lettersLine({ letters: { ...letters, mailboxes: 0, active: 0 } })).toBeUndefined();
    expect(lettersLine({ letters: { ...letters, active: 0 } })).toContain('на паузе → /mailbox');
    const closed = { ...letters, open: 0 };
    expect(lettersLine({ workingDay: false, lettersTime: false, letters: closed })).toBe(
      '💤 Письма: у клиентов выходной, сегодня не пишем',
    );
    expect(lettersLine({ letters: { ...closed, sent: 10, left: 0 } })).toBe(
      '✅ Письма: 10 из 10, на сегодня всё',
    );
    expect(lettersLine({ letters: { ...letters, ready: 0, repeated: 0 } })).toContain(
      'готовых пока нет',
    );
    expect(lettersLine({ lettersTime: false, letters: { ...closed, sent: 0 } })).toBe(
      '✉️ Письма: готово 9, из них повторных 2; отправлять с 15:00, когда у клиентов утро',
    );
  });

  it('lets a connected mailbox take approvals at any hour: they leave in the clients’ day', () => {
    const approved = { ...letters, sent: 0, approved: 4, left: 6, open: 6 };
    expect(lettersLine({ lettersTime: false, letters: approved })).toBe(
      '✉️ Письма: 0 из 10, ждут отправки 4, готово 9, из них повторных 2 → /queue: одобрите сейчас, уйдут в рабочие часы клиентов',
    );
    expect(lettersLine({ workingDay: false, lettersTime: false, letters: approved })).toBe(
      '✉️ Письма: у клиентов выходной, ждут отправки 4, готово 9, из них повторных 2 → /queue: одобрите сейчас, уйдут в рабочие часы клиентов',
    );
    expect(
      lettersLine({
        workingDay: false,
        lettersTime: false,
        letters: { ...approved, approved: 10, left: 0, open: 0 },
      }),
    ).toBe('💤 Письма: у клиентов выходной, сегодня не пишем, ждут отправки 10');
  });

  it('promises a plan only after the first letter, and names a paused automation', () => {
    const none = plan({ sent: 0, plan: 0, room: 0, today: 0, ahead: undefined });
    const text = dayText(facts({ paused: true, weekPlan: none, monthPlan: none }), { now: '—' });
    expect(text).toContain('🎯 План недели и месяца начнётся с первым письмом.');
    expect(text).toContain('⏸ Автоматика на паузе');
  });
});

describe('the goal of the week and the month', () => {
  it('says how many are left and how many a day, within the limits', () => {
    expect(goalLine('Неделя', plan())).toBe(
      '🎯 Неделя: 13 из 40 писем · сегодня ещё 7, потом по 10 в день',
    );
    // Today is done: the days ahead only.
    expect(goalLine('Неделя', plan({ sent: 20, today: 0, room: 20 }))).toBe(
      '🎯 Неделя: 20 из 40 писем · дальше по 10 в день',
    );
    expect(goalLine('Неделя', plan({ sent: 41, room: 0, today: 0, ahead: undefined }))).toBe(
      '🎯 Неделя: 41 из 40 писем · план выполнен',
    );
  });

  it('does not ask to make up for a missed day: the mailboxes send no more', () => {
    expect(
      goalLine('Неделя', plan({ sent: 13, plan: 40, room: 17, today: 7, ahead: undefined })),
    ).toBe(
      '🎯 Неделя: 13 из 40 писем · сегодня ещё 7 · 10 уже не догнать: больше лимита ящики не отправляют',
    );
  });
});

describe('the owner’s open items in the day', () => {
  const lines = todoLines(new Map(), new Map());

  it('names only what can be done now, one item on a card', () => {
    const ready = readyNow(lines);
    expect(ready.length).toBeGreaterThan(3);
    expect(ready.every((line) => line.waitingFor.length === 0)).toBe(true);
    expect(ready.every((line) => line.item.waits === undefined)).toBe(true);

    const text = dayText(facts(), { now: '—', todo: lines });
    expect(text).toContain(`📌 Ваши дела, можно сейчас: ${String(ready.length)} — `);
    expect(text).not.toContain('Upwork: напишите');

    const marked = ready.find((line) => line.item.key === 'backups');
    const checked = ready.find((line) => line.item.check !== undefined);
    if (marked === undefined || checked === undefined) throw new Error('the list has changed');
    const card = todoCard(marked);
    expect(card.text).toContain(`Без этого: ${marked.item.blocks}.`);
    expect(card.keyboard).toEqual([[{ text: '✅ Сделано', callback_data: 'td:d:backups' }]]);
    // What the bot checks itself needs no mark.
    expect(todoCard(checked)).toMatchObject({ keyboard: [] });
    expect(todoCard(checked).text).toContain('бот увидит сам');
  });

  it('asks Claude for jobs only once the Upwork profile is there', () => {
    const upwork = OWNER_TODO_ITEMS.find((item) => item.key === 'upwork');
    expect(upwork).toBeDefined();
    const done = lines.map((line) =>
      line.item.key === 'upwork' ? { ...line, state: 'done' as const } : line,
    );
    expect(dayText(facts(), { now: '—', todo: done })).toContain('🔎 Upwork: напишите Claude');
  });

  it('looks outside once in five minutes, and again at once after a failure', async () => {
    let nowMs = 0;
    const asked: string[] = [];
    let broken = false;
    const ask = <T>(answer: T) => {
      return (name: string): Promise<T> => {
        asked.push(name);
        return broken ? Promise.reject(new Error('no network')) : Promise.resolve(answer);
      };
    };
    const probes: TodoProbes = {
      nameServers: ask(['ns.example']),
      mailServers: ask([]),
      texts: ask([]),
      pageStatus: ask(200),
    };
    const recent = recentTodoProbes(probes, () => nowMs);
    expect(await recent.nameServers('a.example')).toEqual(['ns.example']);
    expect(await recent.pageStatus('https://a.example/')).toBe(200);
    nowMs = 4 * 60_000;
    await recent.nameServers('a.example');
    await recent.nameServers('b.example');
    expect(asked).toEqual(['a.example', 'https://a.example/', 'b.example']);

    nowMs = 5 * 60_000;
    broken = true;
    await expect(recent.nameServers('a.example')).rejects.toThrow('no network');
    broken = false;
    expect(await recent.nameServers('a.example')).toEqual(['ns.example']);
    expect(asked).toHaveLength(5);
  });
});
