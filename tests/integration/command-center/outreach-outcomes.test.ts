import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCommandCenter,
  createDecisionCardNotifier,
  outreachWeekLines,
  ownerActor,
  type CommandCenter,
} from '@roi-dealer/command-center';
import type { Database } from '@roi-dealer/database';
import {
  clientIdSchema,
  companyCode,
  companyIdSchema,
  createCompany,
  createMailbox,
  draftLetter,
  introVariant,
  mailboxCode,
  moveCompany,
  outreachLetterIdSchema,
  outreachMailboxIdSchema,
  sendLetter,
  toTimestamp,
  type Company,
  type CompanyId,
  type IntroVariant,
  type OutreachLetter,
  type OutreachMailbox,
} from '@roi-dealer/domain';
import { FIRST_LETTER_TEMPLATE, followUpBody, outreachMaterial } from '@roi-dealer/outreach';
import { uuidv7 } from '@roi-dealer/shared';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { OWNER } from '../../support/domain.js';
import { createCapturingLogger } from '../../support/logger.js';
import { ownerRouter, ROUTER_OWNER_ID } from '../../support/owner-router.js';

/*
 * What a company answered (phase 44 part 2b, step 2b-3b) through the real router of the bot: /reply
 * finds the company of a sent letter and marks its answer, /deal makes the client and the work at
 * the price from code, /outreach and the Monday lines show the numbers, and a niche with too few
 * replies is told once. Every mark stops the chain; a refusal deletes the address for good.
 */

const SELLER = ownerActor(ROUTER_OWNER_ID);
const OPEN_DATA = { type: 'integration', id: 'source:overture-places' } as const;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
// Tuesday 5 January 2027, 15:00 UTC = 10:00 in Tampa.
const T0 = Date.parse('2027-01-05T15:00:00.000Z');
let clockMs = T0;
const time = (ms = clockMs) => toTimestamp(new Date(ms));

/** The second letter of a chain, written by code. */
const SECOND_BODY = followUpBody(
  2,
  outreachMaterial({
    company: 'Sunny Roofing',
    niche: 'roofing',
    area: 'tampa-fl',
    description: '',
    findings: [{ code: 'no_https' }],
    note: '',
    bookingLead: false,
  }),
);

let test: TestDatabase;
let db: Database;
let center: CommandCenter;
const { logger, records } = createCapturingLogger('bot');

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

const chat = () =>
  ownerRouter({
    logger,
    commands: center.commands,
    callbacks: center.callbacks,
    text: center.text,
  });
type Chat = ReturnType<typeof chat>;

async function mailbox(): Promise<OutreachMailbox> {
  const box = createMailbox(
    { code: mailboxCode(await db.repositories.outreachMailboxes.nextNumber()), seller: SELLER },
    { id: outreachMailboxIdSchema.parse(uuidv7()), actor: OWNER, at: time(T0 - DAY_MS) },
  );
  await db.repositories.outreachMailboxes.insert(box);
  return box;
}

interface Written {
  readonly company: Company;
  readonly first: OutreachLetter;
  readonly second: OutreachLetter;
}

/** A company whose first letter went out from `box`; its second one waits in the queue. */
async function written(
  box: OutreachMailbox,
  record: string,
  options: { readonly variant?: IntroVariant; readonly email?: string } = {},
): Promise<Written> {
  const at = time();
  // The introductory price depends on the code: take the next code that has the wanted one.
  let number = await db.repositories.companies.nextNumber();
  while (options.variant !== undefined && introVariant(companyCode(number)) !== options.variant) {
    number += 1;
  }
  const code = companyCode(number);
  let company = createCompany(
    { code, niche: 'roofing', area: 'tampa-fl', source: 'overture-places', sourceRecord: record },
    { id: companyIdSchema.parse(uuidv7()), actor: OPEN_DATA, at },
  );
  await db.repositories.companies.insert(company);
  await db.companies.saveContact(
    {
      companyId: company.id,
      business: `Sunny Roofing ${record}`,
      site: `https://www.${record}.example/`,
      phone: '+18135550100',
      email: options.email ?? `info@${record}.example`,
      emailSource: 'site',
    },
    OPEN_DATA,
    at,
  );
  for (const status of ['checked', 'queued', 'contacted'] as const) {
    company = moveCompany(company, status, { actor: SELLER, at });
    await db.repositories.companies.update(company, SELLER);
  }
  const letter = (step: 1 | 2): OutreachLetter =>
    draftLetter(
      {
        companyId: company.id,
        seller: SELLER,
        kind: 'chain',
        step,
        template: step === 1 ? FIRST_LETTER_TEMPLATE : 'chain-1',
        offerKind: 'fixes',
        introVariant: introVariant(company.code),
        dueOn: step === 1 ? '2027-01-05' : '2027-01-08',
      },
      { id: outreachLetterIdSchema.parse(uuidv7()), actor: SELLER, at },
    );
  const draft = letter(1);
  await db.repositories.outreachLetters.insert(draft);
  const first = sendLetter(draft, box, { actor: SELLER, at });
  await db.repositories.outreachLetters.update(first, SELLER);
  const second = letter(2);
  await db.repositories.outreachLetters.insert(second);
  await db.outreach.saveLetterText(second.id, { body: SECOND_BODY }, SELLER, at);
  return { company, first, second };
}

