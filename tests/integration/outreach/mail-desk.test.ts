import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LETTER_PACE_SECONDS,
  mailboxDailyCap,
  pauseMailbox,
  SIGN_IN_MINUTES,
  type OutreachLetter,
} from '@roi-dealer/domain';
import { createKeyBox, returnFromGoogle } from '@roi-dealer/outreach';
import { OWNER } from '../../support/domain.js';
import { addDrafted, DRAFTED_TEXT } from '../../support/letters.js';
import { MINUTE, SELLER, startMailBench, type MailBench } from '../../support/mail-desk.js';

/*
 * The mail desk of the worker (phase 44, step 2b-4; ADR-0031) against a local Google, part 1: a
 * person connects their mailbox, and a letter they approved leaves once and only once.
 */

let bench: MailBench;

beforeAll(async () => {
  // Tuesday, 10:00 in New York.
  bench = await startMailBench('2027-01-05T15:00:00.000Z');
});

afterAll(async () => {
  await bench.close();
});

/** The second letter of a chain, drafted when the first one left. */
const secondOf = async (first: OutreachLetter): Promise<OutreachLetter> =>
  (await bench.lettersOf(first)).find((letter) => letter.step === 2) ?? expect.unreachable();

describe('connecting a mailbox', () => {
  it('takes the key only after the person allowed it at Google, and keeps it sealed', async () => {
    const { mailbox, address } = await bench.newMailbox();
    expect(await bench.signIn(mailbox, address)).toBe('returned');
    expect((await bench.mailboxNow(mailbox)).connectedAt).toBeUndefined();
    await bench.desk.runOnce();
    expect((await bench.mailboxNow(mailbox)).connectedAt).toBe(bench.time());
    expect((await bench.news()).map((item) => item.kind)).toEqual(['sign_in', 'connected']);

    const [key] = (await bench.db.mailboxes.keys(OWNER)).filter(
      (item) => item.mailboxId === mailbox.id,
    );
    expect(Buffer.from(key?.sealed ?? []).toString('latin1')).not.toContain('1//');
    const box = createKeyBox(bench.google.settings.clientSecret);
    expect(box.open(String(mailbox.id), key?.sealed ?? new Uint8Array())).toMatch(/^1\/\//);
    // The mail of the last two weeks is looked at too, and the sign-in leaves no trace.
    expect(Date.parse(key?.readTo ?? '')).toBeLessThanOrEqual(bench.now());
    expect(await bench.db.mailboxes.signIns(OWNER)).toEqual([]);
    expect(await bench.db.mailboxes.signInLink(mailbox.id, SELLER, bench.time())).toBeUndefined();
  });

  it('lets a link work once and for fifteen minutes, and knows no other state', async () => {
    const { mailbox, address } = await bench.newMailbox();
    await bench.db.mailboxes.askSignIn(mailbox.id, SELLER, bench.time());
    await bench.desk.runOnce();
    const link = (await bench.db.mailboxes.signInLink(mailbox.id, SELLER, bench.time())) ?? '';
    const state = new URL(link).searchParams.get('state') ?? '';
    const back = bench.google.consent(link, address);
    const code = back.searchParams.get('code') ?? undefined;
    expect(await returnFromGoogle(bench.db, { state: `${state}x`, code }, bench.time())).toBe(
      'unknown',
    );
    expect(await returnFromGoogle(bench.db, { state: undefined, code }, bench.time())).toBe(
      'unknown',
    );
    expect(await returnFromGoogle(bench.db, { state, code }, bench.time())).toBe('returned');
    expect(await returnFromGoogle(bench.db, { state, code }, bench.time())).toBe('unknown');
    await bench.desk.runOnce();
    await bench.news();

    const late = await bench.newMailbox();
    await bench.db.mailboxes.askSignIn(late.mailbox.id, SELLER, bench.time());
    await bench.desk.runOnce();
    bench.pass((SIGN_IN_MINUTES + 1) * MINUTE);
    expect(
      await bench.db.mailboxes.signInLink(late.mailbox.id, SELLER, bench.time()),
    ).toBeUndefined();
    await bench.desk.runOnce();
    expect(await bench.news()).toEqual([
      { kind: 'sign_in' },
      { kind: 'not_connected', reason: 'expired' },
    ]);
  });

  it('tells why a mailbox was not connected', async () => {
    const { mailbox, address } = await bench.newMailbox();
    expect(await bench.signIn(mailbox, address, { refuse: true })).toBe('declined');
    expect(await bench.news()).toEqual([
      { kind: 'sign_in' },
      { kind: 'not_connected', reason: 'declined' },
    ]);
    for (const [as, options, reason] of [
      [address, { without: 'send' }, 'no_rights'],
      [address, { without: 'read' }, 'no_rights'],
      ['someone@else.example', {}, 'other_address'],
    ] as const) {
      expect(await bench.signIn(mailbox, as, options)).toBe('returned');
      await bench.desk.runOnce();
      expect(await bench.news()).toEqual([{ kind: 'sign_in' }, { kind: 'not_connected', reason }]);
    }
    bench.google.fail('token', { status: 401, reason: 'invalid_client' });
    await bench.signIn(mailbox, address);
    await bench.desk.runOnce();
    expect(await bench.news()).toEqual([
      { kind: 'sign_in' },
      { kind: 'not_connected', reason: 'settings' },
    ]);
    expect((await bench.mailboxNow(mailbox)).connectedAt).toBeUndefined();
    expect((await bench.db.mailboxes.keys(OWNER)).some((key) => key.mailboxId === mailbox.id)).toBe(
      false,
    );
  });

  it('asks Google again when it does not answer, and never takes back another key', async () => {
    const live = await bench.connected();
    const { mailbox, address } = await bench.newMailbox();
    await bench.signIn(mailbox, address);
    bench.google.fail('profile', { status: 503 });
    await bench.desk.runOnce();
    // The code is used by then: the person signs in again.
    await bench.desk.runOnce();
    expect(await bench.news()).toEqual([
      { kind: 'sign_in' },
      { kind: 'not_connected', reason: 'expired' },
    ]);
    bench.google.fail('token', { status: 503, reason: 'internal_failure' });
    await bench.signIn(mailbox, address);
    await bench.desk.runOnce();
    await bench.news();
    // The wrong account is the one of a mailbox that works: its key must stay alive.
    await bench.signIn(mailbox, live.address);
    await bench.desk.runOnce();
    expect(await bench.news()).toEqual([
      { kind: 'sign_in' },
      { kind: 'not_connected', reason: 'other_address' },
    ]);
    expect(bench.google.alive(live.address)).toBe(true);
  });
});

describe('an approved letter', () => {
  it('leaves exactly as the seller read it, and the chain goes on', async () => {
    const box = await bench.connected();
    const { letter } = await addDrafted(bench.db, SELLER, bench.time(), { record: 'roof-one' });
    await bench.desk.runOnce();
    expect(bench.google.sent(box.address)).toEqual([]);

    await bench.approve(letter, box.mailbox);
    await bench.desk.runOnce();
    const [message, ...more] = bench.google.sent(box.address);
    expect(more).toEqual([]);
    expect(message?.headers).toMatchObject({
      From: '"John Smith" <' + box.address + '>',
      To: '<info@roof-one.example>',
      Subject: DRAFTED_TEXT.subject,
    });
    expect(message?.text).toContain(DRAFTED_TEXT.body);
    expect(message?.text).toContain('123 Main St, Suite 4, Tampa, FL 33602');
    expect(message?.text).toContain('reply "no"');

    expect(await bench.letterNow(letter.id)).toMatchObject({
      status: 'sent',
      sentAt: bench.time(),
      mailboxId: box.mailbox.id,
    });
    expect((await bench.companyNow(letter)).status).toBe('contacted');
    expect((await bench.lettersOf(letter)).map((item) => [item.step, item.status])).toEqual(
      expect.arrayContaining([
        [1, 'sent'],
        [2, 'draft'],
      ]),
    );
    // A cold letter that left needs no message to the seller.
    expect(await bench.news()).toEqual([]);
    await bench.desk.runOnce();
    expect(bench.google.sent(box.address)).toHaveLength(1);
  });

  it('answers its own first letter: the second one stays in the thread', async () => {
    const box = await bench.connected();
    const first = await bench.written('roof-two', box);
    const second = await secondOf(first);
    bench.setTime(`${second.dueOn}T15:00:00.000Z`);
    await bench.approve(second, box.mailbox);
    await bench.desk.runOnce();
    const [one, two] = bench.google.sent(box.address);
    expect(two?.threadId).toBe(one?.threadId);
    expect(two?.headers).toMatchObject({
      To: '<info@roof-two.example>',
      Subject: `Re: ${DRAFTED_TEXT.subject}`,
      'In-Reply-To': one?.headers['Message-ID'],
      References: one?.headers['Message-ID'],
    });
    expect(two?.text).toContain('aizone.pro');
  });

  it('goes at the pace of a person, within the day’s limit and the companies’ hours', async () => {
    bench.setTime('2027-01-11T14:00:00.000Z');
    const box = await bench.connected();
    const cap = mailboxDailyCap(undefined, '2027-01-11');
    for (let index = 0; index < cap + 1; index += 1) {
      const { letter } = await addDrafted(bench.db, SELLER, bench.time(), {
        record: `pace-${String(index)}`,
      });
      await bench.approve(letter, box.mailbox);
    }
    await bench.desk.runOnce();
    bench.pass((LETTER_PACE_SECONDS - 5) * 1_000);
    await bench.desk.runOnce();
    expect(bench.google.sent(box.address)).toHaveLength(1);
    bench.pass(5_000);
    await bench.desk.runOnce();
    expect(bench.google.sent(box.address)).toHaveLength(2);
    for (let index = 0; index < cap + 3; index += 1) {
      bench.pass(LETTER_PACE_SECONDS * 1_000);
      await bench.desk.runOnce();
    }
    expect(bench.google.sent(box.address)).toHaveLength(cap);
    // The one above the limit waits for the morning of the next working day.
    bench.setTime('2027-01-12T03:00:00.000Z');
    await bench.desk.runOnce();
    expect(bench.google.sent(box.address)).toHaveLength(cap);
    bench.setTime('2027-01-12T13:00:00.000Z');
    await bench.desk.runOnce();
    expect(bench.google.sent(box.address)).toHaveLength(cap + 1);
    expect(await bench.news()).toEqual([]);
  });

  it('is never sent twice, whatever happens to Google’s answer', async () => {
    const box = await bench.connected();
    const lost = await addDrafted(bench.db, SELLER, bench.time(), { record: 'lost-answer' });
    await bench.approve(lost.letter, box.mailbox);
    bench.google.fail('send', { status: 503, afterWork: true });
    await bench.desk.runOnce();
    expect((await bench.letterNow(lost.letter.id)).status).toBe('approved');
    expect(await bench.db.mailboxes.inFlight(lost.letter.id)).toBe(true);
    // Nobody takes back a letter that may have left.
    expect(await bench.db.mailboxes.waitingIn(box.mailbox.id, SELLER)).toEqual([]);
    bench.pass(2 * MINUTE);
    await bench.desk.runOnce();
    expect(bench.google.sent(box.address)).toHaveLength(1);
    expect((await bench.letterNow(lost.letter.id)).status).toBe('sent');

    const failed = await addDrafted(bench.db, SELLER, bench.time(), { record: 'failed-send' });
    await bench.approve(failed.letter, box.mailbox);
    bench.pass(LETTER_PACE_SECONDS * 1_000);
    bench.google.fail('send', { status: 503 });
    await bench.desk.runOnce();
    bench.pass(MINUTE);
    await bench.desk.runOnce();
    expect(bench.google.sent(box.address)).toHaveLength(1);
    // Two minutes later its absence in the sent mail is certain: it goes again, once.
    bench.pass(2 * MINUTE);
    await bench.desk.runOnce();
    bench.pass(MINUTE);
    await bench.desk.runOnce();
    await bench.desk.runOnce();
    expect(bench.google.sent(box.address)).toHaveLength(2);
    expect((await bench.letterNow(failed.letter.id)).status).toBe('sent');
    expect(await bench.news()).toEqual([]);
  });

  it('comes back to its seller with the reason when it cannot go', async () => {
    const box = await bench.connected();
    const drafted = async (record: string, email?: string) => {
      const { letter } = await addDrafted(bench.db, SELLER, bench.time(), {
        record,
        ...(email === undefined ? {} : { email }),
      });
      await bench.approve(letter, box.mailbox);
      return letter;
    };
    const refused = await drafted('said-no');
    await bench.db.clients.refuse('info@said-no.example', OWNER, bench.time());
    const dead = await drafted('dead-domain');
    const nobody = await drafted('no-address', 'none');
    bench.pass(LETTER_PACE_SECONDS * 1_000);
    await bench.desk.runOnce();
    expect(await bench.news()).toEqual([
      { kind: 'not_sent', reason: 'refused', letterId: refused.id },
      { kind: 'not_sent', reason: 'no_mail_server', letterId: dead.id },
      { kind: 'not_sent', reason: 'no_address', letterId: nobody.id },
    ]);
    for (const letter of [refused, dead, nobody]) {
      const back = await bench.letterNow(letter.id);
      expect(back.status).toBe('draft');
      expect(back.mailboxId).toBeUndefined();
    }
    const rejected = await drafted('rejected');
    bench.google.fail('send', { status: 400, reason: 'invalidArgument' });
    await bench.desk.runOnce();
    expect(await bench.news()).toEqual([
      { kind: 'not_sent', reason: 'rejected', letterId: rejected.id },
    ]);
    expect(bench.google.sent(box.address)).toEqual([]);

    // Its second letter has nothing to answer: the first one was deleted in Gmail.
    const first = await bench.written('no-thread', box);
    bench.google.remove(box.address, bench.google.sent(box.address)[0]?.id ?? '');
    const second = await secondOf(first);
    await bench.approve(second, box.mailbox);
    bench.pass(LETTER_PACE_SECONDS * 1_000);
    await bench.desk.runOnce();
    expect(await bench.news()).toEqual([
      { kind: 'not_sent', reason: 'no_thread', letterId: second.id },
    ]);
  });

  it('does not leave a paused mailbox, nor after five days', async () => {
    const box = await bench.connected();
    const { letter } = await addDrafted(bench.db, SELLER, bench.time(), { record: 'too-late' });
    bench.setTime('2027-01-15T22:30:00.000Z');
    await bench.approve(letter, box.mailbox);
    await bench.desk.runOnce();
    expect(await bench.news()).toEqual([]);
    const other = await addDrafted(bench.db, SELLER, bench.time(), { record: 'paused' });
    await bench.approve(other.letter, box.mailbox);
    const mailbox = await bench.mailboxNow(box.mailbox);
    const paused = pauseMailbox(mailbox, 'owner', { actor: OWNER, at: bench.time() });
    await bench.db.repositories.outreachMailboxes.update(paused, OWNER);
    await bench.desk.runOnce();
    expect(await bench.news()).toEqual([
      { kind: 'not_sent', reason: 'mailbox_off', letterId: letter.id },
      { kind: 'not_sent', reason: 'mailbox_off', letterId: other.letter.id },
    ]);

    const late = await bench.connected();
    const waiting = await addDrafted(bench.db, SELLER, bench.time(), { record: 'late-one' });
    await bench.approve(waiting.letter, late.mailbox);
    bench.pass(5 * 24 * 60 * MINUTE + MINUTE);
    await bench.desk.runOnce();
    expect(await bench.news()).toEqual([
      { kind: 'not_sent', reason: 'late', letterId: waiting.letter.id },
    ]);
  });
});
