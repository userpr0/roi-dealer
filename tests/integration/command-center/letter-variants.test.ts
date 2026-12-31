import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createCommandCenter,
  createLetterAnswers,
  createOutreachQueueFlow,
  openLetterButton,
  ownerActor,
  type CommandCenter,
} from '@roi-dealer/command-center';
import type { Database, LetterAuthor, LetterText } from '@roi-dealer/database';
import {
  ASKS_PER_LETTER,
  AUTOMATION_CONTROL_ID,
  pauseSystem,
  resumeSystem,
  toTimestamp,
  type OutreachLetter,
  type SystemControl,
  type VariantFailure,
} from '@roi-dealer/domain';
import type { InlineKeyboard } from '@roi-dealer/telegram';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { AGENT, OWNER } from '../../support/domain.js';
import { addCompany, addLetter, addMailbox, OPEN_DATA } from '../../support/letters.js';
import { createCapturingLogger } from '../../support/logger.js';
import { ownerRouter, ROUTER_OWNER_ID } from '../../support/owner-router.js';

/*
 * «Спросить другую AI» in the bot (D-109): the card names who wrote the letter, a press asks
 * another model, its variant comes to the chat once with «Было → стало», any variant can be taken
 * back, and the letter that left is the one the person saw.
 */

const SELLER = ownerActor(ROUTER_OWNER_ID);
// Tuesday 5 January 2027, 10:00 in Tampa.
const T0 = Date.parse('2027-01-05T15:00:00.000Z');
const time = (minutes = 0) => toTimestamp(new Date(T0 + minutes * 60_000));

const HAIKU: LetterAuthor = { provider: 'anthropic', model: 'claude-haiku-5-5', taskVersion: 3 };
const GPT: LetterAuthor = { provider: 'openai', model: 'gpt-5.4-mini', taskVersion: 3 };
const FLASH: LetterAuthor = {
  provider: 'google',
  model: 'gemini-3.1-flash-lite',
  taskVersion: 3,
};

/** A letter the code accepts, about its own company. */
const words = (name: string, seen: string): LetterText => ({
  subject: `${name}: ${seen}`,
  body: `Hi there,\n\nOn the website of ${name} I noticed one thing, ${seen}.\n\nMay I send you a short review with what to change, and five pictures made for your business?`,
});

let test: TestDatabase;
let db: Database;
let center: CommandCenter;
const { logger, records } = createCapturingLogger('bot');
/** What the loop brought to the owner's chat. */
let delivered: { text: string; keyboard: InlineKeyboard }[] = [];
let telegramFails = false;

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  await registerPrincipal(db, OPEN_DATA);
  center = createCommandCenter({
    database: db,
    logger,
    deliverDigest: () => Promise.resolve(),
    now: () => T0,
    resolveMx,
  });
  await db.outreach.saveSender(
    SELLER,
    {
      name: 'John Smith',
      role: 'Web consultant',
      company: 'AI Zone',
      postalAddress: '123 Main St, Suite 4, Tampa, FL 33602',
    },
    SELLER,
    time(),
  );
  await addMailbox(db, SELLER, time(-60));
});

afterAll(async () => {
  await center.stopDigest();
  await test.drop();
});

beforeEach(() => {
  delivered = [];
  telegramFails = false;
});

const resolveMx = (domain: string) => Promise.resolve([{ exchange: `mx.${domain}`, priority: 10 }]);
const chat = () => ownerRouter({ logger, commands: center.commands, callbacks: center.callbacks });
type Chat = ReturnType<typeof chat>;

const answers = () =>
  createLetterAnswers({
    database: db,
    logger,
    letterCard: createOutreachQueueFlow({
      database: db,
      now: () => time(),
      seller: ownerActor,
      resolveMx,
    }).letterCard,
    openButton: openLetterButton,
    answerMessages: () => Promise.reject(new Error('no answers to clients here')),
    deliver: (text, keyboard = []) => {
      if (telegramFails) return Promise.reject(new Error('telegram is down'));
      delivered.push({ text, keyboard });
      return Promise.resolve();
    },
    now: () => T0,
  });

