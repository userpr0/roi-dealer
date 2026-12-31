import { describe, expect, it } from 'vitest';
import { parseEdit, parseSignature, signatureText } from '@roi-dealer/command-center';
import { companyIdSchema, introOffer, introOfferLine, type SiteFinding } from '@roi-dealer/domain';
import { composedLetter, letterMaterial } from '@roi-dealer/outreach';

/*
 * The pure parts of the seller's queue (phase 44 part 2b, step 2b-3): the signature from the
 * lines of /signature, the seller's own words from /edit and the letter composed by code.
 */

const FINDINGS: SiteFinding[] = [{ code: 'not_mobile' }, { code: 'no_https' }];
const facts = {
  companyId: companyIdSchema.parse('0190f5c2-0000-7000-8000-000000000001'),
  companyCode: 'P-000001',
  niche: 'roofing',
  area: 'tampa-fl',
  business: 'Sunny Roofing',
  findings: FINDINGS,
};
const sender = {
  name: 'John Smith',
  role: 'Web consultant',
  company: 'AI Zone',
  postalAddress: '123 Main St, Suite 4, Tampa, FL 33602',
  site: 'aizone.pro',
};

describe('the signature of letters (D-095)', () => {
  it('reads English and Russian labels, lower-cases the site', () => {
    expect(
      parseSignature(
        [
          'Имя: John Smith',
          'Должность: Web consultant',
          'Компания: AI Zone',
          'Адрес: 123 Main St, Suite 4, Tampa, FL 33602',
          'Сайт: AIZone.pro',
        ].join('\n'),
      ),
    ).toEqual({ sender });
    expect(
      parseSignature(
        'Name: John Smith\nRole: Owner\nCompany: AI Zone\nAddress: 1 Elm St, Tampa, FL 33602\nSite:',
      ),
    ).toEqual({
      sender: {
        name: 'John Smith',
        role: 'Owner',
        company: 'AI Zone',
        postalAddress: '1 Elm St, Tampa, FL 33602',
      },
    });
  });

  it('names the fields to fix: English only, an address with a number', () => {
    const result = parseSignature(
      'Name: Иван\nRole: Owner\nCompany: AI Zone\nAddress: Main Street',
    );
    expect(result).toHaveProperty('error');
    const error = 'error' in result ? result.error : '';
    expect(error).toContain('Name — имя');
    expect(error).toContain('Address — почтовый адрес');
    expect(error).not.toContain('Role');
  });

  it('shows the site as a line of the later letters', () => {
    expect(signatureText(sender)).toBe(
      'John Smith\nWeb consultant, AI Zone\naizone.pro — со второго письма\n123 Main St, Suite 4, Tampa, FL 33602',
    );
  });
});

describe('the letter in the seller’s card', () => {
  const material = letterMaterial(facts, { offerKind: 'fixes' });

  it('is not built without a usable name, niche or area', () => {
    expect(material).toBeDefined();
    const usual = { offerKind: 'fixes' } as const;
    expect(letterMaterial({ ...facts, business: ' ' }, usual)).toBeUndefined();
    expect(letterMaterial({ ...facts, niche: 'bakeries' }, usual)).toBeUndefined();
  });

  it('keeps the reason the chain started with (D-100)', () => {
    const noBooking = { ...facts, findings: [...FINDINGS, { code: 'no_booking' as const }] };
    expect(letterMaterial(noBooking, { offerKind: 'booking' })).toMatchObject({
      offer: 'booking',
      findings: [{ code: 'no_booking' }],
    });
    expect(letterMaterial(noBooking, { offerKind: 'fixes' })).toMatchObject({
      offer: 'fixes',
      findings: [{ code: 'no_https' }, { code: 'not_mobile' }],
    });
  });

  it('composes the first letter with the offer, the P.S. and the opt-out, but no site', () => {
    const letter = composedLetter(
      { kind: 'chain', step: 1, offerKind: 'fixes' },
      {
        subject: 'Your site on phones',
        body: 'Hi there,\n\nYour site is small on phones. May I send you five pictures?',
      },
      material,
      sender,
      'P-000001',
    );
    expect(letter.subject).toBe('Your site on phones');
    expect(letter.text).toContain('The review and the pictures are made with AI');
    expect(letter.text).toContain('from $49: the same price for 12 months');
    expect(letter.text).toContain('P.S. To see it yourself');
    expect(letter.text).toContain('reply "no"');
    expect(letter.text).not.toContain('aizone.pro');
  });

  it('signs the later letters with the site and gives them no subject', () => {
    const letter = composedLetter(
      { kind: 'chain', step: 2, offerKind: 'fixes' },
      { body: 'Hi again,\n\nOne more thing about your website.' },
      material,
      sender,
      'P-000001',
    );
    expect(letter.subject).toBeUndefined();
    expect(letter.text).toContain('Web consultant, AI Zone\naizone.pro\n123 Main St');
  });

  it('keeps the offer a draft was written for: no pictures in the words, none in the lines', () => {
    const letter = composedLetter(
      { kind: 'chain', step: 1, offerKind: 'fixes' },
      {
        subject: 'Your site on phones',
        body: 'Hi there,\n\nYour site is small on phones. Would you like me to fix it?',
      },
      material,
      sender,
      'P-000001',
    );
    expect(letter.text).toContain(introOfferLine(introOffer('P-000001', 'fixes')));
    expect(letter.text).not.toContain('pictures');
  });
});

describe('the seller’s own words (/edit)', () => {
  const material = letterMaterial(facts, { offerKind: 'fixes' }) ?? expect.unreachable();

  it('needs the subject line in a first letter and checks the text as code checks the writer', () => {
    expect(parseEdit(['Hi there, your site is small on phones.'], 1, material)).toEqual({
      issues: ['first line: "Subject: …"'],
    });
    const bad = parseEdit(
      ['Subject: Last chance', 'You will be sued unless you call us.'],
      1,
      material,
    );
    expect(bad).toHaveProperty('issues');
    expect(
      parseEdit(
        [
          'Subject: Your site on phones',
          'Hi there,',
          '',
          'Your website is not set up for phone screens. Would a short review and five pictures help?',
        ],
        1,
        material,
      ),
    ).toEqual({
      text: {
        subject: 'Your site on phones',
        body: 'Hi there,\n\nYour website is not set up for phone screens. Would a short review and five pictures help?',
      },
    });
    // The lines of code after the body tell about the pictures: the seller's words offer them too.
    expect(
      parseEdit(['Subject: Your site', 'Hi there, may I send you a review?'], 1, material),
    ).toEqual({
      issues: [
        'body: end by offering to send the review and "five pictures", the number as a word',
      ],
    });
  });

  it('takes a later letter as a body only', () => {
    expect(
      parseEdit(['Hi again,', '', 'Just checking that my note reached you.'], 2, material),
    ).toEqual({
      text: { body: 'Hi again,\n\nJust checking that my note reached you.' },
    });
    expect(parseEdit(['Act now: only 3 spots left at $99!'], 3, material)).toHaveProperty('issues');
  });
});
