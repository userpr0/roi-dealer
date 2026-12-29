import { DomainError } from './errors.js';
import type { SiteFinding, SiteFindingCode } from './outreach.js';

/*
 * The offers of the outreach letters (phase 44 part 2; D-073, D-082, D-084, D-100): what we offer
 * a company is chosen in code from the robot's findings, and every price comes from this list —
 * never from AI or from the seller. The prices are the owner's test prices (plan, section 5,
 * D-084); a change of them is a PR the owner merges.
 */

export const SERVICE_PERIODS = ['one_time', 'monthly'] as const;
export type ServicePeriod = (typeof SERVICE_PERIODS)[number];

export interface Service {
  readonly key: string;
  /** How a letter or an invoice names it (English: the clients are in the US). */
  readonly label: string;
  readonly period: ServicePeriod;
  /** The test price range in cents; equal ends make a fixed price. */
  readonly minCents: number;
  readonly maxCents: number;
}

export const SERVICES = [
  {
    key: 'site_review',
    label: 'Site review with findings',
    period: 'one_time',
    minCents: 0,
    maxCents: 0,
  },
  {
    key: 'fixes',
    label: 'Site fixes from the review',
    period: 'one_time',
    minCents: 14_900,
    maxCents: 39_900,
  },
  {
    key: 'landing',
    label: 'One-page site',
    period: 'one_time',
    minCents: 19_900,
    maxCents: 39_900,
  },
  {
    key: 'site',
    label: 'Website up to 5 pages',
    period: 'one_time',
    minCents: 49_900,
    maxCents: 99_900,
  },
  {
    key: 'creatives',
    label: '4 photos and 2 videos up to 30 seconds',
    period: 'one_time',
    minCents: 14_900,
    maxCents: 14_900,
  },
  {
    key: 'creatives_monthly',
    label: '12 photos and 8 videos a month',
    period: 'monthly',
    minCents: 29_900,
    maxCents: 29_900,
  },
  {
    key: 'google_booking',
    label: 'Online booking setup for your website and Google profile',
    period: 'one_time',
    minCents: 24_900,
    maxCents: 24_900,
  },
  {
    key: 'ai_helper_setup',
    label: 'AI assistant setup: answers, bookings, orders',
    period: 'one_time',
    minCents: 14_900,
    maxCents: 14_900,
  },
  {
    key: 'ai_helper',
    label: 'AI assistant on the site',
    period: 'monthly',
    minCents: 4_900,
    maxCents: 9_900,
  },
  {
    key: 'ada_review',
    label: 'Accessibility review',
    period: 'one_time',
    minCents: 9_900,
    maxCents: 9_900,
  },
  {
    key: 'ada_fixes',
    label: 'Accessibility fixes',
    period: 'one_time',
    minCents: 19_900,
    maxCents: 49_900,
  },
  {
    key: 'plan_start',
    label: 'Start plan: site care and Google profile',
    period: 'monthly',
    minCents: 4_900,
    maxCents: 9_900,
  },
  {
    key: 'plan_growth',
    label: 'Growth plan: AI assistant, reviews and a monthly report',
    period: 'monthly',
    minCents: 14_900,
    maxCents: 14_900,
  },
  {
    key: 'plan_employee',
    label: 'Employee plan: phone AI and booking',
    period: 'monthly',
    minCents: 24_900,
    maxCents: 29_900,
  },
  { key: 'support', label: 'Site support', period: 'monthly', minCents: 2_900, maxCents: 2_900 },
  {
    key: 'seo',
    label: 'SEO: articles and service pages',
    period: 'monthly',
    minCents: 29_900,
    maxCents: 49_900,
  },
  {
    key: 'social',
    label: 'Social media management',
    period: 'monthly',
    minCents: 39_900,
    maxCents: 69_900,
  },
  {
    key: 'identity',
    label: 'Brand identity: logo, colors and style',
    period: 'one_time',
    minCents: 19_900,
    maxCents: 59_900,
  },
  {
    key: 'funnel_setup',
    label: 'Sales funnel setup',
    period: 'one_time',
    minCents: 49_900,
    maxCents: 150_000,
  },
  {
    key: 'funnel',
    label: 'Sales funnel care',
    period: 'monthly',
    minCents: 9_900,
    maxCents: 29_900,
  },
] as const satisfies readonly Service[];

