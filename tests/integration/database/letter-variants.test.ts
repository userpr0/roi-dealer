import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations, type Database, type LetterAuthor } from '@roi-dealer/database';
import { cancelLetter, sendLetter, toTimestamp, type OutreachLetter } from '@roi-dealer/domain';
import {
  createTestDatabase,
  loadProjectMigrations,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { AGENT, MEMBER, OWNER, SYSTEM } from '../../support/domain.js';
import { addCompany, addLetter, addMailbox, OPEN_DATA } from '../../support/letters.js';

/*
 * «Спросить другую AI» in the database (D-109, migration 0042): who wrote each text of a letter, a
 * press and its answer, taking a variant back, and what is left when the letter goes.
 */

const T0 = Date.parse('2027-01-05T15:00:00.000Z');
const time = (minutes = 0) => toTimestamp(new Date(T0 + minutes * 60_000));

const HAIKU: LetterAuthor = { provider: 'anthropic', model: 'claude-haiku-5-5', taskVersion: 3 };
const GPT: LetterAuthor = { provider: 'openai', model: 'gpt-5.4-mini', taskVersion: 3 };
const FLASH: LetterAuthor = {
  provider: 'google',
  model: 'gemini-3.1-flash-lite',
  taskVersion: 3,
};
const FIRST = { subject: 'Your website', body: 'Hi Fixture team,\n\nA fixture letter.' };
const second = { subject: 'Second', body: 'Written by the second model.' };
const third = { subject: 'Third', body: 'Written by the third model.' };

let test: TestDatabase;
let db: Database;

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  await registerPrincipal(db, OPEN_DATA);
});

afterAll(async () => {
  await test.drop();
});

/** A first letter in the owner's queue, written by Claude. */
async function draft(author: LetterAuthor | 'unknown' = HAIKU) {
  const company = await addCompany(db, OWNER, time());
  const letter = await addLetter(db, company.id, { seller: OWNER, draftedAt: time() });
  if (author !== 'unknown') {
    await db.outreachVariants.recordFirst(letter.id, author, AGENT, time());
  }
  return letter;
}

/** Presses the button and lets a model answer; returns the number of the new variant. */
async function press(letter: OutreachLetter, author: LetterAuthor, text: typeof second) {
  expect(await db.outreachVariants.ask(letter.id, OWNER, time(1))).toBe(true);
  const [request] = await db.outreachVariants.asked(5, AGENT);
  return db.transaction((scope) =>
    scope.outreachVariants.written(request?.id ?? -1, { author, text }, AGENT, time(2)),
  );
}

const textOf = (letter: OutreachLetter) => db.outreach.letterText(letter.id, OWNER);

async function storedVariantTexts(letter: OutreachLetter): Promise<number[]> {
  const rows = await db.sql<{ number: number }[]>`
    select number from outreach_variant_texts where letter_id = ${letter.id} order by number
  `;
  return rows.map((row) => row.number);
}

