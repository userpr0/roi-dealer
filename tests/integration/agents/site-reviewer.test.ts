import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  runAgent,
  SITE_REVIEWER,
  siteReviewAsked,
  siteReviewerAgent,
  type SiteReaderDeps,
} from '@roi-dealer/agents';
import {
  createAiRuntime,
  createAnthropicProvider,
  createOpenAiProvider,
  type AiRuntime,
} from '@roi-dealer/ai-runtime';
import { ensureAccessRequest } from '@roi-dealer/command-center';
import type { Database } from '@roi-dealer/database';
import {
  toTimestamp,
  type Company,
  type OutreachMailbox,
  type SiteFindingCode,
} from '@roi-dealer/domain';
import {
  checkReviewTask,
  createPageFetcher,
  reviewSiteTask,
  SITE_CHECK_MODULE_KEY,
  SITE_ROBOT,
  type CheckReviewOutput,
  type ReviewSiteOutput,
} from '@roi-dealer/outreach';
import { switchModuleIn } from '@roi-dealer/modules';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { OWNER } from '../../support/domain.js';
import { startFakeAi, type FakeAi, type FakeAiRequest } from '../../support/fake-ai.js';
import { homePage, startFakeSite, type FakeSite } from '../../support/fake-sites.js';
import { addMailbox, addReplied, OPEN_DATA } from '../../support/letters.js';
import { createCapturingLogger } from '../../support/logger.js';
import { perfectSiteReview } from '../../support/outreach-answers.js';

/*
 * The reviewer of clients' sites (phase 44, step 3a): the robot reads the site at the company's
 * request, code speaks the findings, one model writes, a model of another provider confirms.
 */

// Wednesday 6 January 2027, 15:00 UTC.
const T0 = Date.parse('2027-01-06T15:00:00.000Z');
const time = (minutes = 0) => toTimestamp(new Date(T0 + minutes * 60_000));
const KEYS = { anthropic: 'sk-ant-test-0123456789', openai: 'sk-openai-test-0123456789' };
const USER_AGENT = 'TestRobot/1.1 (+https://robot.example/robot)';
const WORDS = 'We photograph every step of the job. Lorem ipsum dolor sit amet.';

const good: ReviewSiteOutput = {
  strengths: [
    {
      quote: 'We photograph every step of the job',
      text: 'You show people the work at every step.',
      ru: 'Показывают каждый этап работы.',
    },
  ],
  observations: [
    {
      quote: 'Lorem ipsum dolor sit amet',
      seen: 'Visitors read filler text on your home page.',
      why: 'It makes the page look unfinished.',
      fix: 'Replace it with two sentences about your services.',
      ru: 'Остался текст-заглушка.',
    },
  ],
  additions: [],
};

let test: TestDatabase;
let db: Database;
let mailbox: OutreachMailbox;
let claude: FakeAi;
let gpt: FakeAi;
let site: FakeSite;
let runtime: AiRuntime;
const { logger, records } = createCapturingLogger('worker');
const goldenReviews = new Map(
  reviewSiteTask.evalCases.map((item) => [reviewSiteTask.render(item.input), item.expected]),
);
const goldenChecks = new Map(
  checkReviewTask.evalCases.map((item) => [checkReviewTask.render(item.input), item.expected]),
);
/** Answers outside the golden sets, one per call; then a good review and «I see everything». */
let drafts: ReviewSiteOutput[] = [];
let checks: CheckReviewOutput[] = [];
let prompts: string[] = [];
let checked: string[] = [];
const SEES = {
  verdicts: Array.from({ length: 7 }, (_, index) => ({ point: index + 1, seen: true })),
};

function oracle(request: FakeAiRequest) {
  if (request.instructions === reviewSiteTask.instructions) {
    const expected = goldenReviews.get(request.prompt);
    if (expected !== undefined) return { text: JSON.stringify(perfectSiteReview(expected)) };
    prompts.push(request.prompt);
    return { text: JSON.stringify(drafts.shift() ?? good) };
  }
  if (request.instructions === checkReviewTask.instructions) {
    const expected = goldenChecks.get(request.prompt);
    if (expected !== undefined) {
      const verdicts = expected.seen.map((seen, index) => ({ point: index + 1, seen }));
      return { text: JSON.stringify({ verdicts }) };
    }
    checked.push(request.prompt);
    return { text: JSON.stringify(checks.shift() ?? SEES) };
  }
  return { text: '{}' };
}