export type ServiceKey = (typeof SERVICES)[number]['key'];

export function service(key: string): Service | undefined {
  return SERVICES.find((item) => item.key === key);
}

/*
 * What the letter offers (D-082): a company without a working site gets a new one; a site with
 * problems gets the fixes of what the robot found; a sound site gets growth with AI — an assistant
 * that answers and books, automatic handling of requests, reviews. Half of the companies whose
 * site has no online booking hear about booking from Google's AI search instead (D-100,
 * `leadsWithBooking`). Every kind starts with the same gift (D-105, `GIFT_ITEMS`).
 */
export const OFFER_KINDS = ['new_site', 'fixes', 'growth', 'booking'] as const;
export type OfferKind = (typeof OFFER_KINDS)[number];

/** Findings that cost a company customers or trust: any of them makes the offer `fixes`. */
const PROBLEM_WEIGHT: Readonly<Partial<Record<SiteFindingCode, number>>> = {
  no_https: 10,
  not_mobile: 9,
  broken_links: 8,
  no_contact_form: 7,
  slow: 6,
  no_click_to_call: 5,
  old_tech: 4,
  outdated: 3,
  no_meta: 2,
};
/** Findings a sound site may still have: accessibility and growth, not problems. */
const MINOR_WEIGHT: Readonly<Partial<Record<SiteFindingCode, number>>> = {
  missing_alt: 1,
  unlabeled_inputs: 1,
  no_lang: 1,
  no_booking: 1,
};

/** No working site: the strongest reason to write, a new site is the biggest first order. */
const NO_SITE_WEIGHT = 10;

/** How much a finding weighs in the offer and the seller's queue (D-086): code, never AI. */
export function findingWeight(code: SiteFindingCode): number {
  if (code === 'no_site' || code === 'unreachable') return NO_SITE_WEIGHT;
  return PROBLEM_WEIGHT[code] ?? MINOR_WEIGHT[code] ?? 0;
}

/** The findings a letter names: at most this many, the heaviest first. */
export const MAX_LEAD_FINDINGS = 3;

const SERVICES_OF_FINDING: Readonly<Record<SiteFindingCode, readonly ServiceKey[]>> = {
  no_site: ['landing', 'site'],
  unreachable: ['landing', 'site'],
  no_https: ['fixes'],
  not_mobile: ['fixes'],
  slow: ['fixes'],
  missing_alt: ['ada_fixes'],
  no_lang: ['ada_fixes'],
  unlabeled_inputs: ['ada_fixes'],
  no_booking: ['google_booking', 'ai_helper_setup', 'ai_helper'],
  outdated: ['site'],
  no_contact_form: ['fixes'],
  no_click_to_call: ['fixes'],
  no_meta: ['fixes'],
  broken_links: ['fixes'],
  old_tech: ['site'],
};

export interface Offer {
  readonly kind: OfferKind;
  /** The findings the letter names, the heaviest first. */
  readonly leadFindings: readonly SiteFinding[];
  /** The services of the next order, from the findings (plan, section 5: the bundle). */
  readonly services: readonly ServiceKey[];
  /** The subscription the offer leads to. */
  readonly plan: ServiceKey;
}

function byWeight(weights: Readonly<Partial<Record<SiteFindingCode, number>>>) {
  return (left: SiteFinding, right: SiteFinding): number =>
    (weights[right.code] ?? 0) - (weights[left.code] ?? 0);
}

export interface OfferOptions {
  /**
   * Lead with online booking when the site has none (D-100): `leadsWithBooking` for a new letter,
   * the kind stored with the letter for the later ones of its chain.
   */
  readonly bookingLead: boolean;
}

