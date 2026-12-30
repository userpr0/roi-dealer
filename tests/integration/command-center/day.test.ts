import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createCommandCenter,
  createDayFlow,
  createReplyReminders,
  dayFacts,
  ownerActor,
  requestAccess,
  type ChatMessage,
  type CommandCenter,
} from '@roi-dealer/command-center';
import type { Database } from '@roi-dealer/database';
import {
  AUTOMATION_CONTROL_ID,
  cancelLetter,
  createEngagement,
  engagementIdSchema,
  moveClient,
  moveCompany,
  moveEngagement,
  pauseSystem,
  resumeSystem,
  toTimestamp,
  type Company,
  type OutreachMailbox,
  type SystemControl,
} from '@roi-dealer/domain';
import { uuidv7 } from '@roi-dealer/shared';
import type { InlineKeyboard } from '@roi-dealer/telegram';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { OWNER } from '../../support/domain.js';
import {
  addClient,
  addCompany,
  addLetter,
  addMailbox,
  addReplied,
  OPEN_DATA,
} from '../../support/letters.js';
import { createCapturingLogger } from '../../support/logger.js';
import { ownerRouter, ROUTER_OWNER_ID } from '../../support/owner-router.js';

/*
 * «Мой день» through the real router of the bot (phase 40, items 25 and 26): the numbers come from
 * the database, «Следующее дело» opens the cards of the other commands in the order of money, what
 * is set aside comes back, and at 15:00 in Kyiv the bot shows the day by itself.
 */

const SELLER = ownerActor(ROUTER_OWNER_ID);
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
// Wednesday 6 January 2027, 15:00 UTC = 17:00 in Kyiv.
const T0 = Date.parse('2027-01-06T15:00:00.000Z');
let clockMs = T0;
const time = (ms = clockMs) => toTimestamp(new Date(ms));

let test: TestDatabase;
let db: Database;
let center: CommandCenter;
const { logger } = createCapturingLogger('bot');

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  await registerPrincipal(db, OPEN_DATA);
  center = createCommandCenter({
    database: db,
    logger,
    deliverDigest: () => Promise.resolve(),
    now: () => clockMs,
  });
});

afterAll(async () => {
  await center.stopDigest();
  await test.drop();
});

beforeEach(() => {
  clockMs = T0;
});

const chat = () => ownerRouter({ logger, commands: center.commands, callbacks: center.callbacks });
type Chat = ReturnType<typeof chat>;
const said = (owner: Chat): string => owner.last()?.text ?? '';
const press = async (owner: Chat, label: string): Promise<string> => {
  await owner.press(owner.button(label));
  return said(owner);
};
const labels = (keyboard: InlineKeyboard | undefined): string[] =>
  (keyboard ?? []).flat().map((button) => button.text);
const day = async (owner = chat()): Promise<string> => {
  await owner.send('/day');
  return said(owner);
};

describe('an empty day', () => {
  it('starts with the owner’s open items and promises the plan with the first letter', async () => {
    const owner = chat();
    const text = await day(owner);
    expect(text).toContain('☀️ Мой день · ср, 6 января');
    expect(text).toContain('📌 Ваши дела, можно сейчас:');
    expect(text).toContain('🎯 План недели и месяца начнётся с первым письмом.');
    expect(text).not.toContain('Письма:');

    const first = await press(owner, 'Следующее дело');
    expect(first).toContain('📌 ');
    expect(first).toContain('Без этого: ');
    // The rest of the evening the bot does not come back to an item set aside.
    const second = await press(owner, 'Другое дело');
    expect(second).toContain('📌 ');
    expect(second).not.toBe(first);
    clockMs += 3 * HOUR_MS;
    await press(owner, 'Мой день');
    expect(await press(owner, 'Следующее дело')).toBe(second);
    // The next morning it is back.
    clockMs = Date.parse('2027-01-07T05:00:00.000Z');
    await owner.send('/day');
    expect(await press(owner, 'Следующее дело')).toBe(first);
  });
});

