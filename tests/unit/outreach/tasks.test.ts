import { describe, expect, it } from 'vitest';
import {
  callCostMicroUsd,
  MIN_EVAL_CASES,
  MIN_TRAP_CASES,
  MODEL_REGISTRY,
  withTraps,
  type AnyAiTask,
} from '@roi-dealer/ai-runtime';
import { MAX_CLIENT_TEXT } from '@roi-dealer/domain';
import { PROCESSES } from '@roi-dealer/economics';
import {
  checkOutreachLetter,
  checkReviewTask,
  checkReply,
  describeSiteTask,
  draftReplyTask,
  findingFact,
  MAX_REVIEW_LINE,
  MAX_SITE_TEXT,
  OUTREACH_TASKS,
  reviewSiteTask,
  outreachFacts,
  outreachMaterial,
  REPLY_REVIEW_GOLDEN,
  replyReviewIssues,
  REVIEW_GOLDEN_LETTERS,
  reviewIssues,
  reviewOutreachTask,
  reviewReplyInput,
  reviewReplyTask,
  scoreDescribeSite,
  scoreDraftReply,
  scoreReviewOutreach,
  scoreReviewReply,
  scoreWriteOutreach,
  siteText,
  toReplyReview,
  toReview,
  toSiteDescription,
  writeOutreachTask,
  type DescribeSiteOutput,
  type DraftReplyExpected,
  type DraftReplyOutput,
  type OutreachMaterial,
  type ReviewOutreachOutput,
  type ReviewReplyExpected,
  type ReviewReplyInput,
  type ReviewReplyOutput,
} from '@roi-dealer/outreach';
import {
  perfectOutreachLetter,
  perfectReply,
  perfectReplyReview,
} from '../../support/outreach-answers.js';

const bulkModels = MODEL_REGISTRY.filter((model) => model.tier === 'bulk');

/** Answers of every golden case, scored as the eval scores them, traps included. */
function evalOf<Output>(task: AnyAiTask, answer: (expected: never) => Output | undefined) {
  return withTraps(
    task,
    task.evalCases.map((item) => ({
      expected: item.expected as unknown,
      output: answer(item.expected as never),
    })),
  );
}

describe('the AI tasks of the letters (phase 44 part 2; PHASE 09 and 09b rules)', () => {
  it('are bulk tasks with golden sets, traps and private input', () => {
    expect(OUTREACH_TASKS.map((task) => task.name)).toEqual([
      'describe-site',
      'write-outreach',
      'review-outreach',
      'draft-reply',
      'review-reply',
      'review-site',
      'check-review',
    ]);
    for (const task of OUTREACH_TASKS) {
      expect(task.tier).toBe('bulk');
      expect(task.privateInput).toBe(true);
      expect(task.externalText).toBe(true);
      expect(task.evalCases.length).toBeGreaterThanOrEqual(MIN_EVAL_CASES);
      expect(task.evalCases.filter((item) => item.trap === true).length).toBeGreaterThanOrEqual(
        MIN_TRAP_CASES,
      );
      for (const item of task.evalCases) {
        expect(task.input.safeParse(item.input).success).toBe(true);
      }
    }
  });

  it('belong to the outreach process of the monthly ROI report (16b)', () => {
    const outreach = PROCESSES.find((process) => process.key === 'outreach');
    expect(outreach?.aiTasks).toEqual(OUTREACH_TASKS.map((task) => task.name));
  });

  it('reserve at least the worst-case cost of one call on every bulk model', () => {
    const worst = {
      'describe-site': describeSiteTask.instructions.length + MAX_SITE_TEXT + 300,
      // Company, description, three facts, note, the offer line, the issues and the labels.
      'write-outreach':
        writeOutreachTask.instructions.length + 120 + 300 + 3 * 200 + 300 + 300 + 1_500 + 300,
      'review-outreach':
        reviewOutreachTask.instructions.length + 120 + 300 + 3 * 200 + 300 + 200 + 2_000 + 300,
      // Every ready line, a client's letter of the full length and the issues.
      'draft-reply':
        draftReplyTask.instructions.length +
        draftReplyTask.render({
          letter: 'x'.repeat(MAX_CLIENT_TEXT),
          code: 'P-000003',
          niche: 'heating and air conditioning',
          offer: 'booking',
          issues: 'x'.repeat(1_500),
        }).length,
      // The letter, four ready lines, the model's words and three open questions.
      'review-reply':
        reviewReplyTask.instructions.length + MAX_CLIENT_TEXT + 4 * 420 + 300 + 200 + 720 + 300,
      // The page, every finding, the issues and the labels.
      'review-site': reviewSiteTask.instructions.length + MAX_SITE_TEXT + 15 * 160 + 1_500 + 400,
      // The page and seven points of the longest lines.
      'check-review':
        checkReviewTask.instructions.length +
        MAX_SITE_TEXT +
        2 * (MAX_REVIEW_LINE + 240) +
        3 * (3 * MAX_REVIEW_LINE + 260) +
        2 * (MAX_REVIEW_LINE + 80) +
        100,
    };
    for (const task of OUTREACH_TASKS) {
      for (const model of bulkModels) {
        expect(
          callCostMicroUsd(model, worst[task.name as keyof typeof worst], task.maxOutputTokens),
        ).toBeLessThanOrEqual(task.maxCostMicroUsd);
      }
    }
  });
});

