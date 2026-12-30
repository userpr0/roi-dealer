import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database, LetterAuthor, LetterText } from '@roi-dealer/database';
import {
  cancelLetter,
  sendLetter,
  toTimestamp,
  type Actor,
  type Company,
  type OutreachLetter,
  type OutreachMailbox,
  type ReplyNote,
} from '@roi-dealer/domain';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { AGENT, MEMBER, OWNER, SYSTEM } from '../../support/domain.js';
import {
  addCompany,
  addLetter,
  addMailbox,
  addReplied,
  OPEN_DATA,
  pasteReply,
} from '../../support/letters.js';

/*
 * The draft of an answer to a client (step 2b-3c, migration 0043): the client's words wait with the
 * draft, the first press is the first draft, and nothing of the text is left when the answer leaves
 * or a day passes.
 */

const T0 = Date.parse('2027-01-06T15:00:00.000Z');
const time = (minutes = 0) => toTimestamp(new Date(T0 + minutes * 60_000));
const HOUR = 60;

const HAIKU: LetterAuthor = { provider: 'anthropic', model: 'claude-haiku-5-5', taskVersion: 1 };
const GPT: LetterAuthor = { provider: 'openai', model: 'gpt-5.4-mini', taskVersion: 1 };

const WORDS = 'Sounds good. How much is it, and can you start on Monday?';
const NOTE: ReplyNote = {
  intent: 'interested',
  topics: ['first_job', 'timing'],
  unknown: ['can you start on Monday?'],
};
const first: LetterText = { body: 'Hi there,\n\nThe first draft.', note: NOTE };
const second: LetterText = {
  body: 'Hi there,\n\nThe second draft.',
  note: { ...NOTE, unknown: [] },
};

let test: TestDatabase;
let db: Database;
let mailbox: OutreachMailbox;

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  await registerPrincipal(db, OPEN_DATA);
  mailbox = await addMailbox(db, OWNER, time(-7 * 24 * HOUR));
});

afterAll(async () => {
  await test.drop();
});

/** A company that answered the seller's first letter. */
async function replied(seller: Actor = OWNER, minutes = 0): Promise<Company> {
  const box = seller === OWNER ? mailbox : await addMailbox(db, seller, time(-7 * 24 * HOUR));
  return addReplied(db, { seller, mailbox: box, at: time(minutes) });
}

const paste = (company: Company, minutes = 1): Promise<OutreachLetter> =>
  pasteReply(db, company, { seller: OWNER, at: time(minutes), words: WORDS });

const requestOf = async (letter: OutreachLetter, minutes: number) =>
  (await db.outreachReplies.asked(50, AGENT, time(minutes))).find(
    (request) => request.letterId === letter.id,
  );

async function answer(letter: OutreachLetter, author: LetterAuthor, text: LetterText, minutes = 2) {
  const request = await requestOf(letter, minutes);
  return db.transaction((scope) =>
    scope.outreachVariants.written(request?.id ?? -1, { author, text }, AGENT, time(minutes)),
  );
}

/** How many texts of an answer are stored: the client's words, the draft, its other variants. */
async function stored(letter: OutreachLetter): Promise<readonly [number, number, number]> {
  const [row] = await db.sql<{ words: number; draft: number; variants: number }[]>`
    select
      (select count(*)::int from outreach_client_texts where letter_id = ${letter.id}) as words,
      (select count(*)::int from outreach_letter_texts where letter_id = ${letter.id}) as draft,
      (select count(*)::int from outreach_variant_texts where letter_id = ${letter.id}) as variants
  `;
  return [row?.words ?? -1, row?.draft ?? -1, row?.variants ?? -1];
}

