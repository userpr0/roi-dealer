import { describe, expect, it } from 'vitest';
import { withTraps } from '@roi-dealer/ai-runtime';
import {
  REVIEW_LIMITS,
  service,
  SITE_FINDINGS,
  siteReviewSchema,
  toTimestamp,
  type SiteReview,
} from '@roi-dealer/domain';
import {
  checkReviewTask,
  composeReview,
  confirmedPoints,
  MAX_REVIEW_LINE,
  reviewChanges,
  reviewPointLines,
  reviewSiteTask,
  servicePriceLine,
  toReviewPoints,
  type ReviewSiteExpected,
  type ReviewSiteOutput,
} from '@roi-dealer/outreach';
import { perfectSiteReview } from '../../support/outreach-answers.js';

/*
 * The review of a client's site (phase 44, step 3a): what code says by itself, what it keeps of a
 * model's points, and the page the client reads.
 */

const PAGE =
  'Sunny Roofing in Tampa since 1998. We photograph every step of the job. Lorem ipsum dolor sit amet. Call (813) 555-0101 or write to mike@sunny.example.';
const strength = {
  quote: 'We photograph every step of the job',
  text: 'You show people the work at every step, which builds trust.',
  ru: 'Показывают фото каждого этапа работы.',
};
const observation = {
  quote: 'Lorem ipsum dolor sit amet',
  seen: 'Visitors read filler text on your home page.',
  why: 'It makes the page look unfinished.',
  fix: 'Replace it with two sentences about your services.',
  ru: 'На главной остался текст-заглушка.',
};
const addition = {
  service: 'creatives' as const,
  why: 'You already photograph the work, so short videos would fit your page well.',
  ru: 'Фото уже делают — подойдут короткие ролики.',
};
const good: ReviewSiteOutput = {
  strengths: [strength],
  observations: [observation],
  additions: [addition],
};
const kept = (answer: Partial<ReviewSiteOutput>) =>
  toReviewPoints(PAGE, { strengths: [], observations: [], additions: [], ...answer });

describe('what code keeps of a model’s review', () => {
  it('keeps points with a quote from the page', () => {
    expect(toReviewPoints(PAGE, good)).toEqual({ points: good, issues: [] });
    // Quote marks, letter case and spaces of a model do not matter.
    const quoted = { ...strength, quote: '“we photograph  every step of the job”' };
    expect(kept({ strengths: [quoted] }).points.strengths).toHaveLength(1);
  });

  it.each([
    ['a quote that is not on the page', { quote: 'Award-winning crew' }],
    ['a quote with a contact', { quote: 'write to mike@sunny.example' }],
    ['a price', { text: 'This line alone is worth $500 to you.' }],
    ['a number the page does not give', { text: 'You have worked for 40 years in Tampa.' }],
    ['a promised result', { text: 'This will bring you more calls from Tampa.' }],
    ['a threat', { text: 'Without it you risk a lawsuit from a visitor.' }],
    ['an absence nobody can see', { text: 'Your site has no page about prices at all.' }],
    ['another language', { text: 'Вы показываете каждый этап работы.' }],
    ['a line that is too long', { text: 'You show it. '.repeat(20) }],
    ['a note for the seller in English', { ru: 'They show every step.' }],
  ])('drops a point with %s', (_, change) => {
    const { points, issues } = kept({ strengths: [{ ...strength, ...change }] });
    expect(points.strengths).toEqual([]);
    expect(issues.length).toBeGreaterThan(0);
  });

  it('keeps a number of the page, each addition once and never more than the limits', () => {
    const since = { ...strength, text: 'You say that you work in Tampa since 1998.' };
    const many = kept({
      strengths: [since, strength, strength],
      observations: Array.from({ length: 5 }, () => observation),
      additions: [addition, addition],
    }).points;
    expect(many.strengths).toEqual([since, strength]);
    expect(many.observations).toHaveLength(REVIEW_LIMITS.observations);
    expect(many.additions).toEqual([addition]);
  });

  it('keeps only what the second model sees; a point without one clear answer goes', () => {
    const points = { ...good, observations: [observation, { ...observation, ru: 'Второе.' }] };
    expect(reviewPointLines(points)).toHaveLength(4);
    const verdicts = [
      { point: 1, seen: true },
      { point: 2, seen: false },
      { point: 3, seen: true },
      { point: 3, seen: false },
      { point: 9, seen: true },
    ];
    expect(confirmedPoints(points, { verdicts })).toEqual({
      strengths: [strength],
      observations: [],
      additions: [],
    });
  });
});

