import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createCommandCenter,
  createLetterAnswers,
  createOutreachRepliesFlow,
  createReplyReminders,
  openLetterButton,
  ownerActor,
  type ChatMessage,
  type CommandCenter,
} from '@roi-dealer/command-center';
import type { Database, FailedPress, LetterAuthor, LetterText } from '@roi-dealer/database';
import {
  AUTOMATION_CONTROL_ID,
  moveCompany,
  pauseSystem,
  resumeSystem,
  toTimestamp,
  type Company,
  type OutreachLetter,
  type OutreachMailbox,
  type SystemControl,
} from '@roi-dealer/domain';
import { composeAnswer, REPLY_KNOWLEDGE, REPLY_TEMPLATE, replyEntry } from '@roi-dealer/outreach';
import type { InlineKeyboard } from '@roi-dealer/telegram';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { AGENT, OWNER, SYSTEM } from '../../support/domain.js';
import { addCompany, addLetter, addMailbox, addReplied, OPEN_DATA } from '../../support/letters.js';
import { createCapturingLogger } from '../../support/logger.js';
import { ownerRouter, ROUTER_OWNER_ID } from '../../support/owner-router.js';

/*
 * The answer to a client in the bot (phase 44 part 2b, step 2b-3c) through the real router: the
 * seller sends the client's letter as a plain message, the draft comes as the letter alone and its
 * card, another AI may be asked, «Ответил клиенту» says what went out, the ready lines work without
 * AI, and a client who waits is reminded of. The worker's part is played by hand.
 */

const SELLER = ownerActor(ROUTER_OWNER_ID);
const REPLY_WRITER = { type: 'agent', id: 'reply-writer' } as const;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
// Wednesday 6 January 2027, 15:00 UTC = 17:00 in Kyiv.
const T0 = Date.parse('2027-01-06T15:00:00.000Z');
let clockMs = T0;
const time = (ms = clockMs) => toTimestamp(new Date(ms));

const SENDER = {
  name: 'John Smith',
  role: 'Web consultant',
  company: 'AI Zone',
  postalAddress: '123 Main St, Suite 4, Tampa, FL 33602',
  site: 'aizone.pro',
};
const WORDS = 'Sounds good, send it over. Do you also fix sprinklers? Mike, mike@sunny.example';
const HAIKU: LetterAuthor = { provider: 'anthropic', model: 'claude-haiku-5-5', taskVersion: 1 };
const GPT: LetterAuthor = { provider: 'openai', model: 'gpt-5.4-mini', taskVersion: 1 };
const DRAFT: LetterText = {
  body: 'Hi Mike,\n\nThank you for writing back.\n\nWhich service should people see first?',
  note: {
    intent: 'interested',
    topics: ['gift', 'examples'],
    unknown: ['Do you also fix sprinklers?'],
  },
};

let test: TestDatabase;
let db: Database;
let center: CommandCenter;
let mailbox: OutreachMailbox;
const { logger, records } = createCapturingLogger('bot');
let delivered: ChatMessage[] = [];
const deliver = (text: string, keyboard: InlineKeyboard = []): Promise<void> => {
  delivered.push({ text, keyboard });
  return Promise.resolve();
};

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
  await db.outreach.saveSender(SELLER, SENDER, SELLER, time());
  mailbox = await addMailbox(db, SELLER, time(T0 - 48 * HOUR_MS));
});

afterAll(async () => {
  await center.stopDigest();
  await test.drop();
});

beforeEach(() => {
  delivered = [];
  clockMs = T0;
});

const chat = () =>
  ownerRouter({
    logger,
    commands: center.commands,
    callbacks: center.callbacks,
    text: center.text,
  });
type Chat = ReturnType<typeof chat>;

const flow = () =>
  createOutreachRepliesFlow({ database: db, now: () => time(), seller: ownerActor });
const answers = () =>
  createLetterAnswers({
    database: db,
    logger,
    letterCard: () => Promise.reject(new Error('no letter of the queue here')),
    openButton: openLetterButton,
    answerMessages: flow().answerMessages,
    deliver,
    now: () => clockMs,
  });
