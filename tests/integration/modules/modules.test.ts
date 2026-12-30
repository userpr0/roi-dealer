import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAgentScheduler,
  runAgent,
  RESEARCHER,
  RESEARCHER_ACCESS,
  type AgentDefinition,
} from '@roi-dealer/agents';
import type { AiRuntime } from '@roi-dealer/ai-runtime';
import {
  createCommandCenter,
  createServiceWatchdog,
  ensureAccessRequest,
  type CommandCenter,
} from '@roi-dealer/command-center';
import type { Database } from '@roi-dealer/database';
import { toTimestamp } from '@roi-dealer/domain';
import { createEvidenceScheduler, type SourceConnector } from '@roi-dealer/evidence';
import { switchModuleIn } from '@roi-dealer/modules';
import { createTestDatabase, type TestDatabase } from '../../support/database.js';
import { OWNER } from '../../support/domain.js';
import { createCapturingLogger } from '../../support/logger.js';
import { ownerRouter } from '../../support/owner-router.js';

/*
 * Modules (phase 41, ADR-0023): a switched-off module does not run while the others do, three
 * failed runs in a row switch a module off through its fuse, the watchdog tells the owner once,
 * and /modules switches a module with confirmation.
 */

let test: TestDatabase;
let db: Database;
let center: CommandCenter;
const { logger } = createCapturingLogger('worker');
const runtime = {} as Pick<AiRuntime, 'runTask'>;
const at = () => toTimestamp(new Date());

const quiet = (key: string): AgentDefinition => ({
  key,
  actor: { type: 'agent', id: key },
  access: { ...RESEARCHER_ACCESS, actor: { type: 'agent', id: key } },
  tasks: [],
  run: () => Promise.resolve({ outcome: 'idle', processed: 0 }),
});

const deps = () => ({
  database: db,
  logger,
  runtime,
  ensureAccess: ensureAccessRequest,
  now: Date.now,
  signal: new AbortController().signal,
});

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  center = createCommandCenter({ database: db, logger, deliverDigest: () => Promise.resolve() });
});

afterAll(async () => {
  await center.stopDigest();
  await test.drop();
});

describe('module switches (phase 41)', () => {
  it('skips a switched-off agent and keeps the others running', async () => {
    const changed = await db.transaction((scope) =>
      switchModuleIn(scope, { moduleKey: 'agent:researcher', on: false, actor: OWNER, at: at() }),
    );
    expect(changed).toBe(true);
    const researcher: AgentDefinition = { ...quiet(RESEARCHER.id), actor: RESEARCHER };
    await expect(runAgent(researcher, deps())).resolves.toBe('paused');
    await expect(runAgent(quiet('librarian'), deps())).resolves.toBe('idle');
    const runs = await db.agentRuns.latest();
    expect(runs.has('researcher')).toBe(false);
    expect(runs.get('librarian')?.outcome).toBe('idle');
    // The switch is a versioned system control with its events.
    const control = await db.modules.control('agent:researcher');
    expect(control).toMatchObject({
      key: 'module:agent:researcher',
      status: 'paused',
      reason: 'выключен владельцем в /modules',
      version: 2,
    });
    const [{ count } = { count: '0' }] = await db.sql<{ count: string }[]>`
      select count(*)::text as count from events where aggregate_id = ${control?.id ?? null}`;
    expect(count).toBe('2');
    // Only the owner turns it back on.
    await expect(
      db.transaction((scope) =>
        switchModuleIn(scope, {
          moduleKey: 'agent:researcher',
          on: true,
          actor: { type: 'system', id: 'fuse' },
          at: at(),
        }),
      ),
    ).rejects.toMatchObject({ code: 'owner_required' });
    await db.transaction((scope) =>
      switchModuleIn(scope, { moduleKey: 'agent:researcher', on: true, actor: OWNER, at: at() }),
    );
    await expect(runAgent(researcher, deps())).resolves.not.toBe('paused');
  });

  it('refuses a switch for a module that has none', async () => {
    await expect(
      db.transaction((scope) =>
        switchModuleIn(scope, { moduleKey: 'loop:spend-guard', on: false, actor: OWNER, at: at() }),
      ),
    ).rejects.toMatchObject({ code: 'invariant_violation' });
  });

  it('does not load a switched-off source', async () => {
    let fetches = 0;
    const connector: SourceConnector = {
      catalogKey: 'lemmy-world',
      fetch: () => {
        fetches += 1;
        return Promise.reject(new Error('must not be called'));
      },
    };
    await db.transaction((scope) =>
      switchModuleIn(scope, { moduleKey: 'source:lemmy-world', on: false, actor: OWNER, at: at() }),
    );
    const scheduler = createEvidenceScheduler({
      database: db,
      logger,
      connectors: [connector],
      ensureAccess: ensureAccessRequest,
      intervalMs: 60_000,
    });
    await scheduler.runOnce();
    expect(fetches).toBe(0);
    expect(await db.repositories.sources.getByCatalogKey('lemmy-world')).toBeUndefined();
  });
});