let companies = 0;

/** A first letter in the owner's queue, written by Claude. */
async function drafted(): Promise<{ letter: OutreachLetter; name: string; code: string }> {
  companies += 1;
  const name = `Roofers ${'abcdefghij'.charAt(companies)}`;
  const company = await addCompany(db, SELLER, time());
  await db.companies.saveContact(
    {
      companyId: company.id,
      business: name,
      site: `https://roofers-${String(companies)}.example/`,
      email: `info@roofers-${String(companies)}.example`,
      emailSource: 'site',
    },
    OWNER,
    time(),
  );
  const letter = await addLetter(db, company.id, { seller: SELLER, draftedAt: time(-30) });
  await db.outreach.saveLetterText(letter.id, words(name, 'the first screen'), AGENT, time());
  await db.outreachVariants.recordFirst(letter.id, HAIKU, AGENT, time(-30));
  return { letter, name, code: company.code };
}

/** What the worker does with the press that waits. */
async function modelWrites(author: LetterAuthor, text: LetterText): Promise<void> {
  const [request] = await db.outreachVariants.asked(1, AGENT);
  await db.transaction((scope) =>
    scope.outreachVariants.written(request?.id ?? -1, { author, text }, AGENT, time(1)),
  );
}

async function modelFails(failure: VariantFailure, author?: LetterAuthor): Promise<void> {
  const [request] = await db.outreachVariants.asked(1, AGENT);
  await db.outreachVariants.failed(request?.id ?? -1, { failure, author }, AGENT, time(1));
}

const button = (owner: Chat, prefix: string): string =>
  owner.buttons().find((data) => data.startsWith(prefix)) ?? expect.unreachable();

/** «Спросить другую AI» on the letter's card and «yes»; returns the bot's words. */
async function askAnother(owner: Chat, letter: OutreachLetter): Promise<string> {
  await owner.press(openLetterButton(letter.id));
  await owner.press(button(owner, 'oq:m:'));
  await owner.press(button(owner, 'oq:y:'));
  return owner.last()?.text ?? '';
}

const flat = (keyboard: InlineKeyboard) =>
  keyboard.flat().flatMap((item) => item.callback_data ?? []);
const textNow = (letter: OutreachLetter) => db.outreach.letterText(letter.id, OWNER);

