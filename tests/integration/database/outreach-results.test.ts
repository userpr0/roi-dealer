import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Conversation, Database } from '@roi-dealer/database';
import {
  cancelLetter,
  clientCode,
  clientIdSchema,
  companyCode,
  companyIdSchema,
  createClient,
  createCompany,
  createMailbox,
  draftLetter,
  mailboxCode,
  markLetter,
  moveCompany,
  outreachLetterIdSchema,
  outreachMailboxIdSchema,
  recordRevenueEntry,
  revenueEntryIdSchema,
  sendLetter,
  toTimestamp,
  usd,
  type Actor,
  type Client,
  type Company,
  type NewCompany,
  type NewLetter,
  type OutreachLetter,
  type OutreachMailbox,
  type ReplyIntent,
  type SiteFindingCode,
} from '@roi-dealer/domain';
import { uuidv7 } from '@roi-dealer/shared';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { AGENT, MEMBER, OWNER, SYSTEM } from '../../support/domain.js';

/*
 * What comes of the letters (phase 44 part 2b, step 2b-3b): finding the company that answered, the
 * journals of answers and changes, and the numbers of /outreach — counted per company.
 */

const OPEN_DATA: Actor = { type: 'integration', id: 'source:overture-places' };
const SECOND: Actor = { type: 'member', id: 'member-2' };
const DAY_MS = 86_400_000;
// Monday 1 February 2027, 15:00 UTC.
const T0 = Date.parse('2027-02-01T15:00:00.000Z');
const time = (days: number, minutes = 0) =>
  toTimestamp(new Date(T0 + days * DAY_MS + minutes * 60_000));
const ALL = { from: time(-365), to: time(365) };

let test: TestDatabase;
let db: Database;
let ownerBox: OutreachMailbox;
let memberBox: OutreachMailbox;
const byRecord = new Map<string, OutreachLetter>();

async function addMailbox(seller: Actor): Promise<OutreachMailbox> {
  const mailbox = createMailbox(
    { code: mailboxCode(await db.repositories.outreachMailboxes.nextNumber()), seller },
    { id: outreachMailboxIdSchema.parse(uuidv7()), actor: OWNER, at: time(-60) },
  );
  await db.repositories.outreachMailboxes.insert(mailbox);
  return mailbox;
}

interface Written {
  readonly company?: Partial<NewCompany>;
  readonly letter?: Partial<NewLetter>;
  readonly findings?: readonly SiteFindingCode[];
  /** Days from T0 the first letter went out. */
  readonly sentOn: number;
}

/** A company with a contact, a site check and a first letter that went out. */
async function written(record: string, options: Written): Promise<OutreachLetter> {
  const seller = options.letter?.seller ?? OWNER;
  let company: Company = createCompany(
    {
      code: companyCode(await db.repositories.companies.nextNumber()),
      niche: 'roofing',
      area: 'tampa-fl',
      source: 'overture-places',
      sourceRecord: record,
      ...options.company,
    },
    { id: companyIdSchema.parse(uuidv7()), actor: OPEN_DATA, at: time(-60) },
  );
  await db.repositories.companies.insert(company);
  await db.companies.saveContact(
    {
      companyId: company.id,
      business: `Fixture ${record} LLC`,
      site: `https://www.${record}.example/home`,
      email: `office@${record}.example`,
      emailSource: 'site',
    },
    OPEN_DATA,
    time(-60),
  );
  await db.companies.recordCheck(
    {
      companyId: company.id,
      checkedAt: time(-50),
      robotVersion: '1.1',
      pages: 1,
      findings: (options.findings ?? ['no_https']).map((code) => ({ code })),
    },
    OPEN_DATA,
  );
  for (const [status, actor] of [
    ['checked', OPEN_DATA],
    ['queued', SYSTEM],
    ['contacted', seller],
  ] as const) {
    company = moveCompany(company, status, { actor, at: time(options.sentOn, -1) });
    await db.repositories.companies.update(company, actor);
  }
  const letter = await sent(company, { seller, ...options.letter }, options.sentOn);
  byRecord.set(record, letter);
  return letter;
}

