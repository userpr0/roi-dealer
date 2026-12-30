import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  AI_TASK_GUIDE,
  panelCard,
  panelSnapshot,
  panelTeam,
  type PanelCard,
} from '@roi-dealer/command-center';
import type { AiCallEntry, Database } from '@roi-dealer/database';
import {
  approvalRequestIdSchema,
  approvePrincipal,
  approveReward,
  calculateReward,
  contributionIdSchema,
  costEntryIdSchema,
  createApprovalRequest,
  createContribution,
  markRewardPayable,
  moveCompany,
  principalIdSchema,
  proposePrincipal,
  recordRewardPayout,
  resolveApprovalRequest,
  reviewContribution,
  rewardIdSchema,
  suspendPrincipal,
  toTimestamp,
  usd,
  workQuerySchema,
  type Actor,
  type OutreachMailbox,
  type Principal,
} from '@roi-dealer/domain';
import { switchModuleIn } from '@roi-dealer/modules';
import { uuidv7 } from '@roi-dealer/shared';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { MEMBER, OWNER, SYSTEM } from '../../support/domain.js';
import {
  addClient,
  addCompany,
  addLetter,
  addMailbox,
  addPayment,
  OPEN_DATA,
} from '../../support/letters.js';

/*
 * The pages of the panel (D-107, D-115, ADR-0033): whose cards there are, a participant's card
 * from the first day to the payouts, everyone together, and the system with its AI tasks.
 */

const WRITER: Actor = { type: 'member', id: 'member:writer' };
const DAY_MS = 86_400_000;
// Monday 1 February 2027, 10:00 in New York.
const T0 = Date.parse('2027-02-01T15:00:00.000Z');
const time = (days: number, minutes = 0) =>
  toTimestamp(new Date(T0 + days * DAY_MS + minutes * 60_000));
/** Thursday 4 February, 15:00 in New York. */
const NOW = T0 + 3 * DAY_MS + 5 * 3_600_000;

let test: TestDatabase;
let db: Database;
let writer: Principal;

const card = async (query: Record<string, string>, nowMs = NOW): Promise<PanelCard> => {
  const found = await panelCard(db, OWNER, workQuerySchema.parse(query), nowMs);
  if (found === undefined) throw new Error('no card');
  return found;
};

/** A first letter sent `days` after T0. */
async function first(seller: Actor, mailbox: OutreachMailbox, days: number, minutes = 0) {
  const at = time(days, minutes);
  const company = await addCompany(db, seller, at);
  return addLetter(db, company.id, { seller, sent: { mailbox, at } });
}

/** A reward of the writer taken as far as asked for. */
async function reward(cents: number, until: 'calculated' | 'payable' | 'paid', days: number) {
  const at = time(days);
  const system = { actor: SYSTEM, at };
  const owner = { actor: OWNER, at };
  const recorded = createContribution(
    { contributor: WRITER, kind: 'sales', description: 'Письма недели', occurredAt: at },
    { id: contributionIdSchema.parse(uuidv7()), ...system },
  );
  await db.repositories.contributions.insert(recorded);
  const verified = reviewContribution(recorded, { verdict: 'verify' }, owner);
  await db.repositories.contributions.update(verified, OWNER);
  const calculated = calculateReward(
    {
      contributor: WRITER,
      contributionIds: [verified.id],
      amount: usd(cents),
      ruleId: 'fixed',
      note: 'Письма недели',
    },
    [verified],
    { id: rewardIdSchema.parse(uuidv7()), ...system },
  );
  await db.repositories.rewards.insert(calculated);
  if (until === 'calculated') return;

  const request = createApprovalRequest(
    {
      kind: 'payout',
      title: 'Выплата',
      summary: 'Письма недели',
      subject: { type: 'reward', id: calculated.id },
      amount: calculated.amount,
      expiresAt: time(days + 7),
    },
    { id: approvalRequestIdSchema.parse(uuidv7()), ...system },
  );
  await db.repositories.approvalRequests.insert(request);
  const approval = resolveApprovalRequest(request, { decision: 'approve' }, owner);
  await db.repositories.approvalRequests.update(approval, OWNER);
  const approved = approveReward(calculated, approval, owner);
  await db.repositories.rewards.update(approved, OWNER);
  const payable = markRewardPayable(approved, owner);
  await db.repositories.rewards.update(payable, OWNER);
  if (until === 'payable') return;

  const { reward: paid, cost } = recordRewardPayout(
    payable,
    { paidAt: at, reference: 'fixture' },
    approval,
    { id: costEntryIdSchema.parse(uuidv7()), ...owner },
  );
  await db.repositories.rewards.update(paid, OWNER);
  await db.repositories.costEntries.insert(cost);
}

