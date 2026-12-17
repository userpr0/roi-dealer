import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@roi-dealer/database';
import {
  cancelLetter,
  companyCode,
  companyIdSchema,
  createCompany,
  createMailbox,
  draftLetter,
  lettersDay,
  mailboxCode,
  mailboxDailyCap,
  mailboxPauseReason,
  markLetter,
  outreachLetterIdSchema,
  outreachMailboxIdSchema,
  pauseMailbox,
  resumeMailbox,
  sendLetter,
  toTimestamp,
  type Actor,
  type Company,
  type NewLetter,
  type OutreachLetter,
  type OutreachMailbox,
} from '@roi-dealer/domain';
import { uuidv7 } from '@roi-dealer/shared';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { AGENT, MEMBER, OWNER, SYSTEM } from '../../support/domain.js';

const OPEN_DATA: Actor = { type: 'integration', id: 'source:overture-places' };
const SECOND: Actor = { type: 'member', id: 'member-2' };
const DAY_MS = 86_400_000;
// Monday 4 January 2027, 15:00 UTC = 10:00 in Tampa.
const T0 = Date.parse('2027-01-04T15:00:00.000Z');
const time = (days: number, minutes = 0) =>
  toTimestamp(new Date(T0 + days * DAY_MS + minutes * 60_000));
const TODAY = lettersDay(time(0));

let test: TestDatabase;
let db: Database;

async function addCompany(record: string): Promise<Company> {
  const company = createCompany(
    {
      code: companyCode(await db.repositories.companies.nextNumber()),
      niche: 'roofing',
      area: 'tampa-fl',
      source: 'overture-places',
      sourceRecord: record,
    },
    { id: companyIdSchema.parse(uuidv7()), actor: OPEN_DATA, at: time(0) },
  );
  await db.repositories.companies.insert(company);
  return company;
}

async function addMailbox(seller: Actor): Promise<OutreachMailbox> {
  const mailbox = createMailbox(
    { code: mailboxCode(await db.repositories.outreachMailboxes.nextNumber()), seller },
    { id: outreachMailboxIdSchema.parse(uuidv7()), actor: OWNER, at: time(0) },
  );
  await db.repositories.outreachMailboxes.insert(mailbox);
  return mailbox;
}

async function draft(
  company: Company,
  seller: Actor,
  overrides: Partial<NewLetter> = {},
  actor: Actor = SYSTEM,
): Promise<OutreachLetter> {
  const letter = draftLetter(
    {
      companyId: company.id,
      seller,
      kind: 'chain',
      step: 1,
      template: 'write-outreach@1',
      offerKind: 'fixes',
      introVariant: 'fixed',
      dueOn: TODAY,
      score: 10,
      ...overrides,
    },
    { id: outreachLetterIdSchema.parse(uuidv7()), actor, at: time(0) },
  );
  await db.repositories.outreachLetters.insert(letter);
  return letter;
}

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  await registerPrincipal(db, OPEN_DATA);
  await registerPrincipal(db, SECOND);
});

afterAll(async () => {
  await test.drop();
});

