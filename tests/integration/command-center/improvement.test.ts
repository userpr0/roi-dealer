import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCommandCenter,
  panelCard,
  sendWeeklyReview,
  weeklyImprovement,
} from '@roi-dealer/command-center';
import type { Database, LetterAuthor } from '@roi-dealer/database';
import {
  sendLetter,
  toTimestamp,
  workQuerySchema,
  type EditReason,
  type OutreachMailbox,
} from '@roi-dealer/domain';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { AGENT, OWNER } from '../../support/domain.js';
import { addCompany, addLetter, addMailbox, OPEN_DATA } from '../../support/letters.js';
import { createCapturingLogger } from '../../support/logger.js';
import { ownerRouter } from '../../support/owner-router.js';

/*
 * «Что улучшить» on a real database (D-117): silent before the first letter of AI, then its own
 * message after Monday's review, with the weak place the panel's card shows for the same days.
 */

const DAY_MS = 86_400_000;
// Monday 1 February 2027, 10:00 in New York: the first letters. The review comes a week later.
const T0 = Date.parse('2027-02-01T15:00:00.000Z');
const MONDAY = T0 + 7 * DAY_MS - 7 * 3_600_000;
const time = (days: number, minutes = 0) =>
  toTimestamp(new Date(T0 + days * DAY_MS + minutes * 60_000));

const WRITER: LetterAuthor = { provider: 'anthropic', model: 'claude-haiku-5-5', taskVersion: 4 };
const { logger } = createCapturingLogger('bot');

let test: TestDatabase;
let db: Database;
let mailbox: OutreachMailbox;

/** A letter of AI the owner sent on day `day`, corrected first when there is a `reason`. */
async function letterOfAi(day: number, minutes: number, reason?: EditReason) {
  const at = time(day, minutes);
  const company = await addCompany(db, OWNER, at);
  const letter = await addLetter(db, company.id, { seller: OWNER, draftedAt: at });
  await db.outreachVariants.recordFirst(letter.id, WRITER, AGENT, at);
  await db.transaction(async (scope) => {
    if (reason !== undefined) {
      await scope.outreachResults.recordEdit(
        { letterId: letter.id, action: 'edit', reason },
        OWNER,
        at,
      );
    }
    await scope.repositories.outreachLetters.update(
      sendLetter(letter, mailbox, { actor: OWNER, at }),
      OWNER,
    );
    await scope.outreachVariants.take(letter.id, OWNER, at);
  });
}

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  await registerPrincipal(db, OPEN_DATA);
  mailbox = await addMailbox(db, OWNER, time(-1));
});

afterAll(async () => {
  await test.drop();
});

describe('the weekly improvement on a real database', () => {
  it('is silent until AI has written a letter that went out', async () => {
    expect(await weeklyImprovement(db, T0)).toBeUndefined();
    // A letter nobody recorded the author of says nothing about an instruction.
    const company = await addCompany(db, OWNER, time(0));
    await addLetter(db, company.id, { seller: OWNER, sent: { mailbox, at: time(0) } });
    expect(await weeklyImprovement(db, T0 + DAY_MS)).toBeUndefined();
  });

  it('names what people correct most and the weak place of the panel’s card', async () => {
    for (let index = 0; index < 12; index += 1) {
      await letterOfAi(index % 5, 10 + index, index < 10 ? 'generic' : undefined);
    }
    // Ten more waited in the queue all week: the plan was higher than what went out.
    for (let index = 0; index < 10; index += 1) {
      const company = await addCompany(db, OWNER, time(0));
      await addLetter(db, company.id, { seller: OWNER, draftedAt: time(0) });
    }
    const text = (await weeklyImprovement(db, MONDAY)) ?? '';
    expect(text).toContain(
      '✏️ Первые письма, инструкция 4: исправили 10 из 12. Чаще всего — «слишком общее»: 10.\n',
    );
    expect(text).toContain(
      '💬 Ответили на письма, инструкция 4: законченных цепочек ещё нет. Рано судить: нужно 300 компаний.',
    );
    expect(text).toContain('👉 Одно изменение недели: «Первые письма» — «слишком общее».');

    const card = await panelCard(
      db,
      OWNER,
      workQuerySchema.parse({
        code: 'all',
        period: 'custom',
        from: '2027-02-01',
        to: '2027-02-07',
      }),
      MONDAY,
    );
    const weak = card?.scores.find((score) => score.title === card.focus?.title);
    expect(weak?.key).toBe('letters');
    expect(text).toContain(
      `📉 Слабое место недели — «${weak?.title ?? ''}»: ${weak?.text ?? ''}. ${card?.focus?.text ?? ''}`,
    );
  });

  it('comes as its own message after Monday’s review and on /review', async () => {
    const block = (await weeklyImprovement(db, MONDAY)) ?? expect.unreachable();
    const sent: string[] = [];
    const deliver = (text: string) => {
      sent.push(text);
      return Promise.resolve();
    };
    await sendWeeklyReview(db, '2027-02-08', MONDAY, { deliver, logger });
    expect(sent).toHaveLength(2);
    expect(sent[0]).toContain('🗓 Недельный разбор');
    expect(sent[0]).toContain('✉️ Письма недели: отправлено 13');
    expect(sent[1]).toBe(block);

    const { commands, callbacks } = createCommandCenter({
      database: db,
      logger,
      deliverDigest: () => Promise.resolve(),
      now: () => MONDAY,
    });
    const owner = ownerRouter({ logger, commands, callbacks });
    await owner.send('/review');
    expect(owner.messages.map((message) => message.text.split('\n')[0])).toEqual([
      expect.stringContaining('🗓 Недельный разбор') as string,
      '🔧 Что улучшить',
    ]);
  });

  it('neither stops nor repeats Monday’s review when it cannot be counted', async () => {
    const { logger: capturing, records } = createCapturingLogger('bot');
    const broken: Database = {
      ...db,
      outreachResults: {
        ...db.outreachResults,
        editStats: () => Promise.reject(new Error('column does not exist')),
      },
    };
    const sent: string[] = [];
    const deliver = (text: string) => {
      sent.push(text);
      return Promise.resolve();
    };
    const send = () =>
      sendWeeklyReview(broken, '2027-02-15', MONDAY + 7 * DAY_MS, { deliver, logger: capturing });
    await expect(send()).resolves.toBe('sent');
    await expect(send()).resolves.toBe('already_sent');
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('🗓 Недельный разбор');
    expect(sent[0]).toContain('⚠️ Не посчиталось: «Что улучшить». Остальное верно');
    expect(sent[0]).toContain('📰 Дайджест');
    expect(records).toContainEqual(
      expect.objectContaining({
        level: 'error',
        message: 'a part of the weekly review failed',
        part: '«Что улучшить»',
      }),
    );
  });
});
