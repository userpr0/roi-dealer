import { describe, expect, it } from 'vitest';
import {
  approvalRoom,
  approveLetter,
  cancelLetter,
  companyIdSchema,
  connectMailbox,
  createMailbox,
  disconnectMailbox,
  draftLetter,
  lettersDay,
  lettersOpenAt,
  markLetter,
  outreachLetterIdSchema,
  outreachMailboxIdSchema,
  pauseMailbox,
  recordSentAnswer,
  resumeMailbox,
  returnLetter,
  sendingSlot,
  sendLetter,
  toTimestamp,
  type Actor,
  type DomainContext,
  type NewLetter,
  type OutreachLetter,
  type OutreachMailbox,
} from '@roi-dealer/domain';
import { uuidv7 } from '@roi-dealer/shared';
import { MEMBER, OWNER, SYSTEM } from '../../support/domain.js';

/*
 * Mailboxes in the system (ADR-0031, option B): who connects one and takes it back, what lets a
 * letter out, and when an approved letter leaves.
 */

const SECOND: Actor = { type: 'member', id: 'm-2' };
const instant = (iso: string) => toTimestamp(new Date(iso));
let minute = 0;
/** Every change is a minute later than the one before. */
const by = (actor: Actor): DomainContext => {
  minute += 1;
  return { actor, at: toTimestamp(new Date(Date.UTC(2027, 0, 5, 15, minute))) };
};

const mailboxOf = (seller: Actor): OutreachMailbox =>
  createMailbox(
    { code: 'M-01', seller },
    { ...by(OWNER), id: outreachMailboxIdSchema.parse(uuidv7()) },
  );
const connected = (seller: Actor): OutreachMailbox => connectMailbox(mailboxOf(seller), by(SYSTEM));

const LETTER: NewLetter = {
  companyId: companyIdSchema.parse(uuidv7()),
  seller: MEMBER,
  kind: 'chain',
  step: 1,
  template: 'write-outreach@3',
  offerKind: 'fixes',
  dueOn: '2027-01-05',
};
const draft = (over: Partial<NewLetter> = {}): OutreachLetter =>
  draftLetter(
    { ...LETTER, ...over },
    { ...by(SYSTEM), id: outreachLetterIdSchema.parse(uuidv7()) },
  );

describe('the connection of a mailbox (ADR-0031)', () => {
  it('is recorded by the system and taken back by the owner or the system', () => {
    const mailbox = mailboxOf(MEMBER);
    expect(() => connectMailbox(mailbox, by(OWNER))).toThrow('The system records');
    const live = connectMailbox(mailbox, by(SYSTEM));
    expect(live.connectedAt).toBeDefined();
    expect(live.version).toBe(mailbox.version + 1);
    expect(() => disconnectMailbox(live, by(MEMBER))).toThrow('Only the owner');
    for (const actor of [OWNER, SYSTEM]) {
      expect(disconnectMailbox(live, by(actor)).connectedAt).toBeUndefined();
    }
    expect(() => disconnectMailbox(mailbox, by(OWNER))).toThrow('not connected');
  });

  it('survives a pause, and only a lifted pause begins the count of returned letters anew', () => {
    const paused = pauseMailbox(connected(MEMBER), 'bounces', by(SYSTEM));
    expect(paused.connectedAt).toBeDefined();
    const context = by(OWNER);
    const resumed = resumeMailbox(paused, context);
    expect(resumed).toMatchObject({ status: 'active', resumedAt: context.at });
    expect(disconnectMailbox(resumed, by(OWNER)).resumedAt).toBe(context.at);
  });
});