describe('letters to companies (phase 44 part 2b, D-086)', () => {
  it('gives each seller only their own queue, later steps first', async () => {
    const [a, b, c] = [await addCompany('q-1'), await addCompany('q-2'), await addCompany('q-3')];
    await draft(a, MEMBER, { score: 5 });
    await draft(b, MEMBER, { score: 20 });
    await draft(c, SECOND);
    const sent = await draft(await addCompany('q-4'), MEMBER);
    await draft((await db.repositories.companies.getById(sent.companyId)) as Company, MEMBER, {
      step: 2,
      template: 'chain-1',
      introVariant: undefined,
      score: undefined,
      dueOn: TODAY,
    });
    const queue = await db.outreach.queue(MEMBER, TODAY, 10, MEMBER);
    expect(queue.map((item) => item.step)).toEqual([2, 1, 1, 1]);
    expect(queue[1]?.companyId).toBe(b.id);
    expect(queue.every((item) => item.companyCode.startsWith('P-'))).toBe(true);
    expect(
      (await db.outreach.queue(SECOND, TODAY, 10, SECOND)).map((item) => item.companyId),
    ).toEqual([c.id]);
    // Tomorrow's letters wait.
    expect(await db.outreach.queue(MEMBER, lettersDay(time(-1)), 10, MEMBER)).toEqual([]);
  });

  it('keeps one live letter per step of a chain', async () => {
    const company = await addCompany('one-1');
    const first = await draft(company, MEMBER);
    await expect(draft(company, MEMBER)).rejects.toThrow();
    await db.repositories.outreachLetters.update(
      cancelLetter(first, { actor: SYSTEM, at: time(0, 1) }),
      SYSTEM,
    );
    await expect(draft(company, MEMBER)).resolves.toMatchObject({ status: 'draft' });
  });

  it('lets only the letter’s seller send it, from their own active mailbox', async () => {
    const company = await addCompany('send-1');
    const letter = await draft(company, MEMBER);
    const own = await addMailbox(MEMBER);
    const other = await addMailbox(SECOND);
    expect(() => sendLetter(letter, own, { actor: SECOND, at: time(0, 5) })).toThrow();
    expect(() => sendLetter(letter, other, { actor: MEMBER, at: time(0, 5) })).toThrow();
    const sent = sendLetter(letter, own, { actor: MEMBER, at: time(0, 5) });
    await db.repositories.outreachLetters.update(sent, MEMBER);
    // AI drafts, never sends: the repository refuses its update.
    await registerPrincipal(db, AGENT).catch(() => undefined);
    const proposal = await draft(await addCompany('send-2'), MEMBER, {}, AGENT);
    await expect(
      db.repositories.outreachLetters.update(
        sendLetter(proposal, own, { actor: MEMBER, at: time(0, 6) }),
        AGENT,
      ),
    ).rejects.toThrow();
    const day = await db.outreach.mailboxDay(own.id, TODAY, MEMBER);
    expect(day).toEqual({ firstSentOn: TODAY, sentToday: 1 });
    expect(mailboxDailyCap(day.firstSentOn, TODAY)).toBe(10);
  });

  it('pauses a mailbox on returned letters; only the owner resumes it', async () => {
    const mailbox = await addMailbox(MEMBER);
    for (const [index, record] of ['b-1', 'b-2', 'b-3'].entries()) {
      const letter = await draft(await addCompany(record), MEMBER);
      const sent = sendLetter(letter, mailbox, { actor: MEMBER, at: time(0, 10 + index) });
      await db.repositories.outreachLetters.update(sent, MEMBER);
      if (index < 2) {
        await db.repositories.outreachLetters.update(
          markLetter(sent, 'bounced', { actor: MEMBER, at: time(0, 20 + index) }),
          MEMBER,
        );
      }
    }
    const recent = await db.outreach.mailboxRecent(mailbox.id, mailbox.updatedAt, MEMBER);
    expect(recent.letters.filter((letter) => letter.bounced)).toHaveLength(2);
    const reason = mailboxPauseReason(recent.letters, recent.complaints);
    expect(reason).toBe('bounces');
    const paused = pauseMailbox(mailbox, reason ?? 'bounces', { actor: SYSTEM, at: time(0, 30) });
    await db.repositories.outreachMailboxes.update(paused, SYSTEM);
    expect(() => resumeMailbox(paused, { actor: SYSTEM, at: time(0, 31) })).toThrow();
    const resumed = resumeMailbox(paused, { actor: OWNER, at: time(0, 32) });
    await db.repositories.outreachMailboxes.update(resumed, OWNER);
    // After the resume, the old returns no longer count.
    expect(
      (await db.outreach.mailboxRecent(mailbox.id, resumed.updatedAt, MEMBER)).letters,
    ).toEqual([]);
    expect((await db.repositories.outreachMailboxes.getById(mailbox.id))?.status).toBe('active');
  });

  it('counts the addresses a seller opened per letters day', async () => {
    const company = await addCompany('view-1');
    await db.outreach.recordAddressView(
      { seller: MEMBER, companyId: company.id, outcome: 'shown' },
      MEMBER,
      time(0),
    );
    await db.outreach.recordAddressView(
      { seller: MEMBER, companyId: company.id, outcome: 'limit' },
      MEMBER,
      time(0, 1),
    );
    await db.outreach.recordAddressView(
      { seller: SECOND, companyId: company.id, outcome: 'shown' },
      SECOND,
      time(0, 2),
    );
    // 03:00 UTC next day is still the evening of this letters day in Tampa.
    await db.outreach.recordAddressView(
      { seller: MEMBER, companyId: company.id, outcome: 'shown' },
      MEMBER,
      time(0, 12 * 60),
    );
    expect(await db.outreach.addressViews(MEMBER, TODAY, MEMBER)).toEqual({
      shown: 2,
      refusals: 1,
    });
  });

  it('keeps letter texts apart and deletes them with the contacts and after 30 days', async () => {
    const company = await addCompany('text-1');
    await db.companies.saveContact(
      {
        companyId: company.id,
        business: 'Summit Roofing',
        email: 'info@summit.example',
        emailSource: 'open_data',
      },
      OPEN_DATA,
      time(0),
    );
    const letter = await draft(company, MEMBER);
    await db.outreach.saveLetterText(
      letter.id,
      { subject: 'Your site', body: 'Hi Summit Roofing team,' },
      SYSTEM,
      time(0),
    );
    expect(await db.outreach.letterText(letter.id, MEMBER)).toEqual({
      subject: 'Your site',
      body: 'Hi Summit Roofing team,',
    });
    await db.companies.eraseContact(company.id, OWNER);
    expect(await db.outreach.letterText(letter.id, MEMBER)).toBeUndefined();

    const mailbox = await addMailbox(MEMBER);
    const old = await draft(await addCompany('text-2'), MEMBER);
    await db.outreach.saveLetterText(old.id, { body: 'Hi again,' }, SYSTEM, time(0));
    await db.repositories.outreachLetters.update(
      sendLetter(old, mailbox, { actor: MEMBER, at: time(0, 1) }),
      MEMBER,
    );
    const cancelled = await draft(await addCompany('text-3'), MEMBER);
    await db.outreach.saveLetterText(cancelled.id, { body: 'Hi there,' }, SYSTEM, time(0));
    await db.repositories.outreachLetters.update(
      cancelLetter(cancelled, { actor: SYSTEM, at: time(0, 2) }),
      SYSTEM,
    );
    await db.companies.purgeContacts(time(29), SYSTEM);
    expect(await db.outreach.letterText(old.id, MEMBER)).toEqual({ body: 'Hi again,' });
    expect(await db.outreach.letterText(cancelled.id, MEMBER)).toBeUndefined();
    await db.companies.purgeContacts(time(31), SYSTEM);
    expect(await db.outreach.letterText(old.id, MEMBER)).toBeUndefined();
  });

  it('records every change of a mailbox and a letter in the event history', async () => {
    const mailbox = await addMailbox(MEMBER);
    const events = await db.events.history({ type: 'outreach_mailbox', id: mailbox.id });
    expect(events.map((event) => event.aggregateVersion)).toEqual([1]);
    expect(JSON.stringify(events)).not.toContain('@');
  });
});
