import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createCommandCenter,
  DNS_CANARY,
  LETTER_DOMAINS,
  OUTREACH_WRITER_ACTOR,
  OWNER_TODO_ITEMS,
  ownerActor,
  REPOSITORY_PAGE,
  systemTodoProbes,
  type CommandCenter,
  type TodoProbes,
} from '@roi-dealer/command-center';
import type { Database } from '@roi-dealer/database';
import { toTimestamp } from '@roi-dealer/domain';
import { SITE_ROBOT } from '@roi-dealer/outreach';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { MEMBER } from '../../support/domain.js';
import { createCapturingLogger } from '../../support/logger.js';
import { ownerRouter, ROUTER_OWNER_ID } from '../../support/owner-router.js';

/*
 * /todo (D-098) through the real router of the bot: the owner's open items with the checks the bot
 * runs itself, a manual mark only with confirmation as one owner command, the latest mark winning,
 * and the open items in the digest. The lookups are local fakes; one test reads a local server
 * with the real HTTP lookup.
 */

const OWNER = ownerActor(ROUTER_OWNER_ID);
const T0 = Date.parse('2026-12-24T08:00:00.000Z');
let clockMs = T0;

/** The list grows and shrinks (D-098): the tests take its length and numbers from the list. */
const TOTAL = OWNER_TODO_ITEMS.length;
const itemNumber = (key: string): string =>
  String(OWNER_TODO_ITEMS.findIndex((item) => item.key === key) + 1);

/** What the outside world answers; the tests change it. */
const world = { domains: [] as string[], repository: 200 };
const probes: TodoProbes = {
  nameServers: (domain) =>
    Promise.resolve(domain === DNS_CANARY || world.domains.includes(domain) ? ['ns.example'] : []),
  mailServers: () => Promise.resolve([]),
  texts: () => Promise.resolve([]),
  pageStatus: (url) => Promise.resolve(url === REPOSITORY_PAGE ? world.repository : 0),
};

let test: TestDatabase;
let db: Database;
let center: CommandCenter;
const { logger } = createCapturingLogger('bot');

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  center = createCommandCenter({
    database: db,
    logger,
    deliverDigest: () => Promise.resolve(),
    now: () => clockMs,
    resolveMx: (domain) => Promise.resolve([{ exchange: `mx.${domain}`, priority: 10 }]),
    todoProbes: probes,
  });
});

afterAll(async () => {
  await center.stopDigest();
  await test.drop();
});

const chat = () => ownerRouter({ logger, commands: center.commands, callbacks: center.callbacks });

