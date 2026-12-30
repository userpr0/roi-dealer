/*
 * What the site robot reads from one public page (phase 44 part 1). The HTML is read as text — no
 * browser, no scripts run, nothing is stored but the signals below. The page text itself is never
 * kept (ADR-0028: findings are codes and numbers).
 *
 * The page is anyone's text, up to 1 MB, so it is read in one pass and in linear time, the way a
 * browser splits it into tags, and nothing written on it makes the reading fail: one odd or hostile
 * page must not hold or stop the robot.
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
  /**
   * A way to book online: a link to a booking service or to the company's page on Angi or
   * Thumbtack, or a «book …» / «schedule …» link or button. When in doubt it is true, so a letter
   * never says a site has no booking when it has one (D-100).
   */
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

/** A tag as written, a comment, or a whole element nobody sees, such as a script. */
interface Token {
  /** The tag's name in lower case; empty for a comment. */
  readonly name: string;
  readonly closing: boolean;
  /** The attributes as written. */
  readonly attributes: string;
  readonly start: number;
  readonly end: number;
}

interface Page {
  readonly html: string;
  readonly tokens: readonly Token[];
}

/** An element by the places of its opening and closing tags among the page's tokens. */
interface PageElement {
  readonly open: number;
  readonly close: number;
}

/** Elements whose content a visitor does not see; the tracking pixels of `noscript` too. */
const HIDDEN_ELEMENTS: ReadonlyMap<string, RegExp> = new Map(
  ['script', 'style', 'noscript', 'template'].map((name) => [
    name,
    new RegExp(`</${name}(?=[\\s/>])`, 'gi'),
  ]),
);
const TAG_NAME = /[a-z][^\s/>]*/iy;
/** The start of a quoted value, which may hold «>», or the end of the tag. */
const VALUE_OR_END = /=\s*(["'])|>/g;
const ATTRIBUTE_PATTERN = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** The place after `text`; the end of the page when it is not there. */
function after(html: string, text: string, from: number): number {
  const found = html.indexOf(text, from);
  return found < 0 ? html.length : found + text.length;
}

/** The place after the «>» that ends a tag. */
function tagEnd(html: string, from: number): number {
  VALUE_OR_END.lastIndex = from;
  for (let found = VALUE_OR_END.exec(html); found !== null; found = VALUE_OR_END.exec(html)) {
    const quote = found[1];
    if (quote === undefined) return VALUE_OR_END.lastIndex;
    VALUE_OR_END.lastIndex = after(html, quote, VALUE_OR_END.lastIndex);
  }
  return html.length;
}

/** The token that starts at «<»; `undefined` when the sign is only text. */
function tokenAt(html: string, start: number): Token | undefined {
  const comment = (end: number): Token => ({
    name: '',
    closing: false,
    attributes: '',
    start,
    end,
  });
  if (html.startsWith('<!--', start)) {
    // `<!-->` and `<!--->` are whole comments.
    if (html.startsWith('>', start + 4)) return comment(start + 5);
    if (html.startsWith('->', start + 4)) return comment(start + 6);
    return comment(after(html, '-->', start + 4));
  }
  const next = html[start + 1];
  const closing = next === '/';
  TAG_NAME.lastIndex = start + (closing ? 2 : 1);
  const written = TAG_NAME.exec(html)?.[0];
  if (written === undefined) {
    // `<!doctype html>`, `<?xml ?>`, `</ >`.
    return closing || next === '!' || next === '?' ? comment(after(html, '>', start)) : undefined;
  }
  const name = written.toLowerCase();
  const nameEnd = TAG_NAME.lastIndex;
  const end = closing ? after(html, '>', nameEnd) : tagEnd(html, nameEnd);
  const token = { name, closing, attributes: html.slice(nameEnd, Math.max(nameEnd, end - 1)) };
  const hiddenEnd = closing ? undefined : HIDDEN_ELEMENTS.get(name);
  if (hiddenEnd === undefined) return { ...token, start, end };
  hiddenEnd.lastIndex = end;
  const found = hiddenEnd.exec(html);
  return { ...token, start, end: found === null ? html.length : after(html, '>', found.index) };
}

function parsePage(html: string): Page {
  const tokens: Token[] = [];
  for (let at = html.indexOf('<'); at >= 0;) {
    const token = tokenAt(html, at);
    if (token !== undefined) tokens.push(token);
    at = html.indexOf('<', token?.end ?? at + 1);
  }
  return { html, tokens };
}

/** The elements with this name in the page's order, each up to its first closing tag. */
function elementsOf(page: Page, name: string): PageElement[] {
  const elements: PageElement[] = [];
  let open: number | undefined;
  page.tokens.forEach((token, index) => {
    if (token.name !== name) return;
    if (!token.closing) open ??= index;
    else if (open !== undefined) {
      elements.push({ open, close: index });
      open = undefined;
    }
  });
  return elements;
}

const MAX_CODE_POINT = 0x10ffff;

/** The character of a numeric entity; none for a number that is no character. */
function fromCode(code: number): string {
  const surrogate = code >= 0xd800 && code <= 0xdfff;
  return code > 0 && code <= MAX_CODE_POINT && !surrogate ? String.fromCodePoint(code) : '';
}

function decodeEntities(text: string): string {
  if (!text.includes('&')) return text;
  return text
    .replace(/&#(\d+);/g, (_, code: string) => fromCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => fromCode(parseInt(code, 16)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&copy;/gi, '©')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function attributesOf(token: Token): Map<string, string> {
  const attributes = new Map<string, string>();
  for (const match of token.attributes.matchAll(ATTRIBUTE_PATTERN)) {
    const name = (match[1] ?? '').toLowerCase();
    if (name === '' || attributes.has(name)) continue;
    attributes.set(name, decodeEntities(match[2] ?? match[3] ?? match[4] ?? ''));
  }
  return attributes;
}

/** The text a visitor sees between two tokens: by default, of the whole page. */
function visibleText({ html, tokens }: Page, element?: PageElement): string {
  const open = element?.open ?? -1;
  const close = element?.close ?? tokens.length;
  const parts: string[] = [];
  let from = tokens[open]?.end ?? 0;
  for (const token of tokens.slice(open + 1, close)) {
    parts.push(html.slice(from, token.start));
    from = token.end;
  }
  parts.push(html.slice(from, tokens[close]?.start ?? html.length));
  return decodeEntities(parts.join(' ')).replace(/\s+/g, ' ').trim();
}

/** The longest page text the site description reads (phase 44 part 2, D-077). */
export const MAX_SITE_TEXT = 4_000;

/**
 * The visible text of a home page for the `describe-site` task: without emails and phone numbers
 * — the description needs neither — and cut at a word to `MAX_SITE_TEXT` characters. It goes to
 * the model and is never stored (ADR-0028).
 */
export function siteText(html: string): string {
  // Three times the limit is plenty after the addresses are cut out, and keeps the patterns quick.
  const text = visibleText(parsePage(html))
    .slice(0, 3 * MAX_SITE_TEXT)
    .replace(ANY_EMAIL, ' ')
    .replace(ANY_PHONE, ' ')
    .replace(/\p{Surrogate}/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= MAX_SITE_TEXT) return text;
  const cut = text.slice(0, MAX_SITE_TEXT + 1);
  const space = cut.lastIndexOf(' ');
  return (space > 0 ? cut.slice(0, space) : cut.slice(0, MAX_SITE_TEXT)).trimEnd();
}

/** Repeats are bounded by the longest local part and domain an address may have. */
/** Elements that begin and end a line of a letter. */
const LINE_ELEMENTS: ReadonlySet<string> = new Set(
  'address blockquote br div h1 h2 h3 h4 h5 h6 hr li ol p pre table tr ul'.split(' '),
);

/**
 * The words of an HTML letter line by line, for a letter without a plain text. The letters quoted
 * in it are left out: they are ours.
 */
export function letterWords(html: string): string {
  const { tokens } = parsePage(html);
  const parts: string[] = [];
  let from = 0;
  let quotes = 0;
  const add = (to: number): void => {
    if (quotes === 0) parts.push(decodeEntities(html.slice(from, to).replace(/\s+/g, ' ')));
  };
  for (const token of tokens) {
    add(token.start);
    from = token.end;
    if (token.name === 'blockquote') quotes = Math.max(0, quotes + (token.closing ? -1 : 1));
    if (LINE_ELEMENTS.has(token.name)) parts.push('\n');
  }
  add(html.length);
  return parts
    .join('')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const EMAIL_PATTERN = /(?<![a-z0-9._%+-])[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,24}/gi;
const HIDDEN_EMAIL_PATTERN =
  /(?<![a-z0-9._%+-])[a-z0-9._%+-]{1,64} ?(?:\[ ?at ?\]|\( ?at ?\)|\{ ?at ?\}| at ) ?[a-z0-9-]{1,63} ?(?:\[ ?dot ?\]|\( ?dot ?\)|\{ ?dot ?\}| dot ) ?[a-z]{2,24}\b/i;
const NO_SOLICITATION_PATTERN =
  /\bno (?:solicitations?|solicitors|unsolicited|marketing|sales (?:calls|emails|pitches))\b|\bdo not (?:solicit|send (?:us )?(?:marketing|offers|solicitations))\b|\bwe do not accept (?:solicitations?|marketing|offers)\b/i;
const PHONE_PATTERN = /(?:\+?1[\s.-]?)?\(?\b\d{3}\)?[\s.-]?\d{3}[\s.-]\d{4}\b/;
const COPYRIGHT_PATTERN =
  /(?:©|\bcopyright\b)\s*(?:\(c\)\s*)?((?:19|20)\d{2})(?:\s*[-–—]\s*((?:19|20)\d{2}))?/gi;
const BOOKING_HOSTS =
  /(?:calendly\.com|acuityscheduling\.com|squareup\.com\/(?:appointments|book)|book\.squareup\.com|square\.site|setmore\.com|schedulicity\.com|vagaro\.com|booksy\.com|housecallpro\.com|getjobber\.com|clienthub\.getjobber|launch27\.com|bookingkoala\.com|convertlabs\.io|zenmaid\.com|mindbodyonline\.com|appointy\.com|simplybook\.me|youcanbook\.me|servicetitan\.com|scheduleengine\.(?:net|com)|workiz\.com|gorilladesk\.com|fieldpulse\.com|servicem8\.com|thryv\.com|schedulista\.com|10to8\.com|tidycal\.com|koalendar\.com|\/\/(?:www\.)?cal\.com|meetings\.hubspot\.com|calendar\.app\.google|calendar\.google\.com\/calendar\/(?:u\/\d+\/)?appointments|thumbtack\.com|\/\/(?:[a-z]+\.)?angi\.com|angieslist\.com|homeadvisor\.com)/i;
/** The words of a booking link or button: «Book now», «Schedule a free estimate», «Online booking». */
const BOOKING_TEXT =
  /^(?:(?:click|tap) (?:here )?to )?(?:(?:book|bookings?|schedule|scheduling)(?! (?:of|reviews?|club|store)\b)(?: .{1,40})?|online (?:booking|scheduling|appointments?)|(?:request|make|set up|get) (?:an? )?(?:appointment|booking)|(?:get )?(?:an? )?instant (?:quote|price|estimate))$/i;
/** A page of the site itself where one books: `/book-online`, `/schedule-service/`. */
const BOOKING_PATH =
  /(?:^|\/)(?:online-)?(?:book|booking|schedule|scheduling|appointments?)(?:-(?:now|online|today|here|services?|appointments?|estimate|cleaning|visit|an?-[a-z-]{1,40}|your-[a-z-]{1,40}))?\/?(?:\.html?|\.php)?(?:[?#]|$)/i;
/** Arrows, exclamation marks and the like around a button's words. */
const BUTTON_EDGES = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;
const MAX_BUTTON_TEXT = 80;
const FIELD_TYPES_SKIPPED = new Set(['hidden', 'submit', 'button', 'image', 'reset']);
const TECHNOLOGY_TAGS = new Set(['script', 'embed', 'object', 'meta']);

function isBookingText(text: string): boolean {
  return text.length <= MAX_BUTTON_TEXT && BOOKING_TEXT.test(text.replace(BUTTON_EDGES, ''));
}

/** jQuery 1–2, WordPress before 6, frames or Flash. */
function oldTechnology({ html, tokens }: Page): boolean {
  for (const token of tokens) {
    if (token.closing) continue;
    if (token.name === 'frameset' || token.name === 'applet') return true;
    if (!TECHNOLOGY_TAGS.has(token.name)) continue;
    const attributes = attributesOf(token);
    if (token.name === 'script') {
      const source = attributes.get('src') ?? '';
      if (/jquery[-.]?(?:1|2)\.\d|jquery\/(?:1|2)\.\d/i.test(source)) return true;
    }
    if (
      (token.name === 'embed' || token.name === 'object') &&
      /\.swf\b/i.test(attributes.get('src') ?? attributes.get('data') ?? '')
    ) {
      return true;
    }
    if (token.name === 'meta' && (attributes.get('name') ?? '').toLowerCase() === 'generator') {
      const version = /wordpress\s+(\d+)\./i.exec(attributes.get('content') ?? '');
      if (version !== null && Number(version[1]) < 6) return true;
    }
  }
  return /shockwave-flash/i.test(html);
}

/** The ids fields are labelled by: `<label for="…">`. */
function labelledIds({ tokens }: Page): Set<string> {
  const ids = new Set<string>();
  for (const token of tokens) {
    if (token.name !== 'label' || token.closing) continue;
    const target = attributesOf(token).get('for');
    if (target !== undefined && target !== '') ids.add(target);
  }
  return ids;
}

function isContactForm({ tokens }: Page, form: PageElement): boolean {
  return tokens.slice(form.open + 1, form.close).some((token) => {
    if (token.closing) return false;
    if (token.name === 'textarea') return true;
    if (token.name !== 'input') return false;
    const attributes = attributesOf(token);
    const type = (attributes.get('type') ?? 'text').toLowerCase();
    const name = `${attributes.get('name') ?? ''} ${attributes.get('id') ?? ''}`.toLowerCase();
    return type === 'email' || type === 'tel' || /e-?mail|phone|message/.test(name);
  });
}

/** The address of a `mailto:` link; none when it cannot be read. */
function mailtoAddress(href: string): string | undefined {
  let address = href.slice('mailto:'.length).split('?')[0] ?? '';
  try {
    address = decodeURIComponent(address);
  } catch {
    // A stray percent sign: the address is taken as written.
  }
  address = address.trim().toLowerCase();
  return /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,24}$/.test(address) ? address : undefined;
}

export function analyzePage(html: string): PageSignals {
  const page = parsePage(html);
  const text = visibleText(page);
  const labelled = labelledIds(page);
  // Labels and fields go in the page's order: `label` is the first label not yet passed.
  const labels = elementsOf(page, 'label');
  let label = 0;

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
  const contactLinks = new Set<string>();

  for (const [index, token] of page.tokens.entries()) {
    if (token.closing || token.name === '') continue;
    while ((labels[label]?.close ?? Infinity) < index) label += 1;
    const attributes = attributesOf(token);
    const get = (name: string): string => attributes.get(name) ?? '';
    const has = (name: string): boolean => get(name).trim() !== '';
    switch (token.name) {
      case 'html':
        lang = has('lang');
        break;
      case 'meta': {
        const name = get('name').toLowerCase();
        if (name === 'viewport') viewport = true;
        if (name === 'description' && has('content')) description = true;
        break;
      }
      case 'img':
        images += 1;
        if (!attributes.has('alt')) imagesWithoutAlt += 1;
        if (isBookingText(get('alt'))) booking = true;
        break;
      case 'input':
      case 'textarea':
      case 'select': {
        const type = has('type') ? get('type').toLowerCase() : 'text';
        if (token.name === 'input' && FIELD_TYPES_SKIPPED.has(type)) {
          if (isBookingText(get('value')) || isBookingText(get('alt'))) booking = true;
          break;
        }
        fields += 1;
        const named =
          has('aria-label') ||
          has('aria-labelledby') ||
          has('title') ||
          labelled.has(get('id')) ||
          (labels[label]?.open ?? Infinity) < index;
        if (!named) unlabeledFields += 1;
        break;
      }
      case 'a': {
        const href = get('href').trim();
        if (/^tel:/i.test(href)) telLinks += 1;
        else if (/^mailto:/i.test(href)) {
          const address = mailtoAddress(href);
          if (address !== undefined) emails.add(address);
        } else {
          if (BOOKING_HOSTS.test(href) || BOOKING_PATH.test(href)) booking = true;
          if (/contact/i.test(href)) contactLinks.add(href);
        }
        if (isBookingText(get('aria-label'))) booking = true;
        break;
      }
      case 'button':
        if (isBookingText(get('aria-label'))) booking = true;
        break;
      case 'iframe':
      case 'script':
        if (BOOKING_HOSTS.test(get('src'))) booking = true;
        break;
      default:
        break;
    }
  }

  if (elementsOf(page, 'button').some((button) => isBookingText(visibleText(page, button)))) {
    booking = true;
  }
  for (const anchor of elementsOf(page, 'a')) {
    const words = visibleText(page, anchor);
    if (isBookingText(words)) booking = true;
    if (!/^contact(?: us)?$/i.test(words)) continue;
    const token = page.tokens[anchor.open];
    const href = token === undefined ? undefined : attributesOf(token).get('href');
    if (href !== undefined && href !== '') contactLinks.add(href);
  }

  for (const match of text.matchAll(EMAIL_PATTERN)) emails.add(match[0].toLowerCase());

  let copyrightYear: number | undefined;
  for (const match of text.matchAll(COPYRIGHT_PATTERN)) {
    const year = Number(match[2] ?? match[1]);
    if (copyrightYear === undefined || year > copyrightYear) copyrightYear = year;
  }

  const [title] = elementsOf(page, 'title');

  return {
    viewport,
    lang,
    images,
    imagesWithoutAlt,
    fields,
    unlabeledFields,
    contactForm: elementsOf(page, 'form').some((form) => isContactForm(page, form)),
    telLinks,
    phoneInText: PHONE_PATTERN.test(text),
    title: title !== undefined && visibleText(page, title) !== '',
    description,
    copyrightYear,
    oldTech: oldTechnology(page),
    booking,
    contactLinks: [...contactLinks],
    emails: [...emails],
    hiddenEmail: HIDDEN_EMAIL_PATTERN.test(text),
    noSolicitation: NO_SOLICITATION_PATTERN.test(text),
  };
}
