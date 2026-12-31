import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AUTOMATION_CONTROL_ID,
  disconnectMailbox,
  LETTER_PACE_SECONDS,
  moveCompany,
  pauseSystem,
  resumeSystem,
  type OutreachLetter,
} from '@roi-dealer/domain';
import { moduleStateOf, switchModuleIn } from '@roi-dealer/modules';
import {
  draftAnswer,
  MAILBOX_MODULE_KEY,
  markCompany,
  openConversation,
  returnApproved,
} from '@roi-dealer/outreach';
import { OWNER } from '../../support/domain.js';
import { addDrafted } from '../../support/letters.js';
import {
  LOOK_MS,
  MINUTE,
  SELLER,
  startMailBench,
  type Connected,
  type MailBench,
} from '../../support/mail-desk.js';

/*
 * The mail desk of the worker (phase 44, step 2b-4; ADR-0031) against a local Google, part 2: what
 * comes back is told apart, other mail of the mailbox is neither opened nor stored, and a mailbox
 * that was taken back is not used any more.
 */

let bench: MailBench;
let box: Connected;

beforeAll(async () => {
  // Tuesday, 10:00 in New York.
  bench = await startMailBench('2027-01-05T15:00:00.000Z');
  box = await bench.connected();
});

afterAll(async () => {
  await bench.close();
});

const statuses = async (letter: OutreachLetter) =>
  (await bench.lettersOf(letter))
    .map((item) => `${item.kind === 'chain' ? String(item.step) : 'answer'} ${item.status}`)
    .sort();
const answerOf = async (letter: OutreachLetter) =>
  (await bench.lettersOf(letter)).find(
    (item) => item.kind === 'answer' && item.status !== 'cancelled',
  ) ?? expect.unreachable();
const words = async (letter: OutreachLetter) =>
  (await bench.db.outreachReplies.clientText((await answerOf(letter)).id, SELLER, bench.time()))
    ?.text;
const refused = (email: string) => bench.db.clients.refused(email, OWNER);

