import { afterEach, describe, expect, it } from 'vitest';
import { MigrationError, runMigrations, type Migration } from '@roi-dealer/database';
import { createCapturingLogger } from '../../support/logger.js';
import {
  createTestDatabase,
  loadProjectMigrations,
  type TestDatabase,
} from '../../support/database.js';

const testDatabases: TestDatabase[] = [];

async function freshDatabase(): Promise<TestDatabase> {
  const created = await createTestDatabase({ migrate: false });
  testDatabases.push(created);
  return created;
}

afterEach(async () => {
  await Promise.all(testDatabases.splice(0).map((item) => item.drop()));
});

const migration = (id: string, sql: string): Migration => ({ id, sql, checksum: `checksum-${id}` });

async function appliedIds(test: TestDatabase): Promise<string[]> {
  const rows = await test.database.sql<{ id: string }[]>`
    select id from schema_migrations order by id
  `;
  return rows.map((row) => row.id);
}

async function tableExists(test: TestDatabase, name: string): Promise<boolean> {
  const [row] = await test.database.sql<{ exists: boolean }[]>`
    select to_regclass(${name}) is not null as exists
  `;
  return row?.exists ?? false;
}

const PROJECT_MIGRATIONS = [
  '0001_core_domain',
  '0002_event_history',
  '0003_system_control',
  '0004_identity_access',
  '0005_evidence_engine',
  '0006_ai_runtime',
  '0007_signals_pain',
  '0008_opportunity_engine',
  '0009_company_brain',
  '0010_agents',
  '0011_judges',
  '0012_experiments',
  '0013_economics',
  '0014_rewards',
  '0015_media',
  '0016_release',
  '0017_leads',
  '0018_payments',
  '0019_service_watch',
  '0020_backup_watch',
  '0021_pulse',
  '0022_forecasts',
  '0023_portfolio',
  '0024_model_admissions',
  '0025_watchlist',
  '0026_seek_topics',
  '0027_audience',
  '0028_library',
  '0029_properties',
  '0030_property_page',
  '0031_agency_clients',
  '0032_vertical_topics',
  '0033_topic_shelves',
  '0034_module_switches',
  '0035_companies',
  '0036_outreach_letters',
  '0037_outreach_drafts',
  '0038_outreach_senders',
  '0039_owner_todo_marks',
  '0040_booking_offer',
  '0041_outreach_outcomes',
  '0042_letter_variants',
  '0043_reply_drafts',
  '0044_mailboxes_in_system',
  '0045_site_reviews',
];

describe('runMigrations with the project migrations', () => {
  it('builds the schema on an empty database and records a checksum', async () => {
    const test = await freshDatabase();
    const migrations = await loadProjectMigrations();
    const { logger, records } = createCapturingLogger();

    const result = await runMigrations(test.database.sql, migrations, { logger });

    expect(result).toEqual({ applied: PROJECT_MIGRATIONS, alreadyApplied: 0 });
    expect(await tableExists(test, 'public.opportunities')).toBe(true);
    const [row] = await test.database.sql<{ checksum: string }[]>`
      select checksum from schema_migrations where id = '0001_core_domain'
    `;
    expect(row?.checksum).toBe(migrations[0]?.checksum);
    expect(records.map((record) => record['message'])).toContain('migration applied');
  });

  it('does nothing on the second run', async () => {
    const test = await freshDatabase();
    const migrations = await loadProjectMigrations();
    await runMigrations(test.database.sql, migrations);

    await expect(runMigrations(test.database.sql, migrations)).resolves.toEqual({
      applied: [],
      alreadyApplied: PROJECT_MIGRATIONS.length,
    });
  });

  it('applies each migration once when two runners start at the same time', async () => {
    const test = await freshDatabase();
    const migrations = await loadProjectMigrations();

    const results = await Promise.all([
      runMigrations(test.database.sql, migrations),
      runMigrations(test.database.sql, migrations),
    ]);

    // The runners may share the work (the lock is taken per file), but together they apply
    // every migration exactly once, and each runner applies its share in file order.
    const applied = results.map((result) => result.applied);
    expect(applied.flat().sort()).toEqual(PROJECT_MIGRATIONS);
    for (const share of applied) expect(share).toEqual([...share].sort());
    expect(await appliedIds(test)).toEqual(PROJECT_MIGRATIONS);
  });
});

describe('runMigrations safety checks', () => {
  it('refuses to continue when an applied migration was edited', async () => {
    const test = await freshDatabase();
    await runMigrations(test.database.sql, [migration('0001_a', 'create table a (id int)')]);

    const edited = { ...migration('0001_a', 'create table a (id bigint)'), checksum: 'other' };
    await expect(runMigrations(test.database.sql, [edited])).rejects.toMatchObject({
      name: 'MigrationError',
      code: 'checksum_mismatch',
      migration: '0001_a',
    });
  });

  it('refuses to run code that does not know a migration applied to the database', async () => {
    const test = await freshDatabase();
    await runMigrations(test.database.sql, [
      migration('0001_a', 'create table a (id int)'),
      migration('0002_b', 'create table b (id int)'),
    ]);

    await expect(
      runMigrations(test.database.sql, [migration('0001_a', 'create table a (id int)')]),
    ).rejects.toMatchObject({ code: 'unknown_applied_migration', migration: '0002_b' });
  });

  it('refuses a new migration that sorts before an applied one', async () => {
    const test = await freshDatabase();
    const first = migration('0001_a', 'create table a (id int)');
    const third = migration('0003_c', 'create table c (id int)');
    await runMigrations(test.database.sql, [first, third]);

    await expect(
      runMigrations(test.database.sql, [first, migration('0002_b', 'select 1'), third]),
    ).rejects.toMatchObject({ code: 'out_of_order', migration: '0002_b' });
    expect(await appliedIds(test)).toEqual(['0001_a', '0003_c']);
  });

  it('rolls back a failed migration completely and keeps the earlier ones', async () => {
    const test = await freshDatabase();

    const failure = await runMigrations(test.database.sql, [
      migration('0001_a', 'create table a (id int)'),
      migration('0002_b', 'create table b (id int); select 1 / 0'),
    ]).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(MigrationError);
    expect(failure).toMatchObject({ code: 'failed', migration: '0002_b' });
    expect((failure as Error).message).toContain('SQLSTATE 22012');
    expect(await appliedIds(test)).toEqual(['0001_a']);
    expect(await tableExists(test, 'public.a')).toBe(true);
    expect(await tableExists(test, 'public.b')).toBe(false);
  });
});

describe('database sessions', () => {
  it('run in UTC', async () => {
    const test = await freshDatabase();
    const [row] = await test.database.sql<{ timezone: string }[]>`
      select current_setting('TimeZone') as timezone
    `;
    expect(row?.timezone).toBe('UTC');
  });
});
