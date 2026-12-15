import {
  assertAutomationRunning,
  AUTOMATION_CONTROL_ID,
  boxContains,
  companyCode,
  companyIdSchema,
  createCompany,
  DomainError,
  OUTREACH_AREAS,
  OUTREACH_NICHES,
  toTimestamp,
} from '@roi-dealer/domain';
import type { Database } from '@roi-dealer/database';
import {
  connectableEntry,
  ensureConnection,
  EvidenceEngineError,
  findCatalogEntry,
  integrationActor,
  SOURCE_CATALOG,
  type CatalogEntry,
  type EnsureAccess,
} from '@roi-dealer/evidence';
import { assertModuleOn, createFuse, sourceModuleKey } from '@roi-dealer/modules';
import type { Logger } from '@roi-dealer/observability';
import { uuidv7 } from '@roi-dealer/shared';
import { contactText, normalizePhone, ownSite } from './contact.js';
import { businessAddresses } from './emails.js';
import { OutreachError } from './errors.js';
import {
  latestPlacesFiles,
  OVERTURE_LICENCES,
  readPlaces,
  type OvertureAccess,
  type OverturePlace,
  type ReadPlacesStats,
} from './overture.js';

/*
 * The company base from open data (phase 44 part 1, ADR-0028): the places of our niches in our
 * areas from the latest Overture release. Gates as for every source — kill switch, the module's
 * switch, a catalog entry with verdict `allowed`, the integration the owner granted in /decisions.
 * A place is added once (its record id), only with a licence we may use and only while open; its
 * code goes to `companies`, its name, site, phone, address and published email only to
 * `company_contacts`. Logs carry counts, never a name, a site or an email.
 */

export const OVERTURE_PLACES_CATALOG_KEY = 'overture-places';
export const OVERTURE_MODULE_KEY = sourceModuleKey(OVERTURE_PLACES_CATALOG_KEY);

const SOURCE_RECORD = /^[A-Za-z0-9._:-]{1,100}$/;

/** The kill switch, first in every run of the outreach engine. */
export async function assertRunning(database: Pick<Database, 'repositories'>): Promise<void> {
  const control = await database.repositories.systemControls.getById(AUTOMATION_CONTROL_ID);
  if (control === undefined) {
    throw new Error('the automation kill switch is missing (migration 0003)');
  }
  assertAutomationRunning(control);
}

export interface CollectCompaniesDeps {
  readonly database: Database;
  readonly logger: Logger;
  /** Default: `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** Default: `SOURCE_CATALOG`; tests pass their own entries. */
  readonly catalog?: readonly CatalogEntry[] | undefined;
  /** The bucket and fetch; tests pass a local fake. */
  readonly overture?: Omit<OvertureAccess, 'signal'> | undefined;
  readonly signal?: AbortSignal | undefined;
  /** A release already read to the end: only the listing is checked. */
  readonly completeRelease?: string | undefined;
}

export interface CompanyCollection {
  readonly status: 'collected';
  readonly release: string;
  readonly created: number;
  /** Places already in the base. */
  readonly known: number;
  /** Places with a licence we may not use. */
  readonly foreignLicence: number;
  readonly closed: number;
  /** The run reached its limit: more new places wait for the next run. */
  readonly more: boolean;
  readonly read?: ReadPlacesStats | undefined;
}

export type CompanyCollectionOutcome =
  | CompanyCollection
  | {
      readonly status: 'skipped';
      readonly reason:
        'source_missing' | 'source_inactive' | 'access_missing' | 'access_not_active';
    };

function usableLicences(place: OverturePlace): boolean {
  return (
    place.licences.length > 0 && place.licences.every((licence) => OVERTURE_LICENCES.has(licence))
  );
}

/**
 * One run: kill switch → module → catalog → source → access → the latest release → at most the
 * catalog's `maxItemsPerRun` new companies, each with its contact in one transaction.
 */
