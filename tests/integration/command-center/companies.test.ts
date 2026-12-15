import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCommandCenter, type CommandCenter } from '@roi-dealer/command-center';
import type { Database } from '@roi-dealer/database';
import {
  approvePrincipal,
  companyCode,
  companyIdSchema,
  createCompany,
  toTimestamp,
  type CompanyId,
} from '@roi-dealer/domain';
import { SITE_CHECK_ACCESS, SITE_ROBOT, SITE_ROBOT_VERSION } from '@roi-dealer/outreach';
import { ensureAccessRequest } from '@roi-dealer/command-center';
import { uuidv7 } from '@roi-dealer/shared';
import { createTestDatabase, type TestDatabase } from '../../support/database.js';
import { OWNER } from '../../support/domain.js';
import { createCapturingLogger } from '../../support/logger.js';
import { ownerRouter } from '../../support/owner-router.js';

/*
 * /companies (phase 44 part 1) through the real router of the bot: numbers and codes, the
 * contact only behind its button, which the access log records.
 */

let test: TestDatabase;
let db: Database;
let center: CommandCenter;
const { logger, records } = createCapturingLogger('bot');
const at = toTimestamp(new Date());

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

async function company(
  niche: 'roofing' | 'hvac',
  record: string,
  findings: { code: 'no_booking' | 'not_mobile' | 'missing_alt'; count?: number }[] | undefined,
): Promise<CompanyId> {
  const id = companyIdSchema.parse(uuidv7());
  await db.transaction(async (scope) => {
    await scope.repositories.companies.insert(
      createCompany(
        {
          code: companyCode(await scope.repositories.companies.nextNumber()),
          niche,
          area: 'tampa-fl',
          source: 'manual',
          sourceRecord: record,
        },
        { id, actor: OWNER, at },
      ),
    );
    await scope.companies.saveContact(
      {
        companyId: id,
        business: `Sunny ${record}`,
        site: `https://${record}.example/`,
        phone: '+18135550101',
        email: `info@${record}.example`,
        emailSource: 'open_data',
      },
      OWNER,
      at,
    );
  });
  if (findings !== undefined) {
    await db.companies.recordCheck(
      { companyId: id, checkedAt: at, robotVersion: SITE_ROBOT_VERSION, pages: 2, findings },
      SITE_ROBOT,
    );
  }
  return id;
}

describe('/companies (phase 44 part 1)', () => {
  it('says the base is empty before the collector runs', async () => {
    const owner = chat();
    await owner.send('/companies');
    expect(owner.last()?.text).toContain('🏢 База писем пуста.');
  });

  it('shows the base in numbers and a card by code, the contact only on its button', async () => {
    const { principal } = await ensureAccessRequest(db, SITE_CHECK_ACCESS, { at });
    await db.repositories.principals.update(
      approvePrincipal(principal, { actor: OWNER, at }),
      OWNER,
    );
    await company('roofing', 'roof-a', [{ code: 'no_booking' }, { code: 'missing_alt', count: 3 }]);
    await company('roofing', 'roof-b', [{ code: 'no_booking' }]);
    await company('roofing', 'roof-c', undefined);
    await company('hvac', 'hvac-a', [{ code: 'not_mobile' }]);

    const owner = chat();
    await owner.send('/companies');
    const text = owner.last()?.text ?? '';
    expect(text).toContain('🏢 База писем: 4 компаний');
    expect(text).toContain('• кровля · Tampa, FL: 3 — найдена 3');
    expect(text).toContain('проверено 2: нет записи онлайн 100 %, картинки без подписи 50 %');
    expect(text).toContain('• отопление и кондиционеры · Tampa, FL: 1 — найдена 1');
    expect(text).not.toMatch(/Sunny|example|555|@/);

    await owner.send('/companies p-000001');
    const card = owner.last()?.text ?? '';
    expect(card).toContain('🏢 P-000001: кровля · Tampa, FL');
    expect(card).toContain('Статус: найдена');
    expect(card).toContain('страниц 2: нет записи онлайн, картинки без подписи (3)');
    expect(card).not.toMatch(/Sunny|example|555|@/);

    await owner.press(
      owner.buttons().find((data) => data.startsWith('pb:c:')) ?? expect.unreachable(),
    );
    expect(owner.last()?.text).toBe(
      [
        '👤 P-000001',
        'бизнес: Sunny roof-a',
        'сайт: https://roof-a.example/',
        'телефон: +18135550101',
        'почта: info@roof-a.example',
      ].join('\n'),
    );
    const views = await db.sql<{ permission: string }[]>`
      select permission from access_log where permission = 'company.contacts'`;
    expect(views.length).toBeGreaterThan(0);
    expect(JSON.stringify(records)).not.toMatch(/Sunny|roof-a\.example|@/);
  });

  it('explains a wrong or unknown code', async () => {
    const owner = chat();
    await owner.send('/companies 42');
    expect(owner.last()?.text).toBe('Код компании — P и шесть цифр, например /companies P-000001.');
    await owner.send('/companies P-999999');
    expect(owner.last()?.text).toBe('Компании P-999999 нет в базе.');
  });
});
