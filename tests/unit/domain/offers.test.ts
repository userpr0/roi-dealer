import { describe, expect, it } from 'vitest';
import {
  BOOKING_LEAD_SHARE_PCT,
  chooseOffer,
  DomainError,
  GIFT_ITEMS,
  GIFT_MIN_PAYMENT_CENTS,
  GIFT_PICTURES,
  giftOfferLine,
  giftPaymentAllowed,
  giftPictures,
  INTRO_FIXED_CENTS,
  INTRO_MAX_CENTS,
  INTRO_MIN_CENTS,
  introOffer,
  introOfferLine,
  introVariant,
  leadsWithBooking,
  MAX_LEAD_FINDINGS,
  OFFER_KINDS,
  priceBundle,
  SERVICES,
  yearlyCents,
  type SiteFinding,
} from '@roi-dealer/domain';

/** The usual offer: the company does not lead with booking. */
const usual = (findings: readonly SiteFinding[]) => chooseOffer(findings, { bookingLead: false });

const f = (code: SiteFinding['code'], count?: number): SiteFinding =>
  count === undefined ? { code } : { code, count };

describe('offers chosen from the findings (phase 44, D-082)', () => {
  it('offers a new site when there is none or it does not answer', () => {
    expect(usual([f('no_site')])).toMatchObject({
      kind: 'new_site',
      leadFindings: [f('no_site')],
      services: ['landing', 'site'],
      plan: 'plan_start',
    });
    expect(usual([f('unreachable'), f('no_https')]).kind).toBe('new_site');
  });

  it('offers fixes for problems, the heaviest first and at most three', () => {
    const offer = usual([
      f('no_meta'),
      f('missing_alt', 12),
      f('not_mobile'),
      f('no_booking'),
      f('no_https'),
      f('broken_links', 2),
    ]);
    expect(offer.kind).toBe('fixes');
    expect(offer.leadFindings).toHaveLength(MAX_LEAD_FINDINGS);
    expect(offer.leadFindings.map((item) => item.code)).toEqual([
      'no_https',
      'not_mobile',
      'broken_links',
    ]);
    expect(offer.services).toEqual([
      'fixes',
      'ada_fixes',
      'google_booking',
      'ai_helper_setup',
      'ai_helper',
    ]);
    expect(offer.plan).toBe('plan_start');
  });

  it('offers growth with AI to a sound site', () => {
    expect(usual([])).toEqual({
      kind: 'growth',
      leadFindings: [],
      services: ['ai_helper_setup', 'ai_helper'],
      plan: 'plan_growth',
    });
    const offer = usual([f('missing_alt', 3), f('no_booking')]);
    expect(offer.kind).toBe('growth');
    expect(offer.services).toEqual(['ai_helper_setup', 'ai_helper', 'ada_fixes', 'google_booking']);
  });
});

describe('the booking reason (D-100)', () => {
  it('leads with online booking, and only with it, when the site has none', () => {
    const findings = [f('not_mobile'), f('no_booking'), f('missing_alt', 5)];
    expect(chooseOffer(findings, { bookingLead: true })).toEqual({
      kind: 'booking',
      leadFindings: [f('no_booking')],
      services: ['google_booking', 'fixes', 'ai_helper_setup', 'ai_helper', 'ada_fixes'],
      plan: 'plan_start',
    });
    // The other half of the companies gets the usual offer.
    expect(usual(findings).kind).toBe('fixes');
  });

  it('changes nothing for a company without a site or with online booking', () => {
    for (const findings of [[f('no_site')], [f('unreachable')], [f('no_https')], []]) {
      expect(chooseOffer(findings, { bookingLead: true })).toEqual(usual(findings));
    }
  });

  it('splits the companies in half, apart from the test of the introductory price', () => {
    const codes = Array.from(
      { length: 2_000 },
      (_, index) => `P-${String(index + 1).padStart(6, '0')}`,
    );
    const share = (list: readonly string[], test: (code: string) => boolean) =>
      (100 * list.filter(test).length) / list.length;
    expect(leadsWithBooking('P-000001')).toBe(leadsWithBooking('P-000001'));
    expect(Math.abs(share(codes, leadsWithBooking) - BOOKING_LEAD_SHARE_PCT)).toBeLessThan(5);
    // Both price variants meet both reasons about equally, so each test compares one thing.
    for (const variant of ['pay_what_you_want', 'fixed'] as const) {
      const group = codes.filter((code) => introVariant(code) === variant);
      expect(Math.abs(share(group, leadsWithBooking) - BOOKING_LEAD_SHARE_PCT)).toBeLessThan(5);
    }
  });
});

describe('the introductory first order (D-082, D-084)', () => {
  it('gives a company always the same variant and splits companies about in half', () => {
    expect(introVariant('P-000001')).toBe(introVariant('P-000001'));
    const codes = Array.from(
      { length: 2_000 },
      (_, index) => `P-${String(index + 1).padStart(6, '0')}`,
    );
    const share = codes.filter((code) => introVariant(code) === 'pay_what_you_want').length;
    expect(share).toBeGreaterThan(850);
    expect(share).toBeLessThan(1_150);
  });

  it('writes the offer line with the price from code', () => {
    const codes = Array.from(
      { length: 50 },
      (_, index) => `P-${String(index + 1).padStart(6, '0')}`,
    );
    const pwyw = codes.find((code) => introVariant(code) === 'pay_what_you_want');
    const fixed = codes.find((code) => introVariant(code) === 'fixed');
    expect(pwyw).toBeDefined();
    expect(fixed).toBeDefined();
    const open = introOffer(pwyw ?? '', 'fixes');
    expect(open.priceCents).toBe(INTRO_MIN_CENTS);
    expect(introOfferLine(open)).toBe(
      'To start: fixing up to 3 of the issues from the review, and you pay what you think is fair, from $49. If you do not like the result, we refund you within 14 days.',
    );
    const set = introOffer(fixed ?? '', 'growth');
    expect(set.priceCents).toBe(INTRO_FIXED_CENTS);
    expect(introOfferLine(set)).toBe(
      'To start: an AI assistant on your site that answers customers and takes bookings, for $149. If you do not like the result, we refund you within 14 days.',
    );
    // The client may pay the booking app itself, and the line says so.
    expect(introOfferLine(introOffer(fixed ?? '', 'booking'))).toBe(
      "To start: online booking on your website and your Google profile (the booking app's own fee, if any, is separate), for $149. If you do not like the result, we refund you within 14 days.",
    );
  });
});

