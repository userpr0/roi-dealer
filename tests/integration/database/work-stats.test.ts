import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@roi-dealer/database';
import {
  cancelLetter,
  markLetter,
  moveCompany,
  pauseMailbox,
  resumeMailbox,
  toTimestamp,
  type Actor,
  type OutreachLetter,
  type OutreachMailbox,
} from '@roi-dealer/domain';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { AGENT, MEMBER, OWNER, SYSTEM } from '../../support/domain.js';
import {
  addClient,
  addCompany,
  addLetter,
  addMailbox,
  addPayment,
  OPEN_DATA,
} from '../../support/letters.js';

/*
 * One participant's work in numbers (D-107): days, waits of clients, mailboxes with their pauses,
 * the queue and the share of answers — of that person only, by the days of the clients.
 */

const SECOND: Actor = { type: 'member', id: 'member-2' };
const DAY_MS = 86_400_000;
// Monday 1 February 2027, 10:00 in New York.
const T0 = Date.parse('2027-02-01T15:00:00.000Z');
const time = (days: number, minutes = 0) =>
  toTimestamp(new Date(T0 + days * DAY_MS + minutes * 60_000));
const FEBRUARY = { from: '2027-02-01', to: '2027-02-28' };

let test: TestDatabase;
let db: Database;
let box: OutreachMailbox;
let memberBox: OutreachMailbox;

/** A first letter of the seller sent `days` after T0. */
async function first(
  seller: Actor,
  mailbox: OutreachMailbox,
  days: number,
  minutes = 0,
): Promise<OutreachLetter> {
  const at = time(days, minutes);
  const company = await addCompany(db, seller, at);
  return addLetter(db, company.id, { seller, sent: { mailbox, at } });
}

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  await registerPrincipal(db, OPEN_DATA);
  await registerPrincipal(db, SECOND);
  box = await addMailbox(db, OWNER, time(-3));
  memberBox = await addMailbox(db, MEMBER, time(-1));
});

afterAll(async () => {
  await test.drop();
});