export async function collectCompanies(
  deps: CollectCompaniesDeps,
): Promise<CompanyCollectionOutcome> {
  const { database, logger } = deps;
  const now = deps.now ?? Date.now;
  await assertRunning(database);
  await assertModuleOn(database, OVERTURE_MODULE_KEY);
  const entry = connectableEntry(OVERTURE_PLACES_CATALOG_KEY, deps.catalog ?? SOURCE_CATALOG);
  const source = await database.repositories.sources.getByCatalogKey(entry.key);
  if (source === undefined) return { status: 'skipped', reason: 'source_missing' };
  if (source.status !== 'active') return { status: 'skipped', reason: 'source_inactive' };
  const actor = integrationActor(entry);
  const principal = await database.repositories.principals.getByActor(actor);
  if (principal === undefined) return { status: 'skipped', reason: 'access_missing' };
  if (principal.status !== 'active') return { status: 'skipped', reason: 'access_not_active' };

  const access = { ...deps.overture, signal: deps.signal };
  const { release, files } = await latestPlacesFiles(access);
  const counts = { created: 0, known: 0, foreignLicence: 0, closed: 0 };
  if (release === deps.completeRelease) {
    logger.info('companies up to date', { release });
    return { status: 'collected', release, ...counts, more: false };
  }

  const reader = readPlaces({
    ...access,
    files,
    boxes: OUTREACH_AREAS.map((area) => area.bbox),
    categories: OUTREACH_NICHES.flatMap((niche) => [...niche.overtureCategories]),
  });
  let more = false;
  let read: ReadPlacesStats | undefined;
  for (;;) {
    const next = await reader.next();
    if (next.done === true) {
      read = next.value;
      break;
    }
    const place = next.value;
    const niche = OUTREACH_NICHES.find((item) =>
      (item.overtureCategories as readonly string[]).includes(place.category ?? ''),
    );
    const area = OUTREACH_AREAS.find((item) =>
      boxContains(item.bbox, place.longitude, place.latitude),
    );
    if (niche === undefined || area === undefined || !SOURCE_RECORD.test(place.id)) continue;
    if (!usableLicences(place)) {
      counts.foreignLicence += 1;
      continue;
    }
    if (place.operatingStatus !== undefined && place.operatingStatus !== 'open') {
      counts.closed += 1;
      continue;
    }
    if (
      (await database.repositories.companies.getBySourceRecord(entry.key, place.id)) !== undefined
    ) {
      counts.known += 1;
      continue;
    }
    if (counts.created >= entry.limits.maxItemsPerRun) {
      more = true;
      await reader.return(undefined as never);
      break;
    }
    const site = ownSite(place.websites);
    const email = businessAddresses({ pages: [], openData: place.emails, site })[0];
    const at = toTimestamp(new Date(now()));
    await database.transaction(
      async (scope) => {
        const company = createCompany(
          {
            code: companyCode(await scope.repositories.companies.nextNumber()),
            niche: niche.key,
            area: area.key,
            source: entry.key,
            sourceRecord: place.id,
          },
          { id: companyIdSchema.parse(uuidv7()), actor, at },
        );
        await scope.repositories.companies.insert(company);
        await scope.companies.saveContact(
          {
            companyId: company.id,
            business: contactText(place.name, 'business'),
            site,
            phone: place.phones.map(normalizePhone).find((phone) => phone !== undefined),
            address: contactText(place.address, 'address'),
            email,
            emailSource: email === undefined ? undefined : 'open_data',
          },
          actor,
          at,
        );
      },
      { correlationId: `companies-collect-${release}` },
    );
    counts.created += 1;
  }
  logger.info('companies collected', {
    release,
    ...counts,
    more,
    ...(read === undefined ? {} : { groups_read: read.groupsRead, places: read.places }),
  });
  return { status: 'collected', release, ...counts, more, read };
}

// ---------------------------------------------------------------- Scheduler

export interface CompanyCollectorOptions extends Omit<CollectCompaniesDeps, 'signal'> {
  readonly ensureAccess: EnsureAccess;
  /** How often it wakes up; a run happens at most once per the catalog interval. */
  readonly intervalMs: number;
}

export interface CompanyCollector {
  start(): void;
  runOnce(): Promise<void>;
  stop(): Promise<void>;
}

/** Asks the owner for access first, then reads the latest release once per catalog interval. */
export function createCompanyCollector(options: CompanyCollectorOptions): CompanyCollector {
  const { logger } = options;
  const now = options.now ?? Date.now;
  const fuse = createFuse({ database: options.database, logger, now });
  let lastRun: number | undefined;
  let completeRelease: string | undefined;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let stopped = true;
  let abort = new AbortController();

  async function runOnce(): Promise<void> {
    const entry = findCatalogEntry(OVERTURE_PLACES_CATALOG_KEY, options.catalog ?? SOURCE_CATALOG);
    const minIntervalMs = (entry?.limits.minIntervalMinutes ?? 1_440) * 60_000;
    if (lastRun !== undefined && now() - lastRun < minIntervalMs) return;
    try {
      await assertModuleOn(options.database, OVERTURE_MODULE_KEY);
      const connection = await ensureConnection(OVERTURE_PLACES_CATALOG_KEY, {
        database: options.database,
        logger,
        now,
        ensureAccess: options.ensureAccess,
        ...(options.catalog === undefined ? {} : { catalog: options.catalog }),
      });
      const outcome = await collectCompanies({
        ...options,
        completeRelease,
        signal: abort.signal,
      });
      if (outcome.status === 'collected') {
        lastRun = now();
        if (!outcome.more) completeRelease = outcome.release;
        await fuse.record(OVERTURE_MODULE_KEY, true);
      } else {
        logger.info('company collection skipped', {
          reason: outcome.reason,
          access: connection.access,
        });
      }
    } catch (error) {
      if (error instanceof DomainError && error.code === 'automation_paused') {
        logger.info('company collection paused by the kill switch');
        return;
      }
      if (error instanceof DomainError && error.code === 'module_paused') {
        logger.info('company collection switched off');
        return;
      }
      if (abort.signal.aborted) return;
      lastRun = now();
      await fuse.record(OVERTURE_MODULE_KEY, false);
      logger.error('company collection failed', {
        code:
          error instanceof OutreachError ||
          error instanceof EvidenceEngineError ||
          error instanceof DomainError
            ? error.code
            : 'unknown',
        ...(error instanceof OutreachError || error instanceof EvidenceEngineError
          ? { details: error.details }
          : {}),
      });
    }
  }

  function schedule(delayMs: number): void {
    if (stopped) return;
    timer = setTimeout(() => {
      running = runOnce().finally(() => {
        running = undefined;
        schedule(options.intervalMs);
      });
    }, delayMs);
    timer.unref();
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      abort = new AbortController();
      schedule(0);
      logger.info('company collection scheduled', { interval_ms: options.intervalMs });
    },
    runOnce,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      abort.abort();
      await running;
    },
  };
}
