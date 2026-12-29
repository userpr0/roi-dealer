import {
  OUTDATED_YEARS,
  outreachArea,
  SLOW_FIRST_RESPONSE_MS,
  type OfferKind,
  type OutreachNicheKey,
  type SiteFinding,
  type SiteFindingCode,
} from '@roi-dealer/domain';
import { checkFollowUp } from './letter.js';
import type { OutreachMaterial } from './tasks/write-outreach.js';

/*
 * The later letters of the chain and the line to check a finding yourself (phase 44 part 2b,
 * D-086). Code writes them from the same facts as the first letter: no model, no invented words.
 * A later letter is sent as an answer in the same thread, so it has no subject of its own.
 * Letters like «I looked at your website» are a common kind of spam; ours can be checked in ten
 * seconds, and that is what the line after the signature says.
 */

/** The version of these texts, kept with every letter, to compare templates by replies. */
export const CHAIN_TEMPLATE = 'chain-1';

type FindingInput = Pick<SiteFinding, 'code'> & { readonly count?: number | undefined };

const some = (count: number | undefined) => (count === undefined ? 'some' : String(count));

/** Each finding said to the company itself. */
const FINDING_NOTES: Readonly<Record<SiteFindingCode, (count: number | undefined) => string>> = {
  no_site: () => 'I could not find a website listed for your business',
  unreachable: () => 'your website did not open when I checked it',
  no_https: () => 'your website does not use HTTPS, so browsers show "Not secure" next to it',
  not_mobile: () =>
    'your website is not set up for phone screens, so visitors have to zoom in to read it',
  slow: () =>
    `your home page took more than ${String(SLOW_FIRST_RESPONSE_MS / 1_000)} seconds to start loading`,
  missing_alt: (count) =>
    `${some(count)} images on your site have no alt text, the short description that screen readers and search engines read`,
  no_lang: () => 'your pages do not state their language, which screen readers need',
  unlabeled_inputs: (count) =>
    `${some(count)} form fields on your site have no label, so screen readers cannot tell visitors what to type`,
  no_booking: () => 'visitors cannot choose a time and book a visit online',
  outdated: () =>
    `the newest copyright year on your site is more than ${String(OUTDATED_YEARS)} years old`,
  no_contact_form: () => 'there is no form on your site to request a quote or send a message',
  no_click_to_call: () =>
    'the phone number on your site is plain text, so on a phone visitors cannot tap it to call',
  no_meta: () => 'your home page is missing a title or a description that search results show',
  broken_links: () => 'the link to your contact page leads to an error page',
  old_tech: () => 'your site is built with outdated web technology',
};

export function findingNote(finding: FindingInput): string {
  return FINDING_NOTES[finding.code](finding.count);
}

/** How a person checks a finding in ten seconds; none where a person cannot see it themselves. */
const SELF_CHECKS: Readonly<Partial<Record<SiteFindingCode, string>>> = {
  no_site: 'search for your business name and look at what people find.',
  unreachable: 'open your website on your phone using mobile data.',
  no_https: 'open your website and look at the address bar.',
  not_mobile: 'open your website on your phone; you have to zoom in to read it.',
  slow: 'open your website on your phone using mobile data and count the seconds.',
  no_booking: 'open your website and try to book a visit without calling.',
  no_contact_form: 'open your website and try to ask for a quote without calling.',
  no_click_to_call: 'open your website on your phone and tap your phone number.',
  broken_links: 'open your website and click the link to your contact page.',
  outdated: 'scroll to the bottom of your home page and look at the year.',
  no_meta: 'search for your business name and read the text under your website.',
};

/** The line after the signature of the first letter, for its leading finding (D-086). */
export function selfCheckLine(finding: FindingInput | undefined): string | undefined {
  const check = finding === undefined ? undefined : SELF_CHECKS[finding.code];
  return check === undefined ? undefined : `P.S. To see it yourself: ${check}`;
}

/** What the free first step is, by the kind of offer (D-082). */
const FREE_ITEM: Readonly<Record<OfferKind, string>> = {
  new_site: 'preview',
  fixes: 'report',
  growth: 'plan',
  booking: 'check',
};

const TOPIC: Readonly<Record<OfferKind, string>> = {
  new_site: 'a new website',
  fixes: 'the fixes for your website',
  growth: 'an AI assistant for your website',
  booking: 'online booking for your website',
};

const TRADE: Readonly<Record<OutreachNicheKey, string>> = {
  'house-cleaning': 'cleaning',
  roofing: 'roofing',
  hvac: 'heating and cooling',
};

function city(area: OutreachMaterial['area']): string {
  return (outreachArea(area)?.label ?? area).split(',')[0] ?? area;
}

function secondLetter(material: OutreachMaterial): string {
  const [first, second] = material.findings;
  if (material.offer === 'new_site') {
    return [
      'Hi again,',
      'A quick follow-up: I can still put together a free preview of a simple website for your business, made from your public business information.',
      'Just reply "yes" and I will send it.',
    ].join('\n\n');
  }
  if (material.offer === 'growth') {
    return [
      'Hi again,',
      'A quick follow-up on the idea of an AI assistant for your website: it would answer common questions and take bookings, even after hours.',
      'If you would like, I can send you a short free plan. Just reply "yes".',
    ].join('\n\n');
  }
  if (material.offer === 'booking') {
    return [
      'Hi again,',
      "A quick follow-up on online booking: on your website visitors cannot choose a time and book a visit, while Google's AI search can now link people to booking pages of companies that use Angi, Thumbtack, Housecall Pro or Jobber.",
      'If it helps, I can send you a short free check of what your business needs for this. Just reply "yes".',
    ].join('\n\n');
  }
  const lead =
    second === undefined
      ? `Just following up on my note: ${first === undefined ? 'your website could do more for you' : findingNote(first)}.`
      : `One more thing I noticed on your site: ${findingNote(second)}.`;
  return [
    'Hi again,',
    lead,
    'If it helps, I can send you a short free report with how to fix it. Just reply "yes".',
  ].join('\n\n');
}

function lastLetter(material: OutreachMaterial): string {
  return [
    'Hi,',
    `I do not want to crowd your inbox, so this is my last note. If you ever want ${TOPIC[material.offer]}, just reply and I will send the free ${FREE_ITEM[material.offer]}.`,
    `All the best with your ${TRADE[material.niche]} business in ${city(material.area)}.`,
  ].join('\n\n');
}

/**
 * The body of the second or the third letter of a chain, checked like every letter. It throws when
 * a template breaks the rules: that is a bug of the templates, never of a company's data.
 */
export function followUpBody(step: 2 | 3, material: OutreachMaterial): string {
  const body = step === 2 ? secondLetter(material) : lastLetter(material);
  const checked = checkFollowUp(body, { source: findingsSource(material) });
  if ('issues' in checked) {
    throw new Error(`The chain template breaks the letter rules: ${checked.issues.join('; ')}`);
  }
  return checked.body;
}

/** The numbers the later letters may name: those of the findings. */
function findingsSource(material: OutreachMaterial): string {
  return material.findings.map((finding) => findingNote(finding)).join(' ');
}