describe('a participant’s work in numbers', () => {
  it('counts letters, answers, deals and money by the days of the clients', async () => {
    const monday = await first(OWNER, box, 0);
    // 22:30 of Tuesday in New York is already Wednesday in UTC.
    await first(OWNER, box, 1, 750);
    await addLetter(db, monday.companyId, {
      seller: OWNER,
      sent: { mailbox: box, at: time(3) },
      letter: { step: 2, template: 'chain-1', introVariant: undefined },
    });
    const returned = await first(OWNER, box, 1);
    await db.repositories.outreachLetters.update(
      markLetter(returned, 'bounced', { actor: OWNER, at: time(2) }),
      OWNER,
    );
    // The company answers twice, buys and pays; the second payment comes a week later.
    const buyer = await addClient(db, time(4));
    for (const [outcome, minutes, clientId] of [
      ['replied', 0, undefined],
      ['replied', 90, undefined],
      ['deal', 120, buyer.id],
    ] as const) {
      await db.outreachResults.recordOutcome(
        { letterId: monday.id, outcome, ...(clientId === undefined ? {} : { clientId }) },
        OWNER,
        time(4, minutes),
      );
    }
    await addPayment(db, buyer, 6_500, time(4, 180));
    await addPayment(db, buyer, 14_900, time(11));
    // Another seller's letter and a payment of a client that did not come from letters.
    await first(MEMBER, memberBox, 1);
    await addPayment(db, await addClient(db, time(1)), 99_900, time(1));
    // Two changes of one letter are one changed letter; a refused address counts by itself.
    for (const minutes of [1, 2]) {
      await db.outreachResults.recordEdit(
        { letterId: monday.id, action: 'edit', reason: 'tone' },
        OWNER,
        time(0, minutes),
      );
    }
    await db.outreach.recordAddressView(
      { seller: OWNER, companyId: monday.companyId, outcome: 'limit' },
      OWNER,
      time(1, 5),
    );
    await db.outreach.recordAddressView(
      { seller: OWNER, companyId: monday.companyId, outcome: 'shown' },
      OWNER,
      time(1, 6),
    );

    expect(await db.workStats.days(OWNER, FEBRUARY, OWNER)).toEqual([
      { day: '2027-02-01', numbers: { changed: 1, first: 1, reached: 1 } },
      { day: '2027-02-02', numbers: { first: 2, reached: 1, refusals: 1 } },
      { day: '2027-02-03', numbers: { returned: 1 } },
      { day: '2027-02-04', numbers: { second: 1 } },
      {
        day: '2027-02-05',
        numbers: { deals: 1, interested: 1, money: 6_500, replied: 1 },
      },
      { day: '2027-02-12', numbers: { money: 14_900 } },
    ]);
    // Only the days asked for; the first answer stays on its own day.
    const oneDay = { from: '2027-02-05', to: '2027-02-05' };
    expect(await db.workStats.days(OWNER, oneDay, OWNER)).toHaveLength(1);
    expect(await db.workStats.days(OWNER, { from: '2027-02-06', to: '2027-02-11' }, OWNER)).toEqual(
      [],
    );
    expect(await db.workStats.days(MEMBER, FEBRUARY, MEMBER)).toEqual([
      { day: '2027-02-02', numbers: { first: 1, reached: 1 } },
    ]);
  });

  it('shows how long clients waited for an answer, and who waits still', async () => {
    const range = { from: '2027-03-01', to: '2027-03-31' };
    const answered = await first(OWNER, box, 28);
    const waiting = await first(OWNER, box, 28, 5);
    for (const [letter, minutes] of [
      [answered, 60],
      [waiting, 70],
    ] as const) {
      const company = await db.repositories.companies.getById(letter.companyId);
      if (company === undefined) throw new Error('no company');
      await db.outreachResults.recordOutcome(
        { letterId: letter.id, outcome: 'replied' },
        OWNER,
        time(28, minutes),
      );
      await db.repositories.companies.update(
        moveCompany(company, 'replied', { actor: OWNER, at: time(28, minutes) }),
        OWNER,
      );
    }
    // «Ответил клиенту»: the answer goes out and the company leaves the waiting list.
    const company = await db.repositories.companies.getById(answered.companyId);
    if (company === undefined) throw new Error('no company');
    await addLetter(db, answered.companyId, {
      seller: OWNER,
      sent: { mailbox: box, at: time(28, 85) },
      draftedAt: time(28, 85),
      letter: { kind: 'answer', step: undefined, template: 'answer', introVariant: undefined },
    });
    await db.repositories.companies.update(
      moveCompany(company, 'contacted', { actor: OWNER, at: time(28, 85) }),
      OWNER,
    );

    expect(await db.workStats.waits(OWNER, range, time(28, 200), OWNER)).toEqual([
      { day: '2027-03-01', minutes: 25, open: false },
      { day: '2027-03-01', minutes: 130, open: true },
    ]);
    expect(await db.workStats.waits(OWNER, FEBRUARY, time(28, 200), OWNER)).toEqual([]);
    expect(await db.workStats.waits(MEMBER, range, time(28, 200), MEMBER)).toEqual([]);
  });

  it('knows the mailboxes with their first letters and pauses', async () => {
    expect(await db.workStats.startedOn(OWNER, OWNER)).toBe('2027-01-29');
    expect(await db.workStats.startedOn(MEMBER, MEMBER)).toBe('2027-01-31');
    expect(await db.workStats.startedOn(SECOND, OWNER)).toBeUndefined();

    let paused = pauseMailbox(memberBox, 'bounces', { actor: SYSTEM, at: time(2) });
    await db.repositories.outreachMailboxes.update(paused, SYSTEM);
    memberBox = resumeMailbox(paused, { actor: OWNER, at: time(4) });
    await db.repositories.outreachMailboxes.update(memberBox, OWNER);
    paused = pauseMailbox(memberBox, 'owner', { actor: OWNER, at: time(9) });
    await db.repositories.outreachMailboxes.update(paused, OWNER);

    expect(await db.workStats.mailboxes(OWNER, OWNER)).toEqual([
      { code: box.code, active: true, firstSentOn: '2027-02-01', pauses: [] },
    ]);
    expect(await db.workStats.mailboxes(MEMBER, MEMBER)).toEqual([
      {
        code: memberBox.code,
        active: false,
        firstSentOn: '2027-02-02',
        pauses: [{ from: '2027-02-03', to: '2027-02-05' }, { from: '2027-02-10' }],
      },
    ]);
    // A mailbox that has not sent anything has no first day.
    const fresh = await addMailbox(db, SECOND, time(1));
    expect(await db.workStats.mailboxes(SECOND, OWNER)).toEqual([
      { code: fresh.code, active: true, pauses: [] },
    ]);
  });

  it('knows from when to when letters waited in the queue', async () => {
    const seller = SECOND;
    const mailbox = await addMailbox(db, seller, time(1));
    const company = async () => (await addCompany(db, seller, time(0))).id;
    // Drafted on Monday: one went out on Wednesday, one waits.
    await addLetter(db, await company(), {
      seller,
      draftedAt: time(0),
      sent: { mailbox, at: time(2) },
    });
    const chain = await company();
    await addLetter(db, chain, { seller, draftedAt: time(0) });
    // Its second letter is due only on Thursday.
    await addLetter(db, chain, {
      seller,
      draftedAt: time(0),
      letter: { step: 2, template: 'chain-1', introVariant: undefined, dueOn: '2027-02-04' },
    });
    // Cancelled on Wednesday: it could go out until Tuesday. Cancelled on its first day: never.
    for (const days of [2, 0]) {
      const letter = await addLetter(db, await company(), { seller, draftedAt: time(0) });
      await db.repositories.outreachLetters.update(
        cancelLetter(letter, { actor: SYSTEM, at: time(days, 1) }),
        SYSTEM,
      );
    }
    expect(await db.workStats.queue(seller, OWNER)).toEqual([
      { from: '2027-02-01', to: '2027-02-02', count: 1 },
      { from: '2027-02-01', to: '2027-02-03', count: 1 },
      { from: '2027-02-01', count: 1 },
      { from: '2027-02-04', count: 1 },
    ]);
  });

  it('compares the share of answers with everybody else’s', async () => {
    // The two companies written to on 1 March answered within an hour, but their chains go on:
    // they count when the chains of that day are over, with the silent ones.
    expect(await db.workStats.replyShares(OWNER, time(20), OWNER)).toEqual({
      own: { finished: 2, replied: 1 },
      others: { finished: 2, replied: 0 },
    });
    expect((await db.workStats.replyShares(OWNER, time(29), OWNER)).own).toEqual({
      finished: 4,
      replied: 3,
    });
    expect((await db.workStats.replyShares(MEMBER, time(20), MEMBER)).own).toEqual({
      finished: 1,
      replied: 0,
    });
  });

  it('shows a member only their own work, and an agent nothing', async () => {
    const now = time(30);
    const reads = [
      (seller: Actor, actor: Actor) => db.workStats.startedOn(seller, actor),
      (seller: Actor, actor: Actor) => db.workStats.days(seller, FEBRUARY, actor),
      (seller: Actor, actor: Actor) => db.workStats.waits(seller, FEBRUARY, now, actor),
      (seller: Actor, actor: Actor) => db.workStats.mailboxes(seller, actor),
      (seller: Actor, actor: Actor) => db.workStats.queue(seller, actor),
      (seller: Actor, actor: Actor) => db.workStats.replyShares(seller, now, actor),
    ];
    for (const read of reads) {
      await expect(read(OWNER, MEMBER)).rejects.toMatchObject({ code: 'permission_denied' });
      await expect(read(OWNER, AGENT)).rejects.toMatchObject({ code: 'permission_denied' });
      await expect(read(MEMBER, OWNER)).resolves.not.toThrow();
    }
  });

  it('lists the people of the team in the order they came', async () => {
    const members = await db.repositories.principals.listMembers();
    expect(members.map((member) => member.actor)).toEqual([MEMBER, SECOND]);
  });
});