describe('an answer of a company', () => {
  it('comes to the bot by itself: the chain stops, the words are kept, the draft is asked', async () => {
    const letter = await bench.written('says-yes', box);
    bench.pass(MINUTE);
    const wroteAt = bench.time();
    bench.answer(
      box,
      'says-yes',
      'Sure, send it over.\nMy cell is (813) 555-0142\n\nOn Tue, Jan 5, 2027 John Smith wrote:\n> Hi there,',
    );
    await bench.look();
    expect((await bench.companyNow(letter)).status).toBe('replied');
    expect(await statuses(letter)).toEqual(['1 sent', '2 cancelled', 'answer draft']);
    const answer = await answerOf(letter);
    expect(await words(letter)).toBe('Sure, send it over.\nMy cell is [phone]');
    expect(await bench.news()).toEqual([{ kind: 'reply', letterId: answer.id }]);
    // The client waits since the letter came, not since the system saw it.
    const [waiting] = await bench.db.outreachReplies.waiting(10, OWNER);
    expect(waiting?.answeredAt).toBe(wroteAt);
    const asked = await bench.db.outreachReplies.asked(10, OWNER, bench.time());
    expect(asked.map((press) => press.letterId)).toEqual([answer.id]);
    // The same message is never taken twice.
    await bench.look();
    expect(await bench.news()).toEqual([]);
  });

  it('goes on in the same draft for an hour, and starts a new one later', async () => {
    const letter = await bench.written('writes-twice', box);
    bench.answer(box, 'writes-twice', 'Interesting.');
    await bench.look();
    bench.answer(box, 'writes-twice', 'How much is it?');
    await bench.look();
    expect(await words(letter)).toBe('Interesting.\n\nHow much is it?');
    expect(await statuses(letter)).toEqual([
      '1 sent',
      '2 cancelled',
      'answer cancelled',
      'answer draft',
    ]);
    bench.pass(61 * MINUTE);
    bench.answer(box, 'writes-twice', 'Are you there?');
    await bench.look();
    expect(await words(letter)).toBe('Are you there?');
    expect((await bench.news()).map((item) => item.kind)).toEqual(['reply', 'reply', 'reply']);
  });

  it('is found in a new thread by the site of the company, never by a shared mail service', async () => {
    const letter = await bench.written('new-thread', box);
    bench.google.deliver(box.address, {
      from: 'Ann <ann@new-thread.example>',
      subject: 'Your letter',
      text: 'Can you call the office?',
    });
    bench.google.deliver(box.address, {
      from: 'Stranger <stranger@gmail.com>',
      subject: 'new-thread',
      text: 'Can you call me?',
    });
    await bench.look();
    expect((await bench.companyNow(letter)).status).toBe('replied');
    expect(await words(letter)).toBe('Can you call the office?');
    expect((await bench.news()).map((item) => item.kind)).toEqual(['reply']);
  });

  it('without words is still an answer: a person opens it', async () => {
    const letter = await bench.written('sends-a-photo', box);
    bench.answer(box, 'sends-a-photo', '');
    await bench.look();
    expect(await words(letter)).toContain('without text');
    const asked = await bench.db.outreachReplies.asked(50, OWNER, bench.time());
    const answer = await answerOf(letter);
    expect(asked.some((press) => press.letterId === answer.id)).toBe(false);
    expect((await bench.news()).map((item) => item.kind)).toEqual(['reply']);
  });

  it('that a person already marked in the bot changes nothing more', async () => {
    const letter = await bench.written('marked-by-hand', box);
    bench.answer(box, 'marked-by-hand', 'Yes, please.');
    bench.pass(MINUTE);
    // «💬 Ответили» and the pasted text, as the bot does it.
    await bench.db.transaction(async (scope) => {
      const doing = { actor: SELLER, at: bench.time() };
      const opened = await openConversation(scope, letter.companyId, SELLER);
      await markCompany(scope, opened ?? expect.unreachable(), 'replied', doing);
      await draftAnswer(scope, letter, { text: 'Yes, please.' }, doing);
    });
    const before = await answerOf(letter);
    await bench.look();
    expect(await answerOf(letter)).toEqual(before);
    expect(await bench.news()).toEqual([]);
  });

  it('written by the seller in Gmail ends the wait', async () => {
    const letter = await bench.written('answered-by-hand', box);
    const message = bench.answer(box, 'answered-by-hand', 'What is the price?');
    await bench.look();
    await bench.news();
    bench.pass(MINUTE);
    bench.google.sendByHand(box.address, {
      to: 'bob@answered-by-hand.example',
      subject: 'Re: Your site on phones',
      text: 'It is $149.',
      threadId: message.threadId,
    });
    await bench.look();
    expect((await bench.companyNow(letter)).status).toBe('contacted');
    expect(await statuses(letter)).toEqual([
      '1 sent',
      '2 cancelled',
      'answer cancelled',
      'answer sent',
    ]);
    expect(await bench.news()).toEqual([
      { kind: 'answer_sent', reason: 'by_hand', letterId: (await answerOf(letter)).id },
    ]);
    expect(await words(letter)).toBeUndefined();
  });
});