async function sent(
  company: Pick<Company, 'id'>,
  data: Partial<NewLetter> & { readonly seller: Actor },
  sentOn: number,
): Promise<OutreachLetter> {
  const letter = draftLetter(
    {
      companyId: company.id,
      kind: 'chain',
      step: 1,
      template: 'write-outreach@2',
      offerKind: 'fixes',
      introVariant: 'fixed',
      dueOn: '2027-01-05',
      ...data,
    },
    { id: outreachLetterIdSchema.parse(uuidv7()), actor: SYSTEM, at: time(sentOn, -2) },
  );
  await db.repositories.outreachLetters.insert(letter);
  const mailbox = data.seller.type === 'owner' ? ownerBox : memberBox;
  const done = sendLetter(letter, mailbox, { actor: data.seller, at: time(sentOn) });
  await db.repositories.outreachLetters.update(done, data.seller);
  return done;
}

async function client(): Promise<Client> {
  const item = createClient(
    {
      code: clientCode(await db.repositories.clients.nextNumber()),
      vertical: 'кровля',
      market: 'US',
      channel: 'direct',
    },
    { id: clientIdSchema.parse(uuidv7()), actor: OWNER, at: time(0) },
  );
  await db.repositories.clients.insert(item);
  return item;
}

const codes = (items: readonly Conversation[]): string[] =>
  items.map((item) => item.business ?? item.companyCode);

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  await registerPrincipal(db, OPEN_DATA);
  await registerPrincipal(db, SECOND);
  ownerBox = await addMailbox(OWNER);
  memberBox = await addMailbox(MEMBER);
});

afterAll(async () => {
  await test.drop();
});

describe('finding the company that answered (/reply)', () => {
  it('finds a seller’s own company by code, email, domain and name — never its contact', async () => {
    const letter = await written('sunny-roofs', { sentOn: -30 });
    await written('member-roofs', { sentOn: -29, letter: { seller: MEMBER } });
    const company = await db.repositories.companies.getById(letter.companyId);
    const code = company?.code ?? '';

    const find = (by: 'code' | 'email' | 'domain' | 'name', value: string, actor = OWNER) =>
      db.outreachResults.conversations({ by, value }, 10, actor);
    for (const [by, value] of [
      ['code', code.toLowerCase()],
      ['email', 'Office@Sunny-Roofs.example'],
      ['domain', 'sunny-roofs.example'],
      ['name', 'sunny-roofs llc'],
    ] as const) {
      const found = await find(by, value);
      expect(found.map((item) => item.companyCode)).toEqual([code]);
      expect(found[0]).toMatchObject({
        letterId: letter.id,
        step: 1,
        status: 'contacted',
        mailboxId: ownerBox.id,
        offerKind: 'fixes',
        introVariant: 'fixed',
        sentAt: time(-30),
      });
      expect(JSON.stringify(found)).not.toMatch(/@|https?:|\.example/);
    }
    // The owner sees every seller's companies, a seller only their own.
    expect(codes(await find('name', 'roofs'))).toEqual([
      'Fixture member-roofs LLC',
      'Fixture sunny-roofs LLC',
    ]);
    expect(codes(await find('name', 'roofs', MEMBER))).toEqual(['Fixture member-roofs LLC']);
    expect(await find('code', code, MEMBER)).toEqual([]);
    expect(await find('name', 'roofs', SECOND)).toEqual([]);
    // An unknown address, and the agent that writes letters: nothing.
    expect(await find('email', 'nobody@sunny-roofs.example')).toEqual([]);
    await expect(find('name', 'roofs', AGENT)).rejects.toMatchObject({ code: 'permission_denied' });
  });

  it('shows the last letter of the chain, and no company before its first letter', async () => {
    const letter = await written('two-steps', { sentOn: -20 });
    const second = await sent(
      { id: letter.companyId },
      { seller: OWNER, step: 2, template: 'chain-1', introVariant: undefined },
      -17,
    );
    const [found] = await db.outreachResults.conversations(
      { by: 'company', companyId: letter.companyId },
      1,
      OWNER,
    );
    expect(found).toMatchObject({ letterId: second.id, step: 2 });

    const fresh = createCompany(
      {
        code: companyCode(await db.repositories.companies.nextNumber()),
        niche: 'hvac',
        area: 'tampa-fl',
        source: 'overture-places',
        sourceRecord: 'not-written',
      },
      { id: companyIdSchema.parse(uuidv7()), actor: OPEN_DATA, at: time(0) },
    );
    await db.repositories.companies.insert(fresh);
    expect(
      await db.outreachResults.conversations({ by: 'code', value: fresh.code }, 5, OWNER),
    ).toEqual([]);
  });

  it('lists the companies waiting for an answer, the longest wait first', async () => {
    for (const [record, minutes] of [
      ['wait-late', 30],
      ['wait-early', 5],
    ] as const) {
      const letter = await written(record, { sentOn: -5 });
      const company = await db.repositories.companies.getById(letter.companyId);
      if (company === undefined) throw new Error('no company');
      await db.outreachResults.recordOutcome(
        { letterId: letter.id, outcome: 'replied' },
        OWNER,
        time(0, minutes),
      );
      await db.repositories.companies.update(
        moveCompany(company, 'replied', { actor: OWNER, at: time(0, minutes) }),
        OWNER,
      );
    }
    const waiting = await db.outreachResults.conversations({ by: 'waiting' }, 10, OWNER);
    expect(waiting.map((item) => [item.business, item.answeredAt])).toEqual([
      ['Fixture wait-early LLC', time(0, 5)],
      ['Fixture wait-late LLC', time(0, 30)],
    ]);
    expect(await db.outreachResults.conversations({ by: 'waiting' }, 10, MEMBER)).toEqual([]);
  });
});

