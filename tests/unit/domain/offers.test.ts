import { describe, expect, it } from 'vitest';
import {
  chooseOffer,
  DomainError,
  INTRO_FIXED_CENTS,
  INTRO_MIN_CENTS,
  introOffer,
  introOfferLine,
  introVariant,
  MAX_LEAD_FINDINGS,
  priceBundle,
  SERVICES,
  yearlyCents,
  type SiteFinding,
} from '@roi-dealer/domain';

const f = (code: SiteFinding['code'], count?: number): SiteFinding =>
  count === undefined ? { code } : { code, count };

describe('offers chosen from the findings (phase 44, D-082)', () => {
  it('offers a new site when there is none or it does not answer', () => {
    expect(chooseOffer([f('no_site')])).toMatchObject({
      kind: 'new_site',
      leadFindings: [f('no_site')],
      services: ['landing', 'site'],
      plan: 'plan_start',
    });
    expect(chooseOffer([f('unreachable'), f('no_https')]).kind).toBe('new_site');
  });

  it('offers fixes for problems, the heaviest first and at most three', () => {
    const offer = chooseOffer([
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
    expect(offer.services).toEqual(['fixes', 'ada_fixes', 'ai_helper_setup', 'ai_helper']);
    expect(offer.plan).toBe('plan_start');
  });

  it('offers growth with AI to a sound site', () => {
    expect(chooseOffer([])).toEqual({
      kind: 'growth',
      leadFindings: [],
      services: ['ai_helper_setup', 'ai_helper'],
      plan: 'plan_growth',
    });
    const offer = chooseOffer([f('missing_alt', 3), f('no_booking')]);
    expect(offer.kind).toBe('growth');
    expect(offer.services).toEqual(['ai_helper_setup', 'ai_helper', 'ada_fixes']);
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
      'To start: fixing up to 3 of the issues above, and you pay what you think is fair, from $49. If you do not like the result, we refund you within 14 days.',
    );
    const set = introOffer(fixed ?? '', 'growth');
    expect(set.priceCents).toBe(INTRO_FIXED_CENTS);
    expect(introOfferLine(set)).toBe(
      'To start: an AI assistant on your site that answers customers and takes bookings, for $149. If you do not like the result, we refund you within 14 days.',
    );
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