describe('what is not an answer', () => {
  beforeAll(() => {
    bench.setTime('2027-01-06T15:00:00.000Z');
  });

  it('a plain «stop» closes the address at once, the sender’s too', async () => {
    const letter = await bench.written('says-stop', box);
    bench.answer(box, 'says-stop', 'Please remove me from your list.');
    await bench.look();
    expect((await bench.companyNow(letter)).status).toBe('do_not_contact');
    expect(await refused('info@says-stop.example')).toBe(true);
    expect(await refused('bob@says-stop.example')).toBe(true);
    expect((await bench.db.companies.contact(letter.companyId, OWNER))?.email).toBeUndefined();
    expect(await statuses(letter)).toEqual(['1 sent', '2 cancelled']);
    expect(await bench.news()).toEqual([{ kind: 'stop', letterId: letter.id }]);
    // Once more: nothing to do and nobody to call.
    bench.answer(box, 'says-stop', 'stop');
    await bench.look();
    expect(await bench.news()).toEqual([]);
  });

  it('«no» to the first letter is a refusal, «no» in a conversation is an answer', async () => {
    const cold = await bench.written('says-no', box);
    bench.answer(box, 'says-no', 'No thanks');
    await bench.look();
    expect((await bench.companyNow(cold)).status).toBe('do_not_contact');

    const warm = await bench.written('talks', box);
    bench.answer(box, 'talks', 'Do you do logos too?');
    await bench.look();
    bench.pass(61 * MINUTE);
    bench.answer(box, 'talks', 'No');
    await bench.look();
    expect((await bench.companyNow(warm)).status).toBe('replied');
    expect(await words(warm)).toBe('No');
    expect(await refused('info@talks.example')).toBe(false);
    expect((await bench.news()).map((item) => item.kind)).toEqual(['stop', 'reply', 'reply']);
  });

  it('an automatic answer changes nothing; one a person may have written is shown', async () => {
    const letter = await bench.written('is-away', box);
    bench.answer(box, 'is-away', 'I am out of the office.', {
      headers: { 'Auto-Submitted': 'auto-replied' },
    });
    await bench.look();
    expect(await bench.news()).toEqual([]);
    bench.answer(box, 'is-away', 'Ticket 12: yes, send it.', {
      headers: { 'Auto-Submitted': 'auto-generated' },
    });
    await bench.look();
    expect(await bench.news()).toEqual([{ kind: 'auto_reply', letterId: letter.id }]);
    expect((await bench.companyNow(letter)).status).toBe('contacted');
    expect(await statuses(letter)).toEqual(['1 sent', '2 draft']);
  });

  it('a company that is a client writes to a person', async () => {
    const letter = await bench.written('is-a-client', box);
    bench.answer(box, 'is-a-client', 'Yes');
    await bench.look();
    await bench.news();
    const { companies } = bench.db.repositories;
    await companies.update(
      moveCompany(await bench.companyNow(letter), 'won', { actor: OWNER, at: bench.time() }),
      OWNER,
    );
    bench.answer(box, 'is-a-client', 'Stop the banner on the home page, please');
    await bench.look();
    expect(await bench.news()).toEqual([{ kind: 'client', letterId: letter.id }]);
    expect((await bench.companyNow(letter)).status).toBe('won');
  });
});

describe('other mail of the mailbox', () => {
  it('is neither opened nor stored, and its senders are asked once', async () => {
    const from = bench.google.requests.length;
    const other = [
      bench.google.deliver(box.address, {
        from: 'Mom <mom@family.example>',
        subject: 'Dinner',
        text: 'Come on Sunday',
      }),
      bench.google.deliver(box.address, {
        from: 'Shop <news@shop.example>',
        subject: 'Sale',
        text: 'Half price',
      }),
    ];
    const sent = bench.google.sendByHand(box.address, {
      to: 'mom@family.example',
      subject: 'Dinner',
      text: 'I will',
    });
    await bench.look();
    await bench.look();
    const asked = bench.google.requests
      .slice(from)
      .filter((request) => request.endpoint === 'get')
      .map((request) => request.what);
    expect(asked.sort()).toEqual(other.map((message) => `metadata ${message.id}`).sort());
    const known = await bench.db.mailboxes.known(
      box.mailbox.id,
      [...other, sent].map((message) => message.id),
      OWNER,
    );
    expect([...known]).toEqual([]);
    expect(await bench.news()).toEqual([]);
  });
});

