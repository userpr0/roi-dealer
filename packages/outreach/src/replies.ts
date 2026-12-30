import {
  BUNDLE_DISCOUNT_PCT,
  GIFT_ITEMS,
  introOffer,
  introOfferLine,
  MAX_CLIENT_TEXT,
  MAX_REPLY_TOPICS,
  MAX_UNKNOWN_QUESTIONS,
  PREPAYMENT_PCT,
  PRICE_LOCK_MONTHS,
  REFUND_DAYS,
  REFUSAL_INTENTS,
  service,
  YEARLY_MONTHS_PAID,
  type OfferKind,
  type ReplyIntent,
  type ReplyTopic,
  type ServiceKey,
} from '@roi-dealer/domain';
import { redactPersonalData } from '@roi-dealer/evidence';
import { textIssues, type TextRuleWords } from './letter.js';
import { collapse, namesWord, normalizedText, numbersOf, wordCount } from './text-rules.js';

/*
 * The answer to a client who wrote back (phase 44 part 2b, step 2b-3c; D-086). Every fact — a
 * price, a term, who we are — is a ready English line of this base, written once and equal to what
 * aizone.pro publishes; prices come from `SERVICES`. The model only reads the client's letter,
 * chooses the lines that answer it and writes a sentence before and a question after them.
 * People read the base in docs/sales/replies.md; a test keeps the two equal.
 */

/** What a line may depend on. */
export interface ReplyContext {
  readonly companyCode: string;
  readonly offerKind: OfferKind;
}

export interface ReplyEntry {
  readonly topic: ReplyTopic;
  /** The seller's button. */
  readonly title: string;
  /** When the line fits, in the words of the model's instructions: "the client …". */
  readonly when: string;
  readonly line: (context: ReplyContext) => string;
  /** What the seller should know before sending the line. */
  readonly note?: string | undefined;
}

const dollars = (cents: number): string => `$${(cents / 100).toLocaleString('en-US')}`;

/** `$249`, or `from $149` when the price depends on the size of the job. */
function price(key: ServiceKey): string {
  const found = service(key);
  if (found === undefined) throw new Error(`unknown service ${key}`);
  const least = dollars(found.minCents);
  return found.minCents === found.maxCents ? least : `from ${least}`;
}

const NEW_SITE_TIME =
  'A new website usually takes one to two weeks after you approve the free preview.';