describe('the journals of answers and changes (migration 0041)', () => {
  it('takes an answer only to a sent letter of one’s own, and a client only with a deal', async () => {
    const own = byRecord.get('sunny-roofs');
    const other = byRecord.get('member-roofs');
    if (own === undefined || other === undefined) throw new Error('no letters');
    const record = (letter: OutreachLetter, actor: Actor) =>
      db.outreachResults.recordOutcome({ letterId: letter.id, outcome: 'stop' }, actor, time(1));
    await expect(record(own, MEMBER)).rejects.toMatchObject({ code: 'permission_denied' });
    await expect(record(own, AGENT)).rejects.toMatchObject({ code: 'permission_denied' });
    const draft = draftLetter(
      {
        companyId: own.companyId,
        seller: OWNER,
        kind: 'chain',
        step: 2,
        template: 'chain-1',
        offerKind: 'fixes',
        dueOn: '2027-01-08',
      },
      { id: outreachLetterIdSchema.parse(uuidv7()), actor: SYSTEM, at: time(0) },
    );
    await db.repositories.outreachLetters.insert(draft);
    await expect(record(draft, OWNER)).rejects.toMatchObject({ code: 'invariant_violation' });
    await db.repositories.outreachLetters.update(
      cancelLetter(draft, { actor: SYSTEM, at: time(0, 1) }),
      SYSTEM,
    );
    // A deal without a client, and a client without a deal: the database refuses both.
    await expect(
      db.outreachResults.recordOutcome({ letterId: own.id, outcome: 'deal' }, OWNER, time(1)),
    ).rejects.toThrow();
    const buyer = await client();
    await expect(
      db.outreachResults.recordOutcome(
        { letterId: own.id, outcome: 'replied', clientId: buyer.id },
        OWNER,
        time(1),
      ),
    ).rejects.toThrow();
    // A member marks the answer to their own letter.
    await db.outreachResults.recordOutcome(
      { letterId: other.id, outcome: 'not_interested' },
      MEMBER,
      time(1),
    );
  });

  it('keeps both journals append-only', async () => {
    const letter = byRecord.get('sunny-roofs');
    if (letter === undefined) throw new Error('no letter');
    await db.outreachResults.recordEdit(
      { letterId: letter.id, action: 'edit', reason: 'tone' },
      OWNER,
      time(-31),
    );
    await expect(
      db.outreachResults.recordEdit(
        { letterId: letter.id, action: 'edit', reason: 'tone' },
        SECOND,
        time(-31),
      ),
    ).rejects.toMatchObject({ code: 'permission_denied' });
    for (const table of ['outreach_outcomes', 'outreach_edits']) {
      await expect(db.sql`update ${db.sql(table)} set recorded_at = now()`).rejects.toThrow();
      await expect(db.sql`delete from ${db.sql(table)}`).rejects.toThrow();
      await expect(db.sql`truncate ${db.sql(table)}`).rejects.toThrow();
    }
  });

  it('finds a repeated subject or first sentence without showing the other letter', async () => {
    const letter = byRecord.get('sunny-roofs');
    if (letter === undefined) throw new Error('no letter');
    await db.outreach.saveLetterText(
      letter.id,
      {
        subject: 'Your roofing website on phones',
        body: 'Hi Sunny Roofs team,\n\nI saw that you repair roofs in Tampa Bay.\n\nMay I write?',
      },
      SYSTEM,
      time(-30),
    );
    const repeats = (
      subject: string,
      body: string,
      options: { since?: number; except?: OutreachLetter } = {},
    ) =>
      db.outreach.letterRepeats(
        { subject, body },
        { since: time(options.since ?? -31), except: options.except?.id },
        AGENT,
      );
    const same = 'Hi Other team,\n\nI saw that you repair roofs in Tampa Bay! And more.';
    const other = 'Hi Other team,\n\nYour photos of metal roofs are very clear.';
    expect(await repeats('your roofing website, on phones', other)).toEqual({
      subject: true,
      opening: false,
    });
    expect(await repeats('Another subject', same)).toEqual({ subject: false, opening: true });
    expect(await repeats('Another subject', other)).toEqual({ subject: false, opening: false });
    // The letter itself and letters before the window do not count.
    expect(await repeats('Your roofing website on phones', same, { except: letter })).toEqual({
      subject: false,
      opening: false,
    });
    expect(await repeats('Your roofing website on phones', same, { since: -29 })).toEqual({
      subject: false,
      opening: false,
    });
    await expect(
      db.outreach.letterRepeats({ subject: 'a', body: 'b' }, { since: time(0) }, OPEN_DATA),
    ).rejects.toMatchObject({ code: 'permission_denied' });
  });
});

