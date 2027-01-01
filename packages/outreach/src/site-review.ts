import {
  findingWeight,
  REVIEW_LIMITS,
  service,
  type ServiceKey,
  type SiteFinding,
  type SiteFindingCode,
  type SiteReview,
  type Timestamp,
} from '@roi-dealer/domain';
import { findingNote, selfCheck } from './follow-ups.js';
import type { OutreachSender } from './letter.js';

/*
 * The review of a company's site as the client reads it (phase 44, step 3a; D-105): one page of
 * plain English. What the robot found, why it matters, how to fix it and the prices are code; the
 * strengths and what the words of the page tell come from the model, checked line by line
 * (`tasks/review-site.ts`) and confirmed by a model of another provider.
 */

interface Repair {
  readonly why: string;
  readonly fix: string;
  /** The line of the price list that does it. */
  readonly service: ServiceKey;
}

/** No online booking is something to add, not something broken. */
type ChangeCode = Exclude<SiteFindingCode, 'no_booking'>;

const REPAIRS: Readonly<Record<ChangeCode, Repair>> = {
  no_site: {
    why: 'People who search for your name cannot see your services or contact you online.',
    fix: 'A simple one-page website with your services, your area and your phone number.',
    service: 'landing',
  },
  unreachable: {
    why: 'Visitors see an error instead of your services and your phone number.',
    fix: 'Find out why it does not open and bring it back, or build a simple new page.',
    service: 'landing',
  },
  no_https: {
    why: 'A warning next to your address makes people trust the site less.',
    fix: 'Install a free security certificate and send every visitor to the secure address.',
    service: 'fixes',
  },
  not_mobile: {
    why: 'Many people look for local services on a phone.',
    fix: 'Make the text, the buttons and the menu fit a phone screen.',
    service: 'fixes',
  },
  slow: {
    why: 'People on a phone often do not wait for a slow page.',
    fix: 'Make the images lighter and take out what slows the page down.',
    service: 'fixes',
  },
  missing_alt: {
    why: 'People who use screen readers cannot tell what these pictures show.',
    fix: 'Add a short description to every image.',
    service: 'ada_fixes',
  },
  no_lang: {
    why: 'A screen reader may read the text with the wrong pronunciation.',
    fix: 'Add one line of code that names the language.',
    service: 'ada_fixes',
  },
  unlabeled_inputs: {
    why: 'Some visitors cannot fill in the form without help.',
    fix: 'Give every field a clear label.',
    service: 'ada_fixes',
  },
  outdated: {
    why: 'An old year makes people wonder if you are still in business.',
    fix: 'Update the year and check that the services and the hours are still right.',
    service: 'fixes',
  },
  no_contact_form: {
    why: 'People who cannot call right now have no easy way to ask for a quote.',
    fix: 'Add a short form: name, phone number and what they need.',
    service: 'fixes',
  },
  no_click_to_call: {
    why: 'On a phone people expect to tap the number.',
    fix: 'Turn the phone number into a call button.',
    service: 'fixes',
  },
  no_meta: {
    why: 'Search results show a title and a description, and people choose by them.',
    fix: 'Write a clear title and description with your service and your city.',
    service: 'fixes',
  },
  broken_links: {
    why: 'People who want to contact you see an error page.',
    fix: 'Repair the links that lead to error pages.',
    service: 'fixes',
  },
  old_tech: {
    why: 'Old technology is hard to update and may look broken on new phones.',
    fix: 'Move the same content to a modern website.',
    service: 'site',
  },
};

const BOOKING_WHY = 'Visitors choose a time without calling, also in the evening.';

/** One thing to change, in the order the client reads them. */
export interface ReviewChange {
  readonly seen: string;
  readonly why: string;
  readonly fix: string;
  readonly service: ServiceKey;
  /** What supports it: a finding of the robot, or the words of the page. */
  readonly support:
    { readonly finding: SiteFinding } | { readonly quote: string; readonly ru: string };
}

export interface ReviewAddition {
  readonly service: ServiceKey;
  readonly why: string;
  /** In Russian, for the seller; absent for a line of code. */
  readonly ru?: string | undefined;
}

const isChange = (finding: SiteFinding): finding is SiteFinding & { readonly code: ChangeCode } =>
  finding.code !== 'no_booking';

const sentence = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;

