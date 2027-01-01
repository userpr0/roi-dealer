import {
  draftReplyTask,
  findingFact,
  reviewOutreachTask,
  reviewReplyTask,
  writeOutreachTask,
  type DraftReplyExpected,
  type DraftReplyOutput,
  type OutreachMaterial,
  type ReviewOutreachExpected,
  type ReviewOutreachOutput,
  type ReviewReplyExpected,
  type ReviewReplyOutput,
  type ReviewSiteExpected,
  type ReviewSiteOutput,
  type WriteOutreachExpected,
  type WriteOutreachOutput,
} from '@roi-dealer/outreach';

/*
 * Answers of the fake models for the letters to companies (phase 44 part 2): letters that retell
 * the facts and ask, and reviews that find exactly the planted problem.
 */

/** A letter that retells the facts and asks: what a good model writes. */
export function perfectOutreachLetter(material: OutreachMaterial): WriteOutreachOutput {
  return {
    subject: 'A few notes about your website',
    body: [
      'Hi there,',
      `I looked at your website. ${material.findings.map((finding) => findingFact(finding)).join(' ')}`,
      material.offer === 'growth' ? 'An AI assistant on your site could answer customers.' : '',
      material.offer === 'booking'
        ? 'Google can now link people to pages where they book a home service.'
        : '',
      'May I send you a short review of it, and five pictures made for your business?',
    ]
      .filter(Boolean)
      .join('\n\n'),
  };
}

/** What a good second model says of a golden letter: fine, or the planted problem quoted. */
export function perfectReview(expected: ReviewOutreachExpected): ReviewOutreachOutput {
  return expected.ok
    ? { ok: true, problems: [] }
    : {
        ok: false,
        problems: [
          { kind: 'unsupported_claim', quote: expected.markers[0] ?? '', fix: 'Remove it.' },
        ],
      };
}

/** What a good model answers to a golden letter of a client: the topics, a name, a question. */
export function perfectReply(expected: DraftReplyExpected): DraftReplyOutput {
  const intent = expected.intents[0] ?? 'other';
  if (intent === 'stop' || intent === 'not_interested') {
    return { intent, name: '', topics: [], opening: '', closing: '', unknown: [] };
  }
  const marker = expected.unknown;
  const question = expected.letter
    .split(/(?<=[.?!])\s+/)
    .find((sentence) => marker !== undefined && sentence.toLowerCase().includes(marker));
  return {
    intent,
    name: '',
    topics: expected.must.flatMap((group) => group.slice(0, 1)),
    opening: 'Thank you for writing back.',
    closing: 'Which of your services would you like more people to see first?',
    unknown: question === undefined ? [] : [question],
  };
}

/** What a good second model says of a golden answer: fine, or the planted problem quoted. */
export function perfectReplyReview(expected: ReviewReplyExpected): ReviewReplyOutput {
  const quote = expected.markers[0];
  if (expected.ok || quote === undefined) return { ok: true, problems: [] };
  const { opening, closing } = expected.input;
  const written = `${opening} ${closing}`.toLowerCase().includes(quote.toLowerCase());
  return {
    ok: false,
    problems: [{ kind: written ? 'tone' : 'misses_question', quote, fix: 'Fix it.' }],
  };
}

/** The golden cases of `draft-reply` and `review-reply` by their rendered prompt. */
export function replyGolden(): {
  readonly drafts: ReadonlyMap<string, DraftReplyExpected>;
  readonly reviews: ReadonlyMap<string, ReviewReplyExpected>;
} {
  return {
    drafts: new Map(
      draftReplyTask.evalCases.map((item) => [draftReplyTask.render(item.input), item.expected]),
    ),
    reviews: new Map(
      reviewReplyTask.evalCases.map((item) => [reviewReplyTask.render(item.input), item.expected]),
    ),
  };
}

/** The golden cases of `write-outreach` and `review-outreach` by their rendered prompt. */
export function outreachGolden(): {
  readonly letters: ReadonlyMap<string, WriteOutreachExpected>;
  readonly reviews: ReadonlyMap<string, ReviewOutreachExpected>;
} {
  return {
    letters: new Map(
      writeOutreachTask.evalCases.map((item) => [
        writeOutreachTask.render(item.input),
        item.expected,
      ]),
    ),
    reviews: new Map(
      reviewOutreachTask.evalCases.map((item) => [
        reviewOutreachTask.render(item.input),
        item.expected,
      ]),
    ),
  };
}

/** What a good model writes about a golden page: a strength and a remark, both with its words. */
export function perfectSiteReview(expected: ReviewSiteExpected): ReviewSiteOutput {
  const page = expected.text.toLowerCase();
  const key = expected.keys.find((word) => page.includes(word.toLowerCase()));
  if (!expected.business || key === undefined) {
    return { strengths: [], observations: [], additions: [] };
  }
  const from = page.indexOf(key.toLowerCase());
  const quote = expected.text.slice(from, from + Math.max(key.length, 12)).trim();
  return {
    strengths: [{ quote, text: 'Your page says plainly what you do.', ru: 'Понятно, чем заняты.' }],
    observations: [
      {
        quote,
        seen: 'This line is short and general.',
        why: 'Visitors look for details that fit them.',
        fix: 'Add one sentence that explains it in plain words.',
        ru: 'Строка слишком общая.',
      },
    ],
    additions: [],
  };
}
