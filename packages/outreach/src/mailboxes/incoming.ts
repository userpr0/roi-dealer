import { letterWords } from '../page.js';
import { clientText } from '../replies.js';
import type { GmailMessage, GmailPart } from './gmail.js';

/*
 * What came into a connected mailbox about our letters (ADR-0031): a letter that came back, an
 * automatic answer, a plain «stop» or a person's answer — told apart by code, from the headers mail
 * servers write and from the words themselves. A message is anyone's text: it is read in linear time
 * and nothing written in it makes the reading fail. When in doubt it is a person's answer.
 */

/** A mail server's notice about our letter. */
interface ServerNotice<Kind> {
  readonly kind: Kind;
  /** Whom the letter was written to, when the notice names them. */
  readonly recipient?: string | undefined;
}

export type IncomingMail =
  | ServerNotice<'bounce'>
  | ServerNotice<'delay'>
  /** `sure` is false when a person may have written it through a help desk. */
  | { readonly kind: 'auto_reply'; readonly sure: boolean }
  /** The whole answer is a «no» or a «stop»: a «no» in a conversation may answer our question. */
  | { readonly kind: 'stop'; readonly said: OptOut; readonly text: string }
  /** `text` holds the person's own words without the quoted letters; it may be empty. */
  | { readonly kind: 'reply'; readonly text: string };

export type OptOut = 'no' | 'stop';

/** A letter of a client is short; the rest of a longer one is quotes and pictures. */
const MAX_DATA = 200_000;
const MAX_WORDS = 20_000;
const MAX_HEADER = 2_000;
const ADDRESS = /[^\s<>"',;:()]{1,64}@[^\s<>"',;:()]{1,253}/g;

/** The addresses of a header, lower-case; a name before «<» is not an address, whatever it says. */
export function addressesIn(header: string | undefined): string[] {
  const text = (header ?? '').slice(0, MAX_HEADER).toLowerCase();
  const bracketed = [...text.matchAll(/<([^<>]*)>/g)].map((match) => match[1] ?? '').join(' ');
  return (bracketed.includes('@') ? bracketed : text).match(ADDRESS) ?? [];
}

/** Mail servers write to us from these names. */
export function isMailServer(address: string): boolean {
  return /^(mailer-daemon|postmaster)@/.test(address);
}

function decoded(bytes: Uint8Array, charset: string | undefined): string {
  for (const name of ['utf-8', charset ?? 'windows-1252', 'windows-1252']) {
    try {
      return new TextDecoder(name, { fatal: name === 'utf-8' }).decode(bytes);
    } catch {
      // Not this one: a charset nobody knows, or bytes that are not UTF-8.
    }
  }
  return '';
}

function wordsOf(part: GmailPart): string {
  const charset = /charset\s*=\s*"?([\w.:-]{1,40})/i.exec(
    (part.headers.get('content-type') ?? '').slice(0, MAX_HEADER),
  )?.[1];
  return decoded(Buffer.from((part.data ?? '').slice(0, MAX_DATA), 'base64url'), charset);
}

/** The parts of a message in their order; letters inside a letter are not opened. */
function* partsOf(part: GmailPart): Generator<GmailPart> {
  yield part;
  if (part.mimeType.startsWith('message/')) return;
  for (const child of part.parts) yield* partsOf(child);
}

/** The text of a message as its writer sees it: the plain one, or the one read from HTML. */
function textOf(message: GmailMessage): string {
  const parts = [...partsOf(message.payload)].filter((part) => !part.file);
  const plain = parts.find((part) => part.mimeType === 'text/plain' && wordsOf(part).trim() !== '');
  if (plain !== undefined) return wordsOf(plain);
  const html = parts.find((part) => part.mimeType === 'text/html');
  return html === undefined ? '' : letterWords(wordsOf(html));
}

/** The notice of a mail server: whether the letter is lost for good, and whom it was for. */
function serverNotice(message: GmailMessage): ServerNotice<'bounce'> | ServerNotice<'delay'> {
  const { headers } = message.payload;
  const report = [...partsOf(message.payload)]
    .filter((part) => part.mimeType === 'message/delivery-status')
    .flatMap((part) => [part, ...part.parts])
    .map(wordsOf)
    .join('\n');
  const recipient =
    /^(?:final|original)-recipient:[^;\n]*;[ \t]*<?([^\s<>;]+@[^\s<>;]+)/im.exec(report)?.[1] ??
    addressesIn(headers.get('x-failed-recipients'))[0];
  const action = /^action:[ \t]*([a-z]+)/im.exec(report)?.[1]?.toLowerCase();
  const status = /^status:[ \t]*([245])\.\d/im.exec(report)?.[1];
  const subject = headers.get('subject') ?? '';
  // Without a report only the words tell: a server that will try again says so.
  const lost =
    action === undefined && status === undefined
      ? !/\bdelay|\bwarning\b|\bstill (trying|being)\b|\bincomplete\b/i.test(subject) &&
        /undeliver|fail|return|not (be )?deliver|reject/i.test(subject)
      : action === 'failed' || (action === undefined && status === '5');
  return {
    kind: lost ? 'bounce' : 'delay',
    ...(recipient === undefined ? {} : { recipient: recipient.toLowerCase() }),
  };
}

