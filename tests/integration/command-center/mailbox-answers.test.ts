import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FailedPress, LetterText } from '@roi-dealer/database';
import { toTimestamp, type OutreachLetter } from '@roi-dealer/domain';
import { registerPrincipal } from '../../support/database.js';
import { AGENT, OWNER, SYSTEM } from '../../support/domain.js';
import {
  BOT_SELLER,
  labels,
  press,
  said,
  startMailBot,
  type BotChat,
  type MailBot,
} from '../../support/mail-bot.js';
import { MINUTE, type Connected, type MailBench } from '../../support/mail-desk.js';

/*
 * The answer to a client from the bot (phase 44, step 2b-4; ADR-0031, option B): the client's letter
 * comes to the chat by itself, the answer leaves by one button in the same conversation, and only
 * the text the person read. The model's part is played by hand.
 */

const REPLY_WRITER = { type: 'agent', id: 'reply-writer' } as const;
const DRAFT: LetterText = {
  body: 'Hi Mike,\n\nThank you for writing back.\n\nWhich service should people see first?',
  note: { intent: 'interested', topics: ['gift'], unknown: ['Do you also fix sprinklers?'] },
};
const SIGNED = 'John Smith\nWeb consultant, AI Zone\naizone.pro\n123 Main St';

let bot: MailBot;
let bench: MailBench;
let owner: BotChat;
let box: Connected;

beforeAll(async () => {
  // Tuesday, 10:00 in New York, 17:00 in Kyiv.
  bot = await startMailBot('2027-01-05T15:00:00.000Z');
  bench = bot.bench;
  owner = bot.chat();
  box = await bench.connected();
  await bot.workerRuns(true);
});

afterAll(async () => {
  await bot.close();
});

/** A company got our letter and wrote back; the bot told it. */
async function arrived(record: string, words: string) {
  const letter = await bench.written(record, box);
  bench.pass(20 * MINUTE);
  bench.answer(box, record, words);
  await bench.look();
  const company = await bench.companyNow(letter);
  return { letter, company, told: await bot.tell() };
}
const openAnswer = async (letter: OutreachLetter) =>
  (await bench.db.outreachReplies.openReply(letter.companyId, BOT_SELLER, bench.time())) ??
  expect.unreachable();
const answers = async (letter: OutreachLetter) =>
  (await bench.lettersOf(letter))
    .filter((item) => item.kind === 'answer')
    .map((item) => item.status);

/** What the worker does with the press about this company: a draft, or none. */
async function modelAnswers(letter: OutreachLetter, result: LetterText | FailedPress = DRAFT) {
  const { letterId } = await openAnswer(letter);
  const requests = await bench.db.outreachReplies.asked(50, AGENT, bench.time());
  const asked = requests.find((item) => item.letterId === letterId) ?? expect.unreachable();
  const author = { provider: 'anthropic', model: 'claude-haiku-5-5', taskVersion: 1 } as const;
  if ('body' in result) {
    await bench.db.transaction((scope) =>
      scope.outreachVariants.written(asked.id, { author, text: result }, AGENT, bench.time()),
    );
  } else {
    await bench.db.outreachVariants.failed(asked.id, result, AGENT, bench.time());
  }
}
/** The card of the draft. */
const openDraft = async (letter: OutreachLetter): Promise<string> => {
  await owner.press(`or:d:${letter.companyId}`);
  return said(owner);
};
/** What the client got, the last. */
const received = (record: string) =>
  bench.google
    .sent(box.address)
    .filter((item) => (item.headers['To'] ?? '').includes(`@${record}.`))
    .at(-1);