/** Findings of the robot first, the heaviest on top; the words of the page keep two places. */
export function reviewChanges(review: SiteReview): ReviewChange[] {
  const kept = Math.min(review.observations.length, 2);
  const found = review.findings
    .filter(isChange)
    .sort((left, right) => findingWeight(right.code) - findingWeight(left.code))
    .slice(0, REVIEW_LIMITS.changes - kept)
    .map((finding): ReviewChange => ({
      seen: sentence(findingNote(finding)),
      ...REPAIRS[finding.code],
      support: { finding },
    }));
  const read = review.observations.map(({ seen, why, fix, quote, ru }): ReviewChange => ({
    seen,
    why,
    fix,
    service: 'fixes',
    support: { quote, ru },
  }));
  return [...found, ...read].slice(0, REVIEW_LIMITS.changes);
}

export function reviewAdditions(review: SiteReview): ReviewAddition[] {
  const booking = review.findings.some((finding) => finding.code === 'no_booking');
  return [
    ...(booking ? [{ service: 'google_booking' as const, why: BOOKING_WHY }] : []),
    ...review.additions,
  ];
}

const dollars = (cents: number): string => `$${(cents / 100).toLocaleString('en-US')}`;

function listed(key: ServiceKey) {
  const item = service(key);
  if (item === undefined) throw new Error(`Unknown service ${key}`);
  return item;
}

/** «from $149», «$149 to set up, then from $49 a month»: from the price list only (§2.13). */
export function servicePrice(key: ServiceKey): string {
  const item = listed(key);
  const from = item.minCents === item.maxCents ? '' : 'from ';
  const price = `${from}${dollars(item.minCents)}${item.period === 'monthly' ? ' a month' : ''}`;
  return key === 'ai_helper'
    ? `${dollars(listed('ai_helper_setup').minCents)} to set up, then ${price}`
    : price;
}

/** «Accessibility fixes: from $199» */
export const servicePriceLine = (key: ServiceKey): string =>
  `${listed(key).label}: ${servicePrice(key)}`;

/** «1», «1, 2 and 4» */
function numbered(numbers: readonly number[]): string {
  const last = String(numbers.at(-1));
  return numbers.length < 2 ? last : `${numbers.slice(0, -1).join(', ')} and ${last}`;
}

const DAY = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', dateStyle: 'long' });

export interface ReviewPage {
  readonly business: string;
  readonly sender?: OutreachSender | undefined;
  /** When the site was read. */
  readonly readAt: Timestamp;
}

/** The review as the client reads it: plain text that goes into the answer to their letter. */
export function composeReview(review: SiteReview, page: ReviewPage): string {
  const changes = reviewChanges(review);
  const additions = reviewAdditions(review);
  const { sender } = page;
  const by = sender === undefined ? '' : `Prepared by ${sender.name}, ${sender.company}. `;
  const noSite = review.findings.some((finding) => finding.code === 'no_site');
  const looked = noSite ? 'We looked for your website' : 'We looked at your website';
  const check = changes
    .flatMap(({ support }) => ('finding' in support ? [selfCheck(support.finding)] : []))
    .find((line) => line !== undefined);

  const sections = [
    `Website review for ${page.business}\n${by}${looked} on ${DAY.format(new Date(page.readAt))}.`,
  ];
  if (review.strengths.length > 0) {
    sections.push(`WHAT WORKS\n${review.strengths.map(({ text }) => `• ${text}`).join('\n')}`);
  }
  if (changes.length > 0) {
    const lines = changes.map(
      ({ seen, why, fix }, index) => `${String(index + 1)}. ${seen} ${why}\n   What to do: ${fix}`,
    );
    sections.push(`WHAT TO CHANGE FIRST\n${lines.join('\n')}`);
  }
  if (additions.length > 0) {
    const lines = additions.map((item) => `• ${servicePriceLine(item.service)}. ${item.why}`);
    sections.push(`WHAT YOU COULD ADD\n${lines.join('\n')}`);
  }
  if (check !== undefined) {
    sections.push(`SEE IT YOURSELF\n${check.charAt(0).toUpperCase()}${check.slice(1)}`);
  }
  const services = [...new Set(changes.map((change) => change.service))];
  if (services.length > 0) {
    const lines = services.map((key) => {
      const points = changes.flatMap((item, index) => (item.service === key ? [index + 1] : []));
      const word = points.length === 1 ? 'point' : 'points';
      return `• ${servicePriceLine(key)} (${word} ${numbered(points)})`;
    });
    sections.push(`IF YOU WOULD LIKE US TO DO IT\n${lines.join('\n')}`);
  }
  sections.push(
    'This review was prepared with AI and checked by a person. Prices are in US dollars.',
  );
  return sections.join('\n\n');
}