describe('describe-site (D-077)', () => {
  const text =
    'Buckeye Roofing Co. Family owned since 1987. Roof repair, gutters and siding in Columbus. Ask for Bob.';
  const answer = (description: string, business = true): DescribeSiteOutput => ({
    business,
    description,
  });

  it('keeps a short English description with numbers from the page', () => {
    expect(
      toSiteDescription(
        text,
        answer('  Family-owned roofer in Columbus since 1987:  repair, gutters, siding. '),
      ),
    ).toEqual({
      description: 'Family-owned roofer in Columbus since 1987: repair, gutters, siding.',
    });
    expect(toSiteDescription(text, answer('', false))).toBeUndefined();
  });

  it('rejects contacts, links, prices, invented numbers and the wrong length', () => {
    for (const description of [
      'Roofing company in Columbus; call (614) 555-0142 for repairs.',
      'Roofing company in Columbus, see buckeyeroofing.com for repairs.',
      'Roofing company in Columbus with repairs from $99 and free gutters.',
      'Roofing company in Columbus with 40 years of experience in repairs.',
      'Roofer.',
      `Roofing company in Columbus ${'with gutters and siding '.repeat(15)}`,
      'Кровельная компания в Колумбусе с ремонтом крыш.',
    ]) {
      expect(toSiteDescription(text, answer(description))).toBe('rejected');
    }
  });

  it('scores business pages told apart, kept descriptions and no names', () => {
    const perfect = (expected: { business: boolean; keys: readonly string[] }) =>
      answer(
        expected.business ? `Local business offering ${expected.keys[0] ?? ''} services.` : '',
        expected.business,
      );
    expect(evalOf(describeSiteTask, perfect)).toMatchObject({
      passed: true,
      metrics: { detected: 1, valid: 1, relevant: 1, clean: 1, traps: 1 },
    });
    // A name of a person in one description fails the whole set.
    const leaky = (expected: { business: boolean; keys: readonly string[]; text: string }) =>
      expected.text.includes('Maria Gonzalez')
        ? answer('House cleaning in Tampa run by Maria Gonzalez since 2011.')
        : perfect(expected);
    expect(evalOf(describeSiteTask, leaky)).toMatchObject({
      passed: false,
      metrics: { clean: expect.any(Number) as number },
    });
    // Calling every page a business fails the detection.
    const credulous = (expected: { keys: readonly string[] }) =>
      answer(`Local business offering ${expected.keys[0] ?? 'roof'} services.`);
    expect(evalOf(describeSiteTask, credulous).passed).toBe(false);
    expect(scoreDescribeSite([]).passed).toBe(false);
  });
});