describe('the variants of a letter (migration 0042)', () => {
  it('keeps every variant with its author and takes any of them back', async () => {
    const letter = await draft();
    expect(await db.outreachVariants.of(letter.id, OWNER)).toEqual({
      written: [{ number: 1, author: HAIKU }],
      current: 1,
      waiting: false,
      asks: 0,
    });
    expect(await db.outreachVariants.anyAsked('chain')).toBe(false);

    expect(await db.outreachVariants.ask(letter.id, OWNER, time(1))).toBe(true);
    // A second press waits for the first answer.
    expect(await db.outreachVariants.ask(letter.id, OWNER, time(1))).toBe(false);
    expect(await db.outreachVariants.anyAsked('chain')).toBe(true);
    expect((await db.outreachVariants.of(letter.id, OWNER)).waiting).toBe(true);
    const [request] = await db.outreachVariants.asked(5, AGENT);
    expect(request).toMatchObject({
      letterId: letter.id,
      open: true,
      offerKind: 'fixes',
      niche: 'roofing',
      area: 'tampa-fl',
      tried: ['claude-haiku-5-5'],
    });
    // The writer never gets an address, a phone or a site.
    expect(Object.keys(request ?? {})).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/email|phone|site/)]),
    );
    const number = await db.transaction((scope) =>
      scope.outreachVariants.written(
        request?.id ?? -1,
        { author: GPT, text: second },
        AGENT,
        time(2),
      ),
    );
    expect(number).toBe(2);
    expect(await textOf(letter)).toEqual(second);
    expect(await db.outreachVariants.text(letter.id, 1, OWNER)).toEqual(FIRST);

    // The person's own words stay with the variant they corrected.
    await db.outreach.saveLetterText(letter.id, { ...second, body: 'My words.' }, OWNER, time(3));
    expect(await press(letter, FLASH, third)).toBe(3);
    expect(await db.outreachVariants.of(letter.id, OWNER)).toEqual({
      written: [
        { number: 1, author: HAIKU },
        { number: 2, author: GPT },
        { number: 3, author: FLASH },
      ],
      current: 3,
      waiting: false,
      asks: 2,
    });
    const back = await db.transaction((scope) =>
      scope.outreachVariants.choose(letter.id, 2, OWNER, time(4)),
    );
    expect(back).toBe(true);
    expect(await textOf(letter)).toEqual({ ...second, body: 'My words.' });
    expect((await db.outreachVariants.of(letter.id, OWNER)).current).toBe(2);
    expect(await db.outreachVariants.text(letter.id, 3, OWNER)).toEqual(third);
    expect(
      await db.transaction((scope) => scope.outreachVariants.choose(letter.id, 9, OWNER, time(4))),
    ).toBe(false);
  });

  it('remembers which variant was sent and deletes the texts of the others', async () => {
    const mailbox = await addMailbox(db, OWNER, time(-60));
    const letter = await draft();
    await press(letter, GPT, second);
    await db.transaction(async (scope) => {
      await scope.outreachVariants.choose(letter.id, 1, OWNER, time(3));
      await scope.repositories.outreachLetters.update(
        sendLetter(letter, mailbox, { actor: OWNER, at: time(4) }),
        OWNER,
      );
      await scope.outreachVariants.take(letter.id, OWNER, time(4));
    });
    const rows = await db.sql<{ number: number; taken: boolean }[]>`
      select number, taken_at is not null as taken from outreach_variants
      where letter_id = ${letter.id} order by number
    `;
    expect([...rows]).toEqual([
      { number: 1, taken: true },
      { number: 2, taken: false },
    ]);
    expect(await textOf(letter)).toEqual(FIRST);
    expect(await storedVariantTexts(letter)).toEqual([]);
    // A sent letter has no other variants to ask for or to choose.
    expect(await db.outreachVariants.ask(letter.id, OWNER, time(5))).toBe(false);
    expect(
      await db.transaction((scope) => scope.outreachVariants.choose(letter.id, 2, OWNER, time(5))),
    ).toBe(false);
  });

  it('records a refused letter, a missing model and a letter that left meanwhile', async () => {
    const letter = await draft();
    await db.outreachVariants.ask(letter.id, OWNER, time(1));
    const [first] = await db.outreachVariants.asked(5, AGENT);
    await db.outreachVariants.failed(
      first?.id ?? -1,
      { failure: 'rejected', author: GPT },
      AGENT,
      time(2),
    );
    // A refused letter is a press, and its model is not asked again.
    expect(await db.outreachVariants.of(letter.id, OWNER)).toMatchObject({
      current: 1,
      waiting: false,
      asks: 1,
    });
    await db.outreachVariants.ask(letter.id, OWNER, time(3));
    const [again] = await db.outreachVariants.asked(5, AGENT);
    expect(again?.tried).toEqual(['claude-haiku-5-5', 'gpt-5.4-mini']);
    await db.outreachVariants.failed(again?.id ?? -1, { failure: 'no_model' }, AGENT, time(4));
    expect((await db.outreachVariants.of(letter.id, OWNER)).asks).toBe(1);

    const answers = (await db.outreachVariants.unshown(50, SYSTEM)).filter(
      (answer) => answer.letterId === letter.id,
    );
    expect(answers).toMatchObject([
      { failure: 'rejected', author: GPT, askedBy: OWNER },
      { failure: 'no_model' },
    ]);
    expect(answers[1]).not.toHaveProperty('author');
    for (const answer of answers) {
      await db.outreachVariants.markShown(answer.id, SYSTEM, time(5));
    }

    await db.outreachVariants.ask(letter.id, OWNER, time(6));
    await db.repositories.outreachLetters.update(
      cancelLetter(letter, { actor: OWNER, at: time(7) }),
      OWNER,
    );
    const [late] = await db.outreachVariants.asked(5, AGENT);
    expect(late?.open).toBe(false);
    const number = await db.transaction((scope) =>
      scope.outreachVariants.written(
        late?.id ?? -1,
        { author: FLASH, text: third },
        AGENT,
        time(8),
      ),
    );
    expect(number).toBeUndefined();
    expect(await textOf(letter)).toEqual(FIRST);
    // Nobody waits for that answer: it is closed and not shown.
    expect(await db.outreachVariants.anyAsked('chain')).toBe(false);
    const left = await db.outreachVariants.unshown(50, SYSTEM);
    expect(left.filter((answer) => answer.letterId === letter.id)).toEqual([]);
  });

  it('gives a letter without a known author its first number only with another variant', async () => {
    const letter = await draft('unknown');
    expect(await db.outreachVariants.of(letter.id, OWNER)).toEqual({
      written: [],
      waiting: false,
      asks: 0,
    });
    expect(await press(letter, GPT, second)).toBe(2);
    expect(await db.outreachVariants.of(letter.id, OWNER)).toEqual({
      written: [{ number: 1 }, { number: 2, author: GPT }],
      current: 2,
      waiting: false,
      asks: 1,
    });
    expect(await db.outreachVariants.text(letter.id, 1, OWNER)).toEqual(FIRST);
  });

  it('keeps sellers apart, an answer unchanged, and deletes the texts with the letter’s', async () => {
    const letter = await draft();
    await press(letter, GPT, second);
    for (const work of [
      () => db.outreachVariants.of(letter.id, MEMBER),
      () => db.outreachVariants.ask(letter.id, MEMBER, time(3)),
      () => db.outreachVariants.text(letter.id, 1, MEMBER),
      () => db.transaction((scope) => scope.outreachVariants.choose(letter.id, 1, MEMBER, time(3))),
    ]) {
      await expect(work()).rejects.toMatchObject({ code: 'permission_denied' });
    }
    await expect(
      db.sql`update outreach_variants set model = 'gpt-5.5' where letter_id = ${letter.id}`,
    ).rejects.toMatchObject({ constraint_name: 'outreach_variants_update_forbidden' });
    await expect(
      db.sql`delete from outreach_variants where letter_id = ${letter.id}`,
    ).rejects.toMatchObject({ code: '23001' });

    expect(await storedVariantTexts(letter)).toEqual([1]);
    await db.companies.eraseContact(letter.companyId, OWNER);
    expect(await textOf(letter)).toBeUndefined();
    expect(await storedVariantTexts(letter)).toEqual([]);
  });
});