const reminders = () =>
  createReplyReminders({
    database: db,
    logger,
    deliver,
    offer: async (companyId, seller) =>
      (await flow().offer({ companyId, status: 'replied' }, seller)).buttons,
    // «Мой день» of 15:00 has its own test: day.test.ts.
    morning: () => Promise.resolve(undefined),
    now: () => clockMs,
  });

/** A company that answered `minutes` ago and waits. */
const replied = (minutes = 0): Promise<Company> =>
  addReplied(db, { seller: SELLER, mailbox, at: time(clockMs - minutes * MINUTE_MS) });

/** Nobody waits any more: the companies of the tests before this one. */
async function nobodyWaits(): Promise<void> {
  for (const { companyId } of await db.outreachReplies.waiting(100, SYSTEM)) {
    const company = await db.repositories.companies.getById(companyId);
    await db.repositories.companies.update(
      moveCompany(company ?? expect.unreachable(), 'lost', { actor: SELLER, at: time() }),
      SELLER,
    );
  }
}

const said = (owner: Chat): string => owner.last()?.text ?? '';

/** Presses the button with these words on the last message. */
const press = async (owner: Chat, label: string): Promise<string> => {
  await owner.press(owner.button(label));
  return said(owner);
};

/** The seller opens the company, asks for a draft and sends the client's words. */
async function paste(owner: Chat, company: Company, words = WORDS): Promise<string> {
  await owner.send(`/reply ${company.code}`);
  await press(owner, 'Подготовить ответ');
  await owner.send(words);
  return said(owner);
}

const answersOf = async (company: Company): Promise<OutreachLetter[]> =>
  (await db.repositories.outreachLetters.listByCompany(company.id)).filter(
    (letter) => letter.kind === 'answer',
  );
const openOf = async (company: Company) =>
  (await db.outreachReplies.openReply(company.id, SELLER, time())) ?? expect.unreachable();

/** The press about this company that waits for the worker. */
async function askedOf(company: Company): Promise<number> {
  const { letterId } = await openOf(company);
  const requests = await db.outreachReplies.asked(50, AGENT, time());
  return requests.find((request) => request.letterId === letterId)?.id ?? expect.unreachable();
}
/** What the worker does with it. */
async function modelWrites(company: Company, author = HAIKU, text = DRAFT): Promise<void> {
  const id = await askedOf(company);
  await db.transaction((scope) =>
    scope.outreachVariants.written(id, { author, text }, AGENT, time()),
  );
}
async function modelFails(company: Company, result: FailedPress): Promise<void> {
  await db.outreachVariants.failed(await askedOf(company), result, AGENT, time());
}

const labels = (keyboard: InlineKeyboard | undefined): string[] =>
  (keyboard ?? []).flat().map((button) => button.text);
/** The `callback_data` of a delivered button. */
const dataOf = (message: ChatMessage | undefined, label: string): string =>
  message?.keyboard.flat().find((button) => button.text.includes(label))?.callback_data ??
  expect.unreachable();