const aiCall = (overrides: Partial<AiCallEntry>): Promise<void> =>
  db.aiCalls.record({
    occurredAt: time(1),
    task: 'write-outreach',
    taskVersion: 3,
    purpose: 'task',
    provider: 'openai',
    model: 'model-a',
    inputTokens: 1_000,
    outputTokens: 200,
    costMicroUsd: 900,
    latencyMs: 100,
    outcome: 'ok',
    actorType: 'agent',
    actorId: 'outreach-writer',
    ...overrides,
  });

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  await registerPrincipal(db, OPEN_DATA);

  // The writer comes on Monday; the fixture member has no work and no signature.
  const proposed = proposePrincipal(
    { actor: WRITER, displayName: 'Оператор писем', purpose: 'Письма компаниям США' },
    { id: principalIdSchema.parse(uuidv7()), actor: SYSTEM, at: time(0, -120) },
  );
  await db.repositories.principals.insert(proposed);
  writer = approvePrincipal(proposed, { actor: OWNER, at: time(0, -60) });
  await db.repositories.principals.update(writer, OWNER);
  await db.outreach.saveSender(
    WRITER,
    {
      name: 'Fixture Writer',
      role: 'Growth Specialist',
      company: 'AI Zone',
      postalAddress: '1 Example St, Tampa, FL 33602',
    },
    WRITER,
    time(0),
  );

  const own = await addMailbox(db, OWNER, time(-3));
  const theirs = await addMailbox(db, WRITER, time(0));
  // The owner: two letters on Monday, one on Tuesday, one on Wednesday; a draft waits since Monday.
  const answered = await first(OWNER, own, 0);
  await first(OWNER, own, 0, 5);
  await first(OWNER, own, 1);
  await first(OWNER, own, 2);
  const waiting = await addCompany(db, OWNER, time(0));
  await addLetter(db, waiting.id, { seller: OWNER, draftedAt: time(0) });
  // One company answers, buys on Wednesday and pays; nobody has answered it for 30 minutes.
  const buyer = await addClient(db, time(2));
  await db.outreachResults.recordOutcome(
    { letterId: answered.id, outcome: 'replied' },
    OWNER,
    time(1),
  );
  await db.outreachResults.recordOutcome(
    { letterId: answered.id, outcome: 'deal', clientId: buyer.id },
    OWNER,
    time(2),
  );
  await addPayment(db, buyer, 6_500, time(2, 30));
  // The writer: a letter on Tuesday, and today a company that answered 30 minutes ago.
  await first(WRITER, theirs, 1);
  const asked = await first(WRITER, theirs, 2);
  const company = await db.repositories.companies.getById(asked.companyId);
  if (company === undefined) throw new Error('no company');
  await db.outreachResults.recordOutcome(
    { letterId: asked.id, outcome: 'replied' },
    WRITER,
    time(3, 270),
  );
  await db.repositories.companies.update(
    moveCompany(company, 'replied', { actor: WRITER, at: time(3, 270) }),
    WRITER,
  );

  await reward(5_000, 'paid', 1);
  await reward(2_000, 'payable', 2);
  await reward(1_000, 'calculated', 3);
});

afterAll(async () => {
  await test.drop();
});

