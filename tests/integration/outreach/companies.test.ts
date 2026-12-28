import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ensureAccessRequest } from '@roi-dealer/command-center';
import type { Database } from '@roi-dealer/database';
import {
  approvePrincipal,
  AUTOMATION_CONTROL_ID,
  pauseSystem,
  resumeSystem,
  toTimestamp,
  type Actor,
} from '@roi-dealer/domain';
import { SOURCE_CATALOG, type CatalogEntry } from '@roi-dealer/evidence';
import { switchModuleIn } from '@roi-dealer/modules';
import {
  collectCompanies,
  createCompanyCollector,
  OVERTURE_MODULE_KEY,
  OVERTURE_PLACES_CATALOG_KEY,
} from '@roi-dealer/outreach';
import { OWNER } from '../../support/domain.js';
import { createTestDatabase, type TestDatabase } from '../../support/database.js';
import { FAKE_RELEASE, startFakeOverture, type FakeOverture } from '../../support/fake-overture.js';
import { createCapturingLogger } from '../../support/logger.js';

const NOW = Date.parse('2026-12-15T09:00:00Z');
const OVERTURE: Actor = { type: 'integration', id: `source:${OVERTURE_PLACES_CATALOG_KEY}` };

let test: TestDatabase;
let db: Database;
let fake: FakeOverture;
const { logger, records } = createCapturingLogger('worker');

beforeAll(async () => {
  test = await createTestDatabase();
  db = test.database;
  fake = await startFakeOverture();
});

afterAll(async () => {
  await fake.close();
  await test.drop();
});

beforeEach(() => {
  fake.failWith(undefined);
});

function catalog(maxItemsPerRun?: number): CatalogEntry[] {
  return SOURCE_CATALOG.map((entry) =>
    entry.key === OVERTURE_PLACES_CATALOG_KEY && maxItemsPerRun !== undefined
      ? { ...entry, limits: { ...entry.limits, maxItemsPerRun } }
      : entry,
  );
}

const deps = (maxItemsPerRun?: number) => ({
  database: db,
  logger,
  now: () => NOW,
  catalog: catalog(maxItemsPerRun),
  overture: { bucket: fake.bucket },
});

async function grant(): Promise<void> {
  const principal = await db.repositories.principals.getByActor(OVERTURE);
  if (principal === undefined) throw new Error('Overture did not ask for access');
  await db.repositories.principals.update(
    approvePrincipal(principal, { actor: OWNER, at: toTimestamp(new Date(NOW)) }),
    OWNER,
  );
}

async function companyOf(record: string) {
  return db.repositories.companies.getBySourceRecord(OVERTURE_PLACES_CATALOG_KEY, record);
}