describe('a letter that came back', () => {
  const comesBack = (from: Connected, record: string, over: object = {}) => {
    const sent = bench.google
      .sent(from.address)
      .find((message) => message.headers['To']?.includes(`@${record}.`) === true);
    return bench.google.deliver(from.address, {
      from: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>',
      subject: 'Delivery Status Notification (Failure)',
      text: 'Address not found',
      report: `Final-Recipient: rfc822; info@${record}.example\nAction: failed\nStatus: 5.1.1\n`,
      ...(sent === undefined ? {} : { threadId: sent.threadId }),
      ...over,
    });
  };

  it('marks the letter by itself; two of them pause the mailbox and return its letters', async () => {
    const other = await bench.connected();
    const one = await bench.written('gone-one', other);
    const two = await bench.written('gone-two', other);
    comesBack(other, 'gone-one', {
      report: 'Final-Recipient: rfc822; info@gone-one.example\nAction: delayed\nStatus: 4.4.1\n',
    });
    await bench.look();
    expect((await bench.letterNow(one.id)).status).toBe('sent');
    comesBack(other, 'gone-one');
    await bench.look();
    expect((await bench.letterNow(one.id)).status).toBe('bounced');
    expect((await bench.companyNow(one)).status).toBe('lost');
    expect(await bench.news()).toEqual([]);

    // Saturday's approval waits for Monday when the second one comes back, in a thread of its own.
    bench.setTime('2027-01-09T15:00:00.000Z');
    const { letter: waiting } = await addDrafted(bench.db, SELLER, bench.time(), {
      record: 'still-waits',
    });
    await bench.approve(waiting, other.mailbox);
    comesBack(other, 'gone-two', { threadId: undefined });
    await bench.look();
    expect((await bench.letterNow(two.id)).status).toBe('bounced');
    expect(await bench.mailboxNow(other.mailbox)).toMatchObject({
      status: 'paused',
      pauseReason: 'bounces',
    });
    expect((await bench.letterNow(waiting.id)).status).toBe('draft');
    expect(await bench.news()).toEqual([{ kind: 'paused', reason: 'bounces', letterId: two.id }]);
  });
});

describe('a mailbox that is not used any more', () => {
  it('that the owner took back is neither read nor sends, and Google forgets the key', async () => {
    const own = await bench.connected();
    const { letter } = await addDrafted(bench.db, SELLER, bench.time(), { record: 'not-now' });
    await bench.approve(letter, own.mailbox);
    const doing = { actor: OWNER, at: bench.time() };
    await bench.db.transaction(async (scope) => {
      await returnApproved(scope, own.mailbox.id, doing);
      const mailbox = await bench.mailboxNow(own.mailbox);
      await scope.repositories.outreachMailboxes.update(disconnectMailbox(mailbox, doing), OWNER);
    });
    const from = bench.google.requests.length;
    await bench.desk.runOnce();
    expect(bench.google.alive(own.address)).toBe(false);
    const keys = await bench.db.mailboxes.keys(OWNER);
    expect(keys.some((key) => key.mailboxId === own.mailbox.id)).toBe(false);
    await bench.look();
    expect(
      bench.google.requests.slice(from).filter((request) => request.address === own.address),
    ).toEqual([]);
    expect((await bench.letterNow(letter.id)).status).toBe('draft');
    expect(await bench.news()).toEqual([]);
  });

  it('whose key Google does not know any more calls its seller', async () => {
    const own = await bench.connected();
    const { letter } = await addDrafted(bench.db, SELLER, bench.time(), { record: 'lost-key' });
    await bench.approve(letter, own.mailbox);
    bench.google.takeBack(own.address);
    await bench.look();
    expect((await bench.mailboxNow(own.mailbox)).connectedAt).toBeUndefined();
    expect((await bench.letterNow(letter.id)).status).toBe('draft');
    expect(await bench.news()).toEqual([{ kind: 'disconnected', reason: 'google' }]);
  });

  it('waits by itself while Google is silent; the others go on', async () => {
    const own = await bench.connected();
    await bench.look();
    bench.google.fail('list', { status: 503 });
    bench.google.fail('list', { status: 429, retryAfter: 120 });
    await bench.look();
    const from = bench.google.requests.length;
    bench.pass(30_000);
    await bench.desk.runOnce();
    expect(bench.google.requests.slice(from)).toEqual([]);
    bench.pass(LOOK_MS);
    await bench.desk.runOnce();
    const read = new Set(bench.google.requests.slice(from).map((request) => request.address));
    expect(read).toEqual(new Set([box.address, own.address, ...read]));
    expect(moduleStateOf(await bench.db.modules.control(MAILBOX_MODULE_KEY))).toBe('on');
    expect(await bench.news()).toEqual([]);
  });
});

