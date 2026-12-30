import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandCenter, ownerActor, type CommandCenter } from '@roi-dealer/command-center';
import type { Database } from '@roi-dealer/database';
import {
  ADDRESS_VIEWS_PER_DAY,
  chooseOffer,
  companyCode,
  companyIdSchema,
  createCompany,
  draftLetter,
  introOffer,
  introOfferLine,
  introVariant,
  lettersDay,
  moveCompany,
  nextStepDue,
  outreachLetterIdSchema,
  toTimestamp,
  type Company,
  type EditReason,
  type OutreachLetter,
  type SiteFinding,
} from '@roi-dealer/domain';
import {
  CHAIN_TEMPLATE,
  FIRST_LETTER_TEMPLATE,
  followUpBody,
  outreachMaterial,
  SITE_ROBOT,
  SITE_ROBOT_VERSION,
} from '@roi-dealer/outreach';
import { uuidv7 } from '@roi-dealer/shared';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { MEMBER, OWNER, SYSTEM } from '../../support/domain.js';
import { createCapturingLogger } from '../../support/logger.js';
import { ownerRouter, ROUTER_OWNER_ID } from '../../support/owner-router.js';

/*
 * The seller's queue of letters (phase 44 part 2b, step 2b-3) through the real router of the bot:
 * the signature and the mailbox first; a card composed by code; the address only at sending, after
 * the limits, `do_not_contact` and the mail server; «sent» drafts the next letter of the chain;
 * the seller's own words pass the code's check; «rewrite» and «do not write» stop the letter.
 */

/** The owner as the bot sees them: the Telegram account is the seller of the letters. */
const SELLER = ownerActor(ROUTER_OWNER_ID);
const DAY_MS = 86_400_000;
// Tuesday 5 January 2027, 15:00 UTC = 10:00 in Tampa.
const T0 = Date.parse('2027-01-05T15:00:00.000Z');
let clockMs = T0;
const time = (ms = clockMs) => toTimestamp(new Date(ms));
const TODAY = lettersDay(time(T0));

const FINDINGS: SiteFinding[] = [{ code: 'not_mobile' }, { code: 'no_https' }];
const SUBJECT = 'Your site on phones';
const BODY =
  'Hi there,\n\nI looked at your website: it is not set up for phone screens, and browsers mark it as not secure.\n\nMay I send you a short review with what to change, and five pictures made for your business?';
const SIGNATURE = [
  '/signature',
  'Name: John Smith',
  'Role: Web consultant',
  'Company: AI Zone',
  'Address: 123 Main St, Suite 4, Tampa, FL 33602',
  'Site: AIZone.pro',
].join('\n');

let test: TestDatabase;
let db: Database;
let center: CommandCenter;
const { logger } = createCapturingLogger('bot');
const lookups: string[] = [];

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  await registerPrincipal(db, { type: 'integration', id: 'source:overture-places' });
  await registerPrincipal(db, SITE_ROBOT);
  center = createCommandCenter({
    database: db,
    logger,
    deliverDigest: () => Promise.resolve(),
    now: () => clockMs,
    resolveMx: (domain) => {
      lookups.push(domain);
      return Promise.resolve(
        domain === 'dead.example' ? [] : [{ exchange: `mx.${domain}`, priority: 10 }],
      );
    },
  });
});

afterAll(async () => {
  await center.stopDigest();
  await test.drop();
});

const chat = () => ownerRouter({ logger, commands: center.commands, callbacks: center.callbacks });

/** A company the writer drafted a first letter for: checked, queued, with its first letter. */
async function draftedCompany(
  record: string,
  email: string,
  body = BODY,
): Promise<{
  company: Company;
  letter: OutreachLetter;
}> {
  const at = time(T0);
  const opener = { type: 'integration', id: 'source:overture-places' } as const;
  let company = createCompany(
    {
      code: companyCode(await db.repositories.companies.nextNumber()),
      niche: 'roofing',
      area: 'tampa-fl',
      source: 'overture-places',
      sourceRecord: record,
    },
    { id: companyIdSchema.parse(uuidv7()), actor: opener, at },
  );
  await db.repositories.companies.insert(company);
  await db.companies.saveContact(
    {
      companyId: company.id,
      business: `Sunny Roofing ${record}`,
      site: `https://${record}.example/`,
      email,
      emailSource: 'site',
    },
    OWNER,
    at,
  );
  await db.companies.recordCheck(
    {
      companyId: company.id,
      checkedAt: at,
      robotVersion: SITE_ROBOT_VERSION,
      pages: 2,
      findings: FINDINGS,
    },
    SITE_ROBOT,
  );
  for (const status of ['checked', 'queued'] as const) {
    const moved = moveCompany(company, status, { actor: OWNER, at });
    await db.repositories.companies.update(moved, OWNER);
    company = moved;
  }
  const letter = draftLetter(
    {
      companyId: company.id,
      seller: SELLER,
      kind: 'chain',
      step: 1,
      template: FIRST_LETTER_TEMPLATE,
      offerKind: chooseOffer(FINDINGS, { bookingLead: false }).kind,
      introVariant: introVariant(company.code),
      dueOn: TODAY,
      score: 10,
    },
    { id: outreachLetterIdSchema.parse(uuidv7()), actor: SYSTEM, at },
  );
  await db.repositories.outreachLetters.insert(letter);
  await db.outreach.saveLetterText(letter.id, { subject: SUBJECT, body }, SYSTEM, at);
  return { company, letter };
}