describe('whose cards the panel shows', () => {
  it('lists the owner and the people in the order they came, and everyone together', async () => {
    const team = await panelTeam(db, OWNER);
    expect(team).toEqual([
      { code: 'all', name: 'Вся команда', role: 'людей: 3', active: true },
      { code: 'owner', name: 'Вы', role: 'владелец и первый оператор писем', active: true },
      { code: MEMBER.id, name: 'Test member-1', role: 'Integration test fixture', active: true },
      {
        code: WRITER.id,
        name: 'Fixture Writer',
        role: 'Письма компаниям США',
        active: true,
      },
    ]);
    await expect(
      panelCard(db, OWNER, workQuerySchema.parse({ code: 'member:nobody' }), NOW),
    ).resolves.toBeUndefined();
  });
});

describe('a participant’s card', () => {
  it('shows the plan of today, the period, the trend and the colours', async () => {
    const own = await card({ code: 'owner', period: '7d' });
    expect(own).toMatchObject({
      code: 'owner',
      name: 'Вы',
      today: '2027-02-04',
      workingDay: true,
      startedOn: '2027-01-29',
      period: { key: '7d', from: '2027-01-29', to: '2027-02-04', step: 'day' },
      waiting: { count: 0 },
      totals: { letters: 4, first: 4, replied: 1, deals: 1, money: 6_500 },
    });
    // What waited in the queue each day: 3, 2 and 2; today asks only for what already went out.
    expect(own.totals.plan).toBe(7);
    expect(own.buckets.map((bucket) => [bucket.from, bucket.letters, bucket.plan])).toEqual([
      ['2027-01-29', 0, 0],
      ['2027-01-30', 0, 0],
      ['2027-01-31', 0, 0],
      ['2027-02-01', 2, 3],
      ['2027-02-02', 1, 2],
      ['2027-02-03', 1, 2],
      ['2027-02-04', 0, 1],
    ]);
    expect(own.buckets[5]).toMatchObject({ deals: 1, moneyCents: 6_500 });
    // Today: one draft may still go out. The week adds Friday by the mailbox's limit.
    expect(own.progress.map((part) => [part.step, part.sent, part.plan, part.pace])).toEqual([
      ['day', 0, 1, 0],
      ['week', 4, 18, 7],
      ['month', 4, 18 + 5 * 20 + 9 * 30, 7],
    ]);
    // Four letters of seven are below 60 %: red, and the one thing for the week.
    const letters = own.scores.find((score) => score.key === 'letters');
    expect(letters).toMatchObject({ text: '4 из 7 — 57 %', level: 'bad' });
    expect(own.focus).toMatchObject({ title: 'Письма по плану' });
    // Too little to judge by: said, not coloured.
    expect(own.scores.find((score) => score.key === 'speed')).toMatchObject({
      note: 'цвет — после 5 ответов',
    });
    // The owner started inside the period before, so there is nothing to compare with.
    expect(own.changes).toEqual([]);
    expect(own.payouts).toBeUndefined();
    expect(own.trial).toBeUndefined();
    expect(own.people).toBeUndefined();
    expect(own.mailboxes).toEqual([
      { code: 'M-01', active: true, cap: 10, firstSentOn: '2027-02-01' },
    ]);
  });

  it('gives a member the first day, the trial and the payouts, by any dates', async () => {
    const theirs = await card({ code: WRITER.id, period: 'all', step: 'week' });
    expect(theirs).toMatchObject({
      name: 'Fixture Writer',
      startedOn: '2027-02-01',
      trial: { day: 4, nextCheck: { day: 14, on: '2027-02-14' } },
      waiting: { count: 1, longest: '30 мин' },
      period: { key: 'all', from: '2027-02-01', to: '2027-02-04', step: 'week' },
      totals: { letters: 2, replied: 1, deals: 0, money: 0 },
      payouts: { paidCents: 5_000, dueCents: 2_000, askedCents: 1_000, periodCents: 5_000 },
    });
    expect(theirs.payouts?.items).toEqual([
      {
        on: '2027-02-04',
        amountCents: 1_000,
        state: 'ждёт вашего решения',
        note: 'Письма недели',
      },
      { on: '2027-02-03', amountCents: 2_000, state: 'к выплате', note: 'Письма недели' },
      { on: '2027-02-02', amountCents: 5_000, state: 'выплачено', note: 'Письма недели' },
    ]);
    // A period without the payout still tells what was paid in all.
    const later = await card({
      code: WRITER.id,
      period: 'custom',
      from: '2027-02-03',
      to: '2027-03-31',
    });
    expect(later.period).toMatchObject({ from: '2027-02-03', to: '2027-02-04', step: 'day' });
    expect(later.payouts).toMatchObject({ paidCents: 5_000, periodCents: 0 });
    expect(later.totals.letters).toBe(1);
  });

  it('compares a full period with the one before it', async () => {
    // Two weeks later: the 7 days before hold no letters, the week before them does not matter.
    const quiet = await card({ code: 'owner', period: '7d' }, NOW + 7 * DAY_MS);
    expect(quiet.period.before).toEqual({ from: '2027-01-29', to: '2027-02-04' });
    expect(quiet.changes).toEqual([
      { key: 'letters', before: 4, after: 0, direction: 'down' },
      { key: 'replied', before: 1, after: 0, direction: 'down' },
      { key: 'interested', before: 1, after: 0, direction: 'down' },
      { key: 'deals', before: 1, after: 0, direction: 'down' },
      { key: 'money', before: 6_500, after: 0, direction: 'down' },
    ]);
  });

  it('puts everyone together: the sum, each person’s line and all payouts', async () => {
    const all = await card({ code: 'all', period: '7d' });
    expect(all).toMatchObject({
      name: 'Вся команда',
      role: 'людей: 3',
      waiting: { count: 1, longest: '30 мин' },
      totals: { letters: 6, replied: 2, deals: 1, money: 6_500 },
      payouts: { paidCents: 5_000 },
    });
    expect(all.trial).toBeUndefined();
    expect(all.people?.map((row) => [row.code, row.letters, row.plan, row.level])).toEqual([
      ['owner', 4, 7, 'bad'],
      [MEMBER.id, 0, 0, undefined],
      [WRITER.id, 2, 2, 'good'],
    ]);
    expect(all.totals.plan).toBe(9);
    expect(all.mailboxes.map((mailbox) => mailbox.code)).toEqual(['M-01', 'M-02']);
  });

  it('keeps the card of a person whose access is on pause, and says so', async () => {
    const paused = suspendPrincipal(writer, { actor: OWNER, at: time(3, 290) });
    await db.repositories.principals.update(paused, OWNER);
    const theirs = await card({ code: WRITER.id });
    expect(theirs).toMatchObject({ active: false, state: 'доступ на паузе' });
    expect(theirs.totals.letters).toBe(2);
  });

  it('is the owner’s page: a member cannot read it', async () => {
    await expect(
      panelCard(db, MEMBER, workQuerySchema.parse({ code: 'owner' }), NOW),
    ).rejects.toMatchObject({ code: 'permission_denied' });
  });
});