describe('the switches', () => {
  it('nothing leaves and nothing is read under the kill switch or with the desk switched off', async () => {
    bench.setTime('2027-01-11T15:00:00.000Z');
    await bench.look();
    await bench.news();
    const { letter } = await addDrafted(bench.db, SELLER, bench.time(), { record: 'must-wait' });
    await bench.approve(letter, box.mailbox);
    const { systemControls } = bench.db.repositories;
    const control = (await systemControls.getById(AUTOMATION_CONTROL_ID)) ?? expect.unreachable();
    const paused = pauseSystem(control, 'a test', { actor: OWNER, at: bench.time() });
    await systemControls.update(paused, OWNER);
    const from = bench.google.requests.length;
    bench.pass(LOOK_MS + LETTER_PACE_SECONDS * 1_000);
    await bench.desk.runOnce();
    await systemControls.update(resumeSystem(paused, { actor: OWNER, at: bench.time() }), OWNER);

    const turn = (on: boolean) =>
      bench.db.transaction((scope) =>
        switchModuleIn(scope, {
          moduleKey: MAILBOX_MODULE_KEY,
          on,
          actor: OWNER,
          at: bench.time(),
        }),
      );
    await turn(false);
    await bench.desk.runOnce();
    expect(bench.google.requests.slice(from)).toEqual([]);
    expect((await bench.letterNow(letter.id)).status).toBe('approved');
    await turn(true);
    await bench.desk.runOnce();
    expect((await bench.letterNow(letter.id)).status).toBe('sent');
  });

  it('wrong settings of the application switch the desk off, not the mailboxes', async () => {
    // The short-lived key is over: the desk asks Google for the next one.
    for (let failure = 0; failure < 3; failure += 1) {
      bench.pass(61 * MINUTE);
      bench.google.fail('token', { status: 401, reason: 'invalid_client' });
      await bench.desk.runOnce();
    }
    expect(moduleStateOf(await bench.db.modules.control(MAILBOX_MODULE_KEY))).toBe('fused');
    expect((await bench.mailboxNow(box.mailbox)).connectedAt).toBeDefined();
    await bench.db.transaction((scope) =>
      switchModuleIn(scope, {
        moduleKey: MAILBOX_MODULE_KEY,
        on: true,
        actor: OWNER,
        at: bench.time(),
      }),
    );
  });

  it('another secret of the application cannot open the keys: the sellers connect again', async () => {
    await bench.deskWith('another-secret').runOnce();
    expect((await bench.mailboxNow(box.mailbox)).connectedAt).toBeUndefined();
    const news = await bench.news();
    expect(news.length).toBeGreaterThan(0);
    expect(new Set(news.map((item) => `${item.kind} ${item.reason ?? ''}`))).toEqual(
      new Set(['disconnected secret']),
    );
    expect(await bench.db.mailboxes.keys(OWNER)).toEqual([]);
  });
});

it('logs neither an address, a name, a word of a letter nor a key', () => {
  const logged = JSON.stringify(bench.records);
  expect(logged).toContain('mail about letters read');
  for (const secret of [
    '@',
    'Bob',
    'Sunny Roofing',
    'phones',
    'ya29',
    '1//',
    '4/',
    'client-secret',
  ]) {
    expect(logged).not.toContain(secret);
  }
});