/** Presses the reason of a change on the last message: it confirms the change. */
async function pressReason(owner: ReturnType<typeof chat>, reason: EditReason): Promise<string> {
  await owner.press(
    owner.buttons().find((data) => data.startsWith('oq:r:') && data.endsWith(`:${reason}`)) ??
      expect.unreachable(),
  );
  return owner.last()?.text ?? '';
}

/** Presses the button whose data starts with `prefix` on the last message, then «yes». */
async function pressAndConfirm(owner: ReturnType<typeof chat>, prefix: string): Promise<string> {
  await owner.press(
    owner.buttons().find((data) => data.startsWith(prefix)) ?? expect.unreachable(),
  );
  await owner.press(
    owner.buttons().find((data) => data.startsWith('oq:y:')) ?? expect.unreachable(),
  );
  return owner.last()?.text ?? '';
}

/** Why letters were changed so far. */
const edits = async () =>
  (
    await db.outreachResults.editStats(
      'chain',
      { from: time(0), to: time(T0 + 30 * DAY_MS) },
      OWNER,
    )
  ).reasons;

describe('the seller’s queue of letters (phase 44 part 2b, step 2b-3)', () => {
  it('asks for the signature and a mailbox first, then shows the card composed by code', async () => {
    const { company } = await draftedCompany('roof-a', 'info@roof-a.example');
    const owner = chat();

    await owner.send('/queue');
    expect(owner.last()?.text).toContain('Сначала подпись писем.');

    await owner.send('/signature\nName: Джон\nAddress: 123 Main St');
    expect(owner.last()?.text).toContain('Проверьте: Name — имя');
    await owner.send(SIGNATURE);
    expect(owner.last()?.text).toContain('Web consultant, AI Zone');
    await owner.press(owner.buttons()[0] ?? expect.unreachable());
    expect(owner.last()?.text).toContain('✅ Подпись сохранена');
    expect(await db.outreach.sender(SELLER, SELLER)).toEqual({
      name: 'John Smith',
      role: 'Web consultant',
      company: 'AI Zone',
      postalAddress: '123 Main St, Suite 4, Tampa, FL 33602',
      site: 'aizone.pro',
    });

    await owner.send('/queue');
    expect(owner.last()?.text).toContain('Сначала ящик для писем.');
    await owner.send('/mailbox add Me@AIZoneHQ.com');
    await owner.press(owner.buttons()[0] ?? expect.unreachable());
    expect(owner.last()?.text).toContain('✅ Ящик M-01 добавлен');
    await owner.send('/mailbox');
    expect(owner.last()?.text).toContain('M-01 · me@aizonehq.com · работает · сегодня 0 из 10');

    await owner.send('/queue');
    const card = owner.last()?.text ?? '';
    expect(card).toContain(`✉️ ${company.code} · кровля · Tampa, FL`);
    expect(card).toContain('Письмо 1 из 3');
    expect(card).toContain(`Тема: ${SUBJECT}`);
    expect(card).toContain(BODY);
    expect(card).toContain('The pictures: your home page with a new look');
    expect(card).not.toContain('Старый образец');
    expect(card).toContain('from $49: the same price for 12 months, stop any time');
    expect(card).toContain(
      'John Smith\nWeb consultant, AI Zone\n123 Main St, Suite 4, Tampa, FL 33602',
    );
    expect(card).toContain('P.S. To see it yourself');
    expect(card).toContain('reply "no"');
    // The first letter carries no links (D-086): the site is signed from the second letter.
    expect(card).not.toContain('aizone.pro');
    // The address opens only at sending.
    expect(card).not.toContain('@');
  });

  it('opens the address after the checks, marks the letter sent and drafts the next one', async () => {
    const owner = chat();
    await owner.send('/queue');
    const letterButton = owner.buttons().find((data) => data.startsWith('oq:a:')) ?? '';
    const letterId = outreachLetterIdSchema.parse(letterButton.split(':')[2]);
    await owner.press(letterButton);
    const shown = owner.last()?.text ?? '';
    expect(shown).toContain('📮 info@roof-a.example');
    expect(shown).toContain(`Открыто адресов сегодня: 1 из ${String(ADDRESS_VIEWS_PER_DAY)}.`);
    expect(lookups).toContain('roof-a.example');
    expect(owner.buttons().every((data) => data.length <= 64)).toBe(true);

    const done = await pressAndConfirm(owner, 'oq:s:');
    const sent = await db.repositories.outreachLetters.getById(letterId);
    expect(sent?.status).toBe('sent');
    const company = await db.repositories.companies.getById(
      sent?.companyId ?? expect.unreachable(),
    );
    expect(company?.status).toBe('contacted');

    const dueOn = nextStepDue(2, { first: TODAY });
    expect(done).toContain(`Письмо 2 встанет в очередь ${dueOn}`);
    // «Следующее дело» (/day) goes on without a command.
    expect(owner.buttons()).toEqual(['dy:n']);
    const letters = await db.repositories.outreachLetters.listByCompany(
      sent?.companyId ?? expect.unreachable(),
    );
    const second = letters.find((letter) => letter.step === 2);
    expect(second).toMatchObject({
      status: 'draft',
      dueOn,
      template: CHAIN_TEMPLATE,
      seller: SELLER,
    });
    const material = outreachMaterial({
      company: 'Sunny Roofing roof-a',
      niche: 'roofing',
      area: 'tampa-fl',
      description: '',
      findings: FINDINGS,
      note: '',
      bookingLead: false,
    });
    expect(await db.outreach.letterText(second?.id ?? expect.unreachable(), OWNER)).toEqual({
      body: followUpBody(2, material),
    });

    // The second letter is due in three days: its card signs the site.
    clockMs = Date.parse(`${dueOn}T15:00:00.000Z`);
    await owner.send('/queue');
    const card = owner.last()?.text ?? '';
    expect(card).toContain('Письмо 2 из 3');
    expect(card).toContain('Ответом в той же переписке');
    expect(card).toContain('Web consultant, AI Zone\naizone.pro\n123 Main St');
  });

  it('takes the seller’s own words only when code accepts them', async () => {
    const owner = chat();
    await owner.send('/queue');
    const id = (owner.buttons().find((data) => data.startsWith('oq:e:')) ?? '').slice(
      'oq:e:'.length,
    );
    await owner.press(`oq:e:${id}`);
    const ready = owner.last()?.text ?? '';
    expect(ready.startsWith('/edit P-')).toBe(true);
    const code = ready.split('\n')[0]?.slice('/edit '.length) ?? '';

    await owner.send(`/edit ${code}\nAct now: only 3 spots left at $99!`);
    expect(owner.last()?.text).toContain('Код не принял текст');

    const body = 'Hi again,\n\nJust making sure my note about your website reached you.\n\nThanks';
    await owner.send(`/edit ${code}\n${body}`);
    expect(owner.last()?.text).toContain('Что было не так?');
    expect(owner.buttons().every((data) => data.length <= 64)).toBe(true);
    expect(await pressReason(owner, 'generic')).toContain('✅ Текст сохранён');
    expect(await db.outreach.letterText(outreachLetterIdSchema.parse(id), OWNER)).toEqual({ body });
    expect(await edits()).toEqual([{ reason: 'generic', count: 1 }]);
    await owner.press(owner.button('Открыть письмо'));
    expect(owner.last()?.text).toContain(
      'Just making sure my note about your website reached you.',
    );
  });

  it('stops a letter: «rewrite» returns the company to the writer, «do not write» drops it', async () => {
    clockMs = T0;
    // Written before the gift (D-105): no pictures in the words, so none in code's lines.
    const rewrite = await draftedCompany(
      'roof-b',
      'info@roof-b.example',
      'Hi there,\n\nYour website is not set up for phone screens.\n\nWould you like me to fix it?',
    );
    const owner = chat();
    await owner.send('/queue');
    for (
      let turn = 0;
      turn < 5 && !(owner.last()?.text ?? '').includes(rewrite.company.code);
      turn += 1
    ) {
      await owner.press(owner.buttons().find((data) => data.startsWith('oq:n:')) ?? 'oq:n:0');
    }
    expect(owner.last()?.text).toContain(rewrite.company.code);
    expect(owner.last()?.text).toContain('⚠️ Старый образец, без подарка.');
    expect(owner.last()?.text).toContain(
      introOfferLine(introOffer(rewrite.company.code, rewrite.letter.offerKind)),
    );
    expect(owner.last()?.text).not.toContain('The pictures:');
    await owner.press(
      owner.buttons().find((data) => data.startsWith('oq:w:')) ?? expect.unreachable(),
    );
    expect(await pressReason(owner, 'facts')).toContain(
      'Агент напишет его заново при следующем запуске и учтёт: неверные факты.',
    );
    // Pressed again, the question is over: one change, one reason.
    expect(await edits()).toEqual([
      { reason: 'facts', count: 1 },
      { reason: 'generic', count: 1 },
    ]);
    const candidates = await db.outreach.draftCandidates(
      { agent: 'test-writer', perNiche: 50, robotVersion: SITE_ROBOT_VERSION },
      SYSTEM,
    );
    expect(candidates.find((item) => item.companyId === rewrite.company.id)?.rewriteReason).toBe(
      'facts',
    );
    expect((await db.repositories.companies.getById(rewrite.company.id))?.status).toBe('checked');
    expect((await db.repositories.outreachLetters.getById(rewrite.letter.id))?.status).toBe(
      'cancelled',
    );

    const drop = await draftedCompany('roof-c', 'info@roof-c.example');
    await owner.send('/queue');
    expect(owner.last()?.text).toContain(drop.company.code);
    expect(await pressAndConfirm(owner, 'oq:x:')).toContain(
      `Компании ${drop.company.code} больше не пишем.`,
    );
    expect((await db.repositories.companies.getById(drop.company.id))?.status).toBe('lost');
  });

  it('sends no two companies the same subject or first sentence within 30 days', async () => {
    clockMs = T0;
    const one = await draftedCompany('roof-g', 'info@roof-g.example');
    const owner = chat();
    const text = (subject: string, opening: string) =>
      `/edit ${one.company.code}\nТема: ${subject}\nHi there,\n\n${opening}\n\nMay I send you a short review with what to change, and five pictures made for your business?`;
    // The first company of this file got this subject and this first sentence.
    await owner.send(text('Your site - on phones', BODY.split('\n\n')[1] ?? ''));
    expect(owner.last()?.text).toContain('другая компания уже получила такое же');
    expect(owner.last()?.text).toContain('• тему письма');
    expect(owner.last()?.text).toContain('• первую фразу после приветствия');
    expect(owner.buttons()).toEqual([]);
    await owner.send(
      text('Roof-g site on a phone', 'Your roof-g website opens in tiny letters on a phone.'),
    );
    expect(await pressReason(owner, 'other')).toContain('✅ Текст сохранён');
    await owner.press(`oq:x:${String(one.letter.id)}:1`);
    await owner.press(owner.buttons()[0] ?? expect.unreachable());
  });

  it('refuses addresses that said no, domains without mail and views over the limit', async () => {
    clockMs = T0 + 2 * DAY_MS;
    const owner = chat();

    const refused = await draftedCompany('roof-d', 'info@roof-d.example');
    await db.clients.refuse('INFO@roof-d.example', OWNER, time());
    await owner.send('/queue');
    expect(owner.last()?.text).toContain(refused.company.code);
    await owner.press(`oq:a:${String(refused.letter.id)}`);
    expect(owner.last()?.text).toContain('Адрес в списке «не писать»');
    await pressAndConfirm(owner, 'oq:x:');

    const dead = await draftedCompany('roof-e', 'info@dead.example');
    await owner.press(`oq:a:${String(dead.letter.id)}`);
    expect(owner.last()?.text).toContain('нет почтового сервера');

    const today = lettersDay(time());
    for (let index = 0; index < ADDRESS_VIEWS_PER_DAY; index += 1) {
      await db.outreach.recordAddressView(
        { seller: SELLER, companyId: dead.company.id, outcome: 'shown' },
        SELLER,
        time(),
      );
    }
    await owner.press(`oq:a:${String(dead.letter.id)}`);
    expect(owner.last()?.text).toContain(
      `За день открыто ${String(ADDRESS_VIEWS_PER_DAY)} адресов`,
    );
    await owner.press(`oq:a:${String(dead.letter.id)}`);
    await owner.press(`oq:a:${String(dead.letter.id)}`);
    expect(owner.last()?.text).toContain('очередь закрыта до завтра');
    await owner.press(`oq:a:${String(dead.letter.id)}`);
    expect(owner.last()?.text).toContain('🔒 Очередь закрыта до завтра');
    // Three refusals by the limit, then a press on the closed queue: every one is logged.
    expect((await db.outreach.addressViews(SELLER, today, SELLER)).refusals).toBe(4);
  });

  it('keeps a seller to their own letters, even in the database', async () => {
    const { letter } = await draftedCompany('roof-f', 'info@roof-f.example');
    await expect(db.outreach.letterFacts(letter.id, MEMBER)).rejects.toMatchObject({
      code: 'permission_denied',
    });
    await expect(db.outreach.letterAddress(letter.id, MEMBER)).rejects.toMatchObject({
      code: 'permission_denied',
    });
    await expect(db.outreach.sender(SELLER, MEMBER)).rejects.toMatchObject({
      code: 'permission_denied',
    });
  });
});