describe('the letter of a client comes to the chat by itself', () => {
  it('with their words, what to do now, and when the draft of an answer comes', async () => {
    const { company, letter, told } = await arrived(
      'says-yes',
      'Sure, send it over.\nMy cell is (813) 555-0142\n\nOn Tue, Jan 5, 2027 John Smith wrote:\n> Hi there,',
    );
    expect(told).toHaveLength(1);
    const card = told[0]?.text ?? '';
    expect(card).toContain(`💬 ${company.code} ответила · Sunny Roofing says-yes`);
    expect(card).toContain('кровля · Tampa, FL · ждёт 5 мин');
    expect(card).toContain('Sure, send it over.\nMy cell is [phone]\n');
    expect(card).not.toContain('Hi there,');
    // The agent that writes the drafts has no access yet.
    expect(card).toContain('«Черновики ответов клиентам» ждёт вашего «да» в /decisions');
    expect(labels(told[0])).toEqual([
      '✏️ Написать самому',
      '📚 Готовые строки',
      '🙅 Не интересно',
      '🚫 Не пишите',
      `💬 ${company.code}`,
    ]);

    await registerPrincipal(bench.db, REPLY_WRITER);
    const second = await arrived('asks-price', 'How much is it?');
    expect(second.told[0]?.text).toContain('✍️ Черновик ответа пришлю сюда через минуту-две.');

    // Nobody kept their words in the results of the bot's commands or in its log.
    const stored = await bench.db.sql<{ result: unknown }[]>`
      select result from idempotency_keys where key like 'mailbox-news-%'
    `;
    expect(JSON.stringify(stored)).not.toMatch(/Sure|How much/);
    expect(JSON.stringify(bot.records)).not.toMatch(/Sure|How much|says-yes/);

    // Whoever answered from Gmail meanwhile hears it, and the draft is gone.
    const thread = bench.google
      .sent(box.address)
      .find((item) => item.headers['To']?.includes('asks-price'));
    bench.google.sendByHand(box.address, {
      to: 'bob@asks-price.example',
      subject: 'Re: Your site on phones',
      text: 'It is free.',
      threadId: thread?.threadId ?? expect.unreachable(),
    });
    await bench.look();
    const [byHand] = await bot.tell();
    expect(byHand?.text).toContain(
      `✅ ${second.company.code}: вижу ваш ответ в Gmail, отметил сам. Черновик удалён.`,
    );
    expect((await bench.companyNow(second.letter)).status).toBe('contacted');
    expect((await bench.companyNow(letter)).status).toBe('replied');
  });

  it('is not told when the seller has marked it already', async () => {
    const letter = await bench.written('marked-first', box);
    bench.answer(box, 'marked-first', 'We are fine, thanks.');
    await bench.look();
    const { code } = await bench.companyNow(letter);
    await owner.send(`/reply ${code}`);
    await press(owner, 'Не интересно');
    await press(owner, 'Да');
    expect(await bot.tell()).toEqual([]);
  });
});