describe('the snapshot’s pages', () => {
  it('shows the goal, the letters as counts and the people, without a company’s name', async () => {
    const panel = await panelSnapshot(db, OWNER, NOW);
    // $65 came in and $50 went out as a payout: $15 in four days.
    expect(panel.goal).toEqual({
      stage: 1,
      perDayCents: 375,
      targetPerDayCents: 10_000,
      netCents: 1_500,
      days: 4,
    });
    expect(panel.letters).toMatchObject({
      day: '2027-02-04',
      workingDay: true,
      sentToday: 0,
      capToday: 20,
      drafts: 1,
      waiting: { count: 1, longest: '30 мин' },
      days: 7,
      week: { letters: 6, first: 6, replied: 2, deals: 1 },
    });
    expect(panel.letters.companies.find((item) => item.label === 'Написали им')?.count).toBe(6);
    expect(panel.letters.cuts.map((cut) => cut.title)).toEqual([
      'Ниши',
      'Районы',
      'Версии письма',
      'Ящики',
      'Продавцы',
    ]);
    expect(panel.team.map((item) => item.code)).toEqual(['all', 'owner', MEMBER.id, WRITER.id]);
    // The old page of the panel keeps its fields.
    expect(panel.stats.days).toBe(30);
    expect(panel.economics.paymentsCents).toBe(6_500);
    // Codes and names of companies stay in the bot.
    expect(JSON.stringify(panel)).not.toMatch(/P-\d{6}|C-\d{4}|Hi Fixture team/);
  });

  it('shows the services, what stands still and the connections by name only', async () => {
    const setup = {
      ai: ['openai', 'google'],
      ai_free: false,
      site_robot: true,
      mailboxes: true,
    };
    const startedAt = time(0);
    await db.services.beat({
      service: 'worker',
      version: 'abc123',
      startedAt,
      setup,
      at: time(3, 299),
    });
    await db.services.beat({
      service: 'bot',
      version: 'abc123',
      startedAt,
      setup: {},
      at: time(3, 200),
    });
    await db.services.open({
      kind: 'ai_key',
      subject: 'openai',
      detail: '2027-02-04',
      at: time(3, 10),
    });
    await db.transaction((scope) =>
      switchModuleIn(scope, {
        moduleKey: 'source:overture-places',
        on: false,
        actor: OWNER,
        at: time(3, 20),
      }),
    );
    await db.agentRuns.record({
      agent: 'researcher',
      startedAt: time(3, 30),
      finishedAt: time(3, 31),
      outcome: 'failed',
      processed: 0,
      failure: 'provider_unavailable',
    });
    const { system } = await panelSnapshot(db, OWNER, NOW);
    expect(system.services).toEqual([
      { name: 'Бот', state: 'silent', seenAt: time(3, 200), version: 'abc123' },
      { name: 'Рабочие циклы', state: 'ok', seenAt: time(3, 299), version: 'abc123' },
      { name: 'Пульт и страницы', state: 'absent' },
    ]);
    expect(system.incidents).toEqual([{ text: 'Ключ OpenAI (GPT) не принят', since: time(3, 10) }]);
    expect(system.modules.problems.map((problem) => problem.state).sort()).toEqual([
      'failed',
      'off',
    ]);
    const states = Object.fromEntries(system.connections.map((item) => [item.name, item.state]));
    expect(states).toMatchObject({
      'OpenAI (GPT)': 'on',
      'Gemini, бесплатная квота': 'off',
      'Робот сайтов': 'on',
      Gmail: 'on',
      'Lemon Squeezy': 'unknown',
    });
    expect(Object.values(states).filter((state) => state === 'off')).toHaveLength(2);
  });

  it('counts every AI task of the month with its price, tokens and the last model', async () => {
    await aiCall({});
    await aiCall({
      occurredAt: time(2),
      model: 'model-b',
      inputTokens: 1_400,
      outputTokens: 300,
      costMicroUsd: 1_500,
    });
    await aiCall({
      occurredAt: time(2, 1),
      model: 'model-c',
      inputTokens: 0,
      outputTokens: 0,
      costMicroUsd: 0,
      outcome: 'failed',
      failure: 'timeout',
    });
    // An exam and a call of the month before are not the month's work.
    await aiCall({ purpose: 'eval', costMicroUsd: 9_000 });
    await aiCall({ occurredAt: time(-1), costMicroUsd: 7_000 });
    expect(await db.aiCalls.byTask({ purpose: 'task', from: time(0) })).toEqual([
      {
        task: 'write-outreach',
        calls: 3,
        failed: 1,
        costMicroUsd: 2_400,
        inputTokens: 2_400,
        outputTokens: 500,
        model: 'model-b',
        taskVersion: 3,
      },
    ]);
    const { system } = await panelSnapshot(db, OWNER, NOW);
    expect(system.aiTasks.map((task) => task.task)).toEqual(AI_TASK_GUIDE.map((item) => item.task));
    expect(system.aiTasks.find((task) => task.task === 'write-outreach')).toMatchObject({
      calls: 3,
      failed: 1,
      costMicroUsd: 2_400,
      inputTokens: 800,
      outputTokens: 167,
      model: 'Model B',
      version: 3,
    });
    // Not called this month: the place in the chain stays, the numbers are zero.
    expect(system.aiTasks.find((task) => task.task === 'write-landing')).toMatchObject({
      calls: 0,
      costMicroUsd: 0,
    });
  });
});