describe('what lets a letter out (option B)', () => {
  it('is the press of its seller or the owner, from the seller’s connected mailbox', () => {
    const letter = draft();
    const mailbox = connected(MEMBER);
    expect(() => approveLetter(letter, mailbox, by(SECOND))).toThrow('another seller');
    expect(() => approveLetter(letter, mailbox, by(SYSTEM))).toThrow('another seller');
    expect(() => approveLetter(letter, connected(SECOND), by(MEMBER))).toThrow('another seller');
    expect(() => approveLetter(letter, mailboxOf(MEMBER), by(MEMBER))).toThrow('not connected');
    const paused = pauseMailbox(mailbox, 'owner', by(OWNER));
    expect(() => approveLetter(letter, paused, by(MEMBER))).toThrow('paused');
    for (const actor of [MEMBER, OWNER]) {
      const approved = approveLetter(letter, mailbox, by(actor));
      expect(approved).toMatchObject({ status: 'approved', mailboxId: mailbox.id });
      expect(approved.sentAt).toBeUndefined();
    }
  });

  it('never lets the system send what nobody approved, or from another mailbox', () => {
    const mailbox = connected(MEMBER);
    expect(() => sendLetter(draft(), mailbox, by(SYSTEM))).toThrow();
    const approved = approveLetter(draft(), mailbox, by(MEMBER));
    expect(() => sendLetter(approved, connected(MEMBER), by(SYSTEM))).toThrow('another mailbox');
    // Nobody marks an approved letter as sent by hand: the system knows when it leaves.
    expect(() => sendLetter(approved, mailbox, by(MEMBER))).toThrow();
    const context = by(SYSTEM);
    expect(sendLetter(approved, mailbox, context)).toMatchObject({
      status: 'sent',
      sentAt: context.at,
      mailboxId: mailbox.id,
    });
  });

  it('records a letter Google already has, even when its mailbox was paused that second', () => {
    const mailbox = connected(MEMBER);
    const approved = approveLetter(draft(), mailbox, by(MEMBER));
    const paused = pauseMailbox(mailbox, 'bounces', by(SYSTEM));
    expect(sendLetter(approved, paused, by(SYSTEM)).status).toBe('sent');
  });

  it('gives a letter back to the drafts, or cancels it, without its mailbox', () => {
    const approved = approveLetter(draft(), connected(MEMBER), by(MEMBER));
    expect(() => returnLetter(approved, by(SECOND))).toThrow('another seller');
    for (const actor of [SYSTEM, MEMBER, OWNER]) {
      const back = returnLetter(approved, by(actor));
      expect(back.status).toBe('draft');
      expect(back.mailboxId).toBeUndefined();
    }
    const cancelled = cancelLetter(approved, by(MEMBER));
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.mailboxId).toBeUndefined();
    expect(() => returnLetter(draft(), by(SYSTEM))).toThrow();
  });

  it('lets an answer to a client leave a paused mailbox', () => {
    const answer = draft({ kind: 'answer', step: undefined, template: 'reply' });
    const paused = pauseMailbox(connected(MEMBER), 'bounces', by(SYSTEM));
    expect(approveLetter(answer, paused, by(MEMBER)).status).toBe('approved');
  });

  it('records an answer the seller wrote in Gmail as sent, and only the system does', () => {
    const mailbox = connected(MEMBER);
    const { kind: _kind, step: _step, ...data } = LETTER;
    const context = () => ({ ...by(SYSTEM), id: outreachLetterIdSchema.parse(uuidv7()) });
    expect(recordSentAnswer({ ...data, template: 'reply' }, mailbox, context())).toMatchObject({
      kind: 'answer',
      status: 'sent',
      mailboxId: mailbox.id,
    });
    expect(() =>
      recordSentAnswer({ ...data, template: 'reply' }, mailbox, { ...context(), actor: MEMBER }),
    ).toThrow();
  });

  it('lets the system mark a letter that came back, and nothing else', () => {
    const mailbox = connected(MEMBER);
    const sent = sendLetter(approveLetter(draft(), mailbox, by(MEMBER)), mailbox, by(SYSTEM));
    expect(markLetter(sent, 'bounced', by(SYSTEM)).status).toBe('bounced');
    expect(() => markLetter(sent, 'complained', by(SYSTEM))).toThrow();
  });
});

describe('when an approved letter leaves', () => {
  it.each([
    // Tuesday in New York (EST, UTC−5).
    ['2027-01-05T12:59:00.000Z', '2027-01-05', false],
    ['2027-01-05T13:00:00.000Z', '2027-01-05', true],
    ['2027-01-05T21:59:00.000Z', '2027-01-05', true],
    ['2027-01-05T22:00:00.000Z', '2027-01-06', false],
    // Friday evening, Saturday, and the Monday holiday after it (Martin Luther King Jr. Day).
    ['2027-01-15T23:00:00.000Z', '2027-01-19', false],
    ['2027-01-16T15:00:00.000Z', '2027-01-19', false],
    ['2027-01-18T15:00:00.000Z', '2027-01-19', false],
    // Summer time (EDT, UTC−4).
    ['2027-07-06T12:00:00.000Z', '2027-07-06', true],
  ])('at %s: on %s, now: %s', (iso, day, open) => {
    expect(sendingSlot(instant(iso))).toEqual({ day, open });
  });

  it.each([
    ['2027-01-05', '2027-01-05T13:00:00.000Z'],
    ['2027-07-06', '2027-07-06T12:00:00.000Z'],
    // The first weekday after New York changes its clocks: Monday 15 March and Monday 8 November.
    ['2027-03-15', '2027-03-15T12:00:00.000Z'],
    ['2027-11-08', '2027-11-08T13:00:00.000Z'],
  ])('opens on %s at %s: eight in New York', (day, iso) => {
    const at = lettersOpenAt(day);
    expect(at).toBe(instant(iso));
    expect(sendingSlot(at)).toEqual({ day, open: true });
    expect(sendingSlot(toTimestamp(new Date(Date.parse(at) - 1_000)))).toEqual({
      day,
      open: false,
    });
  });

  it('counts the room of a mailbox by the day the letters would leave on', () => {
    const morning = instant('2027-01-05T15:00:00.000Z');
    const evening = instant('2027-01-05T23:00:00.000Z');
    const today = lettersDay(morning);
    const load = { firstSentOn: today, sentToday: 7, approved: 2 };
    expect(approvalRoom(load, morning)).toBe(1);
    // In the evening the letters wait for tomorrow: today's are of another day.
    expect(approvalRoom(load, evening)).toBe(8);
    expect(approvalRoom({ firstSentOn: undefined, sentToday: 0, approved: 0 }, morning)).toBe(10);
    expect(approvalRoom({ ...load, approved: 40 }, morning)).toBe(0);
  });
});