describe('the answer leaves by one button', () => {
  it('in the same conversation, signed, and then reminds of the promised gift', async () => {
    const { company, letter } = await arrived('sends-it', 'Sounds good, send it over. Mike');
    await modelAnswers(letter);
    const card = await openDraft(letter);
    expect(card).toContain(`✉️ Ответ для ${company.code} · кровля · Tampa, FL`);
    expect(card).toContain('❓ В базе нет ответа, допишите сами: «Do you also fix sprinklers?»');
    expect(card).toContain('🎁 Обещаем разбор и картинки за один рабочий день: когда ответ уйдёт,');
    expect(card).toContain(`Which service should people see first?`);
    expect(card).toContain(SIGNED);
    expect(card).not.toContain('Скопируйте');
    expect(labels(owner.last()).slice(0, 4)).toEqual([
      '✉️ Отправить клиенту',
      '✏️ Изменить',
      '🙅 Не отвечать',
      '🤖 Спросить другую AI',
    ]);
    expect(owner.buttons().every((data) => data.length <= 64)).toBe(true);

    expect(await press(owner, 'Отправить клиенту')).toContain(
      `✉️ Отправить ответ ${company.code} с M-01? Уйдёт сразу, в той же переписке.`,
    );
    expect(await press(owner, 'Да, отправить')).toBe(
      `📤 ${company.code}: ответ уходит с M-01. Напишу, когда уйдёт.`,
    );
    // «Следующее дело» does not bring this company again, and nobody marks the answer by hand.
    await owner.send('/day');
    expect(said(owner)).not.toContain(company.code);
    await owner.send(`/reply ${company.code}`);
    expect(said(owner)).toContain('📤 Ваш ответ одобрен и уходит сам.');

    bench.pass(3_000);
    await bench.desk.runOnce();
    const sent = received('sends-it');
    expect(sent?.headers['To']).toContain('bob@sends-it.example');
    expect(sent?.text).toContain('Which service should people see first?');
    expect(sent?.text).toContain(SIGNED);
    expect(sent?.threadId).toBe(
      bench.google.sent(box.address).find((item) => item.headers['To']?.includes('info@sends-it'))
        ?.threadId,
    );
    const [left] = await bot.tell();
    expect(left?.text).toContain(`✅ ${company.code}: ответ ушёл с M-01.`);
    expect(left?.text).toContain(
      `🎁 Обещали подарок? Разбор сайта — кнопкой ниже. Картинки — напишите Claude: «подарок для ${company.code}, сайт https://www.sends-it.example/».`,
    );
    expect(labels(left)).toEqual([
      '🎁 Подготовить разбор',
      `💬 ${company.code}`,
      '▶️ Следующее дело',
    ]);
    expect(await answers(letter)).toEqual(['sent']);
    // The words of the client and of the answer are gone; both are in Gmail.
    const texts = await bench.db.sql<{ count: number }[]>`
      select (select count(*) from outreach_client_texts c join outreach_letters l on l.id = c.letter_id
              where l.company_id = ${letter.companyId})::int
           + (select count(*) from outreach_letter_texts t join outreach_letters l on l.id = t.letter_id
              where l.company_id = ${letter.companyId} and l.kind = 'answer')::int as count
    `;
    expect(texts[0]?.count).toBe(0);
  });

  it('in the seller’s own words: a corrected draft says what was wrong', async () => {
    const { company, letter } = await arrived('own-words', 'Do you do gutters?');
    await modelAnswers(letter);
    await openDraft(letter);
    const old = owner.button('Отправить клиенту');
    await press(owner, 'Изменить');
    // The words alone, to copy, then the invitation.
    expect(owner.messages.at(-2)?.text).toBe(DRAFT.body);
    expect(said(owner)).toContain(
      `✏️ ${company.code}: пришлите ответ клиенту следующим сообщением`,
    );
    await owner.send('Привет, Майк');
    expect(said(owner)).toContain('пришлите ответ на английском');
    await owner.send('Hi Mike,\n\nYes, gutters too.\n\nJohn Smith\nWeb consultant, AI Zone');
    expect(said(owner)).toContain('что было не так в прежнем тексте?');
    await press(owner, 'неверные факты');
    expect(owner.messages.at(-2)?.text).toBe('✅ Ваш текст стоит в ответе.');
    const card = said(owner);
    expect(card).toContain('Yes, gutters too.');
    expect(card.match(/John Smith/g)).toHaveLength(1);
    const [byModel] = await bench.db.outreachResults.editStats('answer', OWNER);
    expect(byModel).toMatchObject({
      taskVersion: 1,
      changed: 1,
      reasons: [{ reason: 'facts', count: 1 }],
    });

    // The button of the first card would send words that are not there any more.
    await owner.press(old);
    expect(owner.messages.at(-2)?.text).toContain('Текст ответа с тех пор сменился');
    expect(said(owner)).toContain('Yes, gutters too.');
    await press(owner, 'Отправить клиенту');
    await press(owner, 'Да, отправить');
    await bench.desk.runOnce();
    expect(received('own-words')?.text).toMatch(/^Hi Mike,\n\nYes, gutters too\.\n\n/);
    await bot.tell();
  });

  it('without AI at all: the seller writes at once, and the late draft is not brought', async () => {
    const { letter, told } = await arrived('no-waiting', 'Call me?');
    await press(owner, 'Написать самому', told[0]);
    await owner.send('Hi,\n\nHappy to help by email: what should we look at first?');
    expect(said(owner)).toContain('what should we look at first?');
    expect(await bench.db.outreachReplies.asked(50, AGENT, bench.time())).not.toContainEqual(
      expect.objectContaining({ letterId: (await openAnswer(letter)).letterId }),
    );
    await press(owner, 'Отправить клиенту');
    await press(owner, 'Да, отправить');

    // Until it leaves the answer can be taken back; then it is on the card again.
    await press(owner, 'Вернуть');
    await press(owner, '↩️ Вернуть');
    expect(owner.messages.at(-2)?.text).toContain('↩️ Вернул: письмо не уйдёт');
    expect(said(owner)).toContain('what should we look at first?');
    await bench.desk.runOnce();
    expect(await answers(letter)).toEqual(['draft']);
    await press(owner, 'Отправить клиенту');
    await press(owner, 'Да, отправить');
    const { keyboard = [] } = owner.last() ?? {};
    await bench.desk.runOnce();
    expect(await answers(letter)).toEqual(['sent']);
    await press(owner, 'Вернуть', { text: '', keyboard });
    await press(owner, '↩️ Вернуть');
    expect(said(owner)).toBe('Вернуть нельзя: письмо уже ушло.');
    await bot.tell();
  });

  it('or not at all: «Не отвечать» clears the company until it writes again', async () => {
    const { company, letter } = await arrived('no-answer', 'Thanks, got it.');
    await modelAnswers(letter);
    await openDraft(letter);
    expect(await press(owner, 'Не отвечать')).toContain(`🙅 Не отвечать ${company.code}?`);
    expect(await press(owner, 'Не отвечать')).toBe(
      '🙅 Не отвечаем. Напишут снова — карточка придёт снова.',
    );
    expect(await answers(letter)).toEqual(['cancelled']);
    expect((await bench.companyNow(letter)).status).toBe('contacted');
    const kept = await bench.db.sql<{ count: number }[]>`
      select count(*)::int as count from outreach_client_texts c
      join outreach_letters l on l.id = c.letter_id where l.company_id = ${letter.companyId}
    `;
    expect(kept[0]?.count).toBe(0);
    // The buttons of the old card know it.
    await owner.press(`or:w:${letter.companyId}`);
    expect(said(owner)).toBe('Компания уже не ждёт ответа. Напишут снова — придёт новая карточка.');

    bench.answer(box, 'no-answer', 'One more thing: do you do ads?');
    await bench.look();
    expect((await bot.tell())[0]?.text).toContain('One more thing: do you do ads?');
  });

  it('by hand while the mailbox is not connected, as before', async () => {
    const { company, letter } = await arrived('by-hand', 'Yes please.');
    await modelAnswers(letter);
    await bot.workerRuns(false);
    await openDraft(letter);
    expect(owner.messages.at(-2)?.text).toContain('Which service should people see first?');
    expect(said(owner)).toContain('⏸ У службы worker нет настроек Gmail');
    expect(said(owner)).toContain('Скопируйте сообщение выше');
    expect(labels(owner.last())).toContain('✅ Ответил клиенту');
    expect(labels(owner.last())).not.toContain('✉️ Отправить клиенту');
    await bot.workerRuns(true);
    expect(company.code).toMatch(/^P-/);
  });
});

describe('/outreach: what companies answer and how fast we do (step 2b-4)', () => {
  it('counts every company once by the last reading of its letter', async () => {
    bench.pass(MINUTE);
    const kinds = await bench.db.outreachResults.answerKinds(
      { from: toTimestamp(new Date(bench.now() - 24 * 60 * MINUTE)), to: bench.time() },
      SYSTEM,
    );
    const byKind = Object.fromEntries(kinds.map(({ kind, companies }) => [kind, companies]));
    // `sends-it`, `own-words`, `no-answer` and `by-hand` were read as interested by the model,
    // `marked-first` was marked by the seller.
    expect(byKind).toEqual({ interested: 4, not_interested: 1 });
    await owner.send('/outreach');
    expect(said(owner)).toContain('  что отвечают: интересно 4 · отказ 1');
    expect(said(owner)).toMatch(/ {2}⏱ за час ответили \d+ из \d+, обычно через \d+ мин/);
  });
});