export const REPLY_KNOWLEDGE: readonly ReplyEntry[] = [
  {
    topic: 'gift',
    title: '🎁 Пришлём разбор и картинки',
    when: 'says yes, or asks to send the review (plan, check) or the pictures',
    line: ({ offerKind }) =>
      `I will send the ${GIFT_ITEMS[offerKind].name} and the five pictures within one business day. They are free: pay what you think they are worth, or nothing.`,
  },
  {
    topic: 'first_job',
    title: '🔧 Первая работа',
    when: 'asks how to start, or what a first small job costs',
    line: ({ companyCode, offerKind }) => introOfferLine(introOffer(companyCode, offerKind)),
  },
  {
    topic: 'plans',
    title: '📅 Помесячно',
    when: 'asks about monthly work, ongoing care or what comes after the first job',
    line: () =>
      `The Start plan, ${price('plan_start')} a month, covers website care and your Google Business Profile. The Growth plan, ${price('plan_growth')} a month, adds an AI assistant on your site, help with reviews and a monthly report. The price is fixed for ${String(PRICE_LOCK_MONTHS)} months, and you can stop any month.`,
  },
  {
    topic: 'price_list',
    title: '💵 Цены на работы',
    when: 'asks for prices in general, or what website fixes or a new website cost',
    line: () =>
      `Website fixes cost ${price('fixes')}, a one-page website ${price('landing')}, a website of up to 5 pages ${price('site')}. The exact price depends on the size of the job, and you see it before you pay.`,
  },
  {
    topic: 'booking',
    title: '📆 Онлайн-запись',
    when: 'asks about online booking or booking from Google',
    line: () =>
      `Online booking setup is ${price('google_booking')}, one time: a booking app in your name, a "Book online" button on your website and your Google Business Profile connected. The app has its own monthly price. Google decides which businesses it shows, so I cannot promise a place.`,
  },
  {
    topic: 'assistant',
    title: '💬 AI-помощник на сайте',
    when: 'asks about an AI assistant, a chat or a bot that answers customers',
    line: () =>
      `An AI assistant on your website answers common questions and takes bookings around the clock: ${price('ai_helper_setup')} to set up, then ${price('ai_helper')} a month.`,
  },
  {
    topic: 'visuals',
    title: '🎬 Картинки и видео',
    when: 'asks about more pictures, photos, posts or videos, once or every month',
    line: () =>
      `Pictures and short videos: 4 pictures and 2 videos up to 30 seconds for ${price('creatives')}, one time, or 12 pictures and 8 videos for ${price('creatives_monthly')} a month. They are made with AI, and you see a sample first.`,
  },
  {
    topic: 'discount',
    title: '✂️ Дорого, скидка',
    when: 'says a price is too high, or asks for a discount',
    line: () =>
      `We can start smaller: choose the one thing that matters most and leave the rest for later. Three or more services together are ${String(BUNDLE_DISCOUNT_PCT)}% less, and a year of a monthly plan costs ${String(YEARLY_MONTHS_PAID)} months.`,
    note: 'Скидку больше обычной даёт только /deal: её считает код.',
  },
  {
    topic: 'timing',
    title: '⏱ Сроки',
    when: 'asks how long the work takes or when it can start',
    line: ({ offerKind }) => {
      if (offerKind === 'booking') {
        return 'The setup usually takes a few business days. The booking button on Google can take a few more days to appear.';
      }
      return offerKind === 'new_site'
        ? NEW_SITE_TIME
        : `Most fixes are done within a few business days. ${NEW_SITE_TIME}`;
    },
  },
  {
    topic: 'payment',
    title: '🧾 Как платить',
    when: 'asks how or when to pay, about an invoice or a deposit',
    line: () =>
      `For a one-time job you pay ${String(PREPAYMENT_PCT)}% to start and the rest when the work is done. Monthly plans are paid a month ahead. I will email you a secure invoice link, and you see the exact price before you pay.`,
  },
  {
    topic: 'refund',
    title: '↩️ Возврат денег',
    when: 'asks about a refund, or what happens when they do not like the result',
    line: () =>
      `If you are not happy with a one-time job, tell us within ${String(REFUND_DAYS)} days after delivery and we will refund what you paid for it.`,
  },
  {
    topic: 'contract',
    title: '✍️ Договор',
    when: 'asks about a contract, an agreement or a commitment',
    line: () =>
      'There is no long-term contract. Before we start, I will email you a short order with the exact work, price and date. You can stop a monthly plan with one email.',
  },
  {
    topic: 'results',
    title: '📈 Обещаете результат?',
    when: 'asks whether they will get more calls or customers, or a higher place on Google',
    line: () =>
      'We do not promise a number of calls or a place on Google, because nobody can know that in advance. You get the changes we agree on, and you can check every one of them yourself.',
  },
  {
    topic: 'ownership',
    title: '🔑 Чей будет сайт',
    when: 'asks who owns the website, the domain or the files, or whether they can leave later',
    line: () =>
      'Your domain and hosting stay in your name, and the website is yours once the work is paid for. You can take it anywhere.',
  },
  {
    topic: 'access',
    title: '🔐 Пароли и доступ',
    when: 'asks what we need from them, about passwords, access or security',
    line: () =>
      'Please never send passwords. You invite us to your website as a user, and you can remove us any time.',
  },
  {
    topic: 'about',
    title: '👋 Кто мы',
    when: 'asks who we are, whether we are real, or how we work',
    line: () =>
      'We are a small remote team that helps local service businesses with their websites. AI prepares drafts, a person reviews every change, and nothing goes live without your approval.',
  },
  {
    topic: 'location',
    title: '📍 Где вы находитесь',
    when: 'asks where we are, or whether we are local',
    line: () =>
      'We are a remote team without a local office: we work by email with local businesses across the US.',
    note: 'Спросили прямо, из какой вы страны, — ответьте честно, своими словами.',
  },
  {
    topic: 'source',
    title: '📇 Откуда мой адрес',
    when: 'asks how we found them or got their email, or why we wrote',
    line: () =>
      'We found your business in public business listings and on your own website. If you would rather not hear from us, just say so and we will not write again.',
  },
  {
    topic: 'ai',
    title: '🤖 Это пишет AI?',
    when: 'asks whether AI writes the emails or does the work',
    line: () =>
      'Yes, we use AI to check websites and to draft texts, pictures and code, which keeps our prices low. A person reads every email and reviews the work before you see it.',
  },
  {
    topic: 'examples',
    title: '🖼 Примеры работ',
    when: 'asks for examples, a portfolio, references or past clients',
    line: ({ offerKind }) =>
      `We are a new company, so there are no client projects to show yet. That is why the ${GIFT_ITEMS[offerKind].name} and the pictures are free: you see our work on your own business first.`,
    note: 'Появится проект, который клиент разрешил показать, — напишите Claude, строку поменяем.',
  },
  {
    topic: 'own_person',
    title: '🧑‍💻 Уже есть мастер',
    when: 'already has a web person or an agency, or does the website themselves',
    line: ({ offerKind }) =>
      `That is perfectly fine: the ${GIFT_ITEMS[offerKind].name} is yours, and you can simply forward it to your web person.`,
  },
  {
    topic: 'call',
    title: '📞 Просят позвонить',
    when: 'asks for a phone call, a video call or a meeting',
    line: () =>
      'We work by email, so you have every answer in writing and can reply when it suits you. Ask me anything here: I usually answer within one business day.',
  },
  {
    topic: 'later',
    title: '🕰 Не сейчас',
    when: 'is busy now, or asks to come back later',
    line: () => 'No problem, there is no rush. Reply to this email whenever the time is right.',
  },
];