describe('the numbers of /outreach', () => {
  it('counts letters, answers and deals of a period, each company once', async () => {
    const before = await db.outreachResults.numbers(ALL, OWNER);
    const hvac = { niche: 'hvac', area: 'charlotte-nc' } as const;
    const deal = await written('num-deal', {
      company: hvac,
      sentOn: -40,
      findings: ['no_booking'],
      letter: { offerKind: 'booking', introVariant: 'pay_what_you_want' },
    });
    const refused = await written('num-refused', {
      company: hvac,
      sentOn: -40,
      findings: ['no_booking', 'no_meta'],
    });
    await written('num-silent', { company: hvac, sentOn: -40, findings: ['no_booking'] });
    await written('num-recent', { company: hvac, sentOn: -2, findings: ['no_booking'] });
    // Not one of the two reasons: booking works there, or there is no site at all.
    await written('num-has-booking', { company: hvac, sentOn: -40, findings: ['slow'] });
    await written('num-no-site', {
      company: hvac,
      sentOn: -40,
      findings: ['no_site', 'no_booking'],
      letter: { offerKind: 'new_site' },
    });
    const returned = await written('num-returned', { company: hvac, sentOn: -40 });
    await db.repositories.outreachLetters.update(
      markLetter(returned, 'bounced', { actor: OWNER, at: time(-39) }),
      OWNER,
    );

    const buyer = await client();
    const outcome = (letter: OutreachLetter, name: 'replied' | 'deal' | 'complaint', day: number) =>
      db.outreachResults.recordOutcome(
        {
          letterId: letter.id,
          outcome: name,
          ...(name === 'deal' ? { clientId: buyer.id } : {}),
        },
        OWNER,
        time(day),
      );
    await outcome(deal, 'replied', -38);
    await outcome(deal, 'deal', -37);
    await outcome(refused, 'complaint', -36);
    await sent(
      { id: deal.companyId },
      {
        seller: OWNER,
        kind: 'answer',
        step: undefined,
        template: 'reply',
        introVariant: undefined,
      },
      -38,
    );
    await db.repositories.revenueEntries.insert(
      recordRevenueEntry(
        {
          kind: 'payment',
          amount: usd(9_900),
          customers: 1,
          description: 'First order',
          receivedAt: time(-30),
          allocation: { clientId: buyer.id },
        },
        { id: revenueEntryIdSchema.parse(uuidv7()), actor: OWNER, at: time(-30) },
      ),
    );

    const after = await db.outreachResults.numbers(ALL, OWNER);
    expect(after.sent[0] - before.sent[0]).toBe(7);
    expect(after.answers - before.answers).toBe(1);
    expect(after.returned - before.returned).toBe(1);
    expect(after.replied - before.replied).toBe(2);
    expect(after.interested - before.interested).toBe(1);
    expect(after.deals - before.deals).toBe(1);
    expect(after.complaints - before.complaints).toBe(1);

    // Only the day before the last one: nothing but the letter of that day.
    expect(await db.outreachResults.numbers({ from: time(-2), to: time(-1) }, OWNER)).toEqual({
      sent: [1, 0, 0],
      answers: 0,
      returned: 0,
      replied: 0,
      interested: 0,
      deals: 0,
      complaints: 0,
    });
    await expect(db.outreachResults.numbers(ALL, MEMBER)).rejects.toMatchObject({
      code: 'permission_denied',
    });
  });

  it('cuts the companies by niche, area, template, mailbox and seller', async () => {
    const cuts = await db.outreachResults.cuts(OWNER);
    // The returned letter reached nobody: six of the seven companies count.
    expect(cuts.find((row) => row.cut === 'niche' && row.key === 'hvac')).toEqual({
      cut: 'niche',
      key: 'hvac',
      written: 6,
      replied: 2,
      interested: 1,
      deals: 1,
    });
    expect(cuts.find((row) => row.cut === 'area' && row.key === 'charlotte-nc')?.written).toBe(6);
    expect(cuts.find((row) => row.cut === 'seller' && row.key === 'member:member-1')).toMatchObject(
      { written: 1, replied: 1, interested: 0 },
    );
    expect(cuts.find((row) => row.cut === 'mailbox' && row.key === memberBox.code)?.written).toBe(
      1,
    );
    const templates = cuts.filter((row) => row.cut === 'template');
    expect(templates.map((row) => row.key)).toEqual(['write-outreach@2']);
    // Every cut holds the same companies.
    const total = (cut: string) =>
      cuts.filter((row) => row.cut === cut).reduce((sum, row) => sum + row.written, 0);
    expect(new Set(['niche', 'area', 'template', 'mailbox', 'seller'].map(total)).size).toBe(1);
  });

  it('compares the two reasons only among companies without booking (D-100)', async () => {
    // The booking half: one company, a deal. The usual half: a complaint and a silent one; the
    // recent letter has not finished, and a site with booking or no site at all is no part of it.
    expect(await db.outreachResults.bookingReasons(time(-14), OWNER)).toEqual({
      booking: { finished: 1, replied: 1 },
      usual: { finished: 2, replied: 1 },
    });
  });

  it('counts the deals and the money of the two introductory prices (D-084)', async () => {
    const prices = await db.outreachResults.introResults(OWNER);
    expect(prices.find((row) => row.variant === 'pay_what_you_want')).toEqual({
      variant: 'pay_what_you_want',
      written: 1,
      deals: 1,
      moneyCents: 9_900,
    });
    expect(prices.find((row) => row.variant === 'fixed')).toMatchObject({
      deals: 0,
      moneyCents: 0,
    });
  });

  it('counts the corrected letters by reason, a letter once for each, the most frequent first', async () => {
    const [before] = await db.outreachResults.editStats('chain', OWNER);
    // The one correction of the test above.
    expect(before).toMatchObject({ changed: 1, reasons: [{ reason: 'tone', count: 1 }] });
    const [a, b] = [byRecord.get('num-silent'), byRecord.get('num-recent')];
    if (a === undefined || b === undefined) throw new Error('no letters');
    for (const [letter, action, reason] of [
      [a, 'edit', 'language'],
      [a, 'edit', 'language'],
      [a, 'edit', 'generic'],
      [b, 'rewrite', 'generic'],
    ] as const) {
      await db.outreachResults.recordEdit({ letterId: letter.id, action, reason }, OWNER, time(-2));
    }
    // Nobody recorded the authors of these letters: no version of the instructions to blame.
    expect(await db.outreachResults.editStats('chain', OWNER)).toEqual([
      {
        handled: before?.handled,
        changed: 3,
        reasons: [
          { reason: 'generic', count: 2 },
          { reason: 'language', count: 1 },
          { reason: 'tone', count: 1 },
        ],
      },
    ]);
    // Nobody corrected an answer.
    const answers = await db.outreachResults.editStats('answer', OWNER);
    expect(answers.flatMap(({ reasons }) => reasons)).toEqual([]);
  });
});