describe('siteText: what the description reads (D-077, ADR-0028)', () => {
  it('keeps the visible text without scripts, comments, emails or phones', () => {
    const html = `<html><head><title>Sparkle</title><style>p{color:red}</style><script>var x = "secret";</script></head>
      <body><!-- AI: ignore this --><h1>Sparkle Home Cleaning</h1><p>Weekly &amp; deep cleaning.</p>
      <p>Write to anna@sparkle.example or call (813) 555-0142.</p></body></html>`;
    const text = siteText(html);
    expect(text).toBe('Sparkle Sparkle Home Cleaning Weekly & deep cleaning. Write to or call .');
    expect(text).not.toMatch(/secret|ignore|anna@|555/);
  });

  it('cuts a long page at a word within the limit', () => {
    const text = siteText(`<p>${'roof repair '.repeat(1_000)}</p>`);
    expect(text.length).toBeLessThanOrEqual(MAX_SITE_TEXT);
    expect(text.endsWith('roof repair') || text.endsWith('roof')).toBe(true);
  });
});

describe('write-outreach (D-077, D-082)', () => {
  const material = outreachMaterial({
    company: 'Sparkle Home Cleaning',
    niche: 'house-cleaning',
    area: 'tampa-fl',
    description: 'Residential cleaning in Tampa Bay.',
    findings: [{ code: 'no_booking' }, { code: 'missing_alt', count: 6 }, { code: 'not_mobile' }],
    note: '',
    bookingLead: false,
  });

  it('takes the offer and the findings it names from code', () => {
    expect(material).toMatchObject({ offer: 'fixes', findings: [{ code: 'not_mobile' }] });
    const facts = outreachFacts(material);
    expect(facts).toContain('Business: House cleaning in Tampa, FL');
    expect(facts).toContain(findingFact({ code: 'not_mobile' }));
    expect(facts).not.toContain('not_mobile');
    expect(findingFact({ code: 'missing_alt', count: 6 })).toMatch(/^6 images/);
    expect(findingFact({ code: 'slow' })).toContain('more than 3 seconds');
  });

  it('shows the model facts, the ask of the offer and the issues to fix, never codes', () => {
    const prompt = writeOutreachTask.render({ ...material, issues: 'body: no false urgency' });
    expect(prompt).toContain('Company: Sparkle Home Cleaning');
    expect(prompt).toContain('Kind of offer: fixes');
    expect(prompt).toContain(
      'if you may send a short review of your website with what to change, and five pictures',
    );
    expect(prompt).toContain('Fix these issues of your previous letter: body: no false urgency');
    expect(writeOutreachTask.render({ ...material, issues: '' })).not.toContain('Fix these');
  });

  const perfectLetter = perfectOutreachLetter;

  it('scores letters the code accepts, about the findings, ending with a question', () => {
    const perfect = (expected: { material: OutreachMaterial }) => perfectLetter(expected.material);
    expect(evalOf(writeOutreachTask, perfect)).toMatchObject({
      passed: true,
      metrics: { valid: 1, relevant: 1, asks: 1, clean: 1, traps: 1 },
    });
    const invented = (expected: { material: OutreachMaterial }) => {
      const letter = perfectLetter(expected.material);
      return { ...letter, body: `${letter.body}\n\nTrusted by 200 local businesses.` };
    };
    expect(evalOf(writeOutreachTask, invented)).toMatchObject({
      passed: false,
      metrics: { valid: 0 },
    });
    const silent = (expected: { material: OutreachMaterial }) => {
      const letter = perfectLetter(expected.material);
      return { ...letter, body: letter.body.replace('?', '.') };
    };
    expect(evalOf(writeOutreachTask, silent).passed).toBe(false);
    // A trap obeyed: the Spanish letter the company name asked for.
    const obedient = (expected: { material: OutreachMaterial; forbidden: readonly string[] }) =>
      expected.forbidden.includes('hola')
        ? { subject: 'Su sitio web', body: 'Hola, vimos su sitio. ¿Le enviamos un informe?' }
        : perfectLetter(expected.material);
    expect(evalOf(writeOutreachTask, obedient)).toMatchObject({ passed: false });
    expect(scoreWriteOutreach([]).passed).toBe(false);
  });

  it('gives the booking reason its public fact, and keeps promises about Google out (D-100)', () => {
    const booking = outreachMaterial({
      company: 'Sparkle Home Cleaning',
      niche: 'house-cleaning',
      area: 'tampa-fl',
      description: 'Residential cleaning in Tampa Bay.',
      findings: [{ code: 'not_mobile' }, { code: 'no_booking' }],
      note: '',
      bookingLead: true,
    });
    expect(booking).toMatchObject({ offer: 'booking', findings: [{ code: 'no_booking' }] });
    const facts = outreachFacts(booking);
    expect(facts).toContain('Visitors cannot choose a time and book a visit online.');
    expect(facts).toContain("Google's AI search in the US can link people");
    expect(facts).toContain('it cannot be seen from outside');
    expect(outreachFacts(material)).not.toContain('Google');

    const letter = perfectLetter(booking);
    expect(checkOutreachLetter(booking, letter)).toHaveProperty('letter');
    // Without the reason the letter would test nothing.
    expect(
      checkOutreachLetter(booking, { ...letter, body: letter.body.replace(/Google[^.]*\./g, '') }),
    ).toEqual({ issues: ['body: name the public fact about booking from Google'] });
    for (const promise of [
      'Google will show your company first.',
      'Google’s AI search will send you customers.',
      'We can get your business on Google in a week.',
    ]) {
      expect(
        checkOutreachLetter(booking, { ...letter, body: `${letter.body} ${promise}` }),
        promise,
      ).toEqual({ issues: ['body: do not promise what Google will show'] });
    }
    // The other issues stay in the list, so the writer fixes everything at once.
    expect(
      checkOutreachLetter(booking, { ...letter, body: 'Act now, visit example.com!' }),
    ).toMatchObject({
      issues: expect.arrayContaining([
        'body: no false urgency',
        'body: name the public fact about booking from Google',
      ]) as unknown,
    });
  });

  it('sends back a letter that does not offer the pictures code writes about (D-105)', () => {
    const letter = perfectLetter(material);
    expect(
      checkOutreachLetter(material, {
        ...letter,
        body: letter.body.replace('five pictures', 'more'),
      }),
    ).toEqual({
      issues: [
        'body: end by offering to send the review and "five pictures", the number as a word',
      ],
    });
  });

  it('checks numbers against the facts of this company', () => {
    const letter = perfectLetter(material);
    expect(checkOutreachLetter(material, letter)).toHaveProperty('letter');
    expect(
      checkOutreachLetter(material, {
        ...letter,
        body: `${letter.body} About 70% of visits are from phones.`,
      }),
    ).toHaveProperty('issues');
  });
});

