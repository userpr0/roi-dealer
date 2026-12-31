import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@roi-dealer/database';
import {
  outreachLetterIdSchema,
  outreachMailboxIdSchema,
  toTimestamp,
  type Actor,
  type OutreachMailbox,
} from '@roi-dealer/domain';
import { SITE_ROBOT } from '@roi-dealer/outreach';
import { uuidv7 } from '@roi-dealer/shared';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { AGENT, MEMBER, OWNER, SYSTEM } from '../../support/domain.js';
import { addDrafted, addMailbox, OPEN_DATA } from '../../support/letters.js';

/*
 * Who may do what with the mailboxes (step 2b-4, ADR-0031): a person asks for the link of their own
 * mailbox and sees what waits in it; keys, codes, mail and news belong to the system alone.
 */

const SECOND: Actor = { type: 'member', id: 'member-2' };
const T0 = Date.parse('2027-01-05T15:00:00.000Z');
const time = (minutes = 0) => toTimestamp(new Date(T0 + minutes * 60_000));

let test: TestDatabase;
let db: Database;
let own: OutreachMailbox;

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  await registerPrincipal(db, SECOND);
  await registerPrincipal(db, OPEN_DATA);
  await registerPrincipal(db, SITE_ROBOT);
  own = await addMailbox(db, MEMBER, time());
});

afterAll(async () => {
  await test.drop();
});

describe('a person and their mailbox', () => {
  it('asks for the link of their own mailbox only; the owner — of any', async () => {
    await db.mailboxes.askSignIn(own.id, MEMBER, time());
    expect(await db.mailboxes.signIns(SYSTEM)).toMatchObject([
      { mailboxId: own.id, status: 'asked' },
    ]);
    await db.mailboxes.linkSignIn(
      own.id,
      { url: 'https://accounts.google.com/x', stateSha256: 'a'.repeat(64) },
      SYSTEM,
    );
    expect(await db.mailboxes.signInLink(own.id, MEMBER, time(14))).toBe(
      'https://accounts.google.com/x',
    );
    expect(await db.mailboxes.signInLink(own.id, OWNER, time(1))).toBeDefined();
    expect(await db.mailboxes.signInLink(own.id, MEMBER, time(16))).toBeUndefined();

    for (const action of [
      () => db.mailboxes.askSignIn(own.id, SECOND, time(1)),
      () => db.mailboxes.signInLink(own.id, SECOND, time(1)),
      () => db.mailboxes.waitingIn(own.id, SECOND),
      () => db.mailboxes.askSignIn(own.id, AGENT, time(1)),
      () => db.mailboxes.signInLink(own.id, AGENT, time(1)),
    ]) {
      await expect(action()).rejects.toMatchObject({ name: 'DomainError' });
    }
    // Nobody else's press started the sign-in again.
    expect(await db.mailboxes.signInLink(own.id, MEMBER, time(1))).toBeDefined();
    const nowhere = outreachMailboxIdSchema.parse(uuidv7());
    await expect(db.mailboxes.askSignIn(nowhere, MEMBER, time())).rejects.toMatchObject({
      code: 'invariant_violation',
    });
    await db.mailboxes.endSignIn(own.id, SYSTEM);
    expect(await db.mailboxes.signInLink(own.id, MEMBER, time(1))).toBeUndefined();
  });

  it('never touches keys, codes, mail and news', async () => {
    const { letter } = await addDrafted(db, MEMBER, time(), { record: 'rights' });
    const letterId = outreachLetterIdSchema.parse(letter.id);
    const ids = { messageId: 'm-1', threadId: 't-1' };
    const { mailboxes } = db;
    const steps: Readonly<Record<string, (actor: Actor) => Promise<unknown>>> = {
      signIns: (actor) => mailboxes.signIns(actor),
      linkSignIn: (actor) => mailboxes.linkSignIn(own.id, { url: 'x', stateSha256: 'b' }, actor),
      returnSignIn: (actor) => mailboxes.returnSignIn('b', 'code', actor, time()),
      signInOf: (actor) => mailboxes.signInOf('b', actor, time()),
      endSignIn: (actor) => mailboxes.endSignIn(own.id, actor),
      saveKey: (actor) =>
        mailboxes.saveKey(
          own.id,
          { sealed: Buffer.from('sealed'), readFrom: time() },
          actor,
          time(),
        ),
      keys: (actor) => mailboxes.keys(actor),
      dropKey: (actor) => mailboxes.dropKey(own.id, actor),
      readTo: (actor) => mailboxes.readTo(own.id, time(), actor),
      approved: (actor) => mailboxes.approved(actor),
      lastLetterAt: (actor) => mailboxes.lastLetterAt(own.id, actor),
      attempt: (actor) => mailboxes.attempt(letterId, own.id, actor, time()),
      forgetAttempt: (actor) => mailboxes.forgetAttempt(letterId, actor),
      delivered: (actor) => mailboxes.delivered(letterId, ids, actor),
      lastMessage: (actor) => mailboxes.lastMessage(letter.companyId, own.id, actor),
      known: (actor) => mailboxes.known(own.id, ['m-1'], actor),
      letterInThread: (actor) => mailboxes.letterInThread(own.id, 't-1', actor),
      letterTo: (actor) => mailboxes.letterTo(own.id, 'bob@rights.example', actor),
      recordMessage: (actor) =>
        mailboxes.recordMessage(
          { ...ids, mailboxId: own.id, letterId, kind: 'reply', receivedAt: time() },
          actor,
        ),
      addNews: (actor) =>
        mailboxes.addNews({ kind: 'connected', mailboxId: own.id }, actor, time()),
      unshownNews: (actor) => mailboxes.unshownNews(1, actor),
      newsShown: (actor) => mailboxes.newsShown(1, actor, time()),
    };
    // Every query of the system is here; the rest are a person's own, checked above.
    const personal = ['askSignIn', 'signInLink', 'waitingIn', 'inFlight'];
    expect([...Object.keys(steps), ...personal].sort()).toEqual(Object.keys(mailboxes).sort());
    for (const [name, step] of Object.entries(steps)) {
      for (const actor of [MEMBER, AGENT, OPEN_DATA]) {
        await expect(step(actor), `${name} by ${actor.type}`).rejects.toMatchObject({
          code: 'permission_denied',
        });
      }
    }
    expect(await mailboxes.keys(SYSTEM)).toEqual([]);
    expect(await mailboxes.unshownNews(10, SYSTEM)).toEqual([]);
  });

  it('counts only letters to new companies in the day’s limit', async () => {
    const day = await db.outreach.mailboxDay(own.id, '2027-01-05', MEMBER);
    expect(day).toEqual({ sentToday: 0, approved: 0 });
  });
});