const aiRuntime = (limits?: { monthlyMicroUsd: number; dailyCapMicroUsd: number }): AiRuntime =>
  createAiRuntime({
    database: db,
    logger,
    ...(limits === undefined ? {} : { limits }),
    providers: [
      createAnthropicProvider({ apiKey: KEYS.anthropic, baseUrl: claude.baseUrl }),
      createOpenAiProvider({ apiKey: KEYS.openai, baseUrl: gpt.baseUrl }),
    ],
    timeoutMs: 5_000,
  });

const reader: SiteReaderDeps = {
  fetchPage: createPageFetcher({ publicOnly: false }),
  userAgent: USER_AGENT,
};
const run = (ai: AiRuntime = runtime, minutes = 2) =>
  runAgent(siteReviewerAgent(reader), {
    database: db,
    logger,
    runtime: ai,
    ensureAccess: ensureAccessRequest,
    now: () => T0 + minutes * 60_000,
    signal: new AbortController().signal,
  });

/** A company that answered; `own` — its site, `none` for a company without one. */
async function answered(own = site.url): Promise<Company> {
  const company = await addReplied(db, { seller: OWNER, mailbox, at: time() });
  await db.companies.saveContact(
    {
      companyId: company.id,
      business: 'Sunny Roofing',
      ...(own === 'none' ? {} : { site: own }),
      email: 'info@sunny.example',
      emailSource: 'site',
    },
    OWNER,
    time(),
  );
  return company;
}
const ask = (company: Company, minutes = 1) => db.siteReviews.ask(company.id, OWNER, time(minutes));
const reviewsOf = (company: Company) => db.siteReviews.of(company.id, OWNER);
async function lastReview(company: Company) {
  const last = (await reviewsOf(company)).written.at(-1);
  return last === undefined ? undefined : (await db.siteReviews.text(last.id, OWNER))?.review;
}
const answerOf = async (company: Company) =>
  (await db.siteReviews.unshown(50, OWNER)).filter((item) => item.companyId === company.id).at(-1);
const codes = (items: readonly { readonly code: SiteFindingCode }[] = []) =>
  items.map(({ code }) => code);

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  claude = await startFakeAi('anthropic');
  gpt = await startFakeAi('openai');
  site = await startFakeSite();
  for (const fake of [claude, gpt]) fake.answer(oracle);
  for (const actor of [OPEN_DATA, SITE_ROBOT, SITE_REVIEWER]) await registerPrincipal(db, actor);
  mailbox = await addMailbox(db, OWNER, time(-3 * 24 * 60));
  runtime = aiRuntime();
  await runtime.evaluateMissing([reviewSiteTask, checkReviewTask]);
});

afterAll(async () => {
  await claude.close();
  await gpt.close();
  await site.close();
  await test.drop();
});

beforeEach(() => {
  drafts = [];
  checks = [];
  prompts = [];
  checked = [];
  records.length = 0;
  site.setRoutes({ '/': { body: homePage({ viewport: false, extra: `<p>${WORDS}</p>` }) } });
});