describe('the answer to a client in the bot (step 2b-3c)', () => {
  it('waits for the client’s letter after «Ответили» and takes only English words of the client', async () => {
    const company = await addCompany(db, SELLER, time(T0 - 20 * HOUR_MS));
    await addLetter(db, company.id, {
      seller: SELLER,
      sent: { mailbox, at: time(T0 - 19 * HOUR_MS) },
    });
    const owner = chat();
    await owner.send(`/reply ${company.code}`);
    await press(owner, 'Ответили');
    const invited = await press(owner, 'Да');
    expect(invited).toContain(`💬 ${company.code}: ответили.`);
    expect(invited).toContain('пришлите сюда письмо клиента следующим сообщением');
    expect(invited).toContain('ждёт вашего «да» в /decisions');
    expect(labels(owner.last()?.keyboard)).toEqual([
      '✍️ Подготовить ответ',
      '📚 Готовые строки',
      '✅ Ответил клиенту',
      '🤝 Договорились',
      '🙅 Не интересно',
      '🚫 Не пишите',
      '⚠️ Жалоба на спам',
    ]);

    await owner.send('вот что он написал: ок');
    expect(said(owner)).toContain(`Жду письмо ${company.code} на английском.`);
    await owner.send('On Tue, Jan 5, 2027 at 10:00 AM John <john@try.example> wrote:\n> Hi Mike');
    expect(said(owner)).toContain('только наше письмо из цитаты');
    expect(await answersOf(company)).toEqual([]);

    await owner.send(`${WORDS}\n\nOn Tue, Jan 5, 2027 John <john@try.example> wrote:\n> Hi Mike`);
    expect(said(owner)).toContain(`✍️ ${company.code}: читаю письмо клиента.`);
    const [answer] = await answersOf(company);
    expect(answer).toMatchObject({
      status: 'draft',
      template: REPLY_TEMPLATE,
      offerKind: 'fixes',
      introVariant: 'fixed',
      seller: SELLER,
    });
    const [request] = await db.outreachReplies.asked(1, AGENT, time());
    expect(request?.letter).toContain('Do you also fix sprinklers?');
    expect(request?.letter).not.toMatch(/@|Hi Mike/);
    // The words of a client are in no log, event or stored result.
    const [stored] = await db.sql<{ found: number }[]>`
      select (select count(*) from idempotency_keys where result::text like '%sprinklers%')::int
        + (select count(*) from events where payload::text like '%sprinklers%')::int as found
    `;
    expect(stored?.found).toBe(0);
    expect(JSON.stringify(records)).not.toContain('sprinklers');

    // The window is closed: the next message is no letter of this client.
    await owner.send('thanks');
    expect(said(owner)).toBe('unknown command');
  });

  it('brings the draft as the letter alone and its card, once', async () => {
    await registerPrincipal(db, REPLY_WRITER);
    const company = await replied();
    const owner = chat();
    await owner.send(`/reply ${company.code}`);
    expect(await press(owner, 'Подготовить ответ')).not.toContain('/decisions');
    await owner.send(WORDS);
    await owner.send(`/reply ${company.code}`);
    expect(said(owner)).toContain('⏳ Черновик уже готовится');

    await modelWrites(company);
    await expect(answers().runOnce()).resolves.toBe(1);
    await expect(answers().runOnce()).resolves.toBe(0);
    const [letter, card] = delivered;
    expect(delivered).toHaveLength(2);
    expect(letter).toEqual({ text: composeAnswer(DRAFT.body, SENDER), keyboard: [] });
    expect(letter?.text).toContain('aizone.pro');
    expect(card?.text).toContain(`👆 Ответ для ${company.code} · кровля · Tampa, FL`);
    expect(card?.text).toContain('🤖 Написала Claude Haiku 5.5 · инструкция 1');
    expect(card?.text).toContain('Клиент: интересно, готов продолжать.');
    expect(card?.text).toContain('В ответе: 🎁 Пришлём разбор и картинки · 🖼 Примеры работ');
    expect(card?.text).toContain(
      '❓ В базе нет ответа, допишите сами: «Do you also fix sprinklers?»',
    );
    expect(card?.text).toContain(`⚠️ ${replyEntry('examples').note ?? '—'}`);
    expect(labels(card?.keyboard)).toEqual([
      '✅ Ответил клиенту',
      '🤖 Спросить другую AI',
      '📚 Готовые строки',
      `💬 ${company.code}`,
    ]);

    // The company's card opens the draft again.
    await owner.send(`/reply ${company.code}`);
    const before = owner.messages.length;
    await press(owner, 'Черновик ответа');
    expect(owner.messages.slice(before).map((message) => message.text)).toEqual(
      delivered.map((message) => message.text),
    );
  });

  it('asks another AI, shows «Было → стало» and takes the first answer back', async () => {
    const company = await replied();
    const owner = chat();
    await paste(owner, company);
    await modelWrites(company);
    await answers().runOnce();
    await owner.press(dataOf(delivered.at(-1), 'Спросить другую AI'));
    expect(said(owner)).toContain(`🤖 Спросить другую AI об ответе ${company.code}?`);
    expect(said(owner)).toContain('Сейчас его автор — Claude Haiku 5.5 · инструкция 1.');
    expect(said(owner)).toContain('Попыток осталось: 3.');
    // Nothing is asked before «yes».
    const { letterId } = await openOf(company);
    expect((await db.outreachVariants.of(letterId, SELLER)).waiting).toBe(false);
    expect(await press(owner, 'Спросить')).toContain('🤖 Спросил.');

    const second = { ...DRAFT, body: 'Hi Mike,\n\nHappy to help.\n\nWhat should come first?' };
    await modelWrites(company, GPT, second);
    await answers().runOnce();
    const card = delivered.at(-1);
    expect(card?.text).toContain('🤖 Было: Claude Haiku 5.5 → стало: GPT-5.4 mini · инструкция 1');
    expect(delivered.at(-2)?.text).toContain('Happy to help.');
    await owner.press(dataOf(card, 'Вернуть: Claude Haiku 5.5'));
    expect(said(owner)).toContain('↩️ Вернуть вариант Claude Haiku 5.5 · инструкция 1?');
    await press(owner, 'Вернуть');
    expect(owner.messages.at(-3)?.text).toBe('↩️ Вернул. Ответ — ниже.');
    expect(owner.messages.at(-2)?.text).toBe(composeAnswer(DRAFT.body, SENDER));
    expect(said(owner)).toContain('🤖 Вариант 1 из 2: Claude Haiku 5.5 · инструкция 1');
    expect(labels(owner.last()?.keyboard)).toContain('↩️ Вернуть: GPT-5.4 mini');
  });

  it('records what went out: the draft as it was, corrected, or the seller’s own words', async () => {
    const owner = chat();
    const texts = async (letter: OutreachLetter) => {
      const [row] = await db.sql<{ left: number }[]>`
        select (select count(*) from outreach_client_texts where letter_id = ${letter.id})::int
          + (select count(*) from outreach_letter_texts where letter_id = ${letter.id})::int
          + (select count(*) from outreach_variant_texts where letter_id = ${letter.id})::int
          as left
      `;
      return row?.left;
    };
    const drafted = async (): Promise<Company> => {
      const company = await replied(30);
      await paste(owner, company);
      await modelWrites(company);
      await answers().runOnce();
      await owner.press(dataOf(delivered.at(-1), 'Ответил клиенту'));
      expect(said(owner)).toContain(`✅ Что вы отправили ${company.code}`);
      return company;
    };

    const plain = await drafted();
    expect(await press(owner, 'как есть')).toContain(`✅ ${plain.code}: вы ответили через 30 мин.`);
    expect(said(owner)).toContain(`«подарок для ${plain.code}, сайта нет»`);
    const [sent] = await answersOf(plain);
    expect(sent).toMatchObject({ status: 'sent', mailboxId: mailbox.id, template: REPLY_TEMPLATE });
    expect(await texts(sent ?? expect.unreachable())).toBe(0);
    expect((await db.repositories.companies.getById(plain.id))?.status).toBe('contacted');

    const corrected = await drafted();
    expect(await press(owner, 'с правками')).toContain('Что пришлось поправить?');
    expect(await press(owner, 'не тот тон')).toContain(`✅ ${corrected.code}: вы ответили`);
    const period = { from: time(T0 - HOUR_MS), to: time(T0 + HOUR_MS) };
    expect(await db.outreachResults.editStats('answer', period, OWNER)).toMatchObject({
      changed: 1,
      sent: 2,
      reasons: [{ reason: 'tone', count: 1 }],
    });

    const own = await drafted();
    expect(await press(owner, 'Написал сам')).toContain(`✅ ${own.code}: вы ответили`);
    const letters = await answersOf(own);
    expect(letters.map(({ status, template }) => [status, template]).sort()).toEqual([
      ['cancelled', REPLY_TEMPLATE],
      ['sent', 'reply'],
    ]);
    for (const letter of letters) expect(await texts(letter)).toBe(0);
    // A model whose draft went out is taken; the one the seller did not use is not.
    const [taken] = await db.sql<{ count: number }[]>`
      select count(*)::int as count from outreach_variants where taken_at is not null
    `;
    expect(taken?.count).toBe(2);
  });

  it('says why there is no draft and what to do instead', async () => {
    const company = await replied();
    const owner = chat();
    await paste(owner, company);
    const fails = async (result: FailedPress): Promise<ChatMessage> => {
      await modelFails(company, result);
      await answers().runOnce();
      return delivered.at(-1) ?? expect.unreachable();
    };
    const again = async (message: ChatMessage): Promise<void> => {
      await owner.press(dataOf(message, 'Спросить'));
      await press(owner, 'Спросить');
    };

    const exam = await fails({ failure: 'no_model' });
    expect(exam.text).toContain('модели ещё не сдали экзамен на ответы (/models)');
    expect(exam.text).toContain('«📚 Готовые строки» работают без AI');
    await again(exam);
    const limit = await fails({ failure: 'budget' });
    expect(limit.text).toContain('лимит AI на сегодня исчерпан, попытка не потрачена');
    await again(limit);
    const checks = await fails({ failure: 'rejected', author: GPT });
    expect(checks.text).toContain('GPT-5.4 mini написала ответ, но проверка его не приняла');
    await again(checks);
    const no = await fails({ failure: 'refusal', intent: 'stop', author: HAIKU });
    expect(no.text).toContain('клиент просит больше не писать — отвечать не нужно');
    expect(labels(no.keyboard).slice(0, 2)).toEqual(['🙅 Не интересно', '🚫 Не пишите']);
    // «Не пишите» forgets the client's words with the address.
    await owner.press(dataOf(no, 'Не пишите'));
    expect(await press(owner, 'Да')).toContain('в списке «не писать» навсегда');
    expect(await db.outreachReplies.openReply(company.id, SELLER, time())).toBeUndefined();
    const [words] = await db.sql<{ left: number }[]>`
      select count(*)::int as left from outreach_client_texts t
      join outreach_letters l on l.id = t.letter_id where l.company_id = ${company.id}
    `;
    expect(words?.left).toBe(0);
  });

  it('asks whose letter it is when it came by itself, and drops the rest of a long one', async () => {
    await nobodyWaits();
    const owner = chat();
    await owner.send('Yes please, send the review');
    expect(said(owner)).toBe('unknown command');

    const first = await replied(10);
    const second = await replied(5);
    await owner.send('todo');
    expect(said(owner)).toBe('unknown command');
    await owner.send('Yes please, send the review');
    expect(said(owner)).toBe('✍️ Это письмо клиента? От какой компании?');
    expect(owner.buttons().every((data) => Buffer.byteLength(data) <= 64)).toBe(true);
    expect(labels(owner.last()?.keyboard)).toEqual([
      `${first.code} · кровля`,
      `${second.code} · кровля`,
      'Это не письмо клиента',
    ]);
    expect(await press(owner, second.code)).toContain(`✍️ ${second.code}: читаю письмо клиента.`);
    expect((await openOf(second)).written).toBe(false);
    expect(await answersOf(first)).toEqual([]);

    await owner.send('Yes please, send the review');
    expect(await press(owner, 'Это не письмо клиента')).toContain('Ничего не изменено.');

    // A second letter of the same client replaces the draft of the first one.
    const old = await openOf(second);
    await paste(owner, second, `Sorry, one more thing. ${'word '.repeat(900)}`);
    expect(said(owner)).toContain('Письмо очень длинное — прочитаю только начало.');
    expect((await openOf(second)).letterId).not.toBe(old.letterId);
    const messages = owner.messages.length;
    await owner.send('and the rest of the same long letter');
    expect(owner.messages).toHaveLength(messages);
    clockMs += MINUTE_MS;
    await owner.send('Yes please, send the review');
    expect(said(owner)).toContain('От какой компании?');
  });

  it('gives every ready line with a copy button, without AI', async () => {
    const company = await replied();
    const owner = chat();
    await owner.send(`/reply ${company.code}`);
    await press(owner, 'Готовые строки');
    const list = owner.last();
    expect(owner.buttons(list)).toHaveLength(REPLY_KNOWLEDGE.length);
    expect(owner.buttons(list).every((data) => Buffer.byteLength(data) <= 64)).toBe(true);
    for (const entry of REPLY_KNOWLEDGE) {
      const line = entry.line({ companyCode: company.code, offerKind: 'fixes' });
      await owner.press(owner.button(entry.title, list));
      expect(said(owner)).toContain(line);
      expect(owner.copied()).toEqual([line]);
    }
    expect(await press(owner, 'Готовые строки')).toContain('О чём спросил клиент?');
  });

  it('opens no window while nobody would write', async () => {
    const company = await replied();
    const control = async (): Promise<SystemControl> =>
      (await db.repositories.systemControls.getById(AUTOMATION_CONTROL_ID)) ?? expect.unreachable();
    const context = { actor: OWNER, at: time() };
    await db.repositories.systemControls.update(
      pauseSystem(await control(), 'тест', context),
      OWNER,
    );
    const owner = chat();
    await owner.send(`/reply ${company.code}`);
    expect(await press(owner, 'Подготовить ответ')).toContain('⏸ Автоматика на паузе');
    await owner.send(WORDS);
    // Without the window the bot asks whose letter it is.
    expect(said(owner)).toContain('От какой компании?');
    await expect(reminders().runOnce()).resolves.toBe(0);
    await db.repositories.systemControls.update(resumeSystem(await control(), context), OWNER);
  });
});