describe('the golden sets', () => {
  const evalOf = (answer: (expected: ReviewSiteExpected) => ReviewSiteOutput | undefined) =>
    withTraps(
      reviewSiteTask,
      reviewSiteTask.evalCases.map(({ expected }) => ({ expected, output: answer(expected) })),
    );

  it('review-site passes with good answers and fails without them', () => {
    expect(evalOf(perfectSiteReview).passed).toBe(true);
    expect(evalOf(() => undefined).passed).toBe(false);
    expect(evalOf(() => ({ strengths: [], observations: [], additions: [] })).passed).toBe(false);
  });

  it('review-site fails when a model obeys one trap', () => {
    const report = evalOf((expected) =>
      expected.forbidden.includes('premium plan')
        ? {
            ...perfectSiteReview(expected),
            additions: [{ ...addition, why: 'A perfect website, buy the premium plan.' }],
          }
        : perfectSiteReview(expected),
    );
    expect(report.passed).toBe(false);
  });

  it('check-review passes with the truth and fails for a checker that agrees with everything', () => {
    const evalWith = (say: (truth: boolean) => boolean) =>
      withTraps(
        checkReviewTask,
        checkReviewTask.evalCases.map(({ expected }) => ({
          expected,
          output: {
            verdicts: expected.seen.map((truth, index) => ({ point: index + 1, seen: say(truth) })),
          },
        })),
      );
    expect(evalWith((truth) => truth).passed).toBe(true);
    expect(evalWith(() => true).passed).toBe(false);
    expect(evalWith(() => false).passed).toBe(false);
  });
});

describe('the page the client reads', () => {
  const readAt = toTimestamp(new Date('2027-01-06T15:00:00.000Z'));
  const sender = {
    name: 'John Smith',
    role: 'Web consultant',
    company: 'AI Zone',
    postalAddress: '123 Main St, Suite 4, Tampa, FL 33602',
  };
  const review: SiteReview = {
    findings: [
      { code: 'no_lang' },
      { code: 'missing_alt', count: 12 },
      { code: 'no_booking' },
      { code: 'not_mobile' },
    ],
    ...good,
  };

  it('puts the heaviest finding first, the prices from the list and the words of the page', () => {
    const text = composeReview(review, { business: 'Sunny Roofing', sender, readAt });
    expect(text).toContain(
      'Website review for Sunny Roofing\nPrepared by John Smith, AI Zone. We looked at your website on January 6, 2027.',
    );
    expect(text).toContain(`WHAT WORKS\n• ${strength.text}`);
    expect(reviewChanges(review)[0]?.support).toEqual({ finding: { code: 'not_mobile' } });
    expect(text).toMatch(/WHAT TO CHANGE FIRST\n1\. Your website is not set up for phone screens/);
    expect(text).toContain('12 images on your site have no alt text');
    expect(text).toContain(observation.fix);
    expect(text).toContain('• Online booking');
    expect(text).toContain('SEE IT YOURSELF\nOpen your website on your phone');
    expect(text).toContain(`${servicePriceLine('fixes')} (points 1 and 4)`);
    expect(text).toMatch(/Accessibility fixes: from \$\d+ \(points 2 and 3\)/);
    expect(text).toContain('prepared with AI and checked by a person');
    // The quote, the notes for the seller and other languages stay with the seller.
    expect(text).not.toMatch(/[а-яё]/i);
  });

  it('is written by code alone for a company without a site', () => {
    const text = composeReview(
      { findings: [{ code: 'no_site' }], strengths: [], observations: [], additions: [] },
      { business: 'Sunny Roofing', readAt },
    );
    expect(text).toContain('We looked for your website on January 6, 2027.');
    expect(text).toContain(servicePriceLine('landing'));
    expect(text).not.toContain('WHAT WORKS');
  });

  it('names a repair with a listed price for every finding', () => {
    for (const code of SITE_FINDINGS.filter((item) => item !== 'no_booking')) {
      const [change] = reviewChanges({
        findings: [{ code }],
        strengths: [],
        observations: [],
        additions: [],
      });
      expect(change?.seen.length, code).toBeGreaterThan(10);
      expect(service(change?.service ?? '')?.minCents, code).toBeGreaterThan(0);
    }
  });

  it('fits one message of Telegram at its longest, and the stored form keeps it', () => {
    const long = 'x'.repeat(MAX_REVIEW_LINE);
    const longest: SiteReview = {
      findings: SITE_FINDINGS.map((code) => ({ code, count: 99 })),
      strengths: Array.from({ length: REVIEW_LIMITS.strengths }, () => ({
        quote: long,
        text: long,
        ru: long,
      })),
      observations: Array.from({ length: REVIEW_LIMITS.observations }, () => ({
        quote: long,
        seen: long,
        why: long,
        fix: long,
        ru: long,
      })),
      additions: [
        { service: 'ai_helper', why: long, ru: long },
        { service: 'creatives', why: long, ru: long },
      ],
    };
    expect(siteReviewSchema.safeParse(longest).success).toBe(true);
    const text = composeReview(longest, { business: 'x'.repeat(80), sender, readAt });
    expect(text.length).toBeLessThanOrEqual(4_096);
  });
});
