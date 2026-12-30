import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUTOMATION_CONTROL_ID,
  LETTER_PACE_SECONDS,
  pauseSystem,
  resumeSystem,
  type OutreachLetter,
  type OutreachMailbox,
} from '@roi-dealer/domain';
import { switchModuleIn } from '@roi-dealer/modules';
import { MAILBOX_MODULE_KEY } from '@roi-dealer/outreach';
import { OWNER, SYSTEM } from '../../support/domain.js';
import { addDrafted } from '../../support/letters.js';
import {
  BOT_SELLER,
  labels,
  press,
  said,
  startMailBot,
  type BotChat,
  type MailBot,
} from '../../support/mail-bot.js';
import { MINUTE, type MailBench } from '../../support/mail-desk.js';

/*
 * Mailboxes in the bot (phase 44, step 2b-4; ADR-0031, D-090), with the worker and a local Google
 * beside it: a person connects a mailbox by a link from the bot, a letter leaves by one button and
 * can be taken back until then, a pause and a disconnection give the approved letters back, and
 * nothing leaves that nobody approved.
 */

const ADDRESS = 'me@aizonehq.example';

let bot: MailBot;
let bench: MailBench;
let owner: BotChat;

beforeAll(async () => {
  // Tuesday, 10:00 in New York, 17:00 in Kyiv.
  bot = await startMailBot('2027-01-05T15:00:00.000Z');
  bench = bot.bench;
  owner = bot.chat();
});

afterAll(async () => {
  await bot.close();
});

const theMailbox = async (): Promise<OutreachMailbox> =>
  (await bench.db.repositories.outreachMailboxes.getByCode('M-01')) ?? expect.unreachable();
const drafted = (record: string) => addDrafted(bench.db, BOT_SELLER, bench.time(), { record });
const statusOf = async (letter: OutreachLetter) => (await bench.letterNow(letter.id)).status;
/** Letters at Google that this company got. */
const gone = (record: string) =>
  bench.google.sent(ADDRESS).filter((item) => (item.headers['To'] ?? '').includes(`@${record}.`));
/** The worker's next pass, when the pace of the mailbox lets a letter out. */
const pass = async (): Promise<void> => {
  bench.pass(LETTER_PACE_SECONDS * 1_000);
  await bench.desk.runOnce();
};
/** The card of a letter, out of its turn. */
const open = async (letter: OutreachLetter): Promise<string> => {
  await owner.press(`oq:l:${letter.id}`);
  return said(owner);
};
/** «Отправить с M-01», then «Да». */
const send = async (letter: OutreachLetter): Promise<string> => {
  await open(letter);
  await press(owner, 'Отправить с M-01');
  await press(owner, 'Да, отправить');
  return owner.messages.findLast((message) => message.edited)?.text ?? '';
};

async function killSwitch(paused: boolean): Promise<void> {
  const { systemControls } = bench.db.repositories;
  const control = (await systemControls.getById(AUTOMATION_CONTROL_ID)) ?? expect.unreachable();
  const doing = { actor: OWNER, at: bench.time() };
  await systemControls.update(
    paused ? pauseSystem(control, 'a check', doing) : resumeSystem(control, doing),
    OWNER,
  );
}
const mailModule = (on: boolean): Promise<boolean> =>
  bench.db.transaction((scope) =>
    switchModuleIn(scope, {
      moduleKey: MAILBOX_MODULE_KEY,
      on,
      actor: OWNER,
      at: bench.time(),
    }),
  );