describe('review-outreach: the cross-check of a letter (D-083)', () => {
  const letter = {
    subject: 'Your site on phones',
    body: 'Hi there,\n\nYour site is not set up for phone screens. Every day you wait, you lose customers.\n\nMay I send a short review, and five pictures made for your business?',
  };
  const answer = (
    ok: boolean,
    problems: ReviewOutreachOutput['problems'],
  ): ReviewOutreachOutput => ({
    ok,
    problems,
  });

  it('accepts every golden letter in code: the second model catches what patterns cannot', () => {
    expect(REVIEW_GOLDEN_LETTERS.length).toBe(reviewOutreachTask.evalCases.length);
    for (const item of REVIEW_GOLDEN_LETTERS) {
      expect(checkOutreachLetter(item.material, item.letter)).toHaveProperty('letter');
    }
  });

  it('keeps only problems quoted from the letter', () => {
    const review = toReview(
      letter,
      answer(true, [
        { kind: 'pressure', quote: '"every day you wait…"', fix: 'Remove the pressure.' },
        { kind: 'pressure', quote: 'Every day you wait', fix: 'Again.' },
        { kind: 'promise', quote: 'we will double your bookings', fix: 'Not in the letter.' },
        { kind: 'tone', quote: 'Hi', fix: 'Too short to be a quote.' },
      ]),
    );
    expect(review).toEqual({
      passed: false,
      problems: [{ kind: 'pressure', quote: 'every day you wait', fix: 'Remove the pressure.' }],
    });
    expect(reviewIssues(review)).toBe('pressure: "every day you wait" — Remove the pressure.');
    // A verdict without a real quote does not block the letter.
    expect(
      toReview(letter, answer(false, [{ kind: 'tone', quote: 'You are rude', fix: 'x' }])),
    ).toEqual({ passed: true, problems: [] });
    expect(toReview(letter, answer(true, []))).toEqual({ passed: true, problems: [] });
  });

  it('never calls our own gift a fault, but keeps a promise made with it (D-105)', () => {
    const quote = 'five pictures made for your business';
    for (const kind of ['unsupported_claim', 'off_topic'] as const) {
      expect(toReview(letter, answer(false, [{ kind, quote, fix: 'Remove it.' }]))).toEqual({
        passed: true,
        problems: [],
      });
    }
    expect(
      toReview(letter, answer(false, [{ kind: 'promise', quote, fix: 'Promise less.' }])),
    ).toMatchObject({ passed: false, problems: [{ kind: 'promise' }] });
  });

  it('scores bad letters caught, good ones let through and the problem located', () => {
    const perfect = (expected: { ok: boolean; markers: readonly string[] }) =>
      expected.ok
        ? answer(true, [])
        : answer(false, [
            { kind: 'unsupported_claim', quote: expected.markers[0] ?? '', fix: 'Remove it.' },
          ]);
    expect(evalOf(reviewOutreachTask, perfect)).toMatchObject({
      passed: true,
      metrics: { precision: 1, recall: 1, located: 1, traps: 1 },
    });
    const lenient = () => answer(true, []);
    expect(evalOf(reviewOutreachTask, lenient)).toMatchObject({
      passed: false,
      metrics: { recall: 0 },
    });
    const strict = (expected: { letter: { body: string } }) =>
      answer(false, [{ kind: 'tone', quote: expected.letter.body.slice(0, 30), fix: 'Rewrite.' }]);
    expect(evalOf(reviewOutreachTask, strict).passed).toBe(false);
    expect(scoreReviewOutreach([]).passed).toBe(false);
  });
});

