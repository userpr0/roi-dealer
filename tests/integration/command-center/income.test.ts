import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandCenter, type CommandCenter } from '@roi-dealer/command-center';
import type { Database } from '@roi-dealer/database';
import { toTimestamp } from '@roi-dealer/domain';
import { createTestDatabase, type TestDatabase } from '../../support/database.js';
import { createCapturingLogger } from '../../support/logger.js';
import { ownerRouter } from '../../support/owner-router.js';

/*
 * /income (D-044) through the real router of the bot: the owner confirms, one revenue line without
 * an allocation is written once, and the month report counts it.
 */

let test: TestDatabase;
let db: Database;
let center: CommandCenter;
const { logger, records } = createCapturingLogger('bot');

const monthPayments = async (): Promise<number> => {
  const now = Date.now();
  const revenue = await db.economics.revenue({
    from: toTimestamp(new Date(now - 40 * 86_400_000)),
    to: toTimestamp(new Date(now + 60_000)),
  });
  return revenue.payments.amountCents;
};

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  center = createCommandCenter({ database: db, logger, deliverDigest: () => Promise.resolve() });
});

afterAll(async () => {
  await center.stopDigest();
  await test.drop();
});

describe('/income through the router of the bot (D-044)', () => {
  it('records a payment once after the owner confirms it', async () => {
    const chat = ownerRouter({ logger, commands: center.commands, callbacks: center.callbacks });
    const before = await monthPayments();
    await chat.send('/income 120 fiverr лендинг для кофейни');
    expect(chat.last()?.text).toContain('💰 Записать доход?');
    expect(chat.last()?.text).toContain('Fiverr · $120.00 · «лендинг для кофейни»');
    expect(await monthPayments()).toBe(before);
    const yes = chat.buttons().find((data) => data.startsWith('in:y:'));

    await chat.press(yes ?? expect.unreachable());
    expect(chat.last()).toMatchObject({
      edited: true,
      text: '💰 Записано: Fiverr $120.00. Месяц — /economics.',
    });
    expect(await monthPayments()).toBe(before + 12_000);

    // A repeated press (Telegram retries a callback) writes nothing new.
    await chat.press(yes ?? expect.unreachable());
    expect(chat.last()?.text).toContain('⌛ Подтверждение устарело.');
    expect(await monthPayments()).toBe(before + 12_000);

    const lines = await db.sql<{ description: string; experiment_id: string | null }[]>`
      select description, experiment_id from revenue_entries
       where description = 'Fiverr: лендинг для кофейни'`;
    expect(lines).toEqual([{ description: 'Fiverr: лендинг для кофейни', experiment_id: null }]);
    const events = await db.sql<{ actor_type: string }[]>`
      select actor_type from events where aggregate_type = 'revenue_entry'`;
    expect(events.map((event) => event.actor_type)).toContain('owner');
  });

  it('cancel records nothing, and client contacts are refused before any card', async () => {
    const chat = ownerRouter({ logger, commands: center.commands, callbacks: center.callbacks });
    const before = await monthPayments();
    await chat.send('/income 80 upwork бот для салона');
    const cancel = chat.buttons().find((data) => data.startsWith('in:n:'));
    await chat.press(cancel ?? expect.unreachable());
    expect(chat.last()?.text).toBe('Отменено. Ничего не записано.');

    await chat.send('/income 80 upwork бот для anna@salon.com');
    expect(chat.last()?.text).toContain('Без почты, телефонов и ссылок клиента');
    expect(chat.buttons()).toEqual([]);
    expect(await monthPayments()).toBe(before);
    expect(JSON.stringify(records)).not.toContain('anna@salon.com');
  });
});
