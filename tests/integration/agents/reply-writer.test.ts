import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createAgentScheduler,
  REPLY_WRITER,
  replyAsked,
  replyWriterAgent,
  runAgent,
} from '@roi-dealer/agents';
import {
  createAiRuntime,
  createAnthropicProvider,
  createOpenAiProvider,
  type AiRuntime,
} from '@roi-dealer/ai-runtime';
import { ensureAccessRequest } from '@roi-dealer/command-center';
import type { Database, StoredAiCall } from '@roi-dealer/database';
import {
  cancelLetter,
  toTimestamp,
  type Company,
  type OutreachLetter,
  type OutreachMailbox,
} from '@roi-dealer/domain';
import {
  draftReplyTask,
  replyEntry,
  reviewReplyTask,
  type DraftReplyOutput,
  type ReviewReplyOutput,
} from '@roi-dealer/outreach';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { OWNER } from '../../support/domain.js';
import { startFakeAi, type FakeAi, type FakeAiRequest } from '../../support/fake-ai.js';
import { addMailbox, addReplied, OPEN_DATA, pasteReply } from '../../support/letters.js';
import { createCapturingLogger } from '../../support/logger.js';
import { perfectReply, perfectReplyReview, replyGolden } from '../../support/outreach-answers.js';

/*
 * The writer of answers to clients (step 2b-3c): what the model reads, what code adds, the check of
 * a model of another provider, a refusal, and presses nobody waits for.
 */

// Wednesday 6 January 2027, 15:00 UTC.
const T0 = Date.parse('2027-01-06T15:00:00.000Z');
const time = (minutes = 0) => toTimestamp(new Date(T0 + minutes * 60_000));
const KEYS = { anthropic: 'sk-ant-test-0123456789', openai: 'sk-openai-test-0123456789' };

const WORDS =
  'Sounds good, send the review. How much is a new website? Do you also fix sprinklers?';
const good: DraftReplyOutput = {
  intent: 'interested',
  name: '',
  topics: ['gift', 'price_list'],
  opening: 'Thank you for writing back, and happy to help.',
  closing: 'Which of your services should people see first?',
  unknown: ['Do you also fix sprinklers?'],
};

let test: TestDatabase;
let db: Database;
let mailbox: OutreachMailbox;
let claude: FakeAi;
let gpt: FakeAi;
let runtime: AiRuntime;
const { logger, records } = createCapturingLogger('worker');
const golden = replyGolden();
/** Answers outside the golden sets, one per call; then a good draft and an empty review. */
let drafts: DraftReplyOutput[] = [];
let reviews: ReviewReplyOutput[] = [];
let draftPrompts: string[] = [];
let reviewPrompts: string[] = [];

function oracle(request: FakeAiRequest) {
  if (request.instructions === draftReplyTask.instructions) {
    const expected = golden.drafts.get(request.prompt);
    if (expected !== undefined) return { text: JSON.stringify(perfectReply(expected)) };
    draftPrompts.push(request.prompt);
    return { text: JSON.stringify(drafts.shift() ?? good) };
  }
  if (request.instructions === reviewReplyTask.instructions) {
    const expected = golden.reviews.get(request.prompt);
    if (expected !== undefined) return { text: JSON.stringify(perfectReplyReview(expected)) };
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

/** One pass of the agent; the worker's scheduler calls it when somebody waits. */
const run = (ai: AiRuntime = runtime, minutes = 2) =>
  runAgent(replyWriterAgent(), {
    database: db,
    logger,
    runtime: ai,
    ensureAccess: ensureAccessRequest,
    now: () => T0 + minutes * 60_000,
    signal: new AbortController().signal,
  });

async function pasted(words = WORDS): Promise<{ company: Company; letter: OutreachLetter }> {
  const company = await addReplied(db, { seller: OWNER, mailbox, at: time() });
  const letter = await pasteReply(db, company, { seller: OWNER, at: time(1), words });
  return { company, letter };
}

const variantsOf = (letter: OutreachLetter) => db.outreachVariants.of(letter.id, OWNER);
const textOf = (letter: OutreachLetter) => db.outreach.letterText(letter.id, OWNER);
const lastAnswer = async (letter: OutreachLetter) =>
  (await db.outreachVariants.unshown(50, OWNER))
    .filter((item) => item.letterId === letter.id)
    .at(-1);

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
  await registerPrincipal(db, REPLY_WRITER);
  mailbox = await addMailbox(db, OWNER, time(-3 * 24 * 60));
  runtime = aiRuntime();
  // Both providers pass the golden sets of both tasks (D-021, D-083).
  await runtime.evaluateMissing([draftReplyTask, reviewReplyTask]);
});

