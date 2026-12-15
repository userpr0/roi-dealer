import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Database } from '@roi-dealer/database';
import {
  companyCode,
  companyIdSchema,
  createCompany,
  moveCompany,
  toTimestamp,
  type Actor,
  type Company,
} from '@roi-dealer/domain';
import { uuidv7 } from '@roi-dealer/shared';
import {
  createTestDatabase,
  registerPrincipal,
  type TestDatabase,
} from '../../support/database.js';
import { AGENT, MEMBER, OWNER, SYSTEM } from '../../support/domain.js';

const OPEN_DATA: Actor = { type: 'integration', id: 'source:overture-places' };
const ROBOT: Actor = { type: 'integration', id: 'robot:site-check' };
const DAY_MS = 86_400_000;
const T0 = Date.parse('2027-01-10T10:00:00.000Z');
const day = (n: number) => toTimestamp(new Date(T0 + n * DAY_MS));

let test: TestDatabase;
let db: Database;

async function addCompany(
  record: string,
  niche = 'house-cleaning',
  area = 'tampa-fl',
): Promise<Company> {
  const company = createCompany(
    {
      code: companyCode(await db.repositories.companies.nextNumber()),
      niche: niche as Company['niche'],
      area: area as Company['area'],
      source: 'overture-places',
      sourceRecord: record,
    },
    { id: companyIdSchema.parse(uuidv7()), actor: OPEN_DATA, at: day(0) },
  );
  await db.repositories.companies.insert(company);
  return company;
}

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  await registerPrincipal(db, OPEN_DATA);
  await registerPrincipal(db, ROBOT);
});

afterAll(async () => {
  await test.drop();
});

describe('the outreach base (phase 44)', () => {
  it('adds a company once per source record, with codes in order', async () => {
    const first = await addCompany('rec-1');
    expect(first.code).toBe('P-000001');
    expect(
      (await db.repositories.companies.getBySourceRecord('overture-places', 'rec-1'))?.id,
    ).toBe(first.id);
    await expect(addCompany('rec-1')).rejects.toThrow();
    expect((await addCompany('rec-2')).code).toBe('P-000002');
  });

  it('keeps contacts apart, never an address that refused, and erases them for real', async () => {
    const company = await addCompany('rec-3');
    await db.clients.refuse('stop@refused.com', OWNER, day(0));
    await db.companies.saveContact(
      {
        companyId: company.id,
        business: 'Sunny Cleaning LLC',
        site: 'https://sunnyclean.com',
        phone: '+18135550100',
        email: 'stop@refused.com',
        emailSource: 'open_data',
      },
      OPEN_DATA,
      day(0),
    );
    expect(await db.companies.contact(company.id, MEMBER)).toEqual({
      companyId: company.id,
      business: 'Sunny Cleaning LLC',
      site: 'https://sunnyclean.com',
      phone: '+18135550100',
    });
    await db.companies.saveContact(
      {
        companyId: company.id,
        site: 'https://sunnyclean.com',
        email: 'Hello@SunnyClean.com',
        emailSource: 'site',
      },
      OPEN_DATA,
      day(1),
    );
    expect((await db.companies.contact(company.id, OWNER))?.email).toBe('hello@sunnyclean.com');
    await expect(db.companies.contact(company.id, AGENT)).rejects.toThrow(
      'may not company.contacts',
    );
    expect(await db.companies.forgetEmail('HELLO@sunnyclean.com', OWNER)).toBe(1);
    expect(await db.companies.contact(company.id, OWNER)).toBeUndefined();
    expect(await db.companies.eraseContact(company.id, OWNER)).toBe(false);
  });

  it('records what the robot found and lists companies due for a check', async () => {
    const company = await addCompany('rec-4');
    await db.companies.saveContact(
      { companyId: company.id, site: 'https://old-roof.com' },
      OPEN_DATA,
      day(0),
    );
    const due = await db.companies.dueForCheck(day(1), 100, ROBOT);
    expect(due.map((item) => item.code)).toContain(company.code);
    expect(due.find((item) => item.code === company.code)?.site).toBe('https://old-roof.com');
    await db.companies.recordCheck(
      {
        companyId: company.id,
        checkedAt: day(1),
        robotVersion: '1.0',
        pages: 2,
        findings: [{ code: 'not_mobile' }, { code: 'missing_alt', count: 3 }],
      },
      ROBOT,
    );
    await db.repositories.companies.update(
      moveCompany(company, 'checked', { actor: ROBOT, at: day(1) }),
      ROBOT,
    );
    expect((await db.companies.lastCheck(company.id, OWNER))?.findings).toEqual([
      { code: 'not_mobile' },
      { code: 'missing_alt', count: 3 },
    ]);
    expect(
      (await db.companies.dueForCheck(day(20), 100, ROBOT)).map((item) => item.code),
    ).not.toContain(company.code);
    expect(
      (await db.companies.dueForCheck(day(32), 100, ROBOT)).map((item) => item.code),
    ).toContain(company.code);
    await expect(
      db.companies.recordCheck(
        { companyId: company.id, checkedAt: day(2), robotVersion: '1.0', pages: 0, findings: [] },
        AGENT,
      ),
    ).rejects.toThrow('may not company.write');
  });

  it('counts companies and finding shares with numbers only', async () => {
    const counts = await db.companies.counts(OWNER);
    expect(counts.find((row) => row.status === 'checked')?.count).toBe(1);
    const shares = await db.companies.findingShares(OWNER);
    expect(shares).toContainEqual({
      niche: 'house-cleaning',
      area: 'tampa-fl',
      code: 'not_mobile',
      count: 1,
      checked: 1,
    });
  });

  it('erases contacts after the retention and of companies that refused', async () => {
    const quiet = await addCompany('rec-5');
    await db.companies.saveContact(
      { companyId: quiet.id, site: 'https://quiet.com' },
      OPEN_DATA,
      day(0),
    );
    const refusing = await addCompany('rec-6');
    await db.companies.saveContact(
      { companyId: refusing.id, site: 'https://no.com' },
      OPEN_DATA,
      day(0),
    );
    await db.repositories.companies.update(
      moveCompany(refusing, 'do_not_contact', { actor: SYSTEM, at: day(1) }),
      SYSTEM,
    );
    expect(await db.companies.purgeContacts(day(30), SYSTEM)).toBeGreaterThanOrEqual(1);
    expect(await db.companies.contact(refusing.id, OWNER)).toBeUndefined();
    expect(await db.companies.contact(quiet.id, OWNER)).toBeDefined();
    expect(await db.companies.purgeContacts(day(400), SYSTEM)).toBeGreaterThanOrEqual(1);
    expect(await db.companies.contact(quiet.id, OWNER)).toBeUndefined();
  });

  it('writes no names, sites or emails into the event history', async () => {
    const rows = await db.sql<{ payload: unknown }[]>`
      select payload from events where aggregate_type = 'company'
    `;
    expect(rows.length).toBeGreaterThan(0);
    const text = JSON.stringify(rows.map((row) => row.payload));
    expect(text).not.toMatch(/sunny|@|https?:/i);
  });
});