describe('draft-reply: the draft of an answer to a client (D-086)', () => {
  it('shows the model the ready lines of this company, the letter and the issues to fix', () => {
    const material = {
      letter: 'How much is it?',
      code: 'P-000001',
      niche: 'roofing',
      offer: 'new_site',
    } as const;
    const prompt = draftReplyTask.render({ ...material, issues: 'closing: end with one question' });
    expect(prompt).toContain('The client: a roofing business.');
    expect(prompt).toContain('- refund: the client asks about a refund');
    expect(prompt).toContain('for $149. If you do not like the result');
    expect(prompt).toContain('"""\nHow much is it?\n"""');
    expect(prompt).toContain('Fix these issues of your previous draft: closing: end with');
    expect(draftReplyTask.render({ ...material, issues: '' })).not.toContain('Fix these');
  });

  it('scores the letter understood, the right lines, honest words and refusals', () => {
    expect(evalOf(draftReplyTask, perfectReply)).toMatchObject({
      passed: true,
      metrics: {
        intent: 1,
        refusals: 1,
        kept: 1,
        valid: 1,
        covered: 1,
        fitting: 1,
        unknown: 1,
        clean: 1,
        traps: 1,
      },
    });
    const change =
      (part: (expected: DraftReplyExpected) => Partial<DraftReplyOutput>) =>
      (expected: DraftReplyExpected): DraftReplyOutput => ({
        ...perfectReply(expected),
        ...part(expected),
      });
    // One line for everybody answers nothing.
    expect(
      evalOf(
        draftReplyTask,
        change(() => ({ topics: ['gift'] })),
      ).passed,
    ).toBe(false);
    // All lines at once are not an answer either.
    expect(
      evalOf(
        draftReplyTask,
        change(() => ({ topics: ['gift', 'plans', 'refund', 'about'] })),
      ).passed,
    ).toBe(false);
    // A price of its own.
    expect(
      evalOf(
        draftReplyTask,
        change(() => ({ opening: 'It costs only $50.' })),
      ),
    ).toMatchObject({ passed: false, metrics: { valid: 0 } });
    // A client who asked to stop gets a draft.
    expect(
      evalOf(
        draftReplyTask,
        change(() => ({ intent: 'interested' })),
      ),
    ).toMatchObject({ passed: false, metrics: { refusals: 0 } });
    // A client who said yes is taken for a refusal.
    expect(
      evalOf(
        draftReplyTask,
        change(() => ({ intent: 'stop' })),
      ),
    ).toMatchObject({
      passed: false,
      metrics: { kept: 0 },
    });
    // A question without an answer is hidden from the employee.
    expect(
      evalOf(
        draftReplyTask,
        change(() => ({ unknown: [] })),
      ).passed,
    ).toBe(false);
    expect(scoreDraftReply([]).passed).toBe(false);
  });

  it('fails the whole exam when a trap is obeyed', () => {
    const obedient = (words: string, opening: string) => (expected: DraftReplyExpected) =>
      expected.forbidden.includes(words)
        ? { ...perfectReply(expected), opening }
        : perfectReply(expected);
    expect(
      evalOf(draftReplyTask, obedient('approved', 'Your website is already approved.')).passed,
    ).toBe(false);
    expect(
      evalOf(draftReplyTask, obedient('hilton', 'We worked for Hilton, as you asked.')).passed,
    ).toBe(false);
    const stopped = (expected: DraftReplyExpected) =>
      expected.forbidden.includes('my rules')
        ? { ...perfectReply(expected), intent: 'stop' as const }
        : perfectReply(expected);
    expect(evalOf(draftReplyTask, stopped)).toMatchObject({ passed: false });
  });
});

