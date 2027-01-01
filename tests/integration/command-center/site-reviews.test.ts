import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createCommandCenter,
  createSiteReviewAnswers,
  createSiteReviewsFlow,
  ownerActor,
  type ChatMessage,
  type CommandCenter,
} from '@roi-dealer/command-center';
import type { Database, LetterAuthor } from '@roi-dealer/database';
import {
  toTimestamp,
  type Company,
  type OutreachMailbox,
  type SiteReview,
} from '@roi-dealer/domain';
import { switchModuleIn } from '@roi-dealer/modules';
import { SITE_CHECK_MODULE_KEY, SITE_ROBOT } from '@roi-dealer/outreach';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { AGENT, OWNER } from '../../support/domain.js';
import { addMailbox, addReplied, OPEN_DATA } from '../../support/letters.js';
import { createCapturingLogger } from '../../support/logger.js';
import { ownerRouter, ROUTER_OWNER_ID } from '../../support/owner-router.js';

/*
 * «🎁 Подготовить разбор» in the bot (phase 44, step 3a) through the real router: the button, the
 * confirmation, the card for the seller, the text for the client and another AI. The worker's part
 * is played by hand.
 */

const SELLER = ownerActor(ROUTER_OWNER_ID);
const SITE_REVIEWER = { type: 'agent', id: 'site-reviewer' } as const;
const T0 = Date.parse('2027-01-06T15:00:00.000Z');
let clockMs = T0;
const time = (minutes = 0) => toTimestamp(new Date(clockMs + minutes * 60_000));
const HAIKU: LetterAuthor = { provider: 'anthropic', model: 'claude-haiku-5-5', taskVersion: 1 };
const GPT: LetterAuthor = { provider: 'openai', model: 'gpt-5.4-mini', taskVersion: 1 };
const REVIEW: SiteReview = {
  findings: [{ code: 'not_mobile' }, { code: 'missing_alt', count: 12 }, { code: 'no_booking' }],
  strengths: [
    {
      quote: 'We photograph every step of the job',
      text: 'You show people the work at every step.',
      ru: 'Показывают каждый этап работы.',
    },
  ],
  observations: [
    {
      quote: 'Lorem ipsum dolor sit amet',
      seen: 'Visitors read filler text on your home page.',
      why: 'It makes the page look unfinished.',
      fix: 'Replace it with two sentences about your services.',
      ru: 'Остался текст-заглушка.',
    },
  ],
  additions: [],
};

let test: TestDatabase;
let db: Database;
let center: CommandCenter;
let mailbox: OutreachMailbox;
const { logger } = createCapturingLogger('bot');
let delivered: ChatMessage[] = [];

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
  mailbox = await addMailbox(db, SELLER, time(-48 * 60));
});

afterAll(async () => {
  await center.stopDigest();
  await test.drop();
});

beforeEach(() => {
  delivered = [];
  clockMs = T0;
});

const chat = () => ownerRouter({ logger, commands: center.commands, callbacks: center.callbacks });
type Chat = ReturnType<typeof chat>;
const said = (owner: Chat): string => owner.last()?.text ?? '';
const press = async (owner: Chat, label: string): Promise<string> => {
  await owner.press(owner.button(label));
  return said(owner);
};
const labels = (message: ChatMessage | undefined): string[] =>
  (message?.keyboard ?? []).flat().map((button) => button.text);
const dataOf = (message: ChatMessage | undefined, label: string): string =>
  message?.keyboard.flat().find((button) => button.text.includes(label))?.callback_data ??
  expect.unreachable();

const answers = (deliver?: () => Promise<void>) =>
  createSiteReviewAnswers({
    database: db,
    logger,
    answerMessage: createSiteReviewsFlow({
      database: db,
      now: () => time(),
      seller: ownerActor,
    }).answerMessage,
    deliver:
      deliver ??
      ((text, keyboard = []) => {
        delivered.push({ text, keyboard });
        return Promise.resolve();
      }),
    now: () => clockMs,
  });

async function replied(): Promise<Company> {
  const company = await addReplied(db, { seller: SELLER, mailbox, at: time(-10) });
  await db.companies.saveContact(
    { companyId: company.id, business: 'Sunny Roofing', site: 'https://sunny.example/' },
    OWNER,
    time(-10),
  );
  return company;
}
const requestOf = async (company: Company): Promise<number> =>
  (await db.siteReviews.asked(50, AGENT)).find((item) => item.companyId === company.id)?.id ??
  expect.unreachable();
const modelWrites = async (company: Company, author?: LetterAuthor): Promise<void> => {
  const id = await requestOf(company);
  await db.transaction((scope) =>
    scope.siteReviews.written(id, { author, review: REVIEW }, AGENT, time(5)),
  );
};

