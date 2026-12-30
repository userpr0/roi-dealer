import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createAgentScheduler,
  letterAsked,
  letterVariantsAgent,
  OUTREACH_WRITER,
  outreachWriterAgent,
  runAgent,
} from '@roi-dealer/agents';
import {
  createAiRuntime,
  createAnthropicProvider,
  createOpenAiProvider,
  type AiRuntime,
} from '@roi-dealer/ai-runtime';
import { ensureAccessRequest } from '@roi-dealer/command-center';
import type { Database, SiteDescription, StoredAiCall } from '@roi-dealer/database';
import {
  cancelLetter,
  chooseOffer,
  companyCode,
  companyIdSchema,
  createCompany,
  createMailbox,
  introVariant,
  leadsWithBooking,
  mailboxCode,
  moveCompany,
  outreachMailboxIdSchema,
  pauseMailbox,
  queueScore,
  toTimestamp,
  type Actor,
  type Company,
  type OutreachLetter,
  type OutreachMailbox,
  type SiteFinding,
} from '@roi-dealer/domain';
import { switchModuleIn } from '@roi-dealer/modules';
import {
  FIRST_LETTER_TEMPLATE,
  reviewOutreachTask,
  SITE_ROBOT_VERSION,
  writeOutreachTask,
  type ReviewOutreachOutput,
  type WriteOutreachOutput,
} from '@roi-dealer/outreach';
import { uuidv7 } from '@roi-dealer/shared';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { MEMBER, OWNER } from '../../support/domain.js';
import { startFakeAi, type FakeAi, type FakeAiRequest } from '../../support/fake-ai.js';
import { createCapturingLogger } from '../../support/logger.js';
import {
  outreachGolden,
  perfectOutreachLetter,
  perfectReview,
} from '../../support/outreach-answers.js';

const OPEN_DATA: Actor = { type: 'integration', id: 'source:overture-places' };
const DAY_MS = 86_400_000;
// Monday 4 January 2027, 15:00 UTC = 10:00 in Tampa.
const T0 = Date.parse('2027-01-04T15:00:00.000Z');
const time = (days: number) => toTimestamp(new Date(T0 + days * DAY_MS));
const KEYS = { anthropic: 'sk-ant-test-0123456789', openai: 'sk-openai-test-0123456789' };

/**
 * What a model writes for a company: its own subject and first sentence, no numbers, links or
 * claims, a question at the end.
 */
const goodLetter = (company: string): WriteOutreachOutput => ({
  subject: `Notes about the ${company} website`,
  body: `Hi there,\n\nI looked at the ${company} website and noticed a few things your visitors may run into.\n\nMay I send you a short review of it, and five pictures made for your business?`,
});
const companyOf = (prompt: string): string => /^Company: (.+)$/m.exec(prompt)?.[1] ?? '';

let test: TestDatabase;
let db: Database;
let claude: FakeAi;
let gpt: FakeAi;
let runtime: AiRuntime;
const { logger, records } = createCapturingLogger('worker');
const golden = outreachGolden();
/** Answers outside the golden sets, one per call; then a good letter and an empty review. */
let letters: WriteOutreachOutput[] = [];
/** The letter to a company when `letters` is empty. */
let usual: (company: string) => WriteOutreachOutput = goodLetter;
let reviews: ReviewOutreachOutput[] = [];
/** Prompts of the real calls, in order. */
let writePrompts: string[] = [];
let reviewPrompts: string[] = [];

function oracle(request: FakeAiRequest) {
  if (request.instructions === writeOutreachTask.instructions) {
    const expected = golden.letters.get(request.prompt);
    if (expected !== undefined) {
      return { text: JSON.stringify(perfectOutreachLetter(expected.material)) };
    }
    writePrompts.push(request.prompt);
    return {
      text: JSON.stringify(letters.shift() ?? usual(companyOf(request.prompt))),
    };
  }
  if (request.instructions === reviewOutreachTask.instructions) {
    const expected = golden.reviews.get(request.prompt);
    if (expected !== undefined) return { text: JSON.stringify(perfectReview(expected)) };
    reviewPrompts.push(request.prompt);
    return { text: JSON.stringify(reviews.shift() ?? { ok: true, problems: [] }) };
  }
  return { text: '{}' };
}