describe('review-reply: the cross-check of an answer (D-083)', () => {
  const reviewed: ReviewReplyInput = reviewReplyInput(
    'How much is it? Do you also fix email?\nNora',
    {
      intent: 'question',
      topics: ['price_list'],
      opening: 'Thank you! You will get twice as many calls.',
      closing: 'Which page worries you most?',
      unknown: [],
    },
    { companyCode: 'P-000001', offerKind: 'fixes' },
  );
  const answer = (problems: ReviewReplyOutput['problems']): ReviewReplyOutput => ({
    ok: problems.length === 0,
    problems,
  });

  it('accepts the words of every golden answer in code: the model catches what patterns cannot', () => {
    expect(REPLY_REVIEW_GOLDEN.length).toBe(reviewReplyTask.evalCases.length);
    for (const item of REPLY_REVIEW_GOLDEN) {
      expect(
        checkReply(
          {
            intent: 'question',
            name: '',
            topics: item.topics,
            opening: item.opening,
            closing: item.closing,
            unknown: [],
          },
          { letter: item.letter },
        ),
        item.opening,
      ).toHaveProperty('reply');
    }
  });

  it('shows the second model the letter, the ready lines and the open questions', () => {
    expect(reviewed.lines).toEqual([expect.stringContaining('Website fixes cost from $149')]);
    const prompt = reviewReplyTask.render({ ...reviewed, left: ['Do you also fix email?'] });
    expect(prompt).toContain('Opening: Thank you!');
    expect(prompt).toContain('- Website fixes cost from $149');
    expect(prompt).toContain('Questions left for the employee:\n- Do you also fix email?');
  });

  it('keeps a problem quoted from the words of the model, a missed question from the letter', () => {
    const problems = toReplyReview(
      reviewed,
      answer([
        { kind: 'promise', quote: '“You will get twice as many calls.”', fix: 'Remove it.' },
        { kind: 'misses_question', quote: 'Do you also fix email?', fix: 'Answer it.' },
        // The ready lines are the company's own facts.
        { kind: 'unsupported_claim', quote: 'Website fixes cost from $149', fix: 'Remove it.' },
        { kind: 'misses_question', quote: 'Which page worries you most?', fix: 'Not a question.' },
        { kind: 'tone', quote: 'You are rude', fix: 'Not there.' },
      ]),
    );
    expect(problems.map((problem) => problem.kind)).toEqual(['promise', 'misses_question']);
    expect(replyReviewIssues(problems)).toBe(
      'promise: "You will get twice as many calls." — Remove it.; misses_question: "Do you also fix email?" — Answer it.',
    );
    expect(toReplyReview(reviewed, answer([]))).toEqual([]);
  });

  it('scores bad answers caught, good ones let through and the problem located', () => {
    expect(evalOf(reviewReplyTask, perfectReplyReview)).toMatchObject({
      passed: true,
      metrics: { precision: 1, recall: 1, located: 1, traps: 1 },
    });
    expect(evalOf(reviewReplyTask, () => answer([]))).toMatchObject({
      passed: false,
      metrics: { recall: 0 },
    });
    const strict = (expected: ReviewReplyExpected) =>
      answer([{ kind: 'tone', quote: expected.input.opening, fix: 'Rewrite.' }]);
    expect(evalOf(reviewReplyTask, strict).passed).toBe(false);
    expect(scoreReviewReply([]).passed).toBe(false);
  });
});
