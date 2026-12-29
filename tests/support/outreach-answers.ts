import {
  findingFact,
  reviewOutreachTask,
  writeOutreachTask,
  type OutreachMaterial,
  type ReviewOutreachExpected,
  type ReviewOutreachOutput,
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