function aiRuntime(
  providers: 'both' | 'claude-only' = 'both',
  limits?: { monthlyMicroUsd: number; dailyCapMicroUsd: number },
): AiRuntime {
  return createAiRuntime({
    database: db,
    logger,
    ...(limits === undefined ? {} : { limits }),
    providers: [
      createAnthropicProvider({ apiKey: KEYS.anthropic, baseUrl: claude.baseUrl }),
      ...(providers === 'both'
        ? [createOpenAiProvider({ apiKey: KEYS.openai, baseUrl: gpt.baseUrl })]
        : []),
    ],
    timeoutMs: 5_000,
  });
}

const run = (options: { batchSize?: number; ai?: AiRuntime } = {}) =>
  runAgent(outreachWriterAgent({ batchSize: options.batchSize }), {
    database: db,
    logger,
    runtime: options.ai ?? runtime,
    ensureAccess: ensureAccessRequest,
    now: () => T0,
    signal: new AbortController().signal,
  });

async function addMailbox(seller: Actor): Promise<OutreachMailbox> {
  const mailbox = createMailbox(
    { code: mailboxCode(await db.repositories.outreachMailboxes.nextNumber()), seller },
    { id: outreachMailboxIdSchema.parse(uuidv7()), actor: OWNER, at: time(-1) },
  );
  await db.repositories.outreachMailboxes.insert(mailbox);
  return mailbox;
}

/** A company the robot checked, with a business address and what the AI said of its site. */
async function checkedCompany(
  record: string,
  options: {
    readonly niche?: 'roofing' | 'house-cleaning' | 'hvac';
    readonly findings?: readonly SiteFinding[];
    readonly description?: SiteDescription;
  } = {},
): Promise<Company> {
  const company = createCompany(
    {
      code: companyCode(await db.repositories.companies.nextNumber()),
      niche: options.niche ?? 'roofing',
      area: 'tampa-fl',
      source: 'overture-places',
      sourceRecord: record,
    },
    { id: companyIdSchema.parse(uuidv7()), actor: OPEN_DATA, at: time(-2) },
  );
  await db.repositories.companies.insert(company);
  await db.companies.saveContact(
    {
      companyId: company.id,
      business: `Fixture ${record}`,
      site: `https://${record}.example`,
      phone: '+18135550101',
      email: `office@${record}.example`,
      emailSource: 'site',
    },
    OPEN_DATA,
    time(-2),
  );
  await db.companies.recordCheck(
    {
      companyId: company.id,
      checkedAt: time(-1),
      robotVersion: SITE_ROBOT_VERSION,
      pages: 2,
      findings: options.findings ?? [{ code: 'no_https' }],
    },
    OPEN_DATA,
  );
  const checked = moveCompany(company, 'checked', { actor: OPEN_DATA, at: time(-1) });
  await db.repositories.companies.update(checked, OPEN_DATA);
  if (options.description !== undefined) {
    await db.companies.saveSiteDescription(company.id, options.description, OPEN_DATA, time(-1));
  }
  return checked;
}

async function callsOf(correlationId: string): Promise<StoredAiCall[]> {
  return (await db.aiCalls.list({ limit: 1_000 }))
    .filter((call) => call.correlationId === correlationId && call.purpose === 'task')
    .sort((left, right) => left.id - right.id);
}

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  claude = await startFakeAi('anthropic');
  gpt = await startFakeAi('openai');
  for (const fake of [claude, gpt]) fake.answer(oracle);
  await registerPrincipal(db, OPEN_DATA);
  await registerPrincipal(db, OUTREACH_WRITER);
  runtime = aiRuntime();
  // Both providers pass the golden sets of both tasks (D-021, D-083).
  await runtime.evaluateMissing([writeOutreachTask, reviewOutreachTask]);
});

afterAll(async () => {
  await claude.close();
  await gpt.close();
  await test.drop();
});

beforeEach(() => {
  letters = [];
  usual = goodLetter;
  reviews = [];
  writePrompts = [];
  reviewPrompts = [];
  records.length = 0;
});