describe('the reviewer of clients’ sites (step 3a)', () => {
  it('reads the site again at the company’s request; two models of two companies answer', async () => {
    const company = await answered();
    const before = site.requests.length;
    expect(await siteReviewAsked(db)).toBe(false);
    expect(await ask(company)).toBe(true);
    // One press at a time.
    expect(await ask(company)).toBe(false);
    expect(await siteReviewAsked(db)).toBe(true);
    await expect(run()).resolves.toBe('done');
    expect(await siteReviewAsked(db)).toBe(false);

    // robots.txt first, and the robot names itself.
    const requests = site.requests.slice(before);
    expect(requests[0]?.path).toBe('/robots.txt');
    expect(new Set(requests.map((request) => request.userAgent))).toEqual(new Set([USER_AGENT]));

    const review = await lastReview(company);
    expect(codes(review?.findings)).toContain('not_mobile');
    expect(review?.strengths).toEqual(good.strengths);
    expect(review?.observations).toEqual(good.observations);
    // The model knows the words and the findings, not whom it writes about.
    expect(prompts[0]).toContain(WORDS);
    expect(prompts[0]).toContain('phone screens');
    expect(prompts[0]).not.toMatch(/Sunny|info@/);
    expect(checked[0]).toContain('We photograph every step of the job');

    const [written] = (await reviewsOf(company)).written;
    const calls = (await db.aiCalls.list({ limit: 1_000 })).filter((call) =>
      call.correlationId?.startsWith('site-review-'),
    );
    expect(new Set(calls.map((call) => call.provider)).size).toBe(2);
    expect(written?.author?.taskVersion).toBe(reviewSiteTask.version);
    expect(await answerOf(company)).toMatchObject({ companyCode: company.code, askedBy: OWNER });

    // The findings are the company's last check; its address stays.
    expect((await db.companies.lastCheck(company.id, SITE_ROBOT))?.checkedAt).toBe(time(2));
    expect((await db.companies.contact(company.id, OWNER))?.email).toBe('info@sunny.example');
    // Neither the log nor the journal holds the company or its words.
    const events = await db.sql<{ text: string }[]>`select payload::text as text from events`;
    expect(JSON.stringify([records, events])).not.toMatch(/Sunny|photograph|127\.0\.0\.1/);
  });

  it('keeps only what the second model sees and asks once more when nothing is left', async () => {
    const company = await answered();
    checks = [{ verdicts: [] }, { verdicts: [{ point: 1, seen: true }] }];
    await ask(company);
    await run();
    const review = await lastReview(company);
    expect(review?.strengths).toEqual(good.strengths);
    expect(review?.observations).toEqual([]);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('did not see these points');
  });

  it('asks another model for the next variant, and keeps the first one', async () => {
    const company = await answered();
    await ask(company);
    await run();
    await ask(company, 3);
    await run(runtime, 4);
    const { written, asks } = await reviewsOf(company);
    expect(asks).toBe(1);
    const models = written.map((variant) => variant.author?.model);
    expect(new Set(models).size).toBe(2);
    // No other model passed the exam: the press costs nothing.
    await ask(company, 5);
    await run(runtime, 6);
    const last = await answerOf(company);
    expect(last?.failure).toBe('no_model');
    expect((await reviewsOf(company)).asks).toBe(1);
  });

  it('writes by code alone without a site, and when the AI limit is over', async () => {
    const without = await answered('none');
    await ask(without);
    await run();
    expect(codes((await lastReview(without))?.findings)).toEqual(['no_site']);
    expect((await reviewsOf(without)).written[0]?.author).toBeUndefined();

    const company = await answered();
    await ask(company);
    await run(aiRuntime({ monthlyMicroUsd: 1, dailyCapMicroUsd: 1 }));
    expect(codes((await lastReview(company))?.findings)).toContain('not_mobile');
    expect((await reviewsOf(company)).written[0]?.author).toBeUndefined();
    // A second press has nothing new to bring while the limit is over.
    await ask(company, 3);
    await run(aiRuntime({ monthlyMicroUsd: 1, dailyCapMicroUsd: 1 }), 4);
    expect((await answerOf(company))?.failure).toBe('budget');
  });

  it('stays out of a site whose robots.txt says so, and waits when the site is down', async () => {
    const company = await answered();
    site.setRoutes({
      '/robots.txt': {
        headers: { 'content-type': 'text/plain' },
        body: 'User-agent: *\nDisallow: /',
      },
    });
    await ask(company);
    await run();
    expect((await answerOf(company))?.failure).toBe('blocked');
    expect(await db.companies.lastCheck(company.id, SITE_ROBOT)).toBeUndefined();

    site.setRoutes({ '/': { status: 500 } });
    await ask(company, 3);
    await run(runtime, 4);
    expect((await answerOf(company))?.failure).toBe('unreachable');
    expect(await db.companies.lastCheck(company.id, SITE_ROBOT)).toBeUndefined();
  });

  it('deletes the words with the contacts of the company; the codes stay and never change', async () => {
    const company = await answered();
    await ask(company);
    await run();
    const [review] = (await reviewsOf(company)).written;
    await ask(company, 3);
    await db.companies.eraseContact(company.id, OWNER);
    expect(await db.siteReviews.text(review?.id ?? 0, OWNER)).toBeUndefined();
    expect((await reviewsOf(company)).written).toEqual([]);
    // Nobody waits for the second one any more, and no site is read for it.
    const before = site.requests.length;
    await run(runtime, 4);
    expect(site.requests).toHaveLength(before);
    expect((await reviewsOf(company)).waiting).toBe(false);
    expect(await ask(company, 5)).toBe(false);

    await expect(db.sql`delete from site_reviews`).rejects.toThrow();
    await expect(
      db.sql`update site_reviews set failure = 'failed' where failure is not null`,
    ).rejects.toThrow(/immutable/);
  });

  it('leaves the press waiting while the robot is switched off', async () => {
    const company = await answered();
    await ask(company);
    const turn = (on: boolean) =>
      db.transaction((scope) =>
        switchModuleIn(scope, { moduleKey: SITE_CHECK_MODULE_KEY, on, actor: OWNER, at: time(1) }),
      );
    await turn(false);
    expect(await siteReviewAsked(db)).toBe(false);
    await run();
    expect((await reviewsOf(company)).waiting).toBe(true);
    await turn(true);
    expect(await siteReviewAsked(db)).toBe(true);
    await run();
    expect((await reviewsOf(company)).written).toHaveLength(1);
  });
});
