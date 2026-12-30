import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MAILBOX_CALLBACK_PATH, toTimestamp } from '@roi-dealer/domain';
import { createTestDatabase, type TestDatabase } from '../../support/database.js';
import { MEMBER, SYSTEM } from '../../support/domain.js';
import { addMailbox } from '../../support/letters.js';
import { startService, type ServiceProcess } from '../../support/service-process.js';

describe('api process', () => {
  let service: ServiceProcess;
  let baseUrl: string;

  beforeAll(async () => {
    service = startService('apps/api/src/main.ts', {
      NODE_ENV: 'test',
      LOG_LEVEL: 'info',
      API_HOST: '127.0.0.1',
      API_PORT: '0',
    });
    const listening = await service.waitForLog((line) => line['message'] === 'api listening');
    baseUrl = `http://127.0.0.1:${String(listening['port'])}`;
  });

  afterAll(() => {
    service.kill();
  });

  it('starts and answers GET /health', async () => {
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ status: 'ok', service: 'api' });
  });

  it('shuts down gracefully on SIGTERM with exit code 0', async () => {
    service.child.kill('SIGTERM');

    await expect(service.waitForExit()).resolves.toEqual({ code: 0, signal: null });
    const messages = service.logs.map((line) => line['message']);
    expect(messages).toEqual(
      expect.arrayContaining([
        'shutdown signal received',
        'shutdown hook completed',
        'shutdown completed',
      ]),
    );
  });

  it('writes only structured JSON logs to stdout', () => {
    expect(service.logs.length).toBeGreaterThan(0);
    for (const line of service.logs) {
      expect(line).toMatchObject({
        timestamp: expect.any(String) as unknown,
        level: expect.any(String) as unknown,
        service: 'api',
        message: expect.any(String) as unknown,
      });
    }
    expect(service.stderr()).toBe('');
  });
});

describe('api process with invalid configuration', () => {
  it('exits with code 1 and names the invalid key', async () => {
    const service = startService('apps/api/src/main.ts', { API_PORT: 'not-a-port' });

    await expect(service.waitForExit()).resolves.toMatchObject({ code: 1 });
    const fatal = service.logs.find((line) => line['level'] === 'fatal');
    expect(fatal?.['message']).toBe('api failed to start');
    expect(JSON.stringify(fatal)).toContain('API_PORT');
    expect(JSON.stringify(fatal)).not.toContain('not-a-port');
  });
});

describe('api process with a database', () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase();
  });

  afterAll(async () => {
    await database.drop();
  });

  async function healthOf(
    databaseUrl: string,
    waitFor?: string,
  ): Promise<{ status: number; body: unknown; logs: readonly unknown[] }> {
    const service = startService('apps/api/src/main.ts', {
      NODE_ENV: 'test',
      API_HOST: '127.0.0.1',
      API_PORT: '0',
      DATABASE_URL: databaseUrl,
      DATABASE_CONNECT_TIMEOUT_SECONDS: '1',
    });
    try {
      const listening = await service.waitForLog((line) => line['message'] === 'api listening');
      const response = await fetch(`http://127.0.0.1:${String(listening['port'])}/health`);
      const body: unknown = await response.json();
      if (waitFor !== undefined) await service.waitForLog((line) => line['message'] === waitFor);
      service.child.kill('SIGTERM');
      await expect(service.waitForExit()).resolves.toEqual({ code: 0, signal: null });
      expect(JSON.stringify(service.logs)).not.toContain('roi_dealer_dev_only');
      return { status: response.status, body, logs: service.logs };
    } finally {
      service.kill();
    }
  }

  it('reports the database check in GET /health', async () => {
    const result = await healthOf(database.url, 'page counter access');
    expect(result).toMatchObject({
      status: 200,
      body: { status: 'ok', service: 'api', checks: { database: { status: 'ok' } } },
    });
    // The page counter asks the owner for access in /decisions (PHASE 21).
    expect(result.logs).toContainEqual(
      expect.objectContaining({ message: 'page counter access', state: 'requested' }),
    );
    const [request] = await database.database.repositories.approvalRequests.listByStatus('pending');
    expect(request?.title).toBe('Доступ: Сайт тестов');
    // The watchdog's mark (13c): what the api serves, switches only.
    await vi.waitFor(async () => {
      expect(await database.database.services.heartbeats()).toEqual([
        expect.objectContaining({
          service: 'api',
          version: 'dev',
          setup: { panel: false, form: false, payments: false },
        }),
      ]);
    });
  });

  it('keeps the whole code of a sign-in for the worker, once, and logs none of it', async () => {
    const db = database.database;
    const at = toTimestamp(new Date());
    const mailbox = await addMailbox(db, MEMBER, at);
    const state = 'the-one-time-state-of-this-link';
    const code = `4/${'x'.repeat(400)}`;
    const stateSha256 = createHash('sha256').update(state).digest('hex');
    await db.mailboxes.askSignIn(mailbox.id, MEMBER, at);
    await db.mailboxes.linkSignIn(
      mailbox.id,
      { url: 'https://google.example', stateSha256 },
      SYSTEM,
    );
    const service = startService('apps/api/src/main.ts', {
      NODE_ENV: 'test',
      API_HOST: '127.0.0.1',
      API_PORT: '0',
      DATABASE_URL: database.url,
    });
    try {
      const listening = await service.waitForLog((line) => line['message'] === 'api listening');
      const url = new URL(MAILBOX_CALLBACK_PATH, `http://127.0.0.1:${String(listening['port'])}`);
      url.search = new URLSearchParams({ state, code, scope: 'x' }).toString();
      const first = await fetch(url);
      expect(first.status).toBe(200);
      expect(first.headers.get('content-security-policy')).toContain("default-src 'none'");
      const page = await first.text();
      expect(page).toContain('<html lang="ru">');
      expect(page).toContain('Готово, вернитесь в бот');
      expect(await db.mailboxes.signIns(SYSTEM)).toEqual([
        expect.objectContaining({ status: 'returned', code }),
      ]);
      const again = await fetch(url);
      expect(again.status).toBe(410);
      expect(await again.text()).toContain('Ссылка больше не действует');
      await service.waitForLog((line) => line['path'] === MAILBOX_CALLBACK_PATH);
      const logged = JSON.stringify(service.logs) + service.stderr();
      expect(logged).not.toContain(state);
      expect(logged).not.toContain('xxxx');
    } finally {
      service.kill();
    }
  });

  it('answers 503 when the database is unreachable', async () => {
    const unreachable = 'postgresql://roi_dealer:roi_dealer_dev_only@127.0.0.1:1/roi_dealer_dev';
    await expect(healthOf(unreachable)).resolves.toMatchObject({
      status: 503,
      body: { status: 'down', checks: { database: { status: 'down' } } },
    });
  });
});