describe('reminders of clients who wait (D-086)', () => {
  it('reminds after an hour and after two, once each, and never at night', async () => {
    await nobodyWaits();
    const company = await replied(59);
    await expect(reminders().runOnce()).resolves.toBe(0);
    clockMs += 2 * MINUTE_MS;
    await expect(reminders().runOnce()).resolves.toBe(1);
    await expect(reminders().runOnce()).resolves.toBe(0);
    expect(delivered[0]?.text).toBe(`⏰ ${company.code} · кровля: клиент ждёт ответа 1 ч 1 мин.`);
    expect(labels(delivered[0]?.keyboard)).toEqual([
      '✍️ Подготовить ответ',
      '📚 Готовые строки',
      '✅ Ответил клиенту',
      `💬 ${company.code}`,
    ]);

    clockMs += HOUR_MS;
    await expect(reminders().runOnce()).resolves.toBe(1);
    expect(delivered[1]?.text).toContain(
      `🔴 ${company.code} · кровля: клиент ждёт ответа уже 2 ч 1 мин.`,
    );

    // Marked late in the evening: silence until nine in the morning (Kyiv), then one message.
    clockMs = Date.parse('2027-01-06T19:30:00.000Z');
    const late = await replied();
    for (const at of ['2027-01-06T21:00:00.000Z', '2027-01-07T06:59:00.000Z']) {
      clockMs = Date.parse(at);
      await expect(reminders().runOnce()).resolves.toBe(0);
    }
    clockMs = Date.parse('2027-01-07T07:00:00.000Z');
    await expect(reminders().runOnce()).resolves.toBe(1);
    expect(delivered.at(-1)?.text).toContain(`🔴 ${late.code}`);
    expect(delivered).toHaveLength(3);
  });

  it('asks to look into the mailbox once an hour of a quiet evening of letters', async () => {
    await nobodyWaits();
    // Thursday 7 January, 18:05 in Kyiv; a letter of the last two weeks has gone out.
    clockMs = Date.parse('2027-01-07T16:05:00.000Z');
    await expect(reminders().runOnce()).resolves.toBe(1);
    await expect(reminders().runOnce()).resolves.toBe(0);
    expect(delivered[0]?.text).toContain('📬 Загляните в почту писем');

    // The owner works in the bot: no reminder within the hour.
    clockMs = Date.parse('2027-01-07T16:40:00.000Z');
    await chat().send('/reply');
    clockMs = Date.parse('2027-01-07T17:20:00.000Z');
    await expect(reminders().runOnce()).resolves.toBe(0);
    clockMs = Date.parse('2027-01-07T18:20:00.000Z');
    await expect(reminders().runOnce()).resolves.toBe(1);
    // Not on a weekend and not before the clients' day.
    clockMs = Date.parse('2027-01-08T10:05:00.000Z');
    await expect(reminders().runOnce()).resolves.toBe(0);
    clockMs = Date.parse('2027-01-09T16:05:00.000Z');
    await expect(reminders().runOnce()).resolves.toBe(0);
  });
});