const BY_TOPIC = new Map(REPLY_KNOWLEDGE.map((entry) => [entry.topic, entry]));

export function replyEntry(topic: ReplyTopic): ReplyEntry {
  const entry = BY_TOPIC.get(topic);
  if (entry === undefined) throw new Error(`no answer for the topic ${topic}`);
  return entry;
}

// The client's words.

/** Where the quoted history of an email starts. */
const HISTORY =
  /^On\b.{4,200}(\bwrote:)?$|^-{2,}\s*(original message|forwarded message)\s*-{2,}$|^_{8,}$/i;
/** «From: … / Sent: …» of Outlook; one «From:» alone may be the client's own words. */
const OUTLOOK_FROM = /^\*?from:\*?\s/i;
const OUTLOOK_NEXT = /^\*?(sent|date|to|subject):\*?\s/i;
const PHONE_SIGNATURE = /^(sent|get outlook) (from|for) (my )?\S.{0,40}$/i;

function startsHistory(line: string, next: string): boolean {
  if (OUTLOOK_FROM.test(line)) return OUTLOOK_NEXT.test(next);
  if (!HISTORY.test(line)) return false;
  // «On Tue, Jan 5 …» breaks before «wrote:» in long headers; «On Monday I can talk» does not.
  return !/^on\b/i.test(line) || /\bwrote:$/i.test(line) || /\bwrote:$/i.test(next);
}

/**
 * The client's own words from what the seller pasted: without the quoted history below them and
 * without emails, phones and links to profiles — the draft needs none of them.
 */
export function clientText(raw: string): { readonly text: string; readonly clipped: boolean } {
  const lines = raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim());
  const kept: string[] = [];
  for (const [index, line] of lines.entries()) {
    if (line.startsWith('>')) continue;
    if (startsHistory(line, lines[index + 1] ?? '')) {
      // An answer written under the quoted letter stands after it.
      if (kept.some((item) => item !== '')) break;
      continue;
    }
    if (!PHONE_SIGNATURE.test(line)) kept.push(line);
  }
  const text = redactPersonalData(
    kept
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
  ).text;
  const clipped = text.length > MAX_CLIENT_TEXT;
  return { text: clipped ? text.slice(0, MAX_CLIENT_TEXT).trimEnd() : text, clipped };
}

// The check and the text of an answer.

export const REPLY_LIMITS = { openingWords: 45, closingWords: 30, unknownChars: 240 } as const;