describe('/todo through the bot (D-098)', () => {
  it('lists the items and marks one done only after confirmation, and back', async () => {
    const owner = chat();
    await owner.send('/todo');
    const list = owner.last()?.text ?? '';
    expect(list).toContain(`📌 Ваши дела: открыто ${String(TOTAL)} из ${String(TOTAL)}`);
    expect(list).toContain('1. ❌ Купить 4 домена писем');
    expect(list).toContain('куплено 0 из 4');
    expect(list).toContain('репозиторий открыт всем');

    await owner.press('td:d:payoneer');
    expect(owner.last()?.text).toContain('✅ Отметить сделанным: «Payoneer:');
    expect(await db.todo.marks()).toEqual(new Map());
    await owner.press(owner.buttons().find((data) => data.startsWith('td:n:')) ?? '');
    expect(owner.last()?.text).toBe('Отменено. Ничего не изменилось.');
    expect(await db.todo.marks()).toEqual(new Map());

    await owner.press('td:d:payoneer');
    await owner.press(owner.buttons().find((data) => data.startsWith('td:y:')) ?? '');
    expect(owner.last()?.text).toBe('✅ Отмечено сделанным: Payoneer. Список — /todo.');
    expect((await db.todo.marks()).get('payoneer')?.done).toBe(true);

    await owner.send('/todo');
    expect(owner.last()?.text).toContain(
      `📌 Ваши дела: открыто ${String(TOTAL - 1)} из ${String(TOTAL)}`,
    );
    expect(owner.last()?.text).toContain(`${itemNumber('payoneer')}. Payoneer — отмечено 24.12`);
    expect(owner.buttons()).toContain('td:u:payoneer');

    clockMs += 60_000;
    await owner.press('td:u:payoneer');
    await owner.press(owner.buttons().find((data) => data.startsWith('td:y:')) ?? '');
    expect(owner.last()?.text).toBe('↩️ Снова открыто: Payoneer. Список — /todo.');
    expect((await db.todo.marks()).get('payoneer')?.done).toBe(false);
  });

  it('refuses to mark an item the bot checks itself, and a stale confirmation', async () => {
    const owner = chat();
    // Only a short answer on the button: no question, nothing to confirm.
    await owner.press('td:d:site');
    expect(owner.messages).toEqual([]);
    await owner.press('td:y:0123456789abcdef');
    expect(owner.last()?.text).toBe('⌛ Подтверждение устарело. Повторите /todo.');

    await owner.press('td:d:lawyer');
    clockMs += 11 * 60_000;
    await owner.press(owner.buttons().find((data) => data.startsWith('td:y:')) ?? '');
    expect(owner.last()?.text).toBe('⌛ Подтверждение устарело. Повторите /todo.');
    expect((await db.todo.marks()).has('lawyer')).toBe(false);
  });

  it('sees the domains, the accesses, the signature and the mailbox as they appear', async () => {
    const owner = chat();
    world.domains = [...LETTER_DOMAINS];
    world.repository = 404;
    await registerPrincipal(db, SITE_ROBOT);
    await registerPrincipal(db, OUTREACH_WRITER_ACTOR);

    await owner.send('/todo');
    let list = owner.last()?.text ?? '';
    expect(list).toContain('1. Домены писем — проверено ботом');
    expect(list).toContain(`${itemNumber('repo-private')}. Закрыть репозиторий — проверено ботом`);
    expect(list).toContain('адрес ❓ · робот ✅ · черновики ✅');
    expect(list).toContain('подпись ❌ · ящик ❌');

    await owner.send(
      [
        '/signature',
        'Name: John Smith',
        'Role: Web consultant',
        'Company: AI Zone',
        'Address: 123 Main St, Suite 4, Tampa, FL 33602',
        'Site: aizone.pro',
      ].join('\n'),
    );
    await owner.press(owner.buttons()[0] ?? expect.unreachable());
    await owner.send('/mailbox add me@aizonehq.com');
    await owner.press(owner.buttons()[0] ?? expect.unreachable());
    expect(await db.todo.ownerSetup()).toEqual({
      signature: true,
      activeMailboxes: 1,
      connectedMailboxes: 0,
    });

    await owner.send('/todo');
    list = owner.last()?.text ?? '';
    expect(list).toContain('7. Подпись и ящик в боте — проверено ботом');
  });

  it('puts the open items into the digest', async () => {
    const owner = chat();
    await owner.send('/digest');
    expect(owner.last()?.text).toMatch(/📌 Ваши дела: открыто \d+ · сейчас: .+ → \/todo/);
  });
});

describe('the marks of the owner’s items in the database (D-098)', () => {
  it('lets only the owner mark, and the latest mark wins', async () => {
    const at = (minutes: number) => toTimestamp(new Date(T0 + minutes * 60_000));
    await expect(db.todo.mark('hetzner', true, MEMBER, at(1))).rejects.toMatchObject({
      code: 'permission_denied',
    });
    await db.todo.mark('hetzner', true, OWNER, at(2));
    await db.todo.mark('hetzner', false, OWNER, at(3));
    await db.todo.mark('hetzner', true, OWNER, at(4));
    expect((await db.todo.marks()).get('hetzner')).toEqual({ done: true, markedAt: at(4) });
    await expect(db.todo.mark('Not a key!', true, OWNER, at(5))).rejects.toThrow();
  });
});

describe('the real page lookup of /todo (D-098)', () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createServer((request, response) => {
      response.statusCode = request.url === '/missing' ? 404 : 200;
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('answers the status of a page', async () => {
    const real = systemTodoProbes();
    expect(await real.pageStatus(`${base}/`)).toBe(200);
    expect(await real.pageStatus(`${base}/missing`)).toBe(404);
  });
});