describe('/mailbox: a mailbox is connected from the bot', () => {
  it('waits until the worker has our application at Google', async () => {
    await owner.send('/mailbox');
    expect(said(owner)).toContain('📫 Ящиков для писем нет.');
    await owner.send(`/mailbox add ${ADDRESS.toUpperCase()}`);
    expect(await press(owner, 'Добавить')).toContain('✅ Ящик M-01 добавлен');
    const list = await press(owner, 'Ящики');
    expect(list).toContain(`M-01 · ${ADDRESS} · работает · сегодня 0 из 10`);
    expect(list).toContain('сначала проект в Google Cloud — шаги в /todo');
    expect(labels(owner.last())).toEqual(['⏸ Пауза M-01']);
    // A button of an old message changes nothing.
    await owner.press(`mb:g:${(await theMailbox()).id}`);
    expect(said(owner)).toContain('сначала проект в Google Cloud');
    expect(await bench.db.mailboxes.signIns(SYSTEM)).toEqual([]);
  });

  it('brings a link of Google that works once, and refuses another account', async () => {
    await bot.workerRuns(true);
    await owner.send('/mailbox');
    const question = await press(owner, '🔗 Подключить M-01');
    expect(question).toContain(`🔗 Подключить M-01 (${ADDRESS})?`);
    expect(question).toContain('Остальную почту она не открывает.');
    expect(await press(owner, 'Подключить')).toContain('⏳ M-01: готовлю ссылку');
    // The worker makes the link, the bot brings it once.
    expect(await bot.tell()).toEqual([]);
    await bench.desk.runOnce();
    const [invitation, ...more] = await bot.tell();
    expect(more).toEqual([]);
    expect(invitation?.text).toContain(`1. Выберите ${ADDRESS}.`);
    const link = invitation?.keyboard[0]?.[0]?.url ?? '';
    expect(link).toMatch(/^https:\/\/accounts\.google\.com\//);
    expect(await bot.tell()).toEqual([]);

    expect(await bench.openLink(link, 'private@gmail.example')).toBe('returned');
    await bench.desk.runOnce();
    const [refused] = await bot.tell();
    expect(refused?.text).toBe(
      '⚠️ M-01 не подключён: вошли в другой ящик. Выберите на странице Google именно этот адрес.',
    );
    expect(await bench.openLink(link, ADDRESS)).toBe('unknown');

    await press(owner, 'Ещё раз', refused);
    await press(owner, 'Подключить');
    await bench.desk.runOnce();
    const [again] = await bot.tell();
    const second = again?.keyboard[0]?.[0]?.url ?? '';
    expect(second).not.toBe(link);
    expect(await bench.openLink(second, ADDRESS)).toBe('returned');
    await bench.desk.runOnce();
    const [connected] = await bot.tell();
    expect(connected?.text).toContain('✅ M-01 подключён.');
    expect(labels(connected)).toEqual(['▶️ Следующее дело']);

    // Neither the link nor a key is left in the results of the bot's commands or in its log.
    const stored = await bench.db.sql<{ result: unknown }[]>`
      select result from idempotency_keys where key like 'mailbox-news-%'
    `;
    expect(stored.length).toBeGreaterThanOrEqual(4);
    for (const { result } of stored) expect(Object.keys(result as object)).toEqual(['sentAt']);
    expect(JSON.stringify(bot.records)).not.toContain('accounts.google');
  });

  it('does not bring a link whose quarter of an hour is over', async () => {
    const { mailbox } = await bench.newMailbox();
    await bench.db.mailboxes.askSignIn(mailbox.id, BOT_SELLER, bench.time());
    await bench.desk.runOnce();
    bench.pass(16 * MINUTE);
    expect(await bot.tell()).toEqual([]);
    await bench.desk.runOnce();
    const [late] = await bot.tell();
    expect(late?.text).toContain('ссылка живёт 15 минут, она устарела');
  });

  it('shows a connected mailbox without the button to connect it', async () => {
    await owner.send('/mailbox');
    expect(said(owner)).toContain(`M-01 · ${ADDRESS} · работает · сегодня 0 из 10 · 🔗 подключён`);
    expect(labels(owner.last())).toEqual([
      '🔌 Отключить M-01',
      '⏸ Пауза M-01',
      '🔗 Подключить M-02',
      '⏸ Пауза M-02',
    ]);
    await owner.press(`mb:g:${(await theMailbox()).id}`);
    expect(said(owner)).toBe('🔗 M-01 уже подключён.');
    // The second mailbox is out of the way of the tests below.
    await press(owner, '⏸ Пауза M-02', {
      text: '',
      keyboard: owner.messages.at(-2)?.keyboard ?? [],
    });
    expect(await press(owner, 'Да')).toBe('⏸ M-02 на паузе.');
  });
});

describe('/queue: a letter leaves by one button', () => {
  it('goes from the connected mailbox, and nobody needs to see the address', async () => {
    const { letter, company } = await drafted('one-button');
    await owner.send('/queue');
    const card = said(owner);
    expect(card).toContain(company.code);
    expect(card).not.toContain('@');
    expect(labels(owner.last())).toContain('✉️ Отправить с M-01');
    expect(labels(owner.last())).not.toContain('📮 Адрес и отправка');
    expect(owner.buttons().every((data) => data.length <= 64)).toBe(true);

    const question = await press(owner, 'Отправить с M-01');
    expect(question).toContain(`✉️ Отправить письмо ${company.code} с M-01? Оно уйдёт сейчас.`);
    expect(await press(owner, 'Да, отправить')).toBe(`✅ ${company.code}: уйдёт сейчас, с M-01.`);
    expect(labels(owner.last())).toEqual(['↩️ Вернуть', '▶️ Следующее дело']);
    expect(await statusOf(letter)).toBe('approved');
    expect(gone('one-button')).toEqual([]);

    await pass();
    expect(await statusOf(letter)).toBe('sent');
    expect(gone('one-button').map((item) => item.headers['Subject'])).toEqual([
      'Your site on phones',
    ]);
    expect((await bench.companyNow(letter)).status).toBe('contacted');
    // A letter to a new company leaves in silence: only answers and troubles are told.
    expect(await bot.tell()).toEqual([]);
  });

  it('can be taken back until it leaves, and brings the next letter by itself', async () => {
    const { letter } = await drafted('comes-back');
    const { letter: next, company } = await drafted('comes-next');
    expect(await send(letter)).toContain('уйдёт');
    // The card of the next letter is already below.
    expect(said(owner)).toContain(company.code);
    expect(await open(letter)).toContain('уже одобрили: оно уйдёт само');

    await press(owner, 'Вернуть');
    expect(await press(owner, 'Вернуть')).toContain('↩️ Вернул: письмо не уйдёт');
    expect(await statusOf(letter)).toBe('draft');
    await pass();
    expect(gone('comes-back')).toEqual([]);

    await send(letter);
    const { keyboard = [] } = owner.messages.findLast((message) => message.edited) ?? {};
    await pass();
    expect(gone('comes-back')).toHaveLength(1);
    await press(owner, 'Вернуть', { text: '', keyboard });
    expect(await press(owner, 'Вернуть')).toBe('Вернуть нельзя: письмо уже ушло.');
    expect(await statusOf(next)).toBe('draft');
  });

  it('holds for exactly the text the person read', async () => {
    const { letter } = await drafted('other-words');
    const words = (body: string) =>
      bench.db.outreach.saveLetterText(
        letter.id,
        { subject: 'Your site on phones', body },
        BOT_SELLER,
        bench.time(),
      );
    await open(letter);
    const old = owner.button('Отправить с M-01');
    await words('Hi there,\n\nOther words.\n\nMay I send you a short review, and five pictures?');
    await owner.press(old);
    expect(said(owner)).toContain('🤖 Текст письма с тех пор сменился:');
    expect(said(owner)).toContain('Other words.');

    await press(owner, 'Отправить с M-01');
    await words('Hi there,\n\nThird words.\n\nMay I send you a short review, and five pictures?');
    expect(await press(owner, 'Да, отправить')).toBe(
      'Текст письма с тех пор сменился. Прочитайте новый.',
    );
    expect(await statusOf(letter)).toBe('draft');
    await pass();
    expect(gone('other-words')).toEqual([]);
  });

  it('does not start for a company whose domain takes no mail', async () => {
    const { letter } = await drafted('dead-domain');
    await open(letter);
    expect(await press(owner, 'Отправить с M-01')).toContain('нет почтового сервера');
    expect(labels(owner.last())).toEqual(['🗑 Не писать']);
    await press(owner, 'Не писать');
    expect(await press(owner, 'Да')).toContain('больше не пишем');
  });

  it('waits for the working hours of the companies when it is approved in the morning', async () => {
    // Wednesday, 11:00 in Kyiv, 4:00 in New York.
    bench.setTime('2027-01-06T09:00:00.000Z');
    const { letter, company } = await drafted('early-bird');
    await open(letter);
    expect(await press(owner, 'Отправить с M-01')).toContain(
      'Оно уйдёт сегодня с 15:00 по Киеву, когда у компаний рабочий день.',
    );
    expect(await press(owner, 'Да, отправить')).toBeDefined();
    await pass();
    expect(await statusOf(letter)).toBe('approved');
    await owner.send('/mailbox');
    expect(said(owner)).toContain('сегодня 0 из 10 · ждут отправки 1');
    await owner.send('/day');
    expect(said(owner)).toContain('✉️ Письма: 0 из 10, ждут отправки 1');
    expect(said(owner)).toContain('одобрите сейчас, уйдут в рабочие часы клиентов');
    // The bot reads this mailbox itself: nobody is asked to look into it.
    expect(said(owner)).not.toContain('бот пока не видит');

    bench.setTime('2027-01-06T13:00:00.000Z');
    await pass();
    expect(gone('early-bird')).toHaveLength(1);
    expect((await bench.companyNow(letter)).code).toBe(company.code);
  });

  it('takes no more approvals than the day of the mailbox has room for', async () => {
    // Thursday: nine letters wait, the mailbox may send ten in its first week.
    bench.setTime('2027-01-07T15:00:00.000Z');
    const mailbox = await theMailbox();
    const waiting = [];
    for (let index = 0; index < 9; index += 1) {
      const { letter } = await drafted(`fills-${String(index)}`);
      waiting.push(await bench.approve(letter, mailbox));
    }
    const { letter: tenth } = await drafted('fits-in');
    const { letter: eleventh } = await drafted('too-many');
    await open(eleventh);
    const old = owner.button('Отправить с M-01');
    expect(await send(tenth)).toContain('уйдёт примерно через 14 мин: письма идут по одному');

    expect(await open(eleventh)).toContain(
      '⛔ M-01: лимит писем на сегодня занят. Письмо подождёт в очереди.',
    );
    expect(labels(owner.last())).not.toContain('✉️ Отправить с M-01');
    await owner.press(old);
    expect(said(owner)).toContain('✋ Сейчас письмо само не уйдёт:');
    expect(await statusOf(eleventh)).toBe('draft');

    // One by one, a minute and a half between them, and never an eleventh.
    for (let index = 0; index < 12; index += 1) await pass();
    for (const letter of [...waiting, tenth]) expect(await statusOf(letter)).toBe('sent');
    expect(await statusOf(eleventh)).toBe('draft');
  });

  it('is sent by hand while the system stands still, and the bot says why', async () => {
    bench.setTime('2027-01-08T15:00:00.000Z');
    const { letter } = await drafted('by-hand');
    await mailModule(false);
    expect(await open(letter)).toContain('⏸ «Ящики писем» выключены');
    expect(labels(owner.last())).toContain('📮 Адрес и отправка');
    await owner.send('/mailbox');
    expect(said(owner)).toContain('Включить — /modules.');
    await mailModule(true);

    await killSwitch(true);
    expect(await open(letter)).toContain('⏸ Автоматика на паузе');
    expect(labels(owner.last())).toContain('📮 Адрес и отправка');
    const byHand = owner.button('Адрес и отправка');
    await killSwitch(false);

    // The system works again: the old button does not show the address any more.
    await owner.press(byHand);
    expect(said(owner)).toContain('🔗 Ящик подключён, адрес больше не нужен:');
    expect(said(owner)).not.toContain('@');
    expect(labels(owner.last())).toContain('✉️ Отправить с M-01');
  });
});

describe('the owner stops a mailbox', () => {
  it('pauses it: the approved letters are drafts again', async () => {
    const { letter } = await drafted('paused-box');
    await send(letter);
    await owner.send('/mailbox');
    const list = owner.last();
    expect(await press(owner, '⏸ Пауза M-01')).toContain('⏸ Поставить M-01 на паузу?');
    expect(await press(owner, 'Да')).toBe(
      '⏸ M-01 на паузе. Одобренные письма (1) снова в черновиках.',
    );
    expect(await statusOf(letter)).toBe('draft');
    expect(await open(letter)).toContain('⏸ M-01 на паузе: письмо подождёт в очереди.');

    // The buttons of the old list know another version of the mailbox.
    await press(owner, 'Отключить M-01', { text: '', keyboard: list?.keyboard ?? [] });
    expect(said(owner)).toContain('M-01 · me@aizonehq.example · на паузе: вами · 🔗 подключён');
    await press(owner, 'Снять паузу M-01');
    expect(await press(owner, 'Да')).toBe('▶️ M-01 снова работает.');
  });

  it('disconnects it: nothing leaves, nothing is read, the key at Google is taken back', async () => {
    const { letter } = await drafted('no-key');
    await send(letter);
    await owner.send('/mailbox');
    expect(await press(owner, 'Отключить M-01')).toContain('ключ у Google отзовётся');
    expect(await press(owner, 'Отключить')).toContain(
      '🔌 M-01 отключён: система больше не отправляет с него и не читает его. Одобренные письма (1) снова в черновиках.',
    );
    await pass();
    expect(bench.google.alive(ADDRESS)).toBe(false);
    expect(await bench.db.mailboxes.keys(SYSTEM)).toEqual([]);
    expect(gone('no-key')).toEqual([]);
    expect(await open(letter)).not.toContain('⏸');
    expect(labels(owner.last())).toContain('📮 Адрес и отправка');
    // The owner did it: there is nothing to tell them.
    expect(await bot.tell()).toEqual([]);
    await owner.send('/mailbox');
    expect(labels(owner.last())).toContain('🔗 Подключить M-01');
  });
});
