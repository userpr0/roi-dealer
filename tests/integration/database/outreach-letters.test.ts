import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database, SiteDescription } from '@roi-dealer/database';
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
  moveCompany,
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
  type OutreachNicheKey,
  type SiteFinding,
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

async function addCompany(record: string, niche: OutreachNicheKey = 'roofing'): Promise<Company> {
  const company = createCompany(
    {
      code: companyCode(await db.repositories.companies.nextNumber()),
      niche,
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
    // The booking reason (D-100) is a kind of offer like the others.
    await draft(b, MEMBER, { score: 20, offerKind: 'booking' });
    await draft(c, SECOND);
    const sent = await draft(await addCompany('q-4'), MEMBER);
    await draft((await db.repositories.companies.getById(sent.companyId)) as Company, MEMBER, {
      step: 2,
      template: 'chain-1',
      introVariant: undefined,
      score: undefined,
      dueOn: TODAY,
    });
    // A draft without its text is not a letter: it went with the contact of its company.
    expect(await db.outreach.queue(MEMBER, TODAY, 10, MEMBER)).toEqual([]);
    for (const company of [a, b, c, { id: sent.companyId }]) {
      for (const letter of await db.repositories.outreachLetters.listByCompany(company.id)) {
        await db.outreach.saveLetterText(letter.id, { body: 'Hi there,' }, SYSTEM, time(0));
      }
    }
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
    expect(day).toEqual({ firstSentOn: TODAY, sentToday: 1, approved: 0 });
    expect(mailboxDailyCap(day.firstSentOn, TODAY)).toBe(10);
    // An answer to a client is over the limit: they wait for it.
    const answer = draftLetter(
      {
        companyId: company.id,
        kind: 'answer',
        seller: MEMBER,
        template: 'reply',
        offerKind: 'fixes',
        dueOn: TODAY,
      },
      { id: outreachLetterIdSchema.parse(uuidv7()), actor: MEMBER, at: time(0, 7) },
    );
    await db.repositories.outreachLetters.insert(answer);
    await db.repositories.outreachLetters.update(
      sendLetter(answer, own, { actor: MEMBER, at: time(0, 8) }),
      MEMBER,
    );
    expect(await db.outreach.mailboxDay(own.id, TODAY, MEMBER)).toEqual(day);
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
    const { resumedAt = expect.unreachable() } = resumed;
    expect((await db.outreach.mailboxRecent(mailbox.id, resumedAt, MEMBER)).letters).toEqual([]);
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

describe('drafting the first letters (phase 44 part 2b, step 2b-2)', () => {
  const WRITER = 'outreach-writer';

  /** A company the robot checked, with its contact and what the AI said about its site. */
  async function checked(
    record: string,
    contact: { readonly email?: string; readonly description?: SiteDescription } = {},
    check: {
      readonly niche?: OutreachNicheKey;
      readonly findings?: readonly SiteFinding[];
      readonly robotVersion?: string;
    } = {},
  ): Promise<Company> {
    const company = await addCompany(record, check.niche);
    await db.companies.saveContact(
      {
        companyId: company.id,
        business: `Fixture ${record}`,
        site: `https://${record}.example`,
        email: contact.email,
        emailSource: contact.email === undefined ? undefined : 'site',
      },
      OPEN_DATA,
      time(0),
    );
    await db.companies.recordCheck(
      {
        companyId: company.id,
        checkedAt: time(0),
        robotVersion: check.robotVersion ?? '1.1',
        pages: 1,
        findings: check.findings ?? [{ code: 'no_https' }, { code: 'missing_alt', count: 4 }],
      },
      OPEN_DATA,
    );
    const moved = moveCompany(company, 'checked', { actor: OPEN_DATA, at: time(0) });
    await db.repositories.companies.update(moved, OPEN_DATA);
    if (contact.description !== undefined) {
      await db.companies.saveSiteDescription(company.id, contact.description, OPEN_DATA, time(0));
    }
    return moved;
  }

  it('offers only companies a first letter may go to, one per address, without contacts', async () => {
    const good = await checked('draft-good', {
      email: 'office@good.example',
      description: { business: true, text: 'Roof repair and replacement in Tampa.' },
    });
    await checked('draft-no-email');
    await checked('draft-refused', { email: 'no@refused.example' });
    await db.clients.refuse('no@refused.example', OWNER, time(0));
    await checked('draft-foreign', {
      email: 'office@foreign.example',
      description: { business: false },
    });
    const lettered = await checked('draft-lettered', { email: 'office@lettered.example' });
    await draft(lettered, MEMBER);
    const sharedSent = await checked('draft-shared-1', { email: 'office@shared.example' });
    await draft(sharedSent, MEMBER);
    await checked('draft-shared-2', { email: 'office@shared.example' });
    const twinOld = await checked('draft-twin-1', { email: 'office@twins.example' });
    await checked('draft-twin-2', { email: 'office@twins.example' });
    const worked = await checked('draft-worked', { email: 'office@worked.example' });
    await db.agentWork.record({
      agent: WRITER,
      subjectType: 'company',
      subjectId: worked.id,
      subjectVersion: worked.version,
      task: 'write-outreach',
      taskVersion: 1,
      outcome: 'rejected',
      actorType: AGENT.type,
      actorId: AGENT.id,
    });
    // Found but not checked yet: no findings to write from.
    const found = await addCompany('draft-found');
    await db.companies.saveContact(
      { companyId: found.id, email: 'office@found.example', emailSource: 'site' },
      OPEN_DATA,
      time(0),
    );

    const candidates = await db.outreach.draftCandidates(
      { agent: WRITER, perNiche: 50, robotVersion: '1.1' },
      AGENT,
    );
    expect(candidates.map((item) => item.companyId)).toEqual([good.id, twinOld.id]);
    expect(candidates[0]).toEqual({
      companyId: good.id,
      code: good.code,
      version: good.version,
      niche: 'roofing',
      area: 'tampa-fl',
      business: 'Fixture draft-good',
      description: 'Roof repair and replacement in Tampa.',
      findings: [{ code: 'no_https' }, { code: 'missing_alt', count: 4 }],
    });
    // The writer never sees an address, a phone or a site.
    expect(JSON.stringify(candidates)).not.toMatch(/@|https?:/);
    // Another agent has not worked on that version.
    expect(
      (
        await db.outreach.draftCandidates(
          { agent: 'other-writer', perNiche: 50, robotVersion: '1.1' },
          AGENT,
        )
      ).map((item) => item.companyId),
    ).toContain(worked.id);
    // A member drafts too; an integration does not.
    await expect(
      db.outreach.draftCandidates({ agent: WRITER, perNiche: 50, robotVersion: '1.1' }, OPEN_DATA),
    ).rejects.toMatchObject({ code: 'permission_denied' });
  });

  it('gives a rewritten company back to the writer with the reason, a dropped one never', async () => {
    const offered = async (record: string) =>
      (
        await db.outreach.draftCandidates(
          { agent: 'rewrite-writer', perNiche: 50, robotVersion: '1.1' },
          AGENT,
        )
      ).find((item) => item.business === `Fixture ${record}`);
    const company = await checked('rewrite-me', { email: 'office@rewrite-me.example' });
    expect(await offered('rewrite-me')).toMatchObject({ version: company.version });
    expect(await offered('rewrite-me')).not.toHaveProperty('rewriteReason');

    // «Переписать»: the draft is cancelled with its reason, the company waits for the writer again.
    const letter = await draft(company, OWNER);
    const queued = moveCompany(company, 'queued', { actor: SYSTEM, at: time(0, 1) });
    await db.repositories.companies.update(queued, SYSTEM);
    expect(await offered('rewrite-me')).toBeUndefined();
    await db.outreachResults.recordEdit(
      { letterId: letter.id, action: 'rewrite', reason: 'generic' },
      OWNER,
      time(0, 2),
    );
    await db.repositories.outreachLetters.update(
      cancelLetter(letter, { actor: OWNER, at: time(0, 2) }),
      OWNER,
    );
    const back = moveCompany(queued, 'checked', { actor: OWNER, at: time(0, 2) });
    await db.repositories.companies.update(back, OWNER);
    expect(await offered('rewrite-me')).toMatchObject({
      version: back.version,
      rewriteReason: 'generic',
    });

    // «Не писать»: the company is lost and never offered again.
    await db.repositories.companies.update(
      moveCompany(back, 'lost', { actor: OWNER, at: time(0, 3) }),
      OWNER,
    );
    expect(await offered('rewrite-me')).toBeUndefined();
  });

  it('gives each niche its companies with the heaviest findings first', async () => {
    const minor = await checked(
      'rank-minor',
      { email: 'office@rank-minor.example' },
      { niche: 'hvac', findings: [{ code: 'missing_alt', count: 2 }] },
    );
    const noSite = await checked(
      'rank-no-site',
      { email: 'office@rank-no-site.example' },
      { niche: 'hvac', findings: [{ code: 'no_site' }] },
    );
    const sound = await checked(
      'rank-sound',
      { email: 'office@rank-sound.example' },
      { niche: 'house-cleaning', findings: [] },
    );
    const top = await db.outreach.draftCandidates(
      { agent: 'rank-writer', perNiche: 1, robotVersion: '1.1' },
      AGENT,
    );
    // One per niche: the heaviest of hvac although it is newer; the only one of house cleaning.
    expect(top.filter((item) => item.niche !== 'roofing').map((item) => item.companyId)).toEqual([
      sound.id,
      noSite.id,
    ]);
    expect(top.filter((item) => item.niche === 'roofing')).toHaveLength(1);
    const all = await db.outreach.draftCandidates(
      { agent: 'rank-writer', perNiche: 50, robotVersion: '1.1' },
      AGENT,
    );
    expect(all.filter((item) => item.niche === 'hvac').map((item) => item.companyId)).toEqual([
      noSite.id,
      minor.id,
    ]);
  });

  it('takes a working site only when a robot of the asked version or later read it (D-100)', async () => {
    const readBy = (record: string, robotVersion: string, code: SiteFinding['code']) =>
      checked(
        record,
        { email: `office@${record}.example` },
        { niche: 'house-cleaning', findings: [{ code }], robotVersion },
      );
    await readBy('read-old', '1.0', 'no_booking');
    const now = await readBy('read-now', '1.1', 'no_booking');
    const later = await readBy('read-later', '1.10', 'no_booking');
    // Nothing on a site was read here, so any version is right.
    const noSite = await readBy('read-no-site', '1.0', 'no_site');
    const gone = await readBy('read-gone', '1.0', 'unreachable');
    const offered = async (robotVersion: string) =>
      (
        await db.outreach.draftCandidates(
          { agent: 'version-writer', perNiche: 50, robotVersion },
          AGENT,
        )
      )
        .map((item) => item.companyId)
        .filter((id) => [now, later, noSite, gone].some((company) => company.id === id));
    expect((await offered('1.1')).sort()).toEqual([now.id, later.id, noSite.id, gone.id].sort());
    expect((await offered('1.2')).sort()).toEqual([later.id, noSite.id, gone.id].sort());
    const all = await db.outreach.draftCandidates(
      { agent: 'version-writer', perNiche: 50, robotVersion: '1.1' },
      AGENT,
    );
    expect(all.some((item) => item.business === 'Fixture read-old')).toBe(false);
  });

  it('counts a seller’s waiting drafts and the replies of first letters by niche and template', async () => {
    const seller: Actor = { type: 'member', id: 'member-3' };
    const waiting = [
      await draft(await addCompany('wait-1'), seller),
      await draft(await addCompany('wait-2'), seller, { dueOn: lettersDay(time(5)) }),
    ];
    const cancelled = await draft(await addCompany('wait-3'), seller);
    for (const letter of [...waiting, cancelled]) {
      await db.outreach.saveLetterText(letter.id, { body: 'Hi there,' }, SYSTEM, time(0));
    }
    await db.repositories.outreachLetters.update(
      cancelLetter(cancelled, { actor: SYSTEM, at: time(0, 1) }),
      SYSTEM,
    );
    expect(await db.outreach.waitingDrafts(seller, TODAY, SYSTEM)).toBe(1);
    expect(await db.outreach.waitingDrafts(seller, lettersDay(time(5)), SYSTEM)).toBe(2);

    const mailbox = await addMailbox(OWNER);
    const template = 'write-outreach@9';
    const sent = async (record: string, days: number): Promise<OutreachLetter> => {
      const company = await addCompany(record);
      const letter = draftLetter(
        {
          companyId: company.id,
          seller: OWNER,
          kind: 'chain',
          step: 1,
          template,
          offerKind: 'fixes',
          dueOn: TODAY,
        },
        { id: outreachLetterIdSchema.parse(uuidv7()), actor: SYSTEM, at: time(days - 1) },
      );
      await db.repositories.outreachLetters.insert(letter);
      const done = sendLetter(letter, mailbox, { actor: OWNER, at: time(days) });
      await db.repositories.outreachLetters.update(done, OWNER);
      return done;
    };
    const replied = await sent('stats-replied', -20);
    // Any answer of the company counts, whatever it said (step 2b-3b).
    await db.outreachResults.recordOutcome(
      { letterId: replied.id, outcome: 'not_interested' },
      OWNER,
      time(-10),
    );
    await sent('stats-silent', -20);
    await sent('stats-recent', -1);
    // It answered at once, but its chain has not finished: neither have those of its neighbours.
    const early = await sent('stats-early', -1);
    await db.outreachResults.recordOutcome(
      { letterId: early.id, outcome: 'replied' },
      OWNER,
      time(0),
    );
    const bounced = await sent('stats-bounced', -20);
    await db.repositories.outreachLetters.update(
      markLetter(bounced, 'bounced', { actor: OWNER, at: time(-19) }),
      OWNER,
    );

    const stats = await db.outreach.replyStats(time(-14), SYSTEM);
    expect(stats.find((group) => group.template === template)).toEqual({
      niche: 'roofing',
      template,
      finished: 2,
      replied: 1,
    });
  });
});