const AUTO_SUBJECT =
  /^\s*(?:re:\s*)?(?:automatic reply|auto(?:matic|mated)?[\s-]?(?:reply|response|responder)|out of (?:the )?office|ooo\b)/i;
const AUTO_WORDS =
  /\bthis is an? auto(?:mated|matic)\b|\bauto(?:mated|matic) (?:reply|response|message|email)\b|\bdo not reply to this\b/i;

/**
 * An automatic answer, by RFC 3834 and the headers mail programs add. A help desk marks its
 * people's answers as automatic too, so only a vacation answer or a newsletter is sure.
 */
function autoReply(message: GmailMessage, text: string): 'sure' | 'maybe' | undefined {
  const { headers } = message.payload;
  const submitted = headers.get('auto-submitted')?.trim().toLowerCase() ?? 'no';
  if (
    submitted.startsWith('auto-replied') ||
    headers.has('x-autoreply') ||
    headers.has('x-autorespond') ||
    AUTO_SUBJECT.test(headers.get('subject') ?? '') ||
    (headers.has('list-unsubscribe') && !headers.has('in-reply-to'))
  ) {
    return 'sure';
  }
  const precedence = headers.get('precedence')?.trim().toLowerCase() ?? '';
  const maybe =
    !submitted.startsWith('no') ||
    headers.has('x-auto-response-suppress') ||
    ['auto_reply', 'bulk', 'junk'].includes(precedence) ||
    AUTO_WORDS.test(text);
  return maybe ? 'maybe' : undefined;
}

const GREETING = /^(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))\b.{0,40}$/i;
const NO = /^(?:no|nope|no,? (?:thanks?|thank you))$/i;
const STOP = new RegExp(
  `^(?:${[
    'stop|stop (?:it|this)|opt[ -]?out',
    'unsubscribe(?: me| us)?',
    '(?:remove|take)(?: me| us)?(?: off| from)?(?: (?:your|the|this)(?: e?-?mail(?:ing)?)? list)?',
    "(?:do not|don't|never|stop) (?:e-?mail|contact|writ|messag|send)(?:e|ing)?(?: to)?(?: me| us)?(?: (?:any ?more|again|emails?|letters?))*",
  ].join('|')})$`,
  'i',
);
/** A signature stands below the words; a longer text says something more. */
const MAX_SIGNATURE_WORDS = 25;

/**
 * Whether the whole answer is a plain «no», «stop» or «remove me»: the way out our letters promise
 * (`optOutLine`). Anything longer is read by a person.
 */
export function plainOptOut(text: string): OptOut | undefined {
  const lines = text.split('\n').map((line) => line.trim());
  while (lines[0] === '' || (lines[0] !== undefined && GREETING.test(lines[0]))) lines.shift();
  const end = lines.indexOf('');
  const words = lines
    .slice(0, end < 0 ? undefined : end)
    .join(' ')
    .replace(/[‘’]/g, "'")
    .replace(/^[^a-z]+|[^a-z]+$/gi, '')
    .replace(/^(?:please|pls|kindly)[\s,]+|[\s,]+(?:please|pls)$/gi, '');
  const rest = end < 0 ? '' : lines.slice(end).join(' ');
  const signature =
    !rest.includes('?') &&
    rest.split(/\s+/).filter((word) => word !== '').length <= MAX_SIGNATURE_WORDS;
  if (!signature) return undefined;
  if (STOP.test(words)) return 'stop';
  return NO.test(words) ? 'no' : undefined;
}

/** What a message about our letters is. */
export function readIncoming(message: GmailMessage): IncomingMail {
  const { headers, mimeType } = message.payload;
  const [sender = ''] = addressesIn(headers.get('from'));
  if (isMailServer(sender) || mimeType === 'multipart/report') return serverNotice(message);
  const { text } = clientText(textOf(message).slice(0, MAX_WORDS));
  const auto = autoReply(message, text);
  if (auto !== undefined) return { kind: 'auto_reply', sure: auto === 'sure' };
  const said = plainOptOut(text === '' ? (headers.get('subject') ?? '') : text);
  return said === undefined ? { kind: 'reply', text } : { kind: 'stop', said, text };
}
