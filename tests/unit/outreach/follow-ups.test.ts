import { describe, expect, it } from 'vitest';
import {
  checkFollowUp,
  checkMailDomain,
  composeFollowUp,
  composeOutreach,
  followUpBody,
  outreachMaterial,
  selfCheckLine,
  type OutreachCompanyFacts,
} from '@roi-dealer/outreach';
import { giftOfferLine, SITE_FINDINGS } from '@roi-dealer/domain';

const facts = (
  findings: OutreachCompanyFacts['findings'],
  bookingLead = false,
): OutreachCompanyFacts => ({
  company: 'Summit Roofing',
  niche: 'roofing',
  area: 'tampa-fl',
  description: 'Roof repair in Tampa.',
  findings,
  note: '',
  bookingLead,
});

const sender = {
  name: 'Anna Lee',
  role: 'Web consultant',
  company: 'ROI Dealer',
  postalAddress: '100 Main St, Tampa, FL 33602',
};

describe('the chain of letters (phase 44 part 2b, D-086)', () => {
  it('writes the second letter from the next finding, and checks it', () => {
    const two = followUpBody(2, outreachMaterial(facts([{ code: 'no_https' }, { code: 'slow' }])));
    expect(two).toContain(
      'One more thing I noticed on your site: your home page took more than 3 seconds',
    );
    expect(two).toContain(
      'I can send you a short review of your website with what to change, and five pictures made for your business. Both are free. Just reply "yes".',
    );
    const one = followUpBody(2, outreachMaterial(facts([{ code: 'not_mobile' }])));
    expect(one).toContain('Just following up on my note: your website is not set up for phone');
  });

  it('writes the second letter of a new site and of growth', () => {
    expect(followUpBody(2, outreachMaterial(facts([{ code: 'no_site' }])))).toContain(
      'a short plan for a simple website, and five pictures made for your business',
    );
    const growth = followUpBody(2, outreachMaterial(facts([])));
    expect(growth).toContain('AI assistant');
    expect(growth).toContain('a short review of your website with what to add');
  });

  it('keeps the whole chain of the booking reason on booking (D-100)', () => {
    const material = outreachMaterial(facts([{ code: 'slow' }, { code: 'no_booking' }], true));
    const second = followUpBody(2, material);
    expect(second).toContain('visitors cannot choose a time and book a visit');
    expect(second).toContain("Google's AI search can now link people to booking pages");
    expect(second).toContain('a short check of what your website needs to take bookings');
    expect(second).not.toMatch(/google will/i);
    expect(followUpBody(3, material)).toContain(
      'If you ever want online booking for your website, just reply and I will send the free check and the five pictures.',
    );
    expect(selfCheckLine(material.findings[0])).toBe(
      'P.S. To see it yourself: open your website and try to book a visit without calling.',
    );
  });

  it('closes the chain politely, naming the trade and the city', () => {
    const last = followUpBody(3, outreachMaterial(facts([{ code: 'no_https' }])));
    expect(last).toContain('this is my last note');
    expect(last).toContain('If you ever want the fixes for your website');
    expect(last).toContain('All the best with your roofing business in Tampa.');
    expect(
      followUpBody(3, { ...outreachMaterial(facts([])), niche: 'hvac', area: 'indianapolis-in' }),
    ).toContain('heating and cooling business in Indianapolis');
  });

  it('passes the letter rules for every kind of offer and finding', () => {
    for (const code of SITE_FINDINGS) {
      for (const bookingLead of [false, true]) {
        const material = outreachMaterial(facts([{ code, count: 3 }], bookingLead));
        for (const step of [2, 3] as const) {
          expect(() => followUpBody(step, material)).not.toThrow();
        }
      }
    }
  });

  it('adds a line to check the leading finding yourself, where a person can', () => {
    expect(selfCheckLine({ code: 'not_mobile' })).toBe(
      'P.S. To see it yourself: open your website on your phone; you have to zoom in to read it.',
    );
    expect(selfCheckLine({ code: 'old_tech' })).toBeUndefined();
    expect(selfCheckLine(undefined)).toBeUndefined();
    for (const code of SITE_FINDINGS) {
      const line = selfCheckLine({ code });
      if (line !== undefined) expect(checkFollowUp(line, { source: '' })).toHaveProperty('body');
    }
  });

  it('puts the line after the signature and before the way to stop letters', () => {
    const letter = composeOutreach(
      { subject: 'Your site on phones', body: 'Hi there,\n\nYour site is small on phones.' },
      {
        offerLine: giftOfferLine('fixes'),
        sender,
        postscript: 'P.S. To see it yourself: open your website on your phone.',
      },
    );
    const parts = letter.text.split('\n\n');
    expect(parts.at(-2)).toBe('P.S. To see it yourself: open your website on your phone.');
    expect(parts.at(-1)).toContain('reply "no"');
    expect(parts.at(-3)).toContain('100 Main St');
  });

  it('sends a later letter in the same thread with the signature and the way to stop', () => {
    const text = composeFollowUp('Hi again,\n\nOne more thing.', { sender });
    expect(text.startsWith('Hi again,')).toBe(true);
    expect(text).toContain('Anna Lee\nWeb consultant, ROI Dealer\n100 Main St, Tampa, FL 33602');
    expect(text).toContain('reply "no"');
    expect(checkFollowUp('Act now: only 3 spots left at $99!', { source: '' })).toHaveProperty(
      'issues',
    );
  });

  it('signs a later letter with the company site, written in full (D-095)', () => {
    const text = composeFollowUp('Hi again,\n\nOne more thing.', {
      sender: { ...sender, company: 'AI Zone', site: ' aizone.pro ' },
    });
    expect(text).toContain(
      'Anna Lee\nWeb consultant, AI Zone\naizone.pro\n100 Main St, Tampa, FL 33602',
    );
    expect(composeFollowUp('Hi again.', { sender: { ...sender, site: '' } })).toContain(
      'Web consultant, ROI Dealer\n100 Main St',
    );
  });
});

