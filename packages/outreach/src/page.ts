/*
 * What the site robot reads from one public page (phase 44 part 1). The HTML is scanned with plain
 * patterns — no browser, no scripts run, nothing is stored but the signals below. The page text
 * itself is never kept (ADR-0028: findings are codes and numbers).
 */

import { EMAIL_PATTERN as ANY_EMAIL, PHONE_PATTERN as ANY_PHONE } from '@roi-dealer/domain';

export interface PageSignals {
  /** A `<meta name="viewport">`: the page is made for phones. */
  readonly viewport: boolean;
  /** `<html lang>` is set. */
  readonly lang: boolean;
  readonly images: number;
  readonly imagesWithoutAlt: number;
  /** Form fields a person fills in. */
  readonly fields: number;
  readonly unlabeledFields: number;
  /** A form with a field for an email, a phone or a message. */
  readonly contactForm: boolean;
  readonly telLinks: number;
  /** A US phone number in the visible text. */
  readonly phoneInText: boolean;
  readonly title: boolean;
  readonly description: boolean;
  /** The latest year of a copyright line, when the page has one. */
  readonly copyrightYear?: number | undefined;
  /** jQuery 1–2, WordPress before 6, frames or Flash. */
  readonly oldTech: boolean;
  /** A link to an online booking service or a «book online» button. */
  readonly booking: boolean;
  /** Links that look like the contact page, as written in the page. */
  readonly contactLinks: readonly string[];
  /** Addresses from `mailto:` links and the visible text, lower-case, without repeats. */
  readonly emails: readonly string[];
  /** An address written to hide it from robots, like `name [at] site [dot] com`. */
  readonly hiddenEmail: boolean;
  /** The page asks not to send offers or marketing. */
  readonly noSolicitation: boolean;
}

interface Tag {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly index: number;
}

const TAG_PATTERN = /<([a-zA-Z][a-zA-Z0-9-]*)(\s[^<>]*?)?\/?>/g;
const ATTRIBUTE_PATTERN = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function decodeEntities(text: string): string {
  return text
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&copy;/gi, '©')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function parseAttributes(source: string | undefined): Map<string, string> {
  const attributes = new Map<string, string>();
  if (source === undefined) return attributes;
  for (const match of source.matchAll(ATTRIBUTE_PATTERN)) {
    const name = (match[1] ?? '').toLowerCase();
    if (name === '' || attributes.has(name)) continue;
    attributes.set(name, decodeEntities(match[2] ?? match[3] ?? match[4] ?? ''));
  }
  return attributes;
}

function tagsOf(html: string): Tag[] {
  const tags: Tag[] = [];
  for (const match of html.matchAll(TAG_PATTERN)) {
    tags.push({
      name: (match[1] ?? '').toLowerCase(),
      attributes: parseAttributes(match[2]),
      index: match.index,
    });
  }
  return tags;
}

/** Visible text: no comments, scripts, styles or tags. */
function visibleText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/** The longest page text the site description reads (phase 44 part 2, D-077). */
export const MAX_SITE_TEXT = 4_000;

/**
 * The visible text of a home page for the `describe-site` task: without emails and phone numbers
 * — the description needs neither — and cut at a word to `MAX_SITE_TEXT` characters. It goes to
 * the model and is never stored (ADR-0028).
 */
export function siteText(html: string): string {
  const text = visibleText(html.replace(/<!--[\s\S]*?-->/g, ' '))
    .replace(ANY_EMAIL, ' ')
    .replace(ANY_PHONE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= MAX_SITE_TEXT) return text;
  const cut = text.slice(0, MAX_SITE_TEXT + 1);
  const space = cut.lastIndexOf(' ');
  return (space > 0 ? cut.slice(0, space) : cut.slice(0, MAX_SITE_TEXT)).trimEnd();
}

const EMAIL_PATTERN = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}/gi;
const HIDDEN_EMAIL_PATTERN =
  /\b[a-z0-9._%+-]+\s*(?:\[\s*at\s*\]|\(\s*at\s*\)|\{\s*at\s*\}|\s+at\s+)\s*[a-z0-9-]+\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\}|\s+dot\s+)\s*[a-z]{2,24}\b/i;