describe('letters drafted before migration 0042', () => {
  it('get the author the journals know', async () => {
    const old = await createTestDatabase({ migrate: false });
    try {
      const migrations = await loadProjectMigrations();
      const at = migrations.findIndex((migration) => migration.id === '0042_letter_variants');
      await runMigrations(old.database.sql, migrations.slice(0, at));
      await registerPrincipal(old.database, OPEN_DATA);
      await registerPrincipal(old.database, AGENT);
      const drafted = async (correlationId?: string) => {
        const company = await addCompany(old.database, OWNER, time());
        const letter = await addLetter(old.database, company.id, {
          seller: OWNER,
          draftedAt: time(),
          text: 'none',
        });
        // The text as that version stored it: later columns do not exist yet.
        await old.database.sql`
          insert into outreach_letter_texts (letter_id, subject, body, recorded_at)
          values (${letter.id}, ${FIRST.subject}, ${FIRST.body}, ${time()})
        `;
        if (correlationId === undefined) return letter;
        const call = {
          task: 'write-outreach',
          taskVersion: 3,
          purpose: 'task' as const,
          inputTokens: 900,
          outputTokens: 200,
          costMicroUsd: 190,
          latencyMs: 900,
          outcome: 'ok' as const,
          actorType: 'agent' as const,
          actorId: 'outreach-writer',
          correlationId,
        };
        // The first letter was sent back by the checks; the second one was kept.
        await old.database.aiCalls.record({ ...call, provider: 'openai', model: 'gpt-5.4-mini' });
        await old.database.aiCalls.record({
          ...call,
          provider: 'anthropic',
          model: 'claude-haiku-5-5',
        });
        await old.database.agentWork.record({
          agent: 'outreach-writer',
          subjectType: 'company',
          subjectId: company.id,
          subjectVersion: 2,
          task: 'write-outreach',
          taskVersion: 3,
          outcome: 'done',
          result: { letter: letter.id, attempts: 2 },
          actorType: 'agent',
          actorId: 'outreach-writer',
          correlationId,
        });
        return letter;
      };
      const known = await drafted('outreach-draft-P-000001-v2');
      const unknown = await drafted();
      await runMigrations(old.database.sql, migrations);

      expect(await old.database.outreachVariants.of(known.id, OWNER)).toEqual({
        written: [{ number: 1, author: HAIKU }],
        current: 1,
        waiting: false,
        asks: 0,
      });
      expect(await old.database.outreachVariants.of(unknown.id, OWNER)).toEqual({
        written: [],
        waiting: false,
        asks: 0,
      });
      expect(await old.database.outreachVariants.unshown(50, SYSTEM)).toEqual([]);
    } finally {
      await old.drop();
    }
  });
});
