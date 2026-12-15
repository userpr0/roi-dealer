import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandCenter, type CommandCenter } from '@roi-dealer/command-center';
import { emailHash, type Database } from '@roi-dealer/database';
import { purgeExpiredContacts } from '@roi-dealer/crm';
import { toTimestamp } from '@roi-dealer/domain';
import { createTestDatabase, type TestDatabase } from '../../support/database.js';
import { OWNER } from '../../support/domain.js';
import { createCapturingLogger } from '../../support/logger.js';
import { ownerRouter } from '../../support/owner-router.js';

/*
 * Agency clients (phase 20c, ADR-0020) through the real router of the bot and PostgreSQL: the
 * client is a code, the contact lives apart and is deleted for real, refusals stay as a hash.
 */

let test: TestDatabase;
let db: Database;
let center: CommandCenter;
const { logger, records } = createCapturingLogger('bot');

const FORM = [
  '/client',
  'Вертикаль: AI-инструменты и деньги малого бизнеса',
  'Страна: US',
  'Канал: fiverr',
  'Бизнес: Joe’s Coffee',
  'Почта: joe@joescoffee.com',
  'Заказ: https://www.fiverr.com/orders/FO123',
].join('\n');

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  center = createCommandCenter({ database: db, logger, deliverDigest: () => Promise.resolve() });
});

afterAll(async () => {
  await center.stopDigest();
  await test.drop();
});

const chat = () => ownerRouter({ logger, commands: center.commands, callbacks: center.callbacks });