describe('the gift of the first letter (D-105)', () => {
  it('says what the pictures show, that they are free, and the terms after them', () => {
    expect(giftOfferLine('fixes')).toBe(
      [
        'The pictures: your home page with a new look, on a computer and on a phone, and three posts for social media. The review and the pictures are made with AI, checked by a person and free: pay what you think they are worth, or nothing.',
        'If you like the work, we can go on month by month, from $49: the same price for 12 months, stop any time, and everything we make is yours.',
      ].join('\n\n'),
    );
    expect(giftOfferLine('new_site')).toContain('how your website could look on a computer');
    expect(giftOfferLine('new_site')).toContain('The plan and the pictures are made with AI');
    expect(giftOfferLine('booking')).toContain('The check and the pictures');
  });

  it('takes the monthly price from the price list and counts five pictures', () => {
    const start = SERVICES.find((item) => item.key === 'plan_start');
    const words = { one: 1, two: 2, three: 3 } as const;
    for (const kind of OFFER_KINDS) {
      expect(giftOfferLine(kind)).toContain(`from $${String((start?.minCents ?? 0) / 100)}:`);
      // Two pictures of the page, on a computer and on a phone, and the posts.
      const pictures = giftPictures(kind);
      expect(pictures).toContain('on a computer and on a phone');
      const posts = /(one|two|three) posts/.exec(pictures)?.[1] as keyof typeof words;
      expect(2 + words[posts]).toBe(GIFT_PICTURES);
      expect(GIFT_ITEMS[kind].what).toContain(GIFT_ITEMS[kind].name);
    }
  });

  it('bills a thank-you from the least sum Payoneer takes', () => {
    expect(giftPaymentAllowed(GIFT_MIN_PAYMENT_CENTS)).toBe(true);
    expect(giftPaymentAllowed(INTRO_MAX_CENTS)).toBe(true);
    for (const cents of [0, GIFT_MIN_PAYMENT_CENTS - 1, 2_000.5, INTRO_MAX_CENTS + 1]) {
      expect(giftPaymentAllowed(cents)).toBe(false);
    }
  });
});

describe('the price of the next order (plan, section 5)', () => {
  it('keeps every test price range sane', () => {
    for (const item of SERVICES) {
      expect(item.minCents).toBeGreaterThanOrEqual(0);
      expect(item.maxCents).toBeGreaterThanOrEqual(item.minCents);
    }
    expect(new Set(SERVICES.map((item) => item.key)).size).toBe(SERVICES.length);
  });

  it('applies the first-order and bundle discounts and takes half before the work', () => {
    const price = priceBundle(
      [
        { service: 'fixes', priceCents: 29_900 },
        { service: 'ai_helper_setup', priceCents: 14_900 },
        { service: 'plan_start', priceCents: 9_900 },
      ],
      { firstOrder: true, personalDiscountPct: 0 },
    );
    expect(price).toEqual({
      oneTimeCents: 44_800,
      monthlyCents: 9_900,
      discountPct: 25,
      oneTimeTotalCents: 33_600,
      monthlyTotalCents: 7_425,
      prepaymentCents: 16_800,
      needsOwner: false,
    });
  });

  it('sends discounts above the seller limit to the owner', () => {
    const items = [{ service: 'landing', priceCents: 29_900 }] as const;
    expect(priceBundle(items, { firstOrder: true, personalDiscountPct: 10 }).needsOwner).toBe(
      false,
    );
    expect(priceBundle(items, { firstOrder: false, personalDiscountPct: 11 }).needsOwner).toBe(
      true,
    );
    const many = [
      { service: 'fixes', priceCents: 14_900 },
      { service: 'ada_fixes', priceCents: 19_900 },
      { service: 'support', priceCents: 2_900 },
    ] as const;
    const result = priceBundle(many, { firstOrder: true, personalDiscountPct: 10 });
    expect(result.discountPct).toBe(35);
    expect(result.needsOwner).toBe(true);
  });

  it('refuses prices outside the range, unknown services and odd discounts', () => {
    expect(() =>
      priceBundle([{ service: 'site', priceCents: 10_000 }], {
        firstOrder: false,
        personalDiscountPct: 0,
      }),
    ).toThrow(DomainError);
    expect(() =>
      priceBundle([{ service: 'nothing' as never, priceCents: 1 }], {
        firstOrder: false,
        personalDiscountPct: 0,
      }),
    ).toThrow(DomainError);
    expect(() => priceBundle([], { firstOrder: false, personalDiscountPct: 0 })).toThrow(
      DomainError,
    );
    expect(() =>
      priceBundle([{ service: 'support', priceCents: 2_900 }], {
        firstOrder: false,
        personalDiscountPct: 2.5,
      }),
    ).toThrow(DomainError);
  });

  it('charges ten months for a year of a subscription', () => {
    expect(yearlyCents(9_900)).toBe(99_000);
  });
});