describe('the draft of an answer to a client (migration 0043)', () => {
  it('is written from the pasted words, asked again, taken back and sent without a trace', async () => {
    const company = await replied();
    const letter = await paste(company);
    expect(await db.outreachReplies.openReply(company.id, OWNER, time(1))).toEqual({
      letterId: letter.id,
      version: 1,
      written: false,
    });
    expect(await db.outreachVariants.anyAsked('answer')).toBe(true);
    // The letters' writer never sees an answer to a client.
    expect(await db.outreachVariants.anyAsked('chain')).toBe(false);
    expect(await db.outreachVariants.asked(50, AGENT)).toEqual([]);
    const request = await requestOf(letter, 1);
    expect(request).toEqual({
      id: request?.id,
      letterId: letter.id,
      code: company.code,
      niche: 'roofing',
      offerKind: 'fixes',
      letter: WORDS,
      tried: [],
    });

    expect(await answer(letter, HAIKU, first)).toBe(1);
    expect((await db.outreachReplies.openReply(company.id, OWNER, time(2)))?.written).toBe(true);
    expect(await db.outreach.letterText(letter.id, OWNER)).toEqual(first);
    // The first draft is not a press of «Спросить другую AI».
    expect(await db.outreachVariants.of(letter.id, OWNER)).toEqual({
      written: [{ number: 1, author: HAIKU }],
      current: 1,
      waiting: false,
      asks: 0,
    });
    const shown = await db.outreachVariants.unshown(50, SYSTEM);
    expect(shown).toMatchObject([
      { letterId: letter.id, kind: 'answer', number: 1, intent: 'interested', author: HAIKU },
    ]);

    expect(await db.outreachVariants.ask(letter.id, OWNER, time(3))).toBe(true);
    expect((await requestOf(letter, 3))?.tried).toEqual(['claude-haiku-5-5']);
    expect(await answer(letter, GPT, second, 4)).toBe(2);
    expect((await db.outreachVariants.of(letter.id, OWNER)).asks).toBe(1);
    // The questions left for the person come back with the variant they belong to.
    expect(await db.outreachVariants.text(letter.id, 1, OWNER)).toEqual(first);
    await db.transaction((scope) => scope.outreachVariants.choose(letter.id, 1, OWNER, time(5)));
    expect(await db.outreach.letterText(letter.id, OWNER)).toEqual(first);
    expect(await stored(letter)).toEqual([1, 1, 2]);

    await db.transaction(async (scope) => {
      await scope.repositories.outreachLetters.update(
        sendLetter(letter, mailbox, { actor: OWNER, at: time(6) }),
        OWNER,
      );
      await scope.outreachVariants.take(letter.id, OWNER, time(6));
      await scope.outreachReplies.forgetTexts(letter.id, OWNER);
    });
    expect(await stored(letter)).toEqual([0, 0, 0]);
    expect(await db.outreachReplies.openReply(company.id, OWNER, time(7))).toBeUndefined();
    // Codes stay: what the client asked about and whose variant left.
    const codes = await db.sql<{ intent: string; topics: string[]; taken: boolean }[]>`
      select intent, topics, taken_at is not null as taken from outreach_variants
      where letter_id = ${letter.id} order by number
    `;
    expect([...codes]).toEqual([
      { intent: 'interested', topics: ['first_job', 'timing'], taken: true },
      { intent: 'interested', topics: ['first_job', 'timing'], taken: false },
    ]);
  });

  it('keeps the client’s words out of the journal of events', async () => {
    const letter = await paste(await replied());
    await answer(letter, HAIKU, first);
    const [row] = await db.sql<{ found: number }[]>`
      select count(*)::int as found from events
      where payload::text ilike '%Monday%' or payload::text ilike '%first draft%'
    `;
    expect(row?.found).toBe(0);
  });

  it('names the refusal a model read, and counts only the presses after the first', async () => {
    const letter = await paste(await replied());
    const request = await requestOf(letter, 2);
    await db.outreachVariants.failed(
      request?.id ?? -1,
      { failure: 'refusal', author: HAIKU, intent: 'stop' },
      AGENT,
      time(2),
    );
    expect(await db.outreachVariants.of(letter.id, OWNER)).toEqual({
      written: [],
      waiting: false,
      asks: 0,
    });
    const answers = await db.outreachVariants.unshown(50, SYSTEM);
    expect(answers.find((item) => item.letterId === letter.id)).toMatchObject({
      kind: 'answer',
      failure: 'refusal',
      intent: 'stop',
      author: HAIKU,
    });

    // The person thinks it is not a refusal and asks another model.
    expect(await db.outreachVariants.ask(letter.id, OWNER, time(3))).toBe(true);
    expect((await requestOf(letter, 3))?.tried).toEqual(['claude-haiku-5-5']);
    expect(await answer(letter, GPT, second, 4)).toBe(1);
    expect((await db.outreachVariants.of(letter.id, OWNER)).asks).toBe(1);
  });

  it('reads no words older than the limit, deleted yet or not, and then deletes all of them', async () => {
    const company = await replied();
    const letter = await paste(company);
    await answer(letter, HAIKU, first);
    expect(await db.outreachVariants.ask(letter.id, OWNER, time(3))).toBe(true);
    const request = await requestOf(letter, 3);
    const late = 19 * HOUR;
    expect(await db.outreachReplies.openReply(company.id, OWNER, time(late))).toBeUndefined();
    expect((await requestOf(letter, late))?.letter).toBeUndefined();
    // An answer that comes too late is stored nowhere and nobody is told.
    const number = await db.transaction((scope) =>
      scope.outreachVariants.written(
        request?.id ?? -1,
        { author: GPT, text: second },
        AGENT,
        time(late),
      ),
    );
    expect(number).toBeUndefined();
    expect(await db.outreachVariants.ask(letter.id, OWNER, time(late))).toBe(false);

    const fresh = await paste(await replied(OWNER, late - 5), late - 4);
    expect(await stored(letter)).toEqual([1, 1, 0]);
    await db.companies.purgeContacts(time(late), SYSTEM);
    expect(await stored(letter)).toEqual([0, 0, 0]);
    expect(await stored(fresh)).toEqual([1, 0, 0]);
  });

  it('deletes the words with the company’s contacts and with a cancelled draft', async () => {
    const byErase = await replied();
    const byEmail = await replied();
    const cancelled = await replied();
    const letters = [await paste(byErase), await paste(byEmail), await paste(cancelled)] as const;
    await db.companies.saveContact(
      { companyId: byEmail.id, email: 'info@fixture.example', emailSource: 'site' },
      OWNER,
      time(1),
    );
    await db.companies.eraseContact(byErase.id, OWNER);
    expect(await stored(letters[0])).toEqual([0, 0, 0]);
    await db.companies.forgetEmail('Info@fixture.example', OWNER);
    expect(await stored(letters[1])).toEqual([0, 0, 0]);
    await db.repositories.outreachLetters.update(
      cancelLetter(letters[2], { actor: OWNER, at: time(3) }),
      OWNER,
    );
    expect(await db.outreachReplies.openReply(cancelled.id, OWNER, time(3))).toBeUndefined();
    await db.companies.purgeContacts(time(4), SYSTEM);
    expect(await stored(letters[2])).toEqual([0, 0, 0]);
  });

  it('keeps sellers apart, an empty text out and the codes of an answer unchanged', async () => {
    const company = await replied();
    const letter = await paste(company);
    await answer(letter, HAIKU, first);
    for (const work of [
      () => db.outreachReplies.openReply(company.id, MEMBER, time(2)),
      () => db.outreachReplies.forgetTexts(letter.id, MEMBER),
      () => db.outreachReplies.saveClientText(letter.id, WORDS, MEMBER, time(2)),
      // The writer gets the words only with a press, and never works with the letters themselves.
      () => db.outreachReplies.openReply(company.id, AGENT, time(2)),
      () => db.outreachReplies.waiting(5, MEMBER),
    ]) {
      await expect(work()).rejects.toMatchObject({ code: 'permission_denied' });
    }
    const other = await addLetter(db, (await replied()).id, {
      seller: OWNER,
      draftedAt: time(1),
      letter: { kind: 'answer', step: undefined, template: 'draft-reply@1' },
      text: 'none',
    });
    for (const text of ['  ', 'x'.repeat(4_001)]) {
      await expect(
        db.outreachReplies.saveClientText(other.id, text, OWNER, time(2)),
      ).rejects.toMatchObject({ code: 'invariant_violation' });
    }
    await expect(
      db.sql`update outreach_variants set topics = '{ai}' where letter_id = ${letter.id}`,
    ).rejects.toMatchObject({ constraint_name: 'outreach_variants_update_forbidden' });
    await expect(
      db.sql`
        insert into outreach_variants (letter_id, status, failure, provider, model, task_version,
          asked_at, finished_at, actor_type, actor_id)
        values (${other.id}, 'failed', 'refusal', 'openai', 'gpt-5.4-mini', 1, now(), now(),
          'owner', ${OWNER.id})
      `,
    ).rejects.toMatchObject({ constraint_name: 'outreach_variants_state' });
  });

  it('lists the companies of every seller that wait, the longest wait first', async () => {
    const mine = await replied(OWNER, -200);
    const theirs = await replied(MEMBER, -300);
    const waiting = await db.outreachReplies.waiting(100, SYSTEM);
    const codes = waiting.map((company) => company.companyCode);
    expect(codes.indexOf(theirs.code)).toBeLessThan(codes.indexOf(mine.code));
    expect(waiting.find((company) => company.companyId === theirs.id)).toEqual({
      companyId: theirs.id,
      companyCode: theirs.code,
      version: theirs.version,
      niche: 'roofing',
      seller: MEMBER,
      answeredAt: time(-300),
    });
  });

  it('counts whose drafts people send and what they correct in answers, apart from letters', async () => {
    const before = await db.outreachVariants.choices(OWNER);
    const corrected = async () =>
      (await db.outreachResults.editStats('answer', OWNER)).find((item) => item.taskVersion === 1);
    const chainCorrections = async () =>
      (await db.outreachResults.editStats('chain', OWNER)).map(({ changed, reasons }) => ({
        changed,
        reasons,
      }));
    const chain = await chainCorrections();
    const earlier = await corrected();
    const count = (choices: typeof before, model: string) =>
      choices.find((choice) => choice.kind === 'answer' && choice.model === model) ?? {
        offered: 0,
        taken: 0,
      };
    const letter = await paste(await replied());
    await answer(letter, HAIKU, first);
    await db.outreachVariants.ask(letter.id, OWNER, time(3));
    await answer(letter, GPT, second, 4);
    // A draft that has not left yet is no choice.
    expect(await db.outreachVariants.choices(OWNER)).toEqual(before);
    await db.transaction(async (scope) => {
      await scope.repositories.outreachLetters.update(
        sendLetter(letter, mailbox, { actor: OWNER, at: time(5) }),
        OWNER,
      );
      await scope.outreachVariants.take(letter.id, OWNER, time(5));
      await scope.outreachResults.recordEdit(
        { letterId: letter.id, action: 'edit', reason: 'tone' },
        OWNER,
        time(5),
      );
      await scope.outreachReplies.forgetTexts(letter.id, OWNER);
    });
    const after = await db.outreachVariants.choices(OWNER);
    expect(count(after, 'gpt-5.4-mini')).toMatchObject({
      offered: count(before, 'gpt-5.4-mini').offered + 1,
      taken: count(before, 'gpt-5.4-mini').taken + 1,
    });
    expect(count(after, 'claude-haiku-5-5')).toMatchObject({
      offered: count(before, 'claude-haiku-5-5').offered + 1,
      taken: count(before, 'claude-haiku-5-5').taken,
    });

    const tones = (item: Awaited<ReturnType<typeof corrected>>): number =>
      item?.reasons.find((row) => row.reason === 'tone')?.count ?? 0;
    const later = await corrected();
    expect(later).toMatchObject({
      handled: (earlier?.handled ?? 0) + 1,
      changed: (earlier?.changed ?? 0) + 1,
    });
    expect(tones(later)).toBe(tones(earlier) + 1);
    expect(await chainCorrections()).toEqual(chain);
  });
});