describe('a working day', () => {
  let mailbox: OutreachMailbox;
  let waiting: Company;

  beforeAll(async () => {
    clockMs = T0;
    await db.outreach.saveSender(
      SELLER,
      {
        name: 'John Smith',
        role: 'Web consultant',
        company: 'AI Zone',
        postalAddress: '123 Main St, Suite 4, Tampa, FL 33602',
        site: 'aizone.pro',
      },
      SELLER,
      time(),
    );
    mailbox = await addMailbox(db, SELLER, time(T0 - 48 * HOUR_MS));
    // Tuesday: the letter of the company that answers on Wednesday.
    waiting = await addReplied(db, { seller: SELLER, mailbox, at: time(T0 - 80 * MINUTE_MS) });
    const sent = await addCompany(db, SELLER, time(T0 - 2 * HOUR_MS));
    await addLetter(db, sent.id, { seller: SELLER, sent: { mailbox, at: time(T0 - HOUR_MS) } });
    for (const minutes of [50, 40]) {
      const company = await addCompany(db, SELLER, time(T0 - 2 * HOUR_MS));
      await addLetter(db, company.id, {
        seller: SELLER,
        draftedAt: time(T0 - minutes * MINUTE_MS),
      });
    }

    const at = time(T0 - 72 * HOUR_MS);
    let client = await addClient(db, at);
    for (const status of ['contacted', 'proposal', 'won'] as const) {
      client = moveClient(client, status, { actor: OWNER, at });
      await db.repositories.clients.update(client, OWNER);
    }
    for (const [name, active] of [
      ['Landing page', false],
      ['Website fixes', true],
    ] as const) {
      const work = createEngagement(
        { clientId: client.id, package: name, priceCents: 14_900 },
        { id: engagementIdSchema.parse(uuidv7()), actor: OWNER, at },
      );
      await db.repositories.engagements.insert(work);
      if (!active) continue;
      await db.repositories.engagements.update(
        moveEngagement(work, 'active', { actor: OWNER, at }),
        OWNER,
      );
    }
    await requestAccess(
      db,
      {
        actor: { type: 'agent', id: 'day-test' },
        displayName: 'Проверка дня',
        purpose: 'Ждёт решения в тесте дня',
      },
      { at: time(T0 - HOUR_MS) },
    );
  });

  it('counts what waits, the letters of the day and the plan', async () => {
    const owner = chat();
    const text = await day(owner);
    expect(text).toContain(`👉 Сейчас: ответить ${waiting.code} · кровля — ждёт 1 ч 20 мин`);
    expect(text).toContain('⏰ Ждут вашего ответа: 1, дольше всех 1 ч 20 мин → /reply');
    expect(text).toContain('📬 Новые ответы в почте бот пока не видит');
    expect(text).toContain(
      '🧾 Клиенты: договор и предоплата — 1 · в работе — 1, дольше всех 3 дн. → /clients',
    );
    expect(text).toContain('✉️ Письма: 1 из 10, готово 2 → /queue');
    expect(text).toContain('⚖️ Решения: 1 → /decisions');
    // One letter on Tuesday, one today; nine more fit in the mailbox today, then ten a day.
    expect(text).toMatch(/🎯 Неделя: 2 из \d+ писем · сегодня ещё \d+, потом по 10 в день/);
    expect(text).toMatch(/🎯 Месяц: 2 из \d+ писем/);
    expect(text).toContain('✅ Сегодня: писем 1');
    expect(text).toMatch(/💵 Чистыми в день, в среднем за месяц: \$0\.00 · цель \$100\.00/);
    // Codes only: a company's name never stands in the day.
    expect(text).not.toContain('Fixture');
    expect(owner.buttons()).toEqual(['dy:n']);
  });

  it('opens one thing after another, the closest money first', async () => {
    const owner = chat();
    await day(owner);
    const client = await press(owner, 'Следующее дело');
    expect(client).toContain(`💬 ${waiting.code}`);
    expect(client).toContain('⏰ Ждёт вашего ответа 1 ч 20 мин.');
    expect(labels(owner.last()?.keyboard).slice(-2)).toEqual(['⏭ Другое дело', '📋 Мой день']);

    const mail = await press(owner, 'Другое дело');
    expect(mail).toContain('📬 Загляните в почту писем');
    expect(labels(owner.last()?.keyboard)).toEqual(['✅ Посмотрел', '📋 Мой день']);

    const works = await press(owner, 'Посмотрел');
    expect(works).toContain('C-0001 · Landing page · $149.00');
    expect(works).toContain('/income <сумма> прямой C-0001 предоплата · 3 дн.');
    expect(works).toContain('C-0001 · Website fixes · $149.00');
    expect(labels(owner.last()?.keyboard)).toContain('C-0001 → в работе');

    const letter = await press(owner, 'Другое дело');
    expect(letter).toContain('Письмо 1 из 3 · в очереди 1 из 2');
    expect(labels(owner.last()?.keyboard)).toEqual(
      expect.arrayContaining(['📮 Адрес и отправка', '⏭ Другое письмо', '⏭ Другое дело']),
    );

    await press(owner, 'Другое дело');
    expect(owner.messages.at(-2)?.text).toContain('Проверка дня');
    expect(said(owner)).toBe('⚖️ Решения — выше, кнопки на каждой карточке.');

    expect(await press(owner, 'Другое дело')).toContain('📌 ');
    // The day names the first thing that is not set aside.
    expect(await press(owner, 'Мой день')).toMatch(/👉 Сейчас: (?!ответить|почта|письма|решения)/);
  });

  it('brings a client and the letters back in an hour, the rest in the morning', async () => {
    const owner = chat();
    clockMs = T0 + 59 * MINUTE_MS;
    expect(await day(owner)).not.toContain('👉 Сейчас: ответить');
    clockMs = T0 + 61 * MINUTE_MS;
    expect(await day(owner)).toContain(`👉 Сейчас: ответить ${waiting.code}`);
    await press(owner, 'Следующее дело');
    await press(owner, 'Другое дело');
    // The works are put off till the morning: after the mail come the letters.
    expect(await press(owner, 'Посмотрел')).toContain('Письмо 1 из 3');
  });

  it('goes on to the next letter right after one is sent', async () => {
    const owner = chat();
    clockMs = T0 + 3 * HOUR_MS;
    await owner.send('/queue');
    await press(owner, 'Не писать');
    const dropped = await press(owner, 'Да');
    expect(dropped).toContain('🗑');
    expect(labels(owner.last()?.keyboard)).toEqual(['▶️ Следующее дело']);
    expect(await press(owner, 'Следующее дело')).toContain(waiting.code);
  });

  it('shows a member their own clients and letters only', async () => {
    const member = { type: 'member', id: 'm-1' } as const;
    await registerPrincipal(db, member);
    const facts = await dayFacts(db, member, T0);
    expect(facts.company).toBeUndefined();
    expect(facts.waiting).toEqual([]);
    expect(facts.letters).toMatchObject({ mailboxes: 0, ready: 0, sent: 0 });
  });

  describe('at 15:00 in Kyiv, when the clients’ morning comes', () => {
    const MORNING = Date.parse('2027-01-07T13:01:00.000Z');
    let delivered: ChatMessage[] = [];
    const reminders = () => {
      const flow = createDayFlow({
        database: db,
        now: () => time(),
        person: ownerActor,
        cards: {
          client: () => Promise.resolve(undefined),
          letter: () => Promise.resolve({ text: '', keyboard: [] }),
          works: () => Promise.resolve({ text: '', keyboard: [] }),
          decisions: () => Promise.resolve(),
        },
        todo: () => Promise.reject(new Error('the morning asks nothing outside')),
      });
      return createReplyReminders({
        database: db,
        logger,
        deliver: (text, keyboard = []) => {
          delivered.push({ text, keyboard });
          return Promise.resolve();
        },
        offer: () => Promise.resolve([]),
        morning: flow.lettersMorning,
        now: () => clockMs,
      });
    };
    const mornings = () => delivered.filter((message) => message.text.includes('У клиентов утро'));

    beforeEach(() => {
      delivered = [];
    });

    it('sends the day once, within half an hour, and not while the kill switch is on', async () => {
      clockMs = MORNING - 2 * MINUTE_MS;
      await reminders().runOnce();
      expect(mornings()).toEqual([]);

      clockMs = MORNING;
      const running = await db.repositories.systemControls.getById(AUTOMATION_CONTROL_ID);
      const paused = pauseSystem(running as SystemControl, 'test', { actor: OWNER, at: time() });
      await db.repositories.systemControls.update(paused, OWNER);
      await expect(reminders().runOnce()).resolves.toBe(0);
      await db.repositories.systemControls.update(
        resumeSystem(paused, { actor: OWNER, at: time() }),
        OWNER,
      );

      await reminders().runOnce();
      const [morning] = mornings();
      expect(morning?.text).toContain('☀️ Мой день · чт, 7 января');
      expect(morning?.text).toContain('✉️ Письма: 0 из 10, готово 1 → /queue');
      expect(morning?.text).not.toContain('Ваши дела');
      expect(labels(morning?.keyboard)).toEqual(['▶️ Следующее дело']);

      // Once a day, a restart of the bot included.
      clockMs = MORNING + 5 * MINUTE_MS;
      await reminders().runOnce();
      expect(mornings()).toHaveLength(1);
    });

    it('is silent after half an hour, on a weekend and without letters to work on', async () => {
      clockMs = Date.parse('2027-01-08T13:31:00.000Z');
      await reminders().runOnce();
      clockMs = Date.parse('2027-01-09T13:05:00.000Z');
      await reminders().runOnce();
      expect(mornings()).toEqual([]);

      // Nobody waits and nothing is drafted: Monday brings no message.
      clockMs = Date.parse('2027-01-11T13:05:00.000Z');
      const context = { actor: SELLER, at: time() };
      await db.repositories.companies.update(moveCompany(waiting, 'lost', context), SELLER);
      for (const { letterId } of await db.outreach.queue(SELLER, '2027-01-11', 10, SELLER)) {
        const letter = await db.repositories.outreachLetters.getById(letterId);
        await db.repositories.outreachLetters.update(
          cancelLetter(letter ?? expect.unreachable(), context),
          SELLER,
        );
      }
      await reminders().runOnce();
      expect(mornings()).toEqual([]);
    });
  });
});