describe('the fuse and the watchdog (phase 41)', () => {
  it('switches an agent off after 3 failed runs and tells the owner once', async () => {
    const failing: AgentDefinition = {
      ...quiet('judges'),
      run: () => Promise.reject(new Error('broken')),
    };
    const scheduler = createAgentScheduler({
      database: db,
      logger,
      runtime,
      ensureAccess: ensureAccessRequest,
      agents: [
        { agent: failing, intervalMs: 60_000 },
        { agent: quiet('hypothesis-designer'), intervalMs: 60_000 },
      ],
    });
    for (let run = 0; run < 2; run += 1) {
      expect((await scheduler.runOnce()).get('judges')).toBe('failed');
    }
    expect(await db.modules.control('agent:judges')).toBeUndefined();
    expect((await scheduler.runOnce()).get('judges')).toBe('failed');
    expect(await db.modules.control('agent:judges')).toMatchObject({
      status: 'paused',
      reason: 'fuse: 3 сбоя подряд',
    });
    const after = await scheduler.runOnce();
    expect(after.get('judges')).toBe('paused');
    expect(after.get('hypothesis-designer')).toBe('idle');

    const sent: string[] = [];
    const watchdog = createServiceWatchdog({
      database: db,
      logger,
      deliver: (text) => {
        sent.push(text);
        return Promise.resolve();
      },
      version: 'dev',
      startedAtMs: Date.now(),
    });
    await expect(watchdog.runOnce()).resolves.toBe(1);
    await expect(watchdog.runOnce()).resolves.toBe(0);
    expect(sent).toEqual([
      '🟡 Предохранитель выключил модуль «Судьи» после 3 сбоев подряд.\nОстальные модули работают. Включить после ремонта — /modules.',
    ]);
    await db.transaction((scope) =>
      switchModuleIn(scope, { moduleKey: 'agent:judges', on: true, actor: OWNER, at: at() }),
    );
    await expect(watchdog.runOnce()).resolves.toBe(1);
    expect(sent[1]).toBe('🟢 Модуль «Судьи» снова включён.');
  });
});

describe('/modules (phase 41)', () => {
  it('shows every module and switches one with confirmation', async () => {
    const chat = ownerRouter({ logger, commands: center.commands, callbacks: center.callbacks });
    await chat.send('/modules');
    const view = chat.last()?.text ?? '';
    expect(view).toContain('🧩 Модули — 29: с выключателем 18');
    expect(view).toContain('Агенты');
    // Phase 44: the company base from Overture and the site robot, each with its switch.
    expect(view).toContain('Роботы');
    expect(chat.buttons()).toContain('mo:p:source:overture-places');
    expect(chat.buttons()).toContain('mo:p:robot:site-check');
    // Step 2b-4: the mailboxes in the system have their switch, too.
    expect(chat.buttons()).toContain('mo:p:robot:mailbox');
    expect(view).toContain('• Сторож трат · v1 · не выключается');
    expect(view).toContain('• Бот-пульт владельца · v1 · смотрит сторож (/status)');
    expect(chat.buttons()).toContain('mo:p:pulse:wikimedia-pageviews');
    expect(chat.buttons()).not.toContain('mo:p:loop:spend-guard');

    await chat.press('mo:p:pulse:wikimedia-pageviews');
    expect(chat.last()?.text).toContain('⏸ Выключить модуль «Просмотры Википедии»?');
    const yes = chat.buttons().find((data) => data.startsWith('mo:y:'));
    await chat.press(yes ?? expect.unreachable());
    expect(chat.last()).toMatchObject({
      edited: true,
      text: '⏸ Модуль «Просмотры Википедии» выключен. Остальные работают. Включить — /modules.',
    });
    expect(await db.modules.control('pulse:wikimedia-pageviews')).toMatchObject({
      status: 'paused',
    });
    // The same press again (Telegram retries a callback) changes nothing.
    await chat.press(yes ?? expect.unreachable());
    expect(chat.last()?.text).toContain('⌛ Подтверждение устарело.');

    await chat.send('/modules');
    expect(chat.last()?.text).toContain('⏸ Просмотры Википедии · v1 · выключен вами');
    expect(chat.buttons()).toContain('mo:r:pulse:wikimedia-pageviews');
    await chat.press('mo:r:pulse:wikimedia-pageviews');
    await chat.press(
      chat.buttons().find((data) => data.startsWith('mo:y:')) ?? expect.unreachable(),
    );
    expect(chat.last()?.text).toBe('▶️ Модуль «Просмотры Википедии» включён. Список — /modules.');
    expect(await db.modules.control('pulse:wikimedia-pageviews')).toMatchObject({
      status: 'running',
    });
  });
});