const NO_SOLICITATION_PATTERN =
  /\bno (?:solicitations?|solicitors|unsolicited|marketing|sales (?:calls|emails|pitches))\b|\bdo not (?:solicit|send (?:us )?(?:marketing|offers|solicitations))\b|\bwe do not accept (?:solicitations?|marketing|offers)\b/i;
const PHONE_PATTERN = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}\b/;
const COPYRIGHT_PATTERN =
  /(?:©|\bcopyright\b)\s*(?:\(c\)\s*)?((?:19|20)\d{2})(?:\s*[-–—]\s*((?:19|20)\d{2}))?/gi;
const BOOKING_HOSTS =
  /(?:calendly\.com|acuityscheduling\.com|squareup\.com\/appointments|square\.site|setmore\.com|schedulicity\.com|vagaro\.com|booksy\.com|housecallpro\.com|getjobber\.com|clienthub\.getjobber|launch27\.com|bookingkoala\.com|zenmaid\.com|mindbodyonline\.com|appointy\.com|simplybook\.me|youcanbook\.me|servicetitan\.com|schedulista\.com|10to8\.com|tidycal\.com)/i;
const BOOKING_TEXT =
  /^(?:book (?:now|online|an? (?:appointment|service|cleaning|estimate|visit))|schedule (?:online|now|service|an? (?:appointment|estimate|service))|online booking|request (?:an? )?appointment)$/i;
const FIELD_TYPES_SKIPPED = new Set(['hidden', 'submit', 'button', 'image', 'reset']);

function oldTechnology(html: string, tags: readonly Tag[]): boolean {
  for (const tag of tags) {
    if (tag.name === 'frameset' || tag.name === 'applet') return true;
    if (tag.name === 'script') {
      const source = tag.attributes.get('src') ?? '';
      if (/jquery[-.]?(?:1|2)\.\d|jquery\/(?:1|2)\.\d/i.test(source)) return true;
    }
    if (
      (tag.name === 'embed' || tag.name === 'object') &&
      /\.swf\b/i.test(tag.attributes.get('src') ?? tag.attributes.get('data') ?? '')
    ) {
      return true;
    }
    if (tag.name === 'meta' && (tag.attributes.get('name') ?? '').toLowerCase() === 'generator') {
      const version = /wordpress\s+(\d+)\./i.exec(tag.attributes.get('content') ?? '');
      if (version !== null && Number(version[1]) < 6) return true;
    }
  }
  return /shockwave-flash/i.test(html);
}

function labelledIds(tags: readonly Tag[]): Set<string> {
  const ids = new Set<string>();
  for (const tag of tags) {
    if (tag.name === 'label') {
      const target = tag.attributes.get('for');
      if (target !== undefined && target !== '') ids.add(target);
    }
  }
  return ids;
}

function labelSpans(html: string): [number, number][] {
  const spans: [number, number][] = [];
  for (const match of html.matchAll(/<label\b[\s\S]*?<\/label\s*>/gi)) {
    spans.push([match.index, match.index + match[0].length]);
  }
  return spans;
}

function formSpans(html: string): string[] {
  return [...html.matchAll(/<form\b[\s\S]*?<\/form\s*>/gi)].map((match) => match[0]);
}

function isContactForm(form: string): boolean {
  if (/<textarea\b/i.test(form)) return true;
  for (const tag of tagsOf(form)) {
    if (tag.name !== 'input') continue;
    const type = (tag.attributes.get('type') ?? 'text').toLowerCase();
    const name =
      `${tag.attributes.get('name') ?? ''} ${tag.attributes.get('id') ?? ''}`.toLowerCase();
    if (type === 'email' || type === 'tel' || /e-?mail|phone|message/.test(name)) return true;
  }
  return false;
}

function anchorTexts(html: string): { href: string; text: string }[] {
  const anchors: { href: string; text: string }[] = [];
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = parseAttributes(match[1]).get('href') ?? '';
    anchors.push({ href, text: visibleText(match[2] ?? '') });
  }
  return anchors;
}

