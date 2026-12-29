import { describe, expect, it } from 'vitest';
import {
  betaCdf,
  BOOKING_TEST_COMPANIES,
  bookingTest,
  COMPANY_AFTER_OUTCOME,
  companyCode,
  companyIdSchema,
  companyLifecycle,
  createCompany,
  createMailbox,
  DomainError,
  draftLetter,
  mailboxCode,
  outreachLetterIdSchema,
  outreachMailboxIdSchema,
  OUTREACH_OUTCOMES,
  pauseMailbox,
  rateHigherProbability,
  repeatKeys,
  sendLetter,
} from '@roi-dealer/domain';
import { createCtx, ctx, OWNER, SYSTEM } from '../../support/domain.js';

describe('what comes of the letters (phase 44, step 2b-3b)', () => {
  it('says which of two reply rates is higher, as the numeric integral does', () => {
    const integral = (left: [number, number], right: [number, number]): number => {
      const steps = 4_000;
      let sum = 0;
      for (let i = 0; i < steps; i += 1) {
        const mass =
          betaCdf((i + 1) / steps, 1 + left[0], 1 + left[1] - left[0]) -
          betaCdf(i / steps, 1 + left[0], 1 + left[1] - left[0]);
        sum += mass * betaCdf((i + 0.5) / steps, 1 + right[0], 1 + right[1] - right[0]);
      }
      return sum;
    };
    for (const [left, right] of [
      [
        [5, 75],
        [2, 75],
      ],
      [
        [0, 60],
        [4, 90],
      ],
      [
        [30, 200],
        [25, 210],
      ],
    ] as [[number, number], [number, number]][]) {
      const closed = rateHigherProbability(
        { successes: left[0], trials: left[1] },
        { successes: right[0], trials: right[1] },
      );
      expect(closed).toBeCloseTo(integral(left, right), 4);
    }
    // Nothing known, or the same numbers: a coin toss.
    const none = { successes: 0, trials: 0 };
    expect(rateHigherProbability(none, none)).toBeCloseTo(0.5, 6);
    const same = { successes: 3, trials: 75 };
    expect(rateHigherProbability(same, same)).toBeCloseTo(0.5, 6);
  });

  it('compares the two reasons after 150 companies and never calls chance a win (D-100)', () => {
    const half = BOOKING_TEST_COMPANIES / 2;
    const group = (finished: number, replied: number) => ({ finished, replied });
    expect(bookingTest(group(half, 9), group(half - 1, 0)).state).toBe('running');
    expect(bookingTest(group(half, 7), group(half, 2))).toMatchObject({
      state: 'booking',
      finished: BOOKING_TEST_COMPANIES,
    });
    expect(bookingTest(group(half, 1), group(half, 6)).state).toBe('usual');
    // Three answers against two in 75 companies each: the owner is told it may be chance.
    const close = bookingTest(group(half, 3), group(half, 2));
    expect(close.state).toBe('unclear');
    expect(close.bookingBetter).toBeGreaterThan(0.5);
    expect(close.bookingBetter).toBeLessThan(0.8);
  });

  it('takes a company only where its lifecycle allows, also from a lost one that answers', () => {
    expect(OUTREACH_OUTCOMES.map((outcome) => COMPANY_AFTER_OUTCOME[outcome])).toEqual([
      'replied',
      'lost',
      'do_not_contact',
      'do_not_contact',
      'won',
    ]);
    expect(companyLifecycle.nextStates('lost')).toContain('replied');
    expect(companyLifecycle.nextStates('do_not_contact')).toEqual([]);
    // A deal goes through the answer: a client always answered first.
    expect(companyLifecycle.nextStates('contacted')).not.toContain('won');
    expect(companyLifecycle.nextStates('replied')).toContain('won');
  });

  it('sends an answer to a client from a paused mailbox, but no new letters', () => {
    const company = createCompany(
      {
        code: companyCode(1),
        niche: 'roofing',
        area: 'tampa-fl',
        source: 'manual',
        sourceRecord: 'r1',
      },
      createCtx(companyIdSchema, OWNER),
    );
    const mailbox = pauseMailbox(
      createMailbox(
        { code: mailboxCode(1), seller: OWNER },
        createCtx(outreachMailboxIdSchema, OWNER),
      ),
      'bounces',
      ctx(SYSTEM, 1),
    );
    const letter = (kind: 'chain' | 'answer') =>
      draftLetter(
        {
          companyId: company.id,
          seller: OWNER,
          kind,
          ...(kind === 'chain' ? { step: 1 } : {}),
          template: kind === 'chain' ? 'write-outreach@2' : 'reply',
          offerKind: 'fixes',
          dueOn: '2027-01-05',
        },
        createCtx(outreachLetterIdSchema, OWNER),
      );
    expect(() => sendLetter(letter('chain'), mailbox, ctx(OWNER, 2))).toThrow(DomainError);
    expect(sendLetter(letter('answer'), mailbox, ctx(OWNER, 2)).status).toBe('sent');
  });
});

describe('the keys of a repeated letter (step 2b-3b)', () => {
  const opening = (body: string) => repeatKeys({ body }).opening;

  it('compares the words of the subject and of the first sentence after the greeting', () => {
    const first = repeatKeys({
      subject: 'A note about your website!',
      body: 'Hi Acme Roofing, LLC team,\n\nI saw that you repair roofs in Tampa. Your site is slow.',
    });
    expect(first).toEqual({
      subject: 'a note about your website',
      opening: 'i saw that you repair roofs in tampa',
    });
    const second = repeatKeys({
      subject: 'a note about your website',
      body: 'Hello Best Roofs,\nI saw that you repair roofs in Tampa! Something else.',
    });
    expect(second).toEqual(first);
    expect(opening('Hi there,\n\nI saw that you clean homes in Tampa.')).not.toBe(first.opening);
  });

  it('finds the sentence when the greeting stands in the same line', () => {
    expect(opening('Hi there, I looked at your site on my phone. It is small.')).toBe(
      'i looked at your site on my phone',
    );
    expect(opening('I looked at your site on my phone.')).toBe('i looked at your site on my phone');
  });

  it('adds the next sentence to a very short one and keeps the key within the column', () => {
    expect(opening('Hi there,\n\nGreat photos! I like how you show each roof.')).toBe(
      'great photos i like how you show each roof',
    );
    expect(opening(`Hi there,\n\n${'word '.repeat(500)}`)?.length).toBeLessThanOrEqual(200);
  });

  it('gives no key where there are no words', () => {
    expect(repeatKeys({ subject: ' … ', body: 'Hi there,' })).toEqual({});
  });
});