/** The offer of a company from its findings — code, never AI (D-082). */
export function chooseOffer(findings: readonly SiteFinding[], options: OfferOptions): Offer {
  const codes = new Set(findings.map((finding) => finding.code));
  if (codes.has('no_site') || codes.has('unreachable')) {
    return {
      kind: 'new_site',
      leadFindings: findings.filter(
        (finding) => finding.code === 'no_site' || finding.code === 'unreachable',
      ),
      services: ['landing', 'site'],
      plan: 'plan_start',
    };
  }
  if (options.bookingLead && codes.has('no_booking')) {
    return {
      kind: 'booking',
      leadFindings: findings.filter((finding) => finding.code === 'no_booking').slice(0, 1),
      services: unique([
        'google_booking',
        ...findings.flatMap((finding) => SERVICES_OF_FINDING[finding.code]),
      ]),
      plan: 'plan_start',
    };
  }
  const problems = findings
    .filter((finding) => PROBLEM_WEIGHT[finding.code] !== undefined)
    .sort(byWeight(PROBLEM_WEIGHT));
  if (problems.length > 0) {
    const lead = problems.slice(0, MAX_LEAD_FINDINGS);
    return {
      kind: 'fixes',
      leadFindings: lead,
      services: unique(findings.flatMap((finding) => SERVICES_OF_FINDING[finding.code])),
      plan: 'plan_start',
    };
  }
  const minor = findings
    .filter((finding) => MINOR_WEIGHT[finding.code] !== undefined)
    .sort(byWeight(MINOR_WEIGHT))
    .slice(0, MAX_LEAD_FINDINGS);
  return {
    kind: 'growth',
    leadFindings: minor,
    services: unique([
      'ai_helper_setup',
      'ai_helper',
      ...minor.flatMap((finding) => SERVICES_OF_FINDING[finding.code]),
    ]),
    plan: 'plan_growth',
  };
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

/*
 * The introductory first order (D-082, D-084): a small first job, named in the answer that brings
 * the gift (D-105). The owner's variant is "pay what you think is fair"; the test runs it from $49
 * against a fixed $149 for half of the companies. The variant of a company is fixed by its code,
 * so a company always gets the same one.
 */
export const INTRO_VARIANTS = ['pay_what_you_want', 'fixed'] as const;
export type IntroVariant = (typeof INTRO_VARIANTS)[number];
export const INTRO_MIN_CENTS = 4_900;
export const INTRO_FIXED_CENTS = 14_900;
/** A small first job costs no more than this: a larger sum is a typing mistake. */
export const INTRO_MAX_CENTS = 100_000;
/** The share of companies that get `pay_what_you_want`, in percent. */
export const INTRO_TEST_SHARE_PCT = 50;
/** Money back within this many days after delivery (D-073). */
export const REFUND_DAYS = 14;

/** What the first small job is for each kind of offer. */
export const INTRO_SCOPES: Readonly<Record<OfferKind, string>> = {
  new_site: 'a one-page site built from your public business information',
  fixes: 'fixing up to 3 of the issues from the review',
  growth: 'an AI assistant on your site that answers customers and takes bookings',
  // The booking app may bill the client itself, so the line says it before the price (D-100).
  booking:
    "online booking on your website and your Google profile (the booking app's own fee, if any, is separate)",
};

export interface IntroOffer {
  readonly variant: IntroVariant;
  readonly scope: string;
  /** The fixed price, or the least a client may pay in the `pay_what_you_want` variant. */
  readonly priceCents: number;
}

/** A stable number of a text: FNV-1a, 32 bits. */
function stableHash(text: string): number {
  let hash = 0x811c9dc5;
  for (const char of text) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/*
 * The reason to write (D-100): half of the companies whose site has no online booking hear about
 * booking from Google's AI search, the other half gets the usual offer; after 150 companies the
 * better reason stays. The half is fixed by the company's code and does not depend on its
 * introductory price, so each test compares one thing.
 */
export const BOOKING_LEAD_SHARE_PCT = 50;

export function leadsWithBooking(companyCode: string): boolean {
  return stableHash(`booking:${companyCode}`) % 100 < BOOKING_LEAD_SHARE_PCT;
}

export function introVariant(companyCode: string): IntroVariant {
  return stableHash(companyCode) % 100 < INTRO_TEST_SHARE_PCT ? 'pay_what_you_want' : 'fixed';
}

export function introOffer(companyCode: string, kind: OfferKind): IntroOffer {
  const variant = introVariant(companyCode);
  return {
    variant,
    scope: INTRO_SCOPES[kind],
    priceCents: variant === 'fixed' ? INTRO_FIXED_CENTS : INTRO_MIN_CENTS,
  };
}

/**
 * Whether a client may pay this for the first small job: the fixed price is exact, the other
 * variant takes what the client thinks is fair, from its least price.
 */
export function introPriceAllowed(offer: IntroOffer, priceCents: number): boolean {
  if (offer.variant === 'fixed') return priceCents === offer.priceCents;
  return (
    Number.isInteger(priceCents) && priceCents >= offer.priceCents && priceCents <= INTRO_MAX_CENTS
  );
}

/** The first job as the answer names it — by code, so every amount comes from this list (§2.13). */
export function introOfferLine(offer: IntroOffer): string {
  const amount = `$${String(offer.priceCents / 100)}`;
  const price =
    offer.variant === 'fixed'
      ? `for ${amount}`
      : `and you pay what you think is fair, from ${amount}`;
  return `To start: ${offer.scope}, ${price}. If you do not like the result, we refund you within ${String(REFUND_DAYS)} days.`;
}

/*
 * The gift of the first letter (D-105): a short review of the company's site and five pictures
 * made for it. Both are free; a client pays what they think they are worth, or nothing. After it
 * comes work month by month. The letter only offers the gift: the files go with the answer to a
 * "yes", because files made for every company would cost more than the letters earn.
 */
export const GIFT_PICTURES = 5;
/** Payoneer takes no card or bank payment below this, so a smaller thank-you is not billed. */
export const GIFT_MIN_PAYMENT_CENTS = 2_000;
/** The monthly price stays the same for this many months: the client's side of the long terms. */
export const PRICE_LOCK_MONTHS = 12;

export interface GiftItem {
  /** One word for it in the lines of code: "the review and the pictures". */
  readonly name: string;
  /** What the letter asks to send. */
  readonly what: string;
}

/** The written part of the gift, by the kind of offer. */
export const GIFT_ITEMS: Readonly<Record<OfferKind, GiftItem>> = {
  new_site: { name: 'plan', what: 'a short plan for a simple website' },
  fixes: { name: 'review', what: 'a short review of your website with what to change' },
  growth: { name: 'review', what: 'a short review of your website with what to add' },
  booking: { name: 'check', what: 'a short check of what your website needs to take bookings' },
};

/** What the five pictures show: two of the home page and three posts. */
export function giftPictures(kind: OfferKind): string {
  return kind === 'new_site'
    ? 'how your website could look on a computer and on a phone, and three posts for social media'
    : 'your home page with a new look, on a computer and on a phone, and three posts for social media';
}

/** The least price of a service: what "from" starts with. */
function leastCents(key: ServiceKey): number {
  const found = service(key);
  if (found === undefined) {
    throw new DomainError('invariant_violation', 'Unknown service', { service: key });
  }
  return found.minCents;
}

/**
 * The offer of the first letter (D-105), written by code after the model's words: what the
 * pictures show, that they are made with AI and free, and the terms of the work after them.
 */
export function giftOfferLine(kind: OfferKind): string {
  const monthly = `$${String(leastCents('plan_start') / 100)}`;
  return [
    `The pictures: ${giftPictures(kind)}. The ${GIFT_ITEMS[kind].name} and the pictures are made with AI, checked by a person and free: pay what you think they are worth, or nothing.`,
    `If you like the work, we can go on month by month, from ${monthly}: the same price for ${String(PRICE_LOCK_MONTHS)} months, stop any time, and everything we make is yours.`,
  ].join('\n\n');
}

/** Whether a client may thank for the gift with this amount: any sum Payoneer takes. */
export function giftPaymentAllowed(priceCents: number): boolean {
  return (
    Number.isInteger(priceCents) &&
    priceCents >= GIFT_MIN_PAYMENT_CENTS &&
    priceCents <= INTRO_MAX_CENTS
  );
}

/*
 * The price of the next order (plan, section 5): the sum of the services minus the code's
 * discounts — the first order, a bundle of three services or more, and a personal discount the
 * seller may give (D-072). Together at most 30 %; more needs the owner in /decisions.
 */
export const FIRST_ORDER_DISCOUNT_PCT = 15;
export const BUNDLE_DISCOUNT_PCT = 10;
export const BUNDLE_MIN_SERVICES = 3;
export const MAX_PERSONAL_DISCOUNT_PCT = 10;
export const MAX_TOTAL_DISCOUNT_PCT = 30;
/** One-time orders: half before the work, the rest after delivery (D-073). */
export const PREPAYMENT_PCT = 50;
/** A year of a subscription costs this many months (D-073). */
export const YEARLY_MONTHS_PAID = 10;

export interface BundleItem {
  readonly service: ServiceKey;
  readonly priceCents: number;
}

export interface BundleOptions {
  readonly firstOrder: boolean;
  readonly personalDiscountPct: number;
}

export interface BundlePrice {
  readonly oneTimeCents: number;
  readonly monthlyCents: number;
  readonly discountPct: number;
  readonly oneTimeTotalCents: number;
  readonly monthlyTotalCents: number;
  readonly prepaymentCents: number;
  /** The discount is above the seller's limit: the owner decides in /decisions. */
  readonly needsOwner: boolean;
}

export function priceBundle(items: readonly BundleItem[], options: BundleOptions): BundlePrice {
  if (items.length === 0) {
    throw new DomainError('invariant_violation', 'A bundle needs at least one service', {});
  }
  if (
    !Number.isInteger(options.personalDiscountPct) ||
    options.personalDiscountPct < 0 ||
    options.personalDiscountPct > 100
  ) {
    throw new DomainError('invariant_violation', 'A personal discount is 0 to 100 percent', {
      personal_discount_pct: options.personalDiscountPct,
    });
  }
  let oneTime = 0;
  let monthly = 0;
  for (const item of items) {
    const found = service(item.service);
    if (found === undefined) {
      throw new DomainError('invariant_violation', 'Unknown service', { service: item.service });
    }
    if (
      !Number.isInteger(item.priceCents) ||
      item.priceCents < found.minCents ||
      item.priceCents > found.maxCents
    ) {
      throw new DomainError('invariant_violation', 'The price is outside the service range', {
        service: item.service,
        price_cents: item.priceCents,
      });
    }
    if (found.period === 'monthly') monthly += item.priceCents;
    else oneTime += item.priceCents;
  }
  const distinct = new Set(items.map((item) => item.service)).size;
  const discountPct =
    (options.firstOrder ? FIRST_ORDER_DISCOUNT_PCT : 0) +
    (distinct >= BUNDLE_MIN_SERVICES ? BUNDLE_DISCOUNT_PCT : 0) +
    options.personalDiscountPct;
  const needsOwner =
    options.personalDiscountPct > MAX_PERSONAL_DISCOUNT_PCT || discountPct > MAX_TOTAL_DISCOUNT_PCT;
  const discounted = (cents: number): number => Math.round((cents * (100 - discountPct)) / 100);
  const oneTimeTotal = discounted(oneTime);
  return {
    oneTimeCents: oneTime,
    monthlyCents: monthly,
    discountPct,
    oneTimeTotalCents: oneTimeTotal,
    monthlyTotalCents: discounted(monthly),
    prepaymentCents: Math.round((oneTimeTotal * PREPAYMENT_PCT) / 100),
    needsOwner,
  };
}

/** A year of a subscription paid at once. */
export function yearlyCents(monthlyCents: number): number {
  return monthlyCents * YEARLY_MONTHS_PAID;
}