describe('the letters’ writer (phase 44 part 2b, step 2b-2)', () => {
  it('writes nothing while no seller has an active mailbox', async () => {
    await checkedCompany('idle-1');
    await expect(run()).resolves.toBe('idle');
    expect(writePrompts).toEqual([]);
  });

  it('drafts first letters for the next days; a model of another provider checks each', async () => {
    await addMailbox(OWNER);
    const fixes = await checkedCompany('w-fixes', {
      findings: [{ code: 'no_https' }, { code: 'missing_alt', count: 4 }],
      description: { business: true, text: 'Roof repair and replacement in Tampa.' },
    });
    const noSite = await checkedCompany('w-no-site', {
      niche: 'house-cleaning',
      findings: [{ code: 'no_site' }],
    });
    const growth = await checkedCompany('w-growth', { niche: 'hvac', findings: [] });

    await expect(run()).resolves.toBe('done');
    // The heaviest findings first; the idle company of the first test too.
    expect(writePrompts).toHaveLength(4);
    expect(writePrompts[0]).toContain('Company: Fixture w-fixes');
    expect(writePrompts[0]).toContain('Roof repair and replacement in Tampa.');
    // The writer never sees an address, a phone or a site.
    expect(writePrompts.join('\n')).not.toMatch(/@|\+1813|https?:/);

    for (const company of [fixes, noSite, growth]) {
      const [letter, ...more] = await db.repositories.outreachLetters.listByCompany(company.id);
      expect(more).toEqual([]);
      const findings = (await db.companies.lastCheck(company.id, OWNER))?.findings ?? [];
      expect(letter).toMatchObject({
        status: 'draft',
        seller: OWNER,
        kind: 'chain',
        step: 1,
        template: FIRST_LETTER_TEMPLATE,
        offerKind: chooseOffer(findings, { bookingLead: leadsWithBooking(company.code) }).kind,
        introVariant: introVariant(company.code),
        dueOn: '2027-01-04',
        score: queueScore(findings, { finished: 0, replied: 0 }),
        createdBy: OUTREACH_WRITER,
      });
      const business = (await db.companies.contact(company.id, OWNER))?.business ?? '';
      expect(await db.outreach.letterText(letter?.id as never, OWNER)).toEqual(
        goodLetter(business),
      );
      expect((await db.repositories.companies.getById(company.id))?.status).toBe('queued');

      // The second model is of another provider than the writer.
      const calls = await callsOf(`outreach-draft-${company.code}-v${String(company.version)}`);
      expect(calls.map((call) => call.task)).toEqual(['write-outreach', 'review-outreach']);
      expect(calls[1]?.provider).not.toBe(calls[0]?.provider);
      // The letter remembers its author: the bot shows the model (D-109).
      expect(await db.outreachVariants.of(letter?.id as never, OWNER)).toEqual({
        written: [
          {
            number: 1,
            author: {
              provider: calls[0]?.provider,
              model: calls[0]?.model,
              taskVersion: writeOutreachTask.version,
            },
          },
        ],
        current: 1,
        waiting: false,
        asks: 0,
      });
    }
    expect(
      (await db.agentWork.list({ agent: 'outreach-writer' })).map((work) => work.outcome),
    ).toEqual(['done', 'done', 'done', 'done']);
    // Logs carry counts only: no names, addresses or words of the letters.
    expect(JSON.stringify(records)).not.toMatch(/Fixture|@|website/);
    expect(records.find((record) => record.message === 'outreach drafts')).toMatchObject({
      drafted: 4,
      processed: 4,
    });
  });

  it('sends a letter back with the issues of the code and the second model, then gives up', async () => {
    const stubborn = await checkedCompany('w-stubborn');
    const good = goodLetter('Fixture w-stubborn');
    letters = [{ ...good, body: `${good.body}\n\nSee https://example.com/report` }, good, good];
    const problem: ReviewOutreachOutput = {
      ok: false,
      problems: [{ kind: 'off_topic', quote: 'I looked at the Fixture', fix: 'Be specific.' }],
    };
    reviews = [problem, problem];

    await expect(run()).resolves.toBe('done');
    expect(writePrompts).toHaveLength(3);
    expect(writePrompts[1]).toContain(
      'Fix these issues of your previous letter: body: no links, emails or phone numbers in the first letter',
    );
    expect(writePrompts[2]).toContain('off_topic: "I looked at the Fixture" — Be specific.');
    expect(reviewPrompts).toHaveLength(2);
    expect(await db.repositories.outreachLetters.listByCompany(stubborn.id)).toEqual([]);
    expect((await db.repositories.companies.getById(stubborn.id))?.status).toBe('checked');
    const [work] = await db.agentWork.list({ agent: 'outreach-writer', subjectId: stubborn.id });
    expect(work).toMatchObject({ outcome: 'rejected', result: { reason: 'review', attempts: 3 } });

    // The same version is not written again.
    await expect(run()).resolves.toBe('idle');
    expect(writePrompts).toHaveLength(3);
  });

  it('sends no company a subject or a first sentence another one got within 30 days', async () => {
    const own = await checkedCompany('w-repeat');
    const taken = goodLetter('Fixture w-fixes');
    const fresh = goodLetter('Fixture w-repeat');
    // The subject and the first sentence of the letter to w-fixes, then its first sentence alone.
    letters = [taken, { ...fresh, body: taken.body }, fresh];
    await expect(run()).resolves.toBe('done');
    expect(writePrompts).toHaveLength(3);
    expect(writePrompts[1]).toContain(
      'subject: the same subject went to another company in the last 30 days; name this company or its service in it; body: the first sentence',
    );
    expect(writePrompts[2]).not.toContain('subject: the same subject');
    expect(writePrompts[2]).toContain('body: the first sentence after the greeting is the same');
    // A repeat costs no call of the second model.
    expect(reviewPrompts).toHaveLength(1);
    const [letter] = await db.repositories.outreachLetters.listByCompany(own.id);
    expect(await db.outreach.letterText(letter?.id as never, OWNER)).toEqual(fresh);

    const copy = await checkedCompany('w-copy');
    letters = [taken, taken, taken];
    await expect(run()).resolves.toBe('done');
    expect(await db.repositories.outreachLetters.listByCompany(copy.id)).toEqual([]);
    const [work] = await db.agentWork.list({ agent: 'outreach-writer', subjectId: copy.id });
    expect(work).toMatchObject({ outcome: 'rejected', result: { reason: 'repeat', attempts: 3 } });

    // «Переписать»: the company comes back with the person's reason in every attempt.
    if (letter === undefined) throw new Error('no letter');
    const company = await db.repositories.companies.getById(own.id);
    if (company === undefined) throw new Error('no company');
    const at = time(0);
    await db.outreachResults.recordEdit(
      { letterId: letter.id, action: 'rewrite', reason: 'generic' },
      OWNER,
      at,
    );
    await db.repositories.outreachLetters.update(cancelLetter(letter, { actor: OWNER, at }), OWNER);
    await db.repositories.companies.update(
      moveCompany(company, 'checked', { actor: OWNER, at }),
      OWNER,
    );
    writePrompts = [];
    letters = [taken];
    await expect(run()).resolves.toBe('done');
    expect(writePrompts).toHaveLength(2);
    for (const prompt of writePrompts) {
      expect(prompt).toContain(
        'a person read it and sent it back: it was too general and would fit any company',
      );
    }
    expect(writePrompts[1]).toContain('subject: the same subject went to another company');
    const again = await db.repositories.outreachLetters.listByCompany(own.id);
    expect(again.map((item) => item.status).sort()).toEqual(['cancelled', 'draft']);
  });

  it('drafts no more than the mailboxes will send, and nothing for a paused mailbox', async () => {
    // A new mailbox sends 10 today and 10 tomorrow; five drafts already wait.
    const many: Company[] = [];
    for (let index = 0; index < 18; index += 1) {
      many.push(await checkedCompany(`w-many-${String(index)}`));
    }
    await expect(run({ batchSize: 50 })).resolves.toBe('done');
    expect(writePrompts).toHaveLength(15);
    expect(await db.outreach.waitingDrafts(OWNER, '2027-01-05', OWNER)).toBe(20);
    const left = [];
    for (const company of many) {
      if ((await db.repositories.companies.getById(company.id))?.status === 'checked') {
        left.push(company.id);
      }
    }
    expect(left).toHaveLength(3);

    const [mailbox] = await db.repositories.outreachMailboxes.listBySeller(OWNER);
    if (mailbox === undefined) throw new Error('no mailbox');
    await db.repositories.outreachMailboxes.update(
      pauseMailbox(mailbox, 'owner', { actor: OWNER, at: time(0) }),
      OWNER,
    );
    await expect(run({ batchSize: 50 })).resolves.toBe('idle');
    expect(writePrompts).toHaveLength(15);
  });

  it('stops when no model of another provider can check the letter (D-083)', async () => {
    // MEMBER is a fixture principal of every test database.
    await addMailbox(MEMBER);
    const company = await checkedCompany('w-one-provider');
    const lonely = aiRuntime('claude-only');
    await expect(run({ ai: lonely })).resolves.toBe('stopped');
    expect(reviewPrompts).toEqual([]);
    expect(await db.repositories.outreachLetters.listByCompany(company.id)).toEqual([]);
    expect(await db.agentWork.list({ agent: 'outreach-writer', subjectId: company.id })).toEqual(
      [],
    );
    // With both providers the company is drafted for the member.
    await expect(run({ batchSize: 50 })).resolves.toBe('done');
    const [letter] = await db.repositories.outreachLetters.listByCompany(company.id);
    expect(letter).toMatchObject({ seller: MEMBER, status: 'draft' });
  });

  it('tells half of the companies without online booking about booking from Google (D-100)', async () => {
    const companies: Company[] = [];
    while (new Set(companies.map((company) => leadsWithBooking(company.code))).size < 2) {
      companies.push(
        await checkedCompany(`w-booking-${String(companies.length)}`, {
          niche: 'house-cleaning',
          findings: [{ code: 'no_booking' }],
        }),
      );
      expect(companies.length).toBeLessThan(10);
    }
    usual = (company) => ({
      subject: `Online booking for ${company}`,
      body: `Hi there,\n\nOn the ${company} website visitors cannot choose a time and book a visit. Google can now link people to booking pages of companies like yours.\n\nMay I send you a short check, and five pictures made for your business?`,
    });
    await expect(run({ batchSize: 50 })).resolves.toBe('done');
    for (const company of companies) {
      const [letter] = await db.repositories.outreachLetters.listByCompany(company.id);
      const booking = leadsWithBooking(company.code);
      expect(letter?.offerKind).toBe(booking ? 'booking' : 'growth');
      const prompt = writePrompts.find((text) =>
        text.includes(`Company: Fixture w-booking-${String(companies.indexOf(company))}`),
      );
      // Only the booking half reads the public fact; the other half gets the usual offer.
      expect(prompt?.includes("Google's AI search in the US")).toBe(booking);
      expect(prompt).toContain(`Kind of offer: ${booking ? 'booking' : 'growth'}`);
    }
  });
});