afterAll(async () => {
  await claude.close();
  await gpt.close();
  await test.drop();
});

beforeEach(() => {
  drafts = [];
  reviews = [];
  draftPrompts = [];
  reviewPrompts = [];
  records.length = 0;
});

describe('the writer of answers to clients (step 2b-3c)', () => {
  it('drafts from the client’s words; prices and terms come from code', async () => {
    const { company, letter } = await pasted();
    expect(await replyAsked(db)).toBe(true);
    await expect(run()).resolves.toBe('done');
    expect(await replyAsked(db)).toBe(false);

    // The model reads the words, the niche and the company's code — nothing else about it.
    expect(draftPrompts).toHaveLength(1);
    expect(draftPrompts[0]).toContain(WORDS);
    expect(draftPrompts[0]).toContain('roofing');
    expect(draftPrompts[0]).not.toMatch(/tampa|Fixture|@/i);

    const about = { companyCode: company.code, offerKind: letter.offerKind };
    const text = await textOf(letter);
    expect(text?.body).toBe(
      [
        'Hi there,',
        good.opening,
        replyEntry('gift').line(about),
        replyEntry('price_list').line(about),
        good.closing,
      ].join('\n\n'),
    );
    expect(text?.note).toEqual({
      intent: 'interested',
      topics: ['gift', 'price_list'],
      unknown: ['Do you also fix sprinklers?'],
    });
    // The checker sees the ready lines and is a model of another provider (D-083).
    expect(reviewPrompts[0]).toContain(replyEntry('price_list').line(about));
    const shown = await lastAnswer(letter);
    expect(shown).toMatchObject({ kind: 'answer', number: 1, intent: 'interested' });
    const calls = await callsOf(`outreach-reply-${String(shown?.id)}`);
    expect(calls.map((call) => call.task)).toEqual(['draft-reply', 'review-reply']);
    expect(calls[1]?.provider).not.toBe(calls[0]?.provider);
    expect(shown?.author).toEqual({
      provider: calls[0]?.provider,
      model: calls[0]?.model,
      taskVersion: draftReplyTask.version,
    });
    // Logs carry counts only: no words of the client or of the draft.
    expect(JSON.stringify(records)).not.toMatch(/sprinklers|website|Thank you|P-\d{6}/);
    expect(records.find((record) => record.message === 'reply drafts')).toMatchObject({
      written: 1,
      processed: 1,
    });
  });

  it('asks another model, keeps the first draft, and says when no model is left', async () => {
    const { letter } = await pasted();
    await run();
    const [first] = (await variantsOf(letter)).written;
    expect(await db.outreachVariants.ask(letter.id, OWNER, time(3))).toBe(true);
    drafts = [{ ...good, opening: 'Glad you wrote.', unknown: [] }];
    await expect(run(runtime, 3)).resolves.toBe('done');
    const { written, current, asks } = await variantsOf(letter);
    expect({ count: written.length, current, asks }).toEqual({ count: 2, current: 2, asks: 1 });
    expect(written[1]?.author?.provider).not.toBe(first?.author?.provider);
    expect((await textOf(letter))?.body).toContain('Glad you wrote.');
    expect((await db.outreachVariants.text(letter.id, 1, OWNER))?.body).toContain(good.opening);
    // The second model reads the client's words, and nothing of the first draft.
    expect(draftPrompts[1]).toBe(draftPrompts[0]);

    await db.outreachVariants.ask(letter.id, OWNER, time(4));
    await expect(run(runtime, 4)).resolves.toBe('done');
    expect(await lastAnswer(letter)).toMatchObject({ failure: 'no_model' });
    expect(await variantsOf(letter)).toMatchObject({ current: 2, asks: 1, waiting: false });
  });

  it('writes nothing to a client who said no, and names the refusal', async () => {
    const { letter } = await pasted('No thanks. Please take me off your list.');
    drafts = [{ intent: 'stop', name: '', topics: [], opening: '', closing: '', unknown: [] }];
    await expect(run()).resolves.toBe('done');
    expect(await lastAnswer(letter)).toMatchObject({ failure: 'refusal', intent: 'stop' });
    expect(await textOf(letter)).toBeUndefined();
    expect(reviewPrompts).toEqual([]);
  });

  it('sends the draft back with the issues of the code and of the second model, then gives up', async () => {
    const { letter } = await pasted();
    const own = { ...good, opening: 'Happy to help: a new website is only $50.' };
    drafts = [own, good, good];
    const problem: ReviewReplyOutput = {
      ok: false,
      problems: [{ kind: 'tone', quote: 'happy to help', fix: 'Say it more calmly.' }],
    };
    reviews = [problem, problem];
    await expect(run()).resolves.toBe('done');
    expect(draftPrompts).toHaveLength(3);
    expect(draftPrompts[1]).toMatch(/opening: .*money|opening: .*number/i);
    expect(draftPrompts[2]).toContain('tone: "happy to help" — Say it more calmly.');
    // The code's refusal costs no call of the second model.
    expect(reviewPrompts).toHaveLength(2);
    const refused = await lastAnswer(letter);
    expect(refused).toMatchObject({ failure: 'rejected' });
    expect(refused?.author).toBeDefined();
    expect(await textOf(letter)).toBeUndefined();
  });

  it('keeps no draft without a model of another provider, and spends nothing over the limit', async () => {
    const { letter } = await pasted();
    await expect(run(aiRuntime('claude-only'))).resolves.toBe('done');
    expect(await lastAnswer(letter)).toMatchObject({ failure: 'failed' });
    expect(await textOf(letter)).toBeUndefined();

    draftPrompts = [];
    expect(await db.outreachVariants.ask(letter.id, OWNER, time(3))).toBe(true);
    const poor = aiRuntime('both', { monthlyMicroUsd: 1, dailyCapMicroUsd: 1 });
    await expect(run(poor, 3)).resolves.toBe('stopped');
    expect(await lastAnswer(letter)).toMatchObject({ failure: 'budget' });
    expect(draftPrompts).toEqual([]);
  });

  it('closes a press nobody waits for: the answer left, or the words are too old', async () => {
    const left = await pasted();
    await db.repositories.outreachLetters.update(
      cancelLetter(left.letter, { actor: OWNER, at: time(2) }),
      OWNER,
    );
    const old = await pasted();
    await expect(run(runtime, 20 * 60)).resolves.toBe('done');
    expect(draftPrompts).toEqual([]);
    for (const { letter } of [left, old]) {
      expect((await variantsOf(letter)).waiting).toBe(false);
      expect(await lastAnswer(letter)).toBeUndefined();
    }
  });
});

describe('the access of the writer of answers', () => {
  it('is asked for once, before the first client writes back, and works only when granted', async () => {
    const fresh = await createTestDatabase();
    try {
      const scheduler = createAgentScheduler({
        database: fresh.database,
        logger,
        runtime,
        ensureAccess: ensureAccessRequest,
        now: () => T0,
        agents: [{ agent: replyWriterAgent(), intervalMs: 10_000, due: replyAsked }],
      });
      expect(await replyAsked(fresh.database)).toBe(true);
      await expect(scheduler.runOnce()).resolves.toEqual(new Map([['reply-writer', 'no_access']]));
      const principal = await fresh.database.repositories.principals.getByActor(REPLY_WRITER);
      expect(principal).toMatchObject({ displayName: 'Черновики ответов клиентам' });
      expect(principal?.status).not.toBe('active');
      // The request stands in /decisions; the journal of runs stays quiet from now on.
      await expect(scheduler.runOnce()).resolves.toEqual(new Map());
    } finally {
      await fresh.drop();
    }
  });
});