describe('the company base from Overture (phase 44 part 1)', () => {
  it('asks the owner for access first and reads nothing without it', async () => {
    const collector = createCompanyCollector({
      ...deps(),
      ensureAccess: ensureAccessRequest,
      intervalMs: 60_000,
    });
    await collector.runOnce();
    const principal = await db.repositories.principals.getByActor(OVERTURE);
    expect(principal?.status).toBe('pending');
    expect(
      await db.repositories.sources.getByCatalogKey(OVERTURE_PLACES_CATALOG_KEY),
    ).toMatchObject({ status: 'active', kind: 'dataset' });
    expect(fake.requests).toEqual([]);
    await expect(collectCompanies(deps())).resolves.toEqual({
      status: 'skipped',
      reason: 'access_not_active',
    });
  });

  it('adds at most the catalog limit of new companies a run, from usable open places only', async () => {
    await grant();
    // A refused address never comes back into the base.
    await db.clients.refuse('info@roof-one.example', OWNER, toTimestamp(new Date(NOW)));

    const first = await collectCompanies(deps(2));
    expect(first).toMatchObject({
      status: 'collected',
      release: FAKE_RELEASE,
      created: 2,
      known: 0,
      foreignLicence: 1,
      closed: 1,
      more: true,
    });
    const second = await collectCompanies(deps());
    expect(second).toMatchObject({
      created: 2,
      known: 2,
      foreignLicence: 1,
      closed: 1,
      more: false,
    });
    expect(second).toMatchObject({ read: { files: 1, groups: 3, groupsRead: 2, places: 6 } });
    const third = await collectCompanies(deps());
    expect(third).toMatchObject({ created: 0, known: 4, more: false });

    expect(await companyOf('fx-hvac-odbl')).toBeUndefined();
    expect(await companyOf('fx-roof-closed')).toBeUndefined();
    expect(await companyOf('fx-food-1')).toBeUndefined();
    expect(await companyOf('fx-roof-far')).toBeUndefined();
  });

  it('keeps the company a code with its niche and area, and its contact apart', async () => {
    const roof = await companyOf('fx-roof-1');
    expect(roof).toMatchObject({
      code: 'P-000001',
      niche: 'roofing',
      area: 'tampa-fl',
      source: OVERTURE_PLACES_CATALOG_KEY,
      status: 'found',
      createdBy: OVERTURE,
    });
    expect(await companyOf('fx-clean-1')).toMatchObject({
      code: 'P-000002',
      niche: 'house-cleaning',
    });
    expect(await companyOf('fx-hvac-1')).toMatchObject({ niche: 'hvac', area: 'charlotte-nc' });
    expect(await companyOf('fx-roof-2')).toMatchObject({ niche: 'roofing', area: 'charlotte-nc' });

    if (roof === undefined) throw new Error('no company');
    expect(await db.companies.contact(roof.id, OWNER)).toEqual({
      companyId: roof.id,
      business: 'Fixture Roofing One',
      site: 'https://roof-one.example/',
      phone: '+18135550101',
      address: '1 Example St, Tampa, FL, 33601',
      email: undefined,
      emailSource: undefined,
    });
    const hvac = await companyOf('fx-hvac-1');
    if (hvac === undefined) throw new Error('no company');
    expect(await db.companies.contact(hvac.id, OWNER)).toMatchObject({
      site: 'http://hvac-one.example/',
      phone: '+17045550103',
      email: 'office@hvac-one.example',
      emailSource: 'open_data',
    });
    const cleaning = await companyOf('fx-clean-1');
    if (cleaning === undefined) throw new Error('no company');
    const cleaningContact = await db.companies.contact(cleaning.id, OWNER);
    expect(cleaningContact?.phone).toBe('+18135550102');
    expect(cleaningContact?.site).toBeUndefined();
    expect(cleaningContact?.email).toBeUndefined();

    // Events and logs carry codes and counts, never a name, a site, a phone or an email.
    // The phone pattern covers the fixtures in every format (555-0101, 5550101) but not
    // a bare 555, which random ids in the payloads may hold.
    const rows = await db.sql<{ payload: unknown }[]>`
      select payload from events where aggregate_type = 'company'
    `;
    expect(rows.length).toBe(4);
    const events = JSON.stringify(rows.map((row) => row.payload));
    const logs = JSON.stringify(records);
    for (const text of [events, logs]) {
      expect(text).not.toMatch(/Fixture|roof-one|hvac-one|555-?01\d\d|@/);
    }
  });

  it('only checks the listing of a release it has read to the end', async () => {
    const before = fake.requests.length;
    const outcome = await collectCompanies({ ...deps(), completeRelease: FAKE_RELEASE });
    expect(outcome).toMatchObject({ status: 'collected', created: 0, more: false });
    expect(outcome.status === 'collected' ? outcome.read : 'skipped').toBeUndefined();
    const requests = fake.requests.slice(before);
    expect(requests).toHaveLength(2);
    expect(requests.every((request) => request.path.startsWith('/?list-type=2'))).toBe(true);
  });

  it('stops with the kill switch and the module switch', async () => {
    const control = await db.repositories.systemControls.getById(AUTOMATION_CONTROL_ID);
    if (control === undefined) throw new Error('kill switch missing');
    const paused = pauseSystem(control, 'test', { actor: OWNER, at: toTimestamp(new Date()) });
    await db.repositories.systemControls.update(paused, OWNER);
    try {
      await expect(collectCompanies(deps())).rejects.toMatchObject({ code: 'automation_paused' });
    } finally {
      await db.repositories.systemControls.update(
        resumeSystem(paused, { actor: OWNER, at: toTimestamp(new Date()) }),
        OWNER,
      );
    }
    const at = toTimestamp(new Date());
    await db.transaction((scope) =>
      switchModuleIn(scope, { moduleKey: OVERTURE_MODULE_KEY, on: false, actor: OWNER, at }),
    );
    try {
      await expect(collectCompanies(deps())).rejects.toMatchObject({ code: 'module_paused' });
    } finally {
      await db.transaction((scope) =>
        switchModuleIn(scope, { moduleKey: OVERTURE_MODULE_KEY, on: true, actor: OWNER, at }),
      );
    }
  });

  it('switches itself off after three failed runs in a row', async () => {
    fake.failWith(503);
    // The test before switched the module back on at the real time; the fuse switches it off
    // later than that, or the module's version would go back in time.
    let clock = Math.max(NOW, Date.now()) + 60_000;
    const collector = createCompanyCollector({
      ...deps(),
      now: () => clock,
      ensureAccess: ensureAccessRequest,
      intervalMs: 60_000,
    });
    for (let run = 0; run < 3; run += 1) {
      await collector.runOnce();
      clock += 86_400_000;
    }
    expect(await db.modules.control(OVERTURE_MODULE_KEY)).toMatchObject({ status: 'paused' });
    expect(records.filter((record) => record.message === 'company collection failed')).toHaveLength(
      3,
    );
    expect(records.find((record) => record.message === 'company collection failed')).toMatchObject({
      code: 'fetch_failed',
      details: { status: 503 },
    });
    await db.transaction((scope) =>
      switchModuleIn(scope, {
        moduleKey: OVERTURE_MODULE_KEY,
        on: true,
        actor: OWNER,
        at: toTimestamp(new Date()),
      }),
    );
  });
});