describe('the mail server check before an address is shown (D-086)', () => {
  const GMAIL = [{ exchange: 'gmail-smtp-in.l.google.com', priority: 5 }];
  const failure = (code: string) => Object.assign(new Error(code), { code });
  /** DNS that answers for gmail.com (the canary) and as given for the company's domain. */
  const resolving =
    (
      records: { exchange: string; priority: number }[] | Error,
      canary: typeof GMAIL | Error = GMAIL,
    ) =>
    (domain: string) => {
      const answer = domain === 'gmail.com' ? canary : records;
      expect(['acme-roofing.com', 'gmail.com']).toContain(domain);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    };

  it('shows an address whose domain names a mail server', async () => {
    await expect(
      checkMailDomain(
        'Info@Acme-Roofing.com',
        resolving([{ exchange: 'mx.acme.com', priority: 10 }]),
      ),
    ).resolves.toBe('ok');
  });

  it('takes large mail services without a lookup', async () => {
    const never = () => Promise.reject(new Error('no lookup expected'));
    await expect(checkMailDomain('owner@gmail.com', never)).resolves.toBe('ok');
    await expect(checkMailDomain('owner@Yahoo.com', never)).resolves.toBe('ok');
  });

  it('hides an address whose domain takes no mail', async () => {
    await expect(checkMailDomain('info@acme-roofing.com', resolving([]))).resolves.toBe(
      'no_mail_server',
    );
    await expect(
      checkMailDomain('info@acme-roofing.com', resolving([{ exchange: '.', priority: 0 }])),
    ).resolves.toBe('no_mail_server');
    await expect(
      checkMailDomain('info@acme-roofing.com', resolving(failure('ENOTFOUND'))),
    ).resolves.toBe('no_mail_server');
    await expect(
      checkMailDomain('info@acme-roofing.com', resolving(failure('ENODATA'))),
    ).resolves.toBe('no_mail_server');
    await expect(checkMailDomain('not-an-address', resolving([]))).resolves.toBe('no_mail_server');
  });

  it('does not block a seller when DNS does not answer or is broken', async () => {
    await expect(
      checkMailDomain('info@acme-roofing.com', resolving(failure('ETIMEOUT'))),
    ).resolves.toBe('unknown');
    // A DNS that says «no mail» even for gmail.com is broken: the address stays visible.
    await expect(
      checkMailDomain('info@acme-roofing.com', resolving(failure('ENODATA'), failure('ENODATA'))),
    ).resolves.toBe('unknown');
  });
});