describe('the versions of the letters’ instructions (D-117)', () => {
  it('counts a company and a correction under the version of the text that left', async () => {
    const send = async (taken: 1 | 2, minutes: number, answered: boolean, corrected = false) => {
      const company = await addCompany(db, OWNER, time(minutes));
      const letter = await addLetter(db, company.id, { seller: OWNER, draftedAt: time(minutes) });
      await db.outreachVariants.recordFirst(
        letter.id,
        { ...HAIKU, taskVersion: 8 },
        AGENT,
        time(minutes),
      );
      await db.outreachVariants.ask(letter.id, OWNER, time(minutes));
      const [request] = await db.outreachVariants.asked(50, AGENT);
      await db.transaction(async (scope) => {
        await scope.outreachVariants.written(
          request?.id ?? -1,
          { author: { ...GPT, taskVersion: 9 }, text: { subject: 'New', body: 'New words.' } },
          AGENT,
          time(minutes),
        );
        await scope.outreachVariants.choose(letter.id, taken, OWNER, time(minutes));
        await scope.repositories.outreachLetters.update(
          sendLetter(letter, mailbox, { actor: OWNER, at: time(minutes) }),
          OWNER,
        );
        await scope.outreachVariants.take(letter.id, OWNER, time(minutes));
        if (corrected) {
          await scope.outreachResults.recordEdit(
            { letterId: letter.id, action: 'edit', reason: 'length' },
            OWNER,
            time(minutes),
          );
        }
        if (answered) {
          await scope.outreachResults.recordOutcome(
            { letterId: letter.id, outcome: 'replied' },
            OWNER,
            time(minutes),
          );
        }
      });
    };
    await send(1, 10, false, true);
    await send(2, 10, false);
    await send(2, 100, false, true);
    await send(2, 100, true);
    // A chain is finished when its first letter is old enough: an early answer waits for it too.
    expect(await db.outreachResults.versionResults(time(50), OWNER)).toEqual([
      { taskVersion: 9, finished: 1, replied: 0 },
      { taskVersion: 8, finished: 1, replied: 0 },
    ]);
    expect(await db.outreachResults.versionResults(time(200), OWNER)).toEqual([
      { taskVersion: 9, finished: 3, replied: 1 },
      { taskVersion: 8, finished: 1, replied: 0 },
    ]);
    // A version that has just started is listed with nothing finished.
    expect(await db.outreachResults.versionResults(time(0), OWNER)).toEqual([
      { taskVersion: 9, finished: 0, replied: 0 },
      { taskVersion: 8, finished: 0, replied: 0 },
    ]);

    // A letter given back to the writer counts under the version it was last written by.
    const company = await addCompany(db, OWNER, time(110));
    const given = await addLetter(db, company.id, { seller: OWNER, draftedAt: time(110) });
    const author = { ...HAIKU, taskVersion: 9 };
    await db.outreachVariants.recordFirst(given.id, author, AGENT, time(110));
    await db.outreachResults.recordEdit(
      { letterId: given.id, action: 'rewrite', reason: 'facts' },
      OWNER,
      time(110),
    );
    const versions = await db.outreachResults.editStats('chain', OWNER);
    expect(versions.filter((item) => (item.taskVersion ?? 0) >= 8)).toEqual([
      {
        taskVersion: 9,
        handled: 4,
        changed: 2,
        reasons: [
          { reason: 'facts', count: 1 },
          { reason: 'length', count: 1 },
        ],
      },
      { taskVersion: 8, handled: 1, changed: 1, reasons: [{ reason: 'length', count: 1 }] },
    ]);
  });
});