describe('«Спросить другую AI» in the queue of letters (D-109)', () => {
  it('names who wrote the letter, asks another model and brings its variant once', async () => {
    const { letter, name, code } = await drafted();
    const owner = chat();
    await owner.press(openLetterButton(letter.id));
    expect(owner.last()?.text).toContain('🤖 Написала Claude Haiku 5.5 · инструкция 3');
    expect(owner.buttons().every((data) => Buffer.byteLength(data) <= 64)).toBe(true);
    const oldAddress = button(owner, 'oq:a:');

    await owner.press(button(owner, 'oq:m:'));
    const question = owner.last()?.text ?? '';
    expect(question).toContain(`🤖 Спросить другую AI о письме ${code}?`);
    expect(question).toContain('Сейчас его автор — Claude Haiku 5.5 · инструкция 3.');
    expect(question).toContain(`Попыток осталось: ${String(ASKS_PER_LETTER)}.`);
    // Nothing is asked before «yes».
    expect(await db.outreachVariants.anyAsked('chain')).toBe(false);
    await owner.press(button(owner, 'oq:y:'));
    expect(owner.last()?.text).toContain('🤖 Спросил.');

    await owner.press(openLetterButton(letter.id));
    expect(owner.last()?.text).toContain('⏳ Другая AI уже пишет свой вариант');
    expect(owner.buttons().some((data) => data.startsWith('oq:m:'))).toBe(false);

    const second = words(name, 'the phone number');
    await modelWrites(GPT, second);
    telegramFails = true;
    await expect(answers().runOnce()).rejects.toThrow('telegram is down');
    telegramFails = false;
    await expect(answers().runOnce()).resolves.toBe(1);
    await expect(answers().runOnce()).resolves.toBe(0);
    const [card] = delivered;
    expect(card?.text).toContain('🤖 Было: Claude Haiku 5.5 → стало: GPT-5.4 mini · инструкция 3');
    expect(card?.text).toContain(`Тема: ${second.subject ?? ''}`);
    expect(card?.text).toContain('Письмо 1 из 3\n');
    expect(flat(card?.keyboard ?? [])).toEqual(
      expect.arrayContaining([`oq:a:${letter.id}:2`, `oq:u:${letter.id}:1`, `oq:m:${letter.id}:1`]),
    );
    // The words of a letter stay in its own tables: neither in the commands nor in the logs.
    const stored = await db.sql<{ result: unknown }[]>`
      select result from idempotency_keys where command = 'outreach.letter_answer'
    `;
    expect(stored.map((row) => row.result)).toEqual([{ sentAt: time() }]);
    expect(JSON.stringify(records)).not.toContain(name);

    // The card of the first variant is old now: its address button opens no address.
    await owner.press(oldAddress);
    expect(owner.last()?.text).toContain('🤖 Текст письма с тех пор сменился:');
    expect(owner.last()?.text).toContain(`Тема: ${second.subject ?? ''}`);
    expect(owner.last()?.text).not.toContain('📮');
  });

  it('shows every step, takes any variant back and stops after three presses', async () => {
    const { letter, name } = await drafted();
    const owner = chat();
    await askAnother(owner, letter);
    await modelWrites(GPT, words(name, 'the phone number'));
    await askAnother(owner, letter);
    await modelWrites(FLASH, words(name, 'the booking form'));
    await answers().runOnce();
    expect(delivered).toHaveLength(2);
    expect(delivered[1]?.text).toContain(
      '🤖 Было: Claude Haiku 5.5 → GPT-5.4 mini → стало: Gemini 3.1 Flash-Lite · инструкция 3',
    );

    await owner.press(openLetterButton(letter.id));
    await owner.press(`oq:u:${letter.id}:1`);
    expect(owner.last()?.text).toContain('вариант Claude Haiku 5.5 · инструкция 3?');
    expect(owner.last()?.text).toContain('Нынешний (Gemini 3.1 Flash-Lite) останется');
    await owner.press(button(owner, 'oq:y:'));
    expect(owner.messages.at(-2)?.text).toBe('↩️ Вернул. Письмо — ниже.');
    expect(owner.last()?.text).toContain('🤖 Вариант 1 из 3: Claude Haiku 5.5 · инструкция 3');
    expect(await textNow(letter)).toEqual(words(name, 'the first screen'));
    expect(owner.buttons()).toEqual(
      expect.arrayContaining([`oq:u:${letter.id}:2`, `oq:u:${letter.id}:3`]),
    );

    // The third press: the letter of the last model did not pass the checks.
    await askAnother(owner, letter);
    await modelFails('rejected', { ...GPT, model: 'gpt-5.5' });
    await answers().runOnce();
    expect(delivered.at(-1)?.text).toContain('GPT-5.5 написала письмо, но проверка его не приняла');
    expect(flat(delivered.at(-1)?.keyboard ?? [])).toEqual([openLetterButton(letter.id)]);
    await owner.press(openLetterButton(letter.id));
    expect(owner.buttons().some((data) => data.startsWith('oq:m:'))).toBe(false);
    await owner.press(`oq:m:${letter.id}:1`);
    expect(owner.last()?.text).toContain('Другие AI уже ответили 3 раза.');
    expect(await db.outreachVariants.anyAsked('chain')).toBe(false);
  });

  it('records the letter that left, even when another variant came after the address', async () => {
    const { letter, name } = await drafted();
    const owner = chat();
    await owner.press(openLetterButton(letter.id));
    await askAnother(owner, letter);
    await owner.press(`oq:a:${letter.id}:1`);
    expect(owner.last()?.text).toContain('📮 info@');
    const sentButton = button(owner, 'oq:s:');
    await modelWrites(GPT, words(name, 'the phone number'));
    await owner.press(sentButton);
    await owner.press(button(owner, 'oq:y:'));
    expect(owner.last()?.text).toContain('✅ Отмечено.');

    expect((await db.repositories.outreachLetters.getById(letter.id))?.status).toBe('sent');
    expect(await textNow(letter)).toEqual(words(name, 'the first screen'));
    const rows = await db.sql<{ number: number }[]>`
      select number from outreach_variants
      where letter_id = ${letter.id} and taken_at is not null
    `;
    expect(rows.map((row) => row.number)).toEqual([1]);
    const [left] = await db.sql<{ texts: number }[]>`
      select count(*)::int as texts from outreach_variant_texts where letter_id = ${letter.id}
    `;
    expect(left?.texts).toBe(0);
    await owner.press(openLetterButton(letter.id));
    expect(owner.last()?.text).toBe('Это письмо уже отмечено. Следующее — /queue.');
    // The variant nobody waits for any more is not sent to the chat.
    await expect(answers().runOnce()).resolves.toBe(0);
  });

  it('puts the person’s words into the variant they corrected', async () => {
    const { letter, name, code } = await drafted();
    const owner = chat();
    await askAnother(owner, letter);
    const own = words(name, 'the opening hours');
    await owner.send(`/edit ${code}\nSubject: ${own.subject ?? ''}\n${own.body}`);
    const reason = owner.buttons().find((data) => data.endsWith(':tone')) ?? expect.unreachable();
    const second = words(name, 'the phone number');
    await modelWrites(GPT, second);
    await owner.press(reason);
    expect(owner.last()?.text).toContain('✅ Текст сохранён');
    expect(await textNow(letter)).toEqual(own);
    expect((await db.outreachVariants.of(letter.id, SELLER)).current).toBe(1);
    expect(await db.outreachVariants.text(letter.id, 2, SELLER)).toEqual(second);

    // Another company got the subject of the second variant meanwhile: it does not come back.
    const other = await drafted();
    await db.outreach.saveLetterText(
      other.letter.id,
      { ...words(other.name, 'the first screen'), subject: second.subject },
      AGENT,
      time(),
    );
    await owner.press(`oq:u:${letter.id}:2`);
    await owner.press(button(owner, 'oq:y:'));
    expect(owner.messages.at(-2)?.text).toContain('другая компания уже получила такое же');
    expect(owner.messages.at(-2)?.text).toContain('тему письма');
    expect(await textNow(letter)).toEqual(own);
  });

  it('says at once that nobody would answer, and brings nothing while the system is paused', async () => {
    await answers().runOnce();
    const { letter, name } = await drafted();
    const owner = chat();
    await askAnother(owner, letter);
    await modelWrites(GPT, words(name, 'the phone number'));
    const control = async (): Promise<SystemControl> =>
      (await db.repositories.systemControls.getById(AUTOMATION_CONTROL_ID)) ?? expect.unreachable();
    await db.repositories.systemControls.update(
      pauseSystem(await control(), 'test', { actor: OWNER, at: time() }),
      OWNER,
    );
    await expect(answers().runOnce()).resolves.toBe(0);
    await owner.press(`oq:m:${letter.id}:1`);
    expect(owner.last()?.text).toBe(
      '⏸ Автоматика на паузе, AI сейчас не пишет. Включить — /resume.',
    );
    await db.repositories.systemControls.update(
      resumeSystem(await control(), { actor: OWNER, at: time() }),
      OWNER,
    );
    await expect(answers().runOnce()).resolves.toBe(1);
  });
});
