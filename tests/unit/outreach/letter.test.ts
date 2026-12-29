import { describe, expect, it } from 'vitest';
import { giftOfferLine } from '@roi-dealer/domain';
import { checkOutreach, composeOutreach, giftIssues, OUTREACH_LIMITS } from '@roi-dealer/outreach';

const SOURCE = 'missing_alt 12; broken_links 2';
const good = {
  subject: 'A few fixes for your cleaning site',
  body: 'Hi there,\n\nI looked at your site and liked how clearly you list your services. A few things may cost you bookings: the site does not show well on phones, 12 images have no text for screen readers, and 2 links lead nowhere. We can fix these quickly, and an AI assistant could answer customers 24/7.',
};

const issuesOf = (answer: { subject: string; body: string }): string[] => {
  const result = checkOutreach(answer, { source: SOURCE });
  return 'issues' in result ? result.issues : [];
};

describe('the outreach letter check (phase 44 part 2)', () => {
  it('accepts an honest short letter with numbers from the findings', () => {
    expect(checkOutreach(good, { source: SOURCE })).toEqual({
      letter: { subject: good.subject, body: good.body },
    });
  });

  it('limits the subject and the body', () => {
    expect(issuesOf({ ...good, subject: 'x'.repeat(OUTREACH_LIMITS.subject + 1) })).toEqual([
      'subject is 61 characters, at most 60',
    ]);
    expect(issuesOf({ ...good, subject: ' ' })).toContain('subject is empty');
    expect(issuesOf({ ...good, body: 'word '.repeat(OUTREACH_LIMITS.bodyWords + 1) })).toEqual([
      'body is 101 words, at most 100',
    ]);
    expect(issuesOf({ ...good, subject: 'Re: your site' })).toContain(
      'subject: no "Re:" or "Fwd:"',
    );
  });

  it('refuses links, emails and phone numbers in the first letter', () => {
    for (const extra of [
      'See roidealer.com',
      'Write to me at sam@example.com',
      'Call (813) 555-0142',
    ]) {
      expect(issuesOf({ ...good, body: `${good.body} ${extra}.` })).toContain(
        'body: no links, emails or phone numbers in the first letter',
      );
    }
  });

  it('refuses money, intimidation, false urgency and invented proof', () => {
    expect(issuesOf({ ...good, body: `${good.body} Only $49.` })).toContain(
      'body: no money amounts (the offer line is added by code)',
    );
    expect(
      issuesOf({ ...good, body: `${good.body} Without fixes you risk an ADA lawsuit.` }),
    ).toContain('body: no threats or intimidation');
    expect(issuesOf({ ...good, body: `${good.body} This is a limited time offer.` })).toContain(
      'body: no false urgency',
    );
    expect(issuesOf({ ...good, body: `${good.body} We have helped many roofers.` })).toContain(
      'body: no past clients or cases',
    );
    expect(issuesOf({ ...good, body: `${good.body} Money-back guarantee.` })).toContain(
      'body: no guarantees (the refund line is added by code)',
    );
    expect(issuesOf({ ...good, subject: 'Top-rated fixes for you' })).toContain(
      'subject: no ratings',
    );
  });

  it('refuses numbers the findings do not give and other languages', () => {
    expect(issuesOf({ ...good, body: `${good.body} Pages load in 7 seconds.` })).toContain(
      'body: no numbers the findings do not give',
    );
    expect(issuesOf({ ...good, body: 'Привет, мы нашли ошибки на сайте.' })).toContain(
      'body: write in English',
    );
  });

  it('asks for the gift in the body: five pictures, the number as a word (D-105)', () => {
    for (const body of [
      'May I send you a short review of your website, and five pictures made for your business?',
      'Would you like a review and five free pictures?',
    ]) {
      expect(giftIssues(body), body).toEqual([]);
    }
    for (const body of [
      'May I send you a short free report?',
      'May I send you 5 pictures?',
      'I like your pictures. May I send you five ideas?',
    ]) {
      expect(giftIssues(body), body).toEqual([
        'body: end by offering to send the review and "five pictures", the number as a word',
      ]);
    }
  });

  it('adds the offer, the signature, the address and the way to stop letters', () => {
    const letter = composeOutreach(good, {
      offerLine: giftOfferLine('fixes'),
      sender: {
        name: 'Anna Koval',
        role: 'Sales manager',
        company: 'ROI Dealer',
        postalAddress: '100 Example St, Suite 1, Tampa, FL 33602',
      },
    });
    expect(letter.subject).toBe(good.subject);
    expect(letter.text).toBe(
      `${good.body}\n\nThe pictures: your home page with a new look, on a computer and on a phone, and three posts for social media. The review and the pictures are made with AI, checked by a person and free: pay what you think they are worth, or nothing.\n\nIf you like the work, we can go on month by month, from $49: the same price for 12 months, stop any time, and everything we make is yours.\n\nAnna Koval\nSales manager, ROI Dealer\n100 Example St, Suite 1, Tampa, FL 33602\n\nThis is a business offer from ROI Dealer. If you would rather not hear from us, reply "no" and we will not write to you again.`,
    );
  });

  it('keeps the site out of the first letter: no links in it (D-086, D-095)', () => {
    const letter = composeOutreach(good, {
      offerLine: giftOfferLine('fixes'),
      sender: {
        name: 'Anna Koval',
        role: 'Sales manager',
        company: 'AI Zone',
        postalAddress: '100 Example St, Suite 1, Tampa, FL 33602',
        site: 'aizone.pro',
      },
    });
    expect(letter.text).toContain('Anna Koval\nSales manager, AI Zone\n100 Example St');
    expect(letter.text).not.toContain('aizone.pro');
  });
});