/** Presses the button with this label's action on the last message. */
async function press(owner: Chat, action: string): Promise<string> {
  await owner.press(
    owner.buttons().find((data) => data.startsWith(`oo:${action}:`)) ?? expect.unreachable(),
  );
  return owner.last()?.text ?? '';
}

/** Opens the company, presses the mark and confirms it; returns the bot's answer. */
async function mark(owner: Chat, code: string, action: string): Promise<string> {
  await owner.send(`/reply ${code}`);
  await press(owner, action);
  return press(owner, 'y');
}

const statusOf = async (id: CompanyId) => (await db.repositories.companies.getById(id))?.status;
const letterStatus = async (letter: OutreachLetter) =>
  (await db.repositories.outreachLetters.getById(letter.id))?.status;

describe('what a company answered (phase 44 part 2b, step 2b-3b)', () => {
  it('finds the company by its address, site, code or name, and only a written one', async () => {
    const box = await mailbox();
    const owner = chat();
    await owner.send('/reply');
    expect(owner.last()?.text).toContain('Никто не ждёт вашего ответа.');

    const { company } = await written(box, 'find-a');
    await written(box, 'find-b');
    for (const words of [
      'info@find-a.example',
      'John <owner@find-a.example>',
      'https://find-a.example/contact',
      company.code,
      'roofing find-a',
    ]) {
      await owner.send(`/reply ${words}`);
      expect(owner.last()?.text).toContain(`💬 ${company.code} · Sunny Roofing find-a`);
    }
    const card = owner.last()?.text ?? '';
    expect(card).toContain('кровля · Tampa, FL · написали');
    expect(card).toContain(`Письмо 1 из 3 ушло 05.01.2027 с ${box.code}`);
    // The card names the company, never its address, phone or site.
    expect(card).not.toMatch(/@|\+1813|\.example/);
    expect(owner.buttons().map((data) => data.split(':')[1])).toEqual([
      'r',
      'd',
      'b',
      'i',
      's',
      'p',
    ]);
    expect(owner.buttons().every((data) => data.length <= 64)).toBe(true);

    await owner.send('/reply Sunny Roofing');
    expect(owner.last()?.text).toContain('Нашлось несколько');
    expect(owner.buttons()).toHaveLength(2);
    expect(await press(owner, 'v')).toContain('Sunny Roofing find-');

    await owner.send('/reply info@nobody.example');
    expect(owner.last()?.text).toContain('Не нашёл такой компании среди ваших писем.');
    await owner.send('/reply gmail.com');
    expect(owner.last()?.text).toContain('её почту, сайт, код или название');
  });

  it('marks an answer: the chain stops, the wait is counted, my answer ends it', async () => {
    const box = await mailbox();
    const { company, second } = await written(box, 'answer-a');
    const owner = chat();
    await owner.send(`/reply ${company.code}`);
    const stale = owner.buttons().find((data) => data.startsWith('oo:i:')) ?? '';
    expect(await press(owner, 'r')).toContain('человек, а не автоответ?');
    const yes = owner.buttons().find((data) => data.startsWith('oo:y:')) ?? '';
    const said = await press(owner, 'y');
    expect(said).toContain(`💬 ${company.code}: ответили. Других писем цепочки не будет.`);
    // The next step (step 2b-3c): the bot waits for the client's letter.
    expect(said).toContain('пришлите сюда письмо клиента следующим сообщением');
    expect(await statusOf(company.id)).toBe('replied');
    expect(await letterStatus(second)).toBe('cancelled');
    // The result carries the next step: the draft and the ready lines, then the marks.
    expect(owner.buttons().map((data) => data.split(':').slice(0, 2).join(':'))).toEqual([
      'or:p',
      'or:l',
      'oo:a',
      'oo:d',
      'oo:i',
      'oo:s',
      'oo:p',
    ]);

    // The same question pressed again changes nothing; a button of the old card shows the new one.
    await owner.press(yes);
    expect(owner.last()?.text).toContain('Карточка устарела');
    await owner.press(stale);
    expect(owner.last()?.text).toContain('Ждёт вашего ответа 0 мин.');
    expect(owner.last()?.text).toContain(
      `«подарок для ${company.code}, сайт https://www.answer-a.example/»`,
    );
    expect(await statusOf(company.id)).toBe('replied');

    clockMs += 70 * MINUTE_MS;
    await owner.send('/reply');
    expect(owner.last()?.text).toContain('💬 Ждут вашего ответа: 1');
    expect(owner.last()?.text).toContain(
      `⏰ ${company.code} · Sunny Roofing answer-a · 1 ч 10 мин`,
    );
    await press(owner, 'v');
    await press(owner, 'a');
    expect(await press(owner, 'y')).toContain(`✅ ${company.code}: вы ответили через 1 ч 10 мин.`);
    expect(await statusOf(company.id)).toBe('contacted');
    const letters = await db.repositories.outreachLetters.listByCompany(company.id);
    expect(letters.find((letter) => letter.kind === 'answer')).toMatchObject({
      status: 'sent',
      template: 'reply',
      mailboxId: box.id,
      seller: SELLER,
    });

    // They write again: the same buttons.
    expect(await press(owner, 'v')).toContain('написали');
    await press(owner, 'r');
    await press(owner, 'y');
    expect(await statusOf(company.id)).toBe('replied');
    clockMs = T0;
  });

  it('takes «not interested» as the end of the chain, and an answer after it as a new talk', async () => {
    const box = await mailbox();
    const { company, second } = await written(box, 'no-a');
    const owner = chat();
    expect(await mark(owner, company.code, 'i')).toContain('не интересно. Больше не пишем.');
    expect(await statusOf(company.id)).toBe('lost');
    expect(await letterStatus(second)).toBe('cancelled');
    // Nothing more about this company: only «Следующее дело».
    expect(owner.buttons()).toEqual(['dy:n']);

    expect(await mark(owner, company.code, 'r')).toContain('ответили');
    expect(await statusOf(company.id)).toBe('replied');
  });

  it('deletes the address for good after «do not write», with every company that has it', async () => {
    const box = await mailbox();
    const { company, second } = await written(box, 'stop-a', { email: 'info@stop.example' });
    const twin = await written(box, 'stop-b', { email: 'info@stop.example' });
    const owner = chat();
    await owner.send(`/reply ${company.code}`);
    expect(await press(owner, 's')).toContain('Вернуть нельзя.');
    expect(await press(owner, 'y')).toContain('в списке «не писать» навсегда');
    expect(await statusOf(company.id)).toBe('do_not_contact');
    expect(await letterStatus(second)).toBe('cancelled');
    expect(await db.companies.contact(company.id, OWNER)).toBeUndefined();
    expect(await db.companies.contact(twin.company.id, OWNER)).toBeUndefined();
    // The twin's draft went with its contact: it never stands in the way of the queue.
    const queue = await db.outreach.queue(SELLER, '2027-01-08', 100, SELLER);
    expect(queue.map((item) => item.companyId)).not.toContain(twin.company.id);
    expect(await db.outreach.waitingDrafts(SELLER, '2027-01-08', SELLER)).toBe(queue.length);
    expect(await db.clients.refused('INFO@stop.example', OWNER)).toBe(true);

    // Nothing more may be marked for it.
    await owner.send(`/reply ${company.code}`);
    expect(owner.last()?.text).toContain('Просила не писать: адрес удалён');
    expect(owner.buttons()).toEqual([]);
  });

  it('pauses the mailbox at the second returned letter and at any complaint', async () => {
    const box = await mailbox();
    const one = await written(box, 'back-a');
    const two = await written(box, 'back-b');
    const owner = chat();
    expect(await mark(owner, one.company.code, 'b')).toBe(
      `↩️ ${one.company.code}: письмо вернулось, этот адрес больше не берём.`,
    );
    expect(await letterStatus(one.first)).toBe('bounced');
    expect(await statusOf(one.company.id)).toBe('lost');
    expect(await letterStatus(one.second)).toBe('cancelled');
    expect(await mark(owner, two.company.code, 'b')).toContain(`⛔ ${box.code} на паузе`);
    const paused = await db.repositories.outreachMailboxes.getById(box.id);
    expect(paused).toMatchObject({ status: 'paused', pauseReason: 'bounces' });

    const other = await mailbox();
    const angry = await written(other, 'spam-a');
    const text = await mark(owner, angry.company.code, 'p');
    expect(text).toContain('жалоба записана');
    expect(text).toContain(`⛔ ${other.code} на паузе`);
    expect(await letterStatus(angry.first)).toBe('complained');
    expect(await statusOf(angry.company.id)).toBe('do_not_contact');
    expect(await db.clients.refused('info@spam-a.example', OWNER)).toBe(true);
    expect(await db.repositories.outreachMailboxes.getById(other.id)).toMatchObject({
      status: 'paused',
      pauseReason: 'complaint',
    });
    const history = await db.events.history({ type: 'outreach_mailbox', id: other.id });
    expect(history.at(-1)?.actor).toEqual({ type: 'system', id: 'outreach-guard' });
  });

  it('makes a client with the first job at the price of the letter', async () => {
    const box = await mailbox();
    const { company, second } = await written(box, 'deal-a', { variant: 'fixed' });
    const owner = chat();
    await owner.send(`/reply ${company.code}`);
    expect(await press(owner, 'd')).toContain('на сколько договорились за первую работу?');
    expect(owner.buttons().map((data) => data.split(':').at(-1))).toEqual(['14900']);
    expect(await press(owner, 'm')).toContain(
      'Первая работа: до 3 исправлений на сайте — $149, предоплата 50 % — $74.50',
    );
    const done = await press(owner, 'y');
    const code = /клиент (C-\d{4})/.exec(done)?.[1] ?? '';
    expect(done).toContain(`🤝 ${company.code} → клиент ${code}.`);
    expect(await statusOf(company.id)).toBe('won');
    expect(await letterStatus(second)).toBe('cancelled');

    const client = await db.repositories.clients.getByCode(code);
    expect(client).toMatchObject({
      status: 'won',
      vertical: 'кровля',
      market: 'US',
      channel: 'direct',
    });
    const id = clientIdSchema.parse(client?.id);
    expect(await db.clients.contact(id, OWNER)).toMatchObject({
      business: 'Sunny Roofing deal-a',
      email: 'info@deal-a.example',
      phone: '+18135550100',
      source: 'public_site',
    });
    expect(await db.repositories.engagements.listByClients([id])).toMatchObject([
      {
        package: 'Первая работа: до 3 исправлений на сайте',
        priceCents: 14_900,
        status: 'proposed',
      },
    ]);
    await owner.send(`/reply ${company.code}`);
    expect(owner.last()?.text).toContain(`Это уже клиент ${code}`);
    expect(owner.buttons()).toEqual([]);
  });

  it('writes a thank-you for the gift as finished work, and offers the first job (D-105)', async () => {
    const box = await mailbox();
    const { company } = await written(box, 'deal-gift', { variant: 'fixed' });
    const owner = chat();
    await owner.send(`/deal ${company.code} подарок 10`);
    expect(owner.last()?.text).toContain('от $20');
    await owner.send(`/deal ${company.code} подарок 40`);
    expect(owner.last()?.text).toContain('$40, сразу вся сумма');
    const done = await press(owner, 'y');
    const code = /клиент (C-\d{4})/.exec(done)?.[1] ?? '';
    expect(done).toContain(`/income <сумма> прямой ${code} разбор и картинки`);
    expect(done).toContain('To start: fixing up to 3 of the issues from the review, for $149.');
    expect(done).toContain(`/work ${code} <цена> первая работа`);
    expect(await statusOf(company.id)).toBe('won');
    const client = await db.repositories.clients.getByCode(code);
    expect(await db.repositories.engagements.listByClients([client?.id ?? ''])).toMatchObject([
      { package: 'Разбор сайта и 5 картинок, оплата по желанию', priceCents: 4_000 },
    ]);
  });

  it('writes a set of services with /deal and keeps the test of two prices', async () => {
    const box = await mailbox();
    const fair = await written(box, 'deal-b', { variant: 'pay_what_you_want' });
    const fixed = await written(box, 'deal-c', { variant: 'fixed' });
    const owner = chat();

    await owner.send(`/deal ${fair.company.code}`);
    expect(owner.buttons().map((data) => data.split(':').at(-1))).toEqual([
      '4900',
      '7900',
      '9900',
      '14900',
    ]);
    await owner.send(`/deal ${fair.company.code} первая 30`);
    expect(owner.last()?.text).toContain('от $49');
    await owner.send(`/deal ${fair.company.code} первая 85`);
    expect(await press(owner, 'y')).toContain('→ клиент C-');

    await owner.send(`/deal ${fixed.company.code} первая 85`);
    expect(owner.last()?.text).toContain('ровно $149');
    await owner.send(`/deal ${fixed.company.code} сайт 499, запись, старт 49, скидка 15`);
    // More than a seller may give: the owner sees it and may still confirm.
    expect(owner.last()?.text).toContain('⚠️ Скидка выше предела продавца');
    await owner.send(`/deal ${fixed.company.code} сайт 499, запись, старт 49, скидка 5`);
    const code = /клиент (C-\d{4})/.exec(await press(owner, 'y'))?.[1] ?? '';
    const client = await db.repositories.clients.getByCode(code);
    const works = await db.repositories.engagements.listByClients([client?.id ?? '']);
    expect(works.map((work) => work.priceCents).sort((a, b) => a - b)).toEqual([3_430, 52_360]);

    await owner.send('/deal P-999999 первая 149');
    expect(owner.last()?.text).toBe('P-999999: ваших писем этой компании нет.');
    await owner.send('/deal');
    expect(owner.last()?.text).toContain('🤝 Первая работа: /deal');
  });

  it('marks an answer right on the card of a later letter', async () => {
    const box = await mailbox();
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
    const { company } = await written(box, 'queue-a');
    clockMs = T0 + 3 * DAY_MS;
    const owner = chat();
    await owner.send('/queue');
    for (let turn = 0; turn < 9 && !(owner.last()?.text ?? '').includes(company.code); turn += 1) {
      await owner.press(
        owner.buttons().find((data) => data.startsWith('oq:n:')) ?? expect.unreachable(),
      );
    }
    expect(owner.last()?.text).toContain('Сначала посмотрите, нет ли там ответа.');
    const answered = owner.buttons().find((data) => data.startsWith('oo:v:')) ?? '';
    await owner.press(answered);
    expect(owner.last()?.text).toContain(`💬 ${company.code} · Sunny Roofing queue-a`);
    clockMs = T0;
  });

  it('shows the numbers to the owner: /outreach, the week, and logs no names', async () => {
    const owner = chat();
    await owner.send('/outreach');
    const text = owner.last()?.text ?? '';
    expect(text).toContain('📊 Письма компаниям · 05.01.2027');
    expect(text).toContain('сделки 4');
    expect(text).toContain('вернулось 2');
    expect(text).toContain('жалобы 1');
    expect(text).toMatch(/• M-0\d: на паузе \(возвраты писем\)/);
    expect(text).toMatch(/• M-0\d: на паузе \(жалоба на спам\)/);
    expect(text).toMatch(/• кровля: \d+ → \d+ \(\d+(?:,\d)? %\) → \d+ → 4/);
    expect(text).toContain('Первая работа — две цены');
    expect(text.length).toBeLessThan(4_096);
    expect(text).not.toMatch(/Sunny|@|\.example|\+1813/);

    const lines = await outreachWeekLines(db, clockMs);
    expect(lines[0]).toMatch(
      /^✉️ Письма недели: отправлено \d+, ответили \d+, сделки 4 → \/outreach$/,
    );
    expect(lines[1]).toBe('✏️ Правки недели: писем никто не менял.');
    expect(lines[2]).toContain('postmaster.google.com');
    const logged = JSON.stringify(records);
    expect(logged).not.toMatch(/Sunny|\.example|\+1813/);
    // The journal of commands is never deleted, so no contact may stand in its results.
    const stored = await db.sql<{ result: unknown }[]>`select result from idempotency_keys`;
    expect(stored.length).toBeGreaterThan(5);
    expect(JSON.stringify(stored)).not.toMatch(/Sunny|\.example|\+1813/);
  });

  it('tells about a niche with too few replies once per 300 companies', async () => {
    let finished = 310;
    const delivered: string[] = [];
    const notifier = createDecisionCardNotifier({
      database: {
        ...db,
        outreach: {
          ...db.outreach,
          replyStats: () =>
            Promise.resolve([
              { niche: 'roofing', template: 'write-outreach@2', finished, replied: 3 },
              { niche: 'hvac', template: 'write-outreach@2', finished: 100, replied: 0 },
            ]),
        },
      },
      deliver: (message) => {
        delivered.push(message);
        return Promise.resolve();
      },
      logger,
      now: () => clockMs,
    });
    await notifier.runOnce();
    await notifier.runOnce();
    const alarms = delivered.filter((message) => message.startsWith('🔔 Мало ответов'));
    expect(alarms).toHaveLength(2);
    expect(alarms[0]).toContain('ниша «кровля»');
    expect(alarms[1]).toContain('письмо, версия 2');

    finished = 620;
    await notifier.runOnce();
    expect(delivered.filter((message) => message.includes('ниша «кровля»'))).toHaveLength(2);
  });
});