/** What the model returns. */
export interface ReplyAnswer {
  readonly intent: ReplyIntent;
  readonly name: string;
  readonly topics: readonly ReplyTopic[];
  readonly opening: string;
  readonly closing: string;
  readonly unknown: readonly string[];
}

/** An answer the code accepted. */
export interface ReplyDraft {
  readonly intent: ReplyIntent;
  /** The first name the client signed with. */
  readonly name?: string | undefined;
  readonly topics: readonly ReplyTopic[];
  readonly opening: string;
  readonly closing: string;
  /** Questions the base does not answer, in the client's words: the seller answers them. */
  readonly unknown: readonly string[];
}

export type CheckedReply =
  | { readonly reply: ReplyDraft }
  /** The client said no: there is nothing to answer. */
  | { readonly refusal: ReplyIntent }
  | { readonly issues: string[] };

const replyRules = (letter: string): TextRuleWords => ({
  contacts: 'no links, emails or phone numbers',
  money: 'no money amounts: choose the topic whose ready line names the price',
  numbers: 'no numbers the client did not write',
  heard: letter,
});

const NAME = /^\p{L}[\p{L}'’.-]{0,29}( \p{L}[\p{L}'’.-]{0,29})?$/u;

function signedName(name: string, letter: string): string | undefined {
  const value = collapse(name);
  return NAME.test(value) && namesWord(letter, value) ? value : undefined;
}

function partIssues(field: string, value: string, words: number, letter: string): string[] {
  if (value === '') return [`${field} is empty`];
  const count = wordCount(value);
  return [
    ...(count > words ? [`${field} is ${String(count)} words, at most ${String(words)}`] : []),
    ...(/^(hi|hello|hey|dear)\b/i.test(value)
      ? [`${field}: no greeting, code adds "Hi" and the name`]
      : []),
    ...textIssues(field, value, numbersOf(letter), replyRules(letter)),
  ];
}

/**
 * The model's answer checked by code: known topics, short words around the ready lines, no price
 * or number of its own, a question at the end. A name that is not in the letter and a "question"
 * the client did not ask are dropped.
 */
export function checkReply(
  answer: ReplyAnswer,
  context: { readonly letter: string },
): CheckedReply {
  if (REFUSAL_INTENTS.includes(answer.intent)) return { refusal: answer.intent };
  const opening = collapse(answer.opening);
  const closing = collapse(answer.closing);
  const issues = [
    ...partIssues('opening', opening, REPLY_LIMITS.openingWords, context.letter),
    ...partIssues('closing', closing, REPLY_LIMITS.closingWords, context.letter),
  ];
  if (closing !== '' && !closing.endsWith('?')) issues.push('closing: end with one question');
  const topics = [...new Set(answer.topics)];
  if (topics.length > MAX_REPLY_TOPICS) {
    issues.push(`topics: at most ${String(MAX_REPLY_TOPICS)}, the ones the letter asks about`);
  }
  const letter = normalizedText(context.letter);
  const unknown = [
    ...new Set(
      answer.unknown
        .map(collapse)
        .filter((question) => question.length >= 4 && letter.includes(normalizedText(question)))
        .map((question) => question.slice(0, REPLY_LIMITS.unknownChars).trimEnd()),
    ),
  ];
  if (topics.length === 0 && unknown.length === 0) {
    issues.push('topics: choose the ready lines that answer the letter');
  }
  if (issues.length > 0) return { issues: [...new Set(issues)] };
  const name = signedName(answer.name, context.letter);
  return {
    reply: {
      intent: answer.intent,
      ...(name === undefined ? {} : { name }),
      topics,
      opening,
      closing,
      unknown: unknown.slice(0, MAX_UNKNOWN_QUESTIONS),
    },
  };
}

/** The answer without its signature: the greeting, the model's words and the ready lines. */
export function replyBody(reply: ReplyDraft, context: ReplyContext): string {
  return [
    `Hi ${reply.name ?? 'there'},`,
    reply.opening,
    ...reply.topics.map((topic) => replyEntry(topic).line(context)),
    reply.closing,
  ].join('\n\n');
}