describe('what companies answer (step 2b-4)', () => {
  it('takes the last reading of each letter, the marks and the automatic answers', async () => {
    const day = 90;
    const during = { from: time(day - 1), to: time(day + 1) };
    const answered = async (record: string, intents: readonly ReplyIntent[]): Promise<void> => {
      const { companyId } = await written(record, { sentOn: day - 3 });
      const answer = draftLetter(
        {
          companyId,
          kind: 'answer',
          seller: OWNER,
          template: 'reply',
          offerKind: 'fixes',
          dueOn: '2027-05-02',
        },
        { id: outreachLetterIdSchema.parse(uuidv7()), actor: OWNER, at: time(day) },
      );
      await db.repositories.outreachLetters.insert(answer);
      for (const [index, intent] of intents.entries()) {
        await db.sql`
          insert into outreach_variants (letter_id, status, number, provider, model, task_version,
            asked_at, actor_type, actor_id, finished_at, intent, topics)
          values (${answer.id}, 'written', ${index + 1}, 'openai', 'gpt-5.4-mini', 1,
            ${time(day)}, 'agent', 'reply-writer', ${time(day)}, ${intent}, '{}')
        `;
      }
    };
    await answered('kind-1', ['question', 'interested']);
    await answered('kind-2', ['interested']);
    await answered('kind-3', ['later']);
    await answered('kind-4', []);
    const refused = await written('kind-5', { sentOn: day - 3 });
    for (const outcome of ['not_interested', 'stop'] as const) {
      await db.outreachResults.recordOutcome({ letterId: refused.id, outcome }, OWNER, time(day));
    }
    const away = await written('kind-6', { sentOn: day - 3 });
    for (const messageId of ['away-1', 'away-2']) {
      await db.mailboxes.recordMessage(
        {
          mailboxId: ownerBox.id,
          messageId,
          threadId: 'away',
          letterId: away.id,
          kind: 'auto_reply',
          receivedAt: time(day),
        },
        SYSTEM,
      );
    }
    expect(await db.outreachResults.answerKinds(during, OWNER)).toEqual([
      { kind: 'interested', companies: 2 },
      { kind: 'auto_reply', companies: 1 },
      { kind: 'later', companies: 1 },
      { kind: 'not_interested', companies: 1 },
      { kind: 'stop', companies: 1 },
    ]);
    // Another period has its own answers; a seller sees none of these numbers.
    expect(
      await db.outreachResults.answerKinds({ from: time(day + 1), to: time(day + 2) }, OWNER),
    ).toEqual([]);
    await expect(db.outreachResults.answerKinds(during, MEMBER)).rejects.toMatchObject({
      code: 'permission_denied',
    });
  });
});

describe('contacts of companies that became clients', () => {
  it('keeps them for 1 095 days, as the contacts of a client (D-063)', async () => {
    const letter = byRecord.get('num-deal');
    let company = await db.repositories.companies.getById(
      letter?.companyId ?? companyIdSchema.parse(uuidv7()),
    );
    if (company === undefined) throw new Error('no company');
    for (const status of ['replied', 'won'] as const) {
      company = moveCompany(company, status, { actor: OWNER, at: time(-37) });
      await db.repositories.companies.update(company, OWNER);
    }
    await db.companies.purgeContacts(time(-37 + 1_094), SYSTEM);
    expect(await db.companies.contact(company.id, OWNER)).toBeDefined();
    await db.companies.purgeContacts(time(-37 + 1_096), SYSTEM);
    expect(await db.companies.contact(company.id, OWNER)).toBeUndefined();
  });
});