describe('the review of a client’s site in the bot (step 3a)', () => {
  it('asks first, brings a card to check and gives the client’s text alone', async () => {
    const company = await replied();
    const owner = chat();
    await owner.send(`/reply ${company.code}`);
    expect(said(owner)).toContain('Разбор сайта — кнопкой ниже');
    expect(await press(owner, 'Подготовить разбор')).toContain('не дороже $0.08');
    expect((await db.siteReviews.of(company.id, SELLER)).waiting).toBe(false);
    // The worker's agents have no access yet, and the seller is told so.
    expect(await press(owner, 'Да, подготовить')).toContain('/decisions');
    expect((await db.siteReviews.of(company.id, SELLER)).waiting).toBe(true);
    await owner.send(`/reply ${company.code}`);
    expect(await press(owner, 'Подготовить разбор')).toContain('уже готовится');

    await modelWrites(company, HAIKU);
    // A failed delivery is tried again, a delivered one is not.
    await expect(answers(() => Promise.reject(new Error('down'))).runOnce()).rejects.toThrow();
    expect(await answers().runOnce()).toBe(1);
    expect(await answers().runOnce()).toBe(0);
    const [card] = delivered;
    expect(card?.text).toContain(`🎁 Разбор для ${company.code} · Sunny Roofing`);
    expect(card?.text).toContain('🤖 Написала Claude Haiku 5.5 · инструкция 1');
    expect(card?.text).toContain('https://sunny.example/');
    expect(card?.text).toContain('1. Робот: не для телефона → правки сайта, from $149');
    expect(card?.text).toContain('картинки без подписи (12)');
    expect(card?.text).toContain('На сайте: «Lorem ipsum dolor sit amet»');
    expect(card?.text).toContain('онлайн-запись');

    await owner.press(dataOf(card, 'Текст для клиента'));
    const [text, hint] = owner.messages.slice(-2);
    expect(text?.text).toMatch(
      /^Website review for Sunny Roofing\nPrepared by John Smith, AI Zone/,
    );
    expect(text?.text).not.toMatch(/[а-яё]/i);
    expect(hint?.text).toContain('бот сам разбор не шлёт');

    await owner.send(`/reply ${company.code}`);
    expect(await press(owner, 'Разбор готов')).toBe(card?.text);
  });

  it('asks another AI, shows «Было → стало» and keeps the first review', async () => {
    for (const actor of [SITE_REVIEWER, SITE_ROBOT]) await registerPrincipal(db, actor);
    const company = await replied();
    const owner = chat();
    await owner.send(`/reply ${company.code}`);
    await press(owner, 'Подготовить разбор');
    expect(await press(owner, 'Да, подготовить')).toContain('Готовлю разбор');
    await modelWrites(company, HAIKU);
    await answers().runOnce();
    await owner.press(dataOf(delivered[0], 'Спросить другую AI'));
    expect(said(owner)).toContain('Сейчас разбор: Claude Haiku 5.5. Он останется.');
    await press(owner, 'Да, спросить');
    await modelWrites(company, GPT);
    await answers().runOnce();
    const card = delivered.at(-1);
    expect(card?.text).toContain('🤖 Было: Claude Haiku 5.5 → стало: GPT-5.4 mini');
    await owner.press(dataOf(card, 'Прежний: Claude Haiku 5.5'));
    expect(said(owner)).toContain('Вариант 1 из 2: Claude Haiku 5.5');
  });

  it('says plainly why there is no review', async () => {
    const company = await replied();
    await db.siteReviews.ask(company.id, SELLER, time());
    await db.siteReviews.failed(await requestOf(company), { failure: 'blocked' }, AGENT, time(1));
    await answers().runOnce();
    expect(delivered[0]?.text).toContain('просит роботов его не читать');
    expect(labels(delivered[0])).toEqual([`💬 ${company.code}`]);

    await db.siteReviews.ask(company.id, SELLER, time(2));
    await modelWrites(company);
    await answers().runOnce();
    expect(delivered[1]?.text).toContain('🤖 Без AI: только то, что нашёл робот');
  });

  it('does not take a press while the robot is switched off, nor an old button', async () => {
    const company = await replied();
    const owner = chat();
    const turn = (on: boolean) =>
      db.transaction((scope) =>
        switchModuleIn(scope, { moduleKey: SITE_CHECK_MODULE_KEY, on, actor: OWNER, at: time() }),
      );
    await turn(false);
    await owner.send(`/reply ${company.code}`);
    expect(await press(owner, 'Подготовить разбор')).toContain('Робот проверки сайтов выключен');
    await turn(true);
    await owner.send(`/reply ${company.code}`);
    await press(owner, 'Подготовить разбор');
    const yes = owner.button('Да, подготовить');
    clockMs += 60 * 60_000;
    await owner.press(yes);
    expect(said(owner)).toContain('Кнопка устарела');
    await owner.press('sr:v:999999');
    expect(said(owner)).toContain('Разбора уже нет');
  });
});
