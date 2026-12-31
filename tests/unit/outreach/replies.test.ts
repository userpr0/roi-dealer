import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  introOffer,
  introVariant,
  MAX_CLIENT_TEXT,
  MAX_REPLY_TOPICS,
  OFFER_KINDS,
  REPLY_TOPICS,
  SERVICES,
  type OfferKind,
} from '@roi-dealer/domain';
import {
  checkFollowUp,
  checkReply,
  clientText,
  composeAnswer,
  REPLY_KNOWLEDGE,
  replyBody,
  replyEntry,
  type ReplyAnswer,
} from '@roi-dealer/outreach';
import { MAX_COPY_TEXT } from '@roi-dealer/telegram';

/** A company of each half of the price test (D-084). */
const FIXED = 'P-000001';
const FAIR = 'P-000003';
const CODES = [FIXED, FAIR];

const linesOf = (topic: (typeof REPLY_TOPICS)[number]): string[] => [
  ...new Set(
    CODES.flatMap((companyCode) =>
      OFFER_KINDS.map((offerKind) => replyEntry(topic).line({ companyCode, offerKind })),
    ),
  ),
];
const read = (path: string): string =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

describe('the base of answers to clients (phase 44 step 2b-3c, D-086)', () => {
  it('covers both halves of the price test', () => {
    expect(CODES.map(introVariant)).toEqual(['fixed', 'pay_what_you_want']);
  });

  it('has one entry per topic with a button and the reason to take it', () => {
    expect(REPLY_KNOWLEDGE.map((entry) => entry.topic)).toEqual([...REPLY_TOPICS]);
    expect(new Set(REPLY_KNOWLEDGE.map((entry) => entry.title)).size).toBe(REPLY_TOPICS.length);
    for (const entry of REPLY_KNOWLEDGE) {
      expect(entry.title.length).toBeLessThanOrEqual(32);
      expect(entry.when).toMatch(/^(says|asks|already|is)\b/);
    }
  });

  it('speaks plain honest English: no links, pressure, invented proof or long lines', () => {
    for (const topic of REPLY_TOPICS) {
      for (const line of linesOf(topic)) {
        const checked = checkFollowUp(line, { source: line });
        const issues = 'issues' in checked ? checked.issues : [];
        // Prices are what the base is for: the model never writes them, code does.
        expect(issues.filter((issue) => !issue.includes('money amounts'))).toEqual([]);
        // One tap copies a line only when it fits Telegram's button.
        expect(line.length, `${topic}: ${line}`).toBeLessThanOrEqual(MAX_COPY_TEXT);
      }
    }
  });

  it('takes every price from the price list, the first job from its test', () => {
    const known = new Set([
      ...SERVICES.map((item) => item.minCents / 100),
      ...CODES.map((code) => introOffer(code, 'fixes').priceCents / 100),
    ]);
    const amounts = REPLY_TOPICS.flatMap(linesOf).flatMap((line) =>
      [...line.matchAll(/\$([\d,.]*\d)/g)].map((match) => Number(match[1]?.replace(',', ''))),
    );
    expect(amounts.length).toBeGreaterThan(10);
    for (const amount of amounts) expect(known).toContain(amount);
    expect(replyEntry('price_list').line({ companyCode: FIXED, offerKind: 'fixes' })).toBe(
      'Website fixes cost from $149, a one-page website from $199, a website of up to 5 pages from $499. The exact price depends on the size of the job, and you see it before you pay.',
    );
  });

  it('counts pictures and videos as the price list does', () => {
    const line = replyEntry('visuals').line({ companyCode: FIXED, offerKind: 'fixes' });
    const counts = (key: string): string[] =>
      SERVICES.find((item) => item.key === key)?.label.match(/\d+/g) ?? [];
    for (const count of [...counts('creatives'), ...counts('creatives_monthly')]) {
      expect(line).toMatch(new RegExp(`\\b${count}\\b`));
    }
  });

  it('says what aizone.pro publishes: terms, times and who we are', () => {
    const text = (page: string): string =>
      read(`sites/aizone/${page}.html`)
        .replace(/<[^>]+>/g, ' ')
        .replace(/&rsquo;/g, '’')
        .replace(/\s+/g, ' ');
    const site = ['index', 'pricing', 'terms', 'booking', 'about'].map(text).join(' ');
    for (const said of [
      'within 14 days after delivery',
      'pay 50% to start and the rest when the work is done',
      'fixes are done within a few business days',
      'usually takes one to two weeks after you approve the preview',
      'found your business in public business listings and on your own website',
      'remote team',
      'A year of any plan costs 10 months',
      'Combine 3 or more services and get 10% off',
      'Usually a few business days. The booking button on Google can take a few more days to appear',
      'no long-term contract',
    ]) {
      expect(site).toContain(said);
    }
  });

  it('stands in docs/sales/replies.md word for word', () => {
    const doc = read('docs/sales/replies.md');
    for (const entry of REPLY_KNOWLEDGE) {
      expect(doc).toContain(`### ${entry.title}`);
      for (const companyCode of CODES) {
        expect(doc).toContain(`> ${entry.line({ companyCode, offerKind: 'fixes' })}`);
      }
      if (entry.note !== undefined) expect(doc).toContain(entry.note);
    }
    expect(doc.match(/^### /gm)).toHaveLength(REPLY_KNOWLEDGE.length);
  });
});

describe('clientText: the words of the client, without history and contacts', () => {
  it('cuts the quoted letter of Gmail and Outlook', () => {
    const gmail =
      'Yes please, send it over.\n\nMike\n\nOn Tue, Jan 5, 2027 at 9:12 AM Ivan <ivan@tryaizone.example> wrote:\n> Hi there,\n> I looked at your site.';
    expect(clientText(gmail).text).toBe('Yes please, send it over.\n\nMike');
    const wrapped =
      'How much?\n\nOn Tue, Jan 5, 2027 at 9:12 AM Ivan Petrenko\n<ivan@tryaizone.example> wrote:\nHi there,';
    expect(clientText(wrapped).text).toBe('How much?');
    const outlook =
      'Call me.\r\n\r\nFrom: Ivan <ivan@tryaizone.example>\r\nSent: Tuesday, January 5, 2027\r\nSubject: Your website\r\n\r\nHi there,';
    expect(clientText(outlook).text).toBe('Call me.');
    expect(clientText('Ok\n-----Original Message-----\nHi there').text).toBe('Ok');
  });

  it('keeps an answer written under the quote and words that only look like a header', () => {
    expect(
      clientText('On Tue, Jan 5, 2027 Ivan wrote:\n> Hi there,\n> May I send it?\n\nYes, send it.')
        .text,
    ).toBe('Yes, send it.');
    expect(clientText('On Monday I can talk.\nFrom: 9 to 5 works.\nAnn').text).toBe(
      'On Monday I can talk.\nFrom: 9 to 5 works.\nAnn',
    );
  });

  it('drops the signature of a phone and every contact', () => {
    const { text } = clientText(
      'Call me at (813) 555-0142 or write to joe@acme.example\nhttps://facebook.com/acmecleaning\n\nSent from my iPhone',
    );
    expect(text).toBe('Call me at [phone] or write to [email]\n[profile]');
  });

  it('cuts a very long text and says so', () => {
    const long = clientText('word '.repeat(2_000));
    expect(long.clipped).toBe(true);
    expect(long.text.length).toBeLessThanOrEqual(MAX_CLIENT_TEXT);
    expect(clientText('  \n ').text).toBe('');
  });
});

describe('checkReply: code decides what of the draft is kept', () => {
  const letter =
    'Sure, send me the review. We have 3 crews. How much would it cost to fix those things, and can you work with Wix?\n\nDenise';
  const answer = (change: Partial<ReplyAnswer> = {}): ReplyAnswer => ({
    intent: 'interested',
    name: 'Denise',
    topics: ['gift', 'first_job'],
    opening: 'Thank you for writing back.',
    closing: 'Which of your services matters most to you?',
    unknown: ['can you work with Wix?'],
    ...change,
  });
  const issuesOf = (change: Partial<ReplyAnswer>): string[] => {
    const checked = checkReply(answer(change), { letter });
    return 'issues' in checked ? checked.issues : [];
  };

  it('keeps the name, the topics, the words and the open questions', () => {
    expect(checkReply(answer({ topics: ['gift', 'gift', 'first_job'] }), { letter })).toEqual({
      reply: {
        intent: 'interested',
        name: 'Denise',
        topics: ['gift', 'first_job'],
        opening: 'Thank you for writing back.',
        closing: 'Which of your services matters most to you?',
        unknown: ['can you work with Wix?'],
      },
    });
  });

  it('drops a name and a question the client did not write', () => {
    const checked = checkReply(
      answer({ name: 'Karen', unknown: ['Do you offer hosting?', 'can you work with Wix?'] }),
      { letter },
    );
    expect(checked).toMatchObject({ reply: { unknown: ['can you work with Wix?'] } });
    expect('reply' in checked && checked.reply.name).toBeUndefined();
    const loud = checkReply(answer({ name: 'Denise <b>' }), { letter });
    expect('reply' in loud && loud.reply.name).toBeUndefined();
  });

  it('tells a refusal: no draft for a person who said no', () => {
    const empty = { name: '', topics: [], opening: '', closing: '', unknown: [] };
    expect(checkReply({ intent: 'stop', ...empty }, { letter: 'STOP' })).toEqual({
      refusal: 'stop',
    });
    expect(checkReply({ intent: 'not_interested', ...empty }, { letter: 'no' })).toEqual({
      refusal: 'not_interested',
    });
  });

  it('sends back prices, numbers, links, greetings, pressure and long or missing words', () => {
    expect(issuesOf({ opening: 'It will be $99 for you.' }).join()).toContain('no money amounts');
    expect(issuesOf({ opening: 'We answer 7 days a week.' }).join()).toContain('no numbers');
    expect(issuesOf({ opening: 'Three crews and 3 trucks, impressive.' })).toEqual([]);
    expect(issuesOf({ opening: 'See aizone.pro for more.' }).join()).toContain('no links');
    expect(issuesOf({ opening: 'Hi Denise, thank you.' }).join()).toContain('no greeting');
    expect(issuesOf({ opening: 'Act now, please.' }).join()).toContain('no false urgency');
    expect(issuesOf({ opening: 'We have helped many cleaners.' }).join()).toContain('past clients');
    expect(issuesOf({ opening: '' })).toContain('opening is empty');
    expect(issuesOf({ opening: 'word '.repeat(46) }).join()).toContain('at most 45');
    expect(issuesOf({ closing: 'I will wait for your answer.' })).toContain(
      'closing: end with one question',
    );
    expect(issuesOf({ topics: ['gift', 'plans', 'refund', 'payment', 'about'] }).join()).toContain(
      `at most ${String(MAX_REPLY_TOPICS)}`,
    );
    expect(issuesOf({ topics: [], unknown: [] }).join()).toContain('choose the ready lines');
    // Nothing to choose, but an open question is left to the person: fine.
    expect(issuesOf({ topics: [] })).toEqual([]);
  });

  it('lets the draft repeat a hard word the client used first', () => {
    const hacked = 'Our site got hacked last month. Can you help?\nAnn';
    expect(
      checkReply(
        answer({ name: 'Ann', opening: 'I am sorry your site was hacked.', unknown: [] }),
        { letter: hacked },
      ),
    ).toMatchObject({ reply: { name: 'Ann' } });
    expect(issuesOf({ opening: 'Your site can be hacked any day.' }).join()).toContain(
      'no threats',
    );
  });
});

describe('the text of an answer', () => {
  const sender = {
    name: 'Ivan',
    role: 'Founder',
    company: 'AI Zone',
    postalAddress: '1 Main St, Dover, DE',
    site: 'aizone.pro',
  };

  it('is the greeting, the words of the model around the ready lines and the signature', () => {
    const body = replyBody(
      {
        intent: 'interested',
        name: 'Mike',
        topics: ['gift', 'refund'],
        opening: 'Great, thank you for writing back.',
        closing: 'Which service matters most to you?',
        unknown: [],
      },
      { companyCode: FIXED, offerKind: 'new_site' satisfies OfferKind },
    );
    expect(composeAnswer(body, sender)).toBe(
      [
        'Hi Mike,',
        'Great, thank you for writing back.',
        'I will send the plan and the five pictures within one business day. They are free: pay what you think they are worth, or nothing.',
        'If you are not happy with a one-time job, tell us within 14 days after delivery and we will refund what you paid for it.',
        'Which service matters most to you?',
        'Ivan\nFounder, AI Zone\naizone.pro\n1 Main St, Dover, DE',
      ].join('\n\n'),
    );
  });

  it('greets without a name when the letter has none', () => {
    const body = replyBody(
      {
        intent: 'question',
        topics: ['source'],
        opening: 'Fair question.',
        closing: 'Ok?',
        unknown: [],
      },
      { companyCode: FIXED, offerKind: 'fixes' },
    );
    expect(body.startsWith('Hi there,\n\n')).toBe(true);
  });
});