export function analyzePage(html: string): PageSignals {
  const withoutComments = html.replace(/<!--[\s\S]*?-->/g, ' ');
  const tags = tagsOf(withoutComments);
  const text = visibleText(withoutComments);
  const labelled = labelledIds(tags);
  const labels = labelSpans(withoutComments);

  let images = 0;
  let imagesWithoutAlt = 0;
  let fields = 0;
  let unlabeledFields = 0;
  let telLinks = 0;
  let viewport = false;
  let lang = false;
  let description = false;
  let booking = false;
  const emails = new Set<string>();
  const contactLinks: string[] = [];

  for (const tag of tags) {
    const get = (name: string): string | undefined => tag.attributes.get(name);
    switch (tag.name) {
      case 'html':
        lang = (get('lang') ?? '').trim() !== '';
        break;
      case 'meta': {
        const name = (get('name') ?? '').toLowerCase();
        if (name === 'viewport') viewport = true;
        if (name === 'description' && (get('content') ?? '').trim() !== '') description = true;
        break;
      }
      case 'img':
        images += 1;
        if (!tag.attributes.has('alt')) imagesWithoutAlt += 1;
        break;
      case 'input':
      case 'textarea':
      case 'select': {
        const type = (get('type') ?? 'text').toLowerCase();
        if (tag.name === 'input' && FIELD_TYPES_SKIPPED.has(type)) break;
        fields += 1;
        const id = get('id');
        const named =
          (get('aria-label') ?? '').trim() !== '' ||
          (get('aria-labelledby') ?? '').trim() !== '' ||
          (get('title') ?? '').trim() !== '' ||
          (id !== undefined && labelled.has(id)) ||
          labels.some(([start, end]) => tag.index > start && tag.index < end);
        if (!named) unlabeledFields += 1;
        break;
      }
      case 'a': {
        const href = (get('href') ?? '').trim();
        if (/^tel:/i.test(href)) telLinks += 1;
        if (/^mailto:/i.test(href)) {
          const address = decodeURIComponent(href.slice(7).split('?')[0] ?? '')
            .trim()
            .toLowerCase();
          if (/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}$/.test(address)) emails.add(address);
        }
        if (BOOKING_HOSTS.test(href)) booking = true;
        if (/contact/i.test(href) && !/^(?:mailto|tel):/i.test(href)) contactLinks.push(href);
        break;
      }
      case 'iframe':
      case 'script':
        if (BOOKING_HOSTS.test(get('src') ?? '')) booking = true;
        break;
      default:
        break;
    }
  }

  for (const anchor of anchorTexts(withoutComments)) {
    if (BOOKING_TEXT.test(anchor.text)) booking = true;
    if (
      /^contact(?: us)?$/i.test(anchor.text) &&
      anchor.href !== '' &&
      !contactLinks.includes(anchor.href)
    ) {
      contactLinks.push(anchor.href);
    }
  }

  for (const match of text.matchAll(EMAIL_PATTERN)) emails.add(match[0].toLowerCase());

  let copyrightYear: number | undefined;
  for (const match of text.matchAll(COPYRIGHT_PATTERN)) {
    const year = Number(match[2] ?? match[1]);
    if (copyrightYear === undefined || year > copyrightYear) copyrightYear = year;
  }

  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(withoutComments);

  return {
    viewport,
    lang,
    images,
    imagesWithoutAlt,
    fields,
    unlabeledFields,
    contactForm: formSpans(withoutComments).some(isContactForm),
    telLinks,
    phoneInText: PHONE_PATTERN.test(text),
    title: titleMatch !== null && visibleText(titleMatch[1] ?? '') !== '',
    description,
    copyrightYear,
    oldTech: oldTechnology(withoutComments, tags),
    booking,
    contactLinks,
    emails: [...emails],
    hiddenEmail: HIDDEN_EMAIL_PATTERN.test(text),
    noSolicitation: NO_SOLICITATION_PATTERN.test(text),
  };
}
