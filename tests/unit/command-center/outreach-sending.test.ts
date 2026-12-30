import { describe, expect, it } from 'vitest';
import {
  addressProblem,
  fullText,
  leavesText,
  MAX_OWN_ANSWER,
  ownAnswer,
  textMark,
} from '@roi-dealer/command-center';
import { companyIdSchema, toTimestamp, type OutreachSenderProfile } from '@roi-dealer/domain';
import { uuidv7 } from '@roi-dealer/shared';

/*
 * The words and the checks around «Отправить» (phase 44, step 2b-4): the mark of the text a person
 * read, when an approved letter leaves, what stops it, and an answer in the seller's own words.
 */

const instant = (iso: string) => toTimestamp(new Date(iso));

describe('the mark of a text', () => {
  it('is the same only for the same words', () => {
    const text = { subject: 'Your site', body: 'Hi there' };
    const mark = textMark(text);
    expect(mark).toMatch(/^[0-9a-f]{8}$/);
    expect(textMark({ ...text })).toBe(mark);
    for (const other of [
      { body: 'Hi there' },
      { subject: 'Your site', body: 'Hi there.' },
      // The border between the subject and the body counts, too.
      { subject: 'Your siteHi', body: ' there' },
    ]) {
      expect(textMark(other)).not.toBe(mark);
    }
  });
});

describe('when an approved letter leaves, in words', () => {
  it.each([
    // The companies are at work: at once, and one by one every minute and a half.
    ['2027-01-05T15:00:00.000Z', 0, 'уйдёт сейчас'],
    ['2027-01-05T15:00:00.000Z', 1, 'уйдёт примерно через 2 мин: письма идут по одному'],
    ['2027-01-05T15:00:00.000Z', 8, 'уйдёт примерно через 12 мин: письма идут по одному'],
    // Ten minutes to five in New York: the fifth letter still leaves, the tenth waits for tomorrow.
    ['2027-01-05T21:50:00.000Z', 4, 'уйдёт примерно через 6 мин: письма идут по одному'],
    [
      '2027-01-05T21:50:00.000Z',
      9,
      'уйдёт ср, 6 января с 15:00 по Киеву, когда у компаний рабочий день',
    ],
    // The morning in Kyiv: today at three. Late in the evening: tomorrow. Friday night: Tuesday,
    // because Monday 18 January is a holiday in the US.
    [
      '2027-01-05T09:00:00.000Z',
      3,
      'уйдёт сегодня с 15:00 по Киеву, когда у компаний рабочий день',
    ],
    [
      '2027-01-05T22:30:00.000Z',
      0,
      'уйдёт сегодня с 15:00 по Киеву, когда у компаний рабочий день',
    ],
    [
      '2027-01-15T23:00:00.000Z',
      0,
      'уйдёт вт, 19 января с 15:00 по Киеву, когда у компаний рабочий день',
    ],
  ])('at %s with %s ahead: %s', (iso, ahead, words) => {
    expect(leavesText(instant(iso), ahead)).toBe(words);
  });

  it('says which day of a mailbox is full', () => {
    expect(fullText('M-01', instant('2027-01-05T15:00:00.000Z'))).toBe(
      'M-01: лимит писем на сегодня занят.',
    );
    expect(fullText('M-01', instant('2027-01-15T23:00:00.000Z'))).toBe(
      'M-01: лимит писем на вт, 19 января занят.',
    );
  });
});

describe('what stops a letter before anybody sees the address', () => {
  const companyId = companyIdSchema.parse(uuidv7());
  const address = { companyId, email: 'info@roof.example', refused: false };
  /** Every domain takes mail but `roof.example` of a broken company. */
  const mail =
    (dead = false) =>
    (domain: string) =>
      Promise.resolve(
        dead && domain === 'roof.example' ? [] : [{ exchange: `mx.${domain}`, priority: 10 }],
      );

  it('is a missing address, a refusal, and a domain without a mail server', async () => {
    expect(await addressProblem(address, mail())).toBeUndefined();
    expect(await addressProblem(undefined, mail())).toMatchObject({ outcome: 'no_address' });
    expect(await addressProblem({ companyId, refused: false }, mail())).toMatchObject({
      outcome: 'no_address',
    });
    expect(await addressProblem({ ...address, refused: true }, mail())).toMatchObject({
      outcome: 'do_not_contact',
    });
    expect(await addressProblem(address, mail(true))).toMatchObject({
      outcome: 'no_mail_server',
    });
  });

  it('is not a DNS that does not answer', async () => {
    const down = () => Promise.reject(new Error('no DNS'));
    expect(await addressProblem(address, down)).toBeUndefined();
  });
});

describe('an answer in the seller’s own words', () => {
  const sender: OutreachSenderProfile = {
    name: 'John Smith',
    role: 'Web consultant',
    company: 'AI Zone',
    postalAddress: '123 Main St, Suite 4, Tampa, FL 33602',
    site: 'aizone.pro',
  };

  it('is kept as written, without the signature the bot puts below', () => {
    const body = 'Hi Mike,\n\nYes, we do that too.\n\nBest,';
    expect(ownAnswer(`  ${body}\r\n`, sender)).toEqual({ body });
    expect(
      ownAnswer(
        `${body}\n\nJohn Smith\nWeb consultant, AI Zone\naizone.pro\n123 Main St, Suite 4, Tampa, FL 33602\n`,
        sender,
      ),
    ).toEqual({ body });
    // A name inside the letter stays, and without a signature nothing is cut.
    expect(ownAnswer('I am John Smith\nfrom AI Zone.', sender)).toEqual({
      body: 'I am John Smith\nfrom AI Zone.',
    });
    expect(ownAnswer('Hi\nJohn Smith', undefined)).toEqual({ body: 'Hi\nJohn Smith' });
  });

  it('must be English and not longer than a letter', () => {
    const issue = (text: string) => {
      const result = ownAnswer(text, sender);
      return 'issue' in result ? result.issue : expect.unreachable();
    };
    expect(issue('👍')).toContain('на английском');
    expect(issue('Привет')).toContain('на английском');
    expect(issue('Hi Mike, привет')).toContain('русские буквы');
    expect(issue('a'.repeat(MAX_OWN_ANSWER + 1))).toContain('слишком длинный');
    expect(ownAnswer('a'.repeat(MAX_OWN_ANSWER), sender)).toEqual({
      body: 'a'.repeat(MAX_OWN_ANSWER),
    });
  });
});