describe('agency clients through the router of the bot (phase 20c)', () => {
  it('adds a client with its contact apart; the card, events and logs hold only the code', async () => {
    const owner = chat();
    await owner.send(FORM);
    expect(owner.last()?.text).toContain('👥 Новый клиент');
    expect(owner.last()?.text).not.toContain('joe@');
    await owner.press(
      owner.buttons().find((data) => data.startsWith('cl:y:')) ?? expect.unreachable(),
    );
    expect(owner.last()?.text).toBe('👥 Записан клиент C-0001. Список — /clients.');

    const client = await db.repositories.clients.getByCode('C-0001');
    expect(client).toMatchObject({ status: 'prospect', market: 'US', channel: 'fiverr' });
    expect(await db.clients.contact(client?.id ?? expect.unreachable(), OWNER)).toMatchObject({
      email: 'joe@joescoffee.com',
      source: 'platform',
    });
    const events = await db.sql<{ payload: unknown }[]>`
      select payload from events where aggregate_type in ('client', 'engagement')`;
    expect(JSON.stringify(events)).not.toMatch(/joe|Coffee|FO123/);
    expect(JSON.stringify(records)).not.toMatch(/joe@|Coffee|FO123/);
  });

  it('moves the client, records work and money, and shows them in /clients', async () => {
    const owner = chat();
    await owner.send('/clients');
    expect(owner.last()?.text).toContain('C-0001 · AI-инструменты');
    const won = owner.buttons().find((data) => data.startsWith('cl:s:') && data.endsWith(':w'));
    await owner.press(won ?? expect.unreachable());
    await owner.press(
      owner.buttons().find((data) => data.startsWith('cl:y:')) ?? expect.unreachable(),
    );
    expect(owner.last()?.text).toContain('C-0001: сделка');

    await owner.send('/work C-0001 450 лендинг и автоответы');
    await owner.press(
      owner.buttons().find((data) => data.startsWith('cl:y:')) ?? expect.unreachable(),
    );
    expect(owner.last()?.text).toBe('🧾 Работа записана: $450.00.');
    await owner.send('/work C-0001');
    const start = owner.buttons().find((data) => data.startsWith('cl:w:') && data.endsWith(':a'));
    await owner.press(start ?? expect.unreachable());
    await owner.press(
      owner.buttons().find((data) => data.startsWith('cl:y:')) ?? expect.unreachable(),
    );
    expect(owner.last()?.text).toBe('🧾 Работа: в работе.');

    await owner.send('/income 450 fiverr C-0001 лендинг');
    expect(owner.last()?.text).toContain('Fiverr · C-0001 · $450.00');
    await owner.press(
      owner.buttons().find((data) => data.startsWith('in:y:')) ?? expect.unreachable(),
    );
    const [line] = await db.sql<{ client_id: string | null }[]>`
      select client_id from revenue_entries where description = 'Fiverr: лендинг'`;
    expect(line?.client_id).toBe((await db.repositories.clients.getByCode('C-0001'))?.id);

    await owner.send('/clients');
    expect(owner.last()?.text).toContain('Оплаты за месяц: $450.00 — C-0001 $450.00');
    await owner.send('/income 10 fiverr C-0999 тест');
    expect(owner.last()?.text).toBe('Клиента C-0999 нет. Список — /clients.');
  });

  it('a refusal loses the client, deletes the contact and keeps only the hash', async () => {
    const owner = chat();
    await owner.send(FORM.replace('joe@joescoffee.com', 'ann@bakery.com'));
    await owner.press(
      owner.buttons().find((data) => data.startsWith('cl:y:')) ?? expect.unreachable(),
    );
    const client = await db.repositories.clients.getByCode('C-0002');
    await owner.send('/clients');
    const refuse = owner.buttons().find((data) => data === `cl:r:${client?.id ?? ''}:1`);
    await owner.press(refuse ?? expect.unreachable());
    await owner.press(
      owner.buttons().find((data) => data.startsWith('cl:y:')) ?? expect.unreachable(),
    );
    expect(owner.last()?.text).toContain('🚫 C-0002: отказ записан');

    expect((await db.repositories.clients.getByCode('C-0002'))?.status).toBe('lost');
    expect(await db.clients.contact(client?.id ?? expect.unreachable(), OWNER)).toBeUndefined();
    expect(await db.clients.refused('ANN@bakery.com ', OWNER)).toBe(true);
    const stored = await db.sql`select email_sha256 from do_not_contact`;
    expect(JSON.stringify(stored)).toContain(emailHash('ann@bakery.com'));
    expect(JSON.stringify(stored)).not.toContain('bakery');
    await expect(db.sql`delete from do_not_contact`).rejects.toThrow();
  });

  it('«удалить контакт» asks first, then deletes the contact for real', async () => {
    const owner = chat();
    await owner.send(FORM.replace('joe@joescoffee.com', 'kim@studio.com'));
    await owner.press(
      owner.buttons().find((data) => data.startsWith('cl:y:')) ?? expect.unreachable(),
    );
    const client = await db.repositories.clients.getByCode('C-0003');
    const id = client?.id ?? expect.unreachable();
    await owner.press(`cl:c:${id}`);
    expect(owner.last()?.text).toContain('почта: kim@studio.com');
    await owner.press(owner.buttons()[0] ?? expect.unreachable());
    expect(owner.last()?.text).toContain('🗑 Удалить контакт C-0003?');
    expect(await db.clients.contact(id, OWNER)).toBeDefined();
    await owner.press(
      owner.buttons().find((data) => data.startsWith('cl:y:')) ?? expect.unreachable(),
    );
    expect(owner.last()?.text).toBe('🗑 Контакт клиента удалён.');
    expect(await db.clients.contact(id, OWNER)).toBeUndefined();
  });

  it('/forget deletes the client contact and blocks the email', async () => {
    const owner = chat();
    await owner.send('/forget joe@joescoffee.com');
    await owner.press(
      owner.buttons().find((data) => data.startsWith('fg:y:')) ?? expect.unreachable(),
    );
    const client = await db.repositories.clients.getByCode('C-0001');
    expect(await db.clients.contact(client?.id ?? expect.unreachable(), OWNER)).toBeUndefined();
    expect(await db.clients.refused('joe@joescoffee.com', OWNER)).toBe(true);
  });

  it('the retention period deletes contacts of lost clients after 12 months (D-063)', async () => {
    const owner = chat();
    await owner.send(FORM.replace('joe@joescoffee.com', 'sam@shop.com'));
    await owner.press(
      owner.buttons().find((data) => data.startsWith('cl:y:')) ?? expect.unreachable(),
    );
    const client = await db.repositories.clients.getByCode('C-0004');
    await owner.send('/clients');
    const lose = owner.buttons().find((data) => data === `cl:s:${client?.id ?? ''}:1:l`);
    await owner.press(lose ?? expect.unreachable());
    await owner.press(
      owner.buttons().find((data) => data.startsWith('cl:y:')) ?? expect.unreachable(),
    );
    const id = client?.id ?? expect.unreachable();

    await purgeExpiredContacts({ database: db, logger, now: () => Date.now() + 355 * 86_400_000 });
    expect(await db.clients.contact(id, OWNER)).toBeDefined();
    await purgeExpiredContacts({ database: db, logger, now: () => Date.now() + 366 * 86_400_000 });
    expect(await db.clients.contact(id, OWNER)).toBeUndefined();
  });

  it('the database keeps agents out and names off the client row', async () => {
    const at = toTimestamp(new Date());
    await expect(
      db.sql`insert into clients (id, code, vertical, market, channel, status, created_at,
        created_by_type, created_by_id, updated_at, version)
        values (gen_random_uuid(), 'C-9001', 'x', 'US', 'fiverr', 'prospect', ${at}, 'agent', 'a',
        ${at}, 1)`,
    ).rejects.toThrow();
    await expect(
      db.sql`insert into clients (id, code, vertical, market, channel, status, created_at,
        created_by_type, created_by_id, updated_at, version)
        values (gen_random_uuid(), 'Joe Coffee', 'x', 'US', 'fiverr', 'prospect', ${at}, 'owner',
        'o', ${at}, 1)`,
    ).rejects.toThrow();
  });
});