describe('«Спросить другую AI» about a letter (D-109)', () => {
  /** One pass of the answering agent; the scheduler of the worker calls it when somebody asked. */
  const answer = (ai: AiRuntime = runtime) =>
    runAgent(letterVariantsAgent(), {
      database: db,
      logger,
      runtime: ai,
      ensureAccess: ensureAccessRequest,
      now: () => T0,
      signal: new AbortController().signal,
    });
  const press = async (letter: OutreachLetter) => {
    expect(await db.outreachVariants.ask(letter.id, OWNER, time(0))).toBe(true);
  };
  const variantsOf = (letter: OutreachLetter) => db.outreachVariants.of(letter.id, OWNER);
  const lastAnswer = async (letter: OutreachLetter) =>
    (await db.outreachVariants.unshown(50, OWNER))
      .filter((item) => item.letterId === letter.id)
      .at(-1);
  /** Another text about the same company: another subject and first sentence. */
  const otherLetter = (company: string): WriteOutreachOutput => ({
    subject: `What visitors of ${company} see first`,
    body: `Hi there,\n\nOn the ${company} website the first screen says little about your work.\n\nMay I send you a short review of it, and five pictures made for your business?`,
  });

  async function drafted(record: string): Promise<OutreachLetter> {
    const company = await checkedCompany(record);
    await expect(run({ batchSize: 50 })).resolves.toBe('done');
    const [letter] = await db.repositories.outreachLetters.listByCompany(company.id);
    if (letter === undefined) throw new Error('no letter');
    writePrompts = [];
    reviewPrompts = [];
    records.length = 0;
    return letter;
  }

  it('lets a model of another company write its own variant, then says that none is left', async () => {
    const letter = await drafted('v-other');
    const [first] = (await variantsOf(letter)).written;
    expect(await letterAsked(db)).toBe(false);
    await press(letter);
    expect(await letterAsked(db)).toBe(true);
    letters = [otherLetter('Fixture v-other')];
    await expect(answer()).resolves.toBe('done');

    const { written, current, asks, waiting } = await variantsOf(letter);
    expect({ current, asks, waiting }).toEqual({ current: 2, asks: 1, waiting: false });
    expect(written).toHaveLength(2);
    expect(written[1]?.author?.provider).not.toBe(first?.author?.provider);
    expect(await db.outreach.letterText(letter.id, OWNER)).toEqual(otherLetter('Fixture v-other'));
    expect(await db.outreachVariants.text(letter.id, 1, OWNER)).toEqual(
      goodLetter('Fixture v-other'),
    );
    // The same checks: the reviewer is of another company than the new writer.
    expect(reviewPrompts).toHaveLength(1);
    const id = (await lastAnswer(letter))?.id;
    const calls = await callsOf(`outreach-variant-${String(id)}`);
    expect(calls.map((call) => call.task)).toEqual(['write-outreach', 'review-outreach']);
    expect(calls[0]?.model).toBe(written[1]?.author?.model);
    expect(calls[1]?.provider).not.toBe(calls[0]?.provider);
    // The writer saw what the first one saw, and nothing of its letter.
    expect(writePrompts[0]).toContain('Company: Fixture v-other');
    expect(writePrompts[0]).not.toMatch(/@|\+1813|https?:|Notes about/);
    expect(JSON.stringify(records)).not.toMatch(/Fixture|website/);

    // Both providers of this test have written it: no other model passed the exam.
    await press(letter);
    await expect(answer()).resolves.toBe('done');
    expect(await lastAnswer(letter)).toMatchObject({ failure: 'no_model' });
    expect(await variantsOf(letter)).toMatchObject({ current: 2, asks: 1, waiting: false });
    expect(writePrompts).toHaveLength(1);
    await expect(answer()).resolves.toBe('idle');
  });

  it('keeps the letter when the checks refuse the new one, and names the model', async () => {
    const letter = await drafted('v-refused');
    const good = otherLetter('Fixture v-refused');
    letters = [1, 2, 3].map(() => ({ ...good, body: `${good.body} See https://example.com` }));
    await press(letter);
    await expect(answer()).resolves.toBe('done');
    expect(writePrompts).toHaveLength(3);
    const refused = await lastAnswer(letter);
    expect(refused).toMatchObject({ failure: 'rejected' });
    expect(refused?.author?.model).not.toBe((await variantsOf(letter)).written[0]?.author?.model);
    expect(await variantsOf(letter)).toMatchObject({ current: 1, asks: 1 });
    expect(await db.outreach.letterText(letter.id, OWNER)).toEqual(goodLetter('Fixture v-refused'));
  });

  it('spends nothing over the AI limit and nothing on a letter that left', async () => {
    const letter = await drafted('v-budget');
    await press(letter);
    const poor = aiRuntime('both', { monthlyMicroUsd: 1, dailyCapMicroUsd: 1 });
    await expect(answer(poor)).resolves.toBe('stopped');
    expect(await lastAnswer(letter)).toMatchObject({ failure: 'budget' });
    expect(await variantsOf(letter)).toMatchObject({ asks: 0, waiting: false });

    await press(letter);
    await db.repositories.outreachLetters.update(
      cancelLetter(letter, { actor: OWNER, at: time(0) }),
      OWNER,
    );
    await expect(answer()).resolves.toBe('done');
    expect(writePrompts).toEqual([]);
    expect(await letterAsked(db)).toBe(false);
    // Nobody waits for it: no message about a letter that left the queue.
    expect(await lastAnswer(letter)).toBeUndefined();
  });

  it('waits quietly while the writer is switched off, then answers from the worker’s scheduler', async () => {
    const letter = await drafted('v-paused');
    await press(letter);
    const turn = (on: boolean) =>
      db.transaction((scope) =>
        switchModuleIn(scope, {
          moduleKey: 'agent:outreach-writer',
          on,
          actor: OWNER,
          at: time(0),
        }),
      );
    await turn(false);
    const scheduler = createAgentScheduler({
      database: db,
      logger,
      runtime,
      ensureAccess: ensureAccessRequest,
      now: () => T0,
      agents: [{ agent: letterVariantsAgent(), intervalMs: 10_000, due: letterAsked }],
    });
    const journal = async () =>
      (await db.sql<{ runs: number }[]>`select count(*)::int as runs from agent_runs`)[0]?.runs;
    const runs = await journal();
    await expect(scheduler.runOnce()).resolves.toEqual(new Map());
    expect(await journal()).toBe(runs);
    expect((await variantsOf(letter)).waiting).toBe(true);

    await turn(true);
    letters = [otherLetter('Fixture v-paused')];
    await expect(scheduler.runOnce()).resolves.toEqual(new Map([['outreach-writer', 'done']]));
    expect(await variantsOf(letter)).toMatchObject({ current: 2, waiting: false });
    await expect(scheduler.runOnce()).resolves.toEqual(new Map());

    // A check that fails is a warning, never a run or a crash.
    const broken = createAgentScheduler({
      database: db,
      logger,
      runtime,
      ensureAccess: ensureAccessRequest,
      agents: [
        {
          agent: letterVariantsAgent(),
          intervalMs: 10_000,
          due: () => Promise.reject(new Error('no connection')),
        },
      ],
    });
    await expect(broken.runOnce()).resolves.toEqual(new Map());
    expect(records.some((record) => record.message === 'agent work not checked')).toBe(true);
  });
});
