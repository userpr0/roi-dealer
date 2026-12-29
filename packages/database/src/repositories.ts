import type {
  Actor,
  ApprovalRequest,
  Contribution,
  CostEntry,
  Decision,
  Evidence,
  Experiment,
  Hypothesis,
  Checkout,
  KnowledgeAsset,
  Lead,
  LibraryProject,
  LibraryTopic,
  LibraryVertical,
  MediaAsset,
  Property,
  Client,
  Company,
  CompanyId,
  Engagement,
  OutreachLetter,
  OutreachMailbox,
  Opportunity,
  OpportunityId,
  Pain,
  Principal,
  RevenueEntry,
  Reward,
  Signal,
  Source,
  SourceId,
  SourceSnapshot,
  SystemControl,
} from '@roi-dealer/domain';
import { findPrincipal } from './access.js';
import { translated } from './errors.js';
import type { Executor, Row } from './executor.js';
import {
  createRepository,
  createVersionedRepository,
  readRows,
  type Repository,
  type VersionedRepository,
  type WriteContext,
} from './repository.js';
import {
  approvalRequestsTable,
  contributionsTable,
  costEntriesTable,
  revenueEntriesTable,
  decisionsTable,
  evidenceTable,
  experimentsTable,
  hypothesesTable,
  knowledgeAssetsTable,
  checkoutsTable,
  leadsTable,
  libraryProjectsTable,
  libraryTopicsTable,
  libraryVerticalsTable,
  mediaAssetsTable,
  propertiesTable,
  clientsTable,
  companiesTable,
  outreachLettersTable,
  outreachMailboxesTable,
  engagementsTable,
  opportunitiesTable,
  painsTable,
  principalsTable,
  rewardsTable,
  signalsTable,
  sourceSnapshotsTable,
  sourcesTable,
  systemControlsTable,
} from './tables.js';

/** One repository per domain entity; append-only records have no `update`. */
export interface Repositories {
  readonly sources: SourceRepository;
  readonly evidence: EvidenceRepository;
  readonly signals: VersionedRepository<Signal>;
  readonly pains: VersionedRepository<Pain>;
  readonly opportunities: VersionedRepository<Opportunity>;
  readonly decisions: Repository<Decision>;
  readonly approvalRequests: VersionedRepository<ApprovalRequest>;
  readonly hypotheses: HypothesisRepository;
  readonly experiments: VersionedRepository<Experiment>;
  readonly costEntries: Repository<CostEntry>;
  /** The revenue ledger (PHASE 16). */
  readonly revenueEntries: Repository<RevenueEntry>;
  readonly contributions: VersionedRepository<Contribution>;
  readonly rewards: VersionedRepository<Reward>;
  readonly knowledgeAssets: KnowledgeAssetRepository;
  /** The automation kill switch (13b); its row is created by migration 0003. */
  readonly systemControls: VersionedRepository<SystemControl>;
  /** Identities of members, agents and integrations (PHASE 04). */
  readonly principals: PrincipalRepository;
  /** Loads from catalog sources (PHASE 05). */
  readonly sourceSnapshots: Repository<SourceSnapshot>;
  /** Creatives of experiments: landing pages and ad texts (PHASE 19a). */
  readonly mediaAssets: MediaAssetRepository;
  readonly leads: LeadRepository;
  readonly checkouts: CheckoutRepository;
  /** The library (phase 35): vertical → project → topic. */
  readonly libraryVerticals: VersionedRepository<LibraryVertical>;
  readonly libraryProjects: VersionedRepository<LibraryProject>;
  readonly libraryTopics: VersionedRepository<LibraryTopic>;
  /** The owner's own real estate (phase 36). */
  readonly properties: PropertyRepository;
  readonly clients: ClientRepository;
  readonly engagements: EngagementRepository;
  /** The outreach base (phase 44). */
  readonly companies: CompanyRepository;
  /** Letters to companies and their mailboxes (phase 44 part 2b). */
  readonly outreachMailboxes: OutreachMailboxRepository;
  readonly outreachLetters: OutreachLetterRepository;
}

export interface OutreachMailboxRepository extends VersionedRepository<OutreachMailbox> {
  getByCode(code: string): Promise<OutreachMailbox | undefined>;
  /** The mailboxes of a seller, by code. */
  listBySeller(seller: Actor): Promise<OutreachMailbox[]>;
  /** All mailboxes, by code; at most 99. */
  listAll(): Promise<OutreachMailbox[]>;
  /** The number of the next mailbox code (`M-01` is 1). */
  nextNumber(): Promise<number>;
}

export interface OutreachLetterRepository extends VersionedRepository<OutreachLetter> {
  /** The letters of a company, oldest first. */
  listByCompany(companyId: CompanyId): Promise<OutreachLetter[]>;
}

export interface ClientRepository extends VersionedRepository<Client> {
  /** Clients by status, newest change first; at most 100. */
  listByStatuses(statuses: readonly Client['status'][]): Promise<Client[]>;
  getByCode(code: string): Promise<Client | undefined>;
  /** The number of the next client code (`C-0001` is 1). */
  nextNumber(): Promise<number>;
}

export interface CompanyRepository extends VersionedRepository<Company> {
  getByCode(code: string): Promise<Company | undefined>;
  /** The company of a source record, so open data adds a company once. */
  getBySourceRecord(source: string, record: string): Promise<Company | undefined>;
  /** The number of the next company code (`P-000001` is 1). */
  nextNumber(): Promise<number>;
}

export interface EngagementRepository extends VersionedRepository<Engagement> {
  /** The work of these clients, oldest first. */
  listByClients(ids: readonly string[]): Promise<Engagement[]>;
}

export interface PropertyRepository extends VersionedRepository<Property> {
  /** Objects by status, newest change first; at most 100. */
  listByStatuses(statuses: readonly Property['status'][]): Promise<Property[]>;
  getBySlug(slug: string): Promise<Property | undefined>;
}

export interface CheckoutRepository extends VersionedRepository<Checkout> {
  /** The active payment links of these experiments (PHASE 20b). */
  listActiveByExperiments(ids: readonly string[]): Promise<Checkout[]>;
}

export interface LeadRepository extends VersionedRepository<Lead> {
  /** Every lead of these experiments, oldest first (PHASE 20). */
  listByExperiments(ids: readonly string[]): Promise<Lead[]>;
  /** Leads the owner still works on — new, contacted, customers without an outcome — newest first. */
  listOpen(options?: { readonly limit?: number }): Promise<Lead[]>;
}

export interface MediaAssetRepository extends VersionedRepository<MediaAsset> {
  /** Every asset of these experiments, oldest first. */
  listByExperiments(ids: readonly string[]): Promise<MediaAsset[]>;
  getBySlug(slug: string): Promise<MediaAsset | undefined>;
  getByPreviewToken(token: string): Promise<MediaAsset | undefined>;
}

export interface SourceRepository extends VersionedRepository<Source> {
  /** The source connected by this catalog entry (PHASE 05), whatever its status. */
  getByCatalogKey(catalogKey: string): Promise<Source | undefined>;
}

export interface KnowledgeAssetRepository extends Repository<KnowledgeAsset> {
  /** Assets carrying every one of `tags`, newest first (e.g. eval reports, PHASE 09). */
  listByTags(
    tags: readonly string[],
    options?: {
      readonly limit?: number;
      /** Only assets linked to one of these opportunities (PHASE 10). */
      readonly opportunityIds?: readonly OpportunityId[];
    },
  ): Promise<KnowledgeAsset[]>;
}

export interface HypothesisRepository extends VersionedRepository<Hypothesis> {
  /** The hypotheses of these opportunities, oldest first (PHASE 14). */
  listByOpportunities(ids: readonly OpportunityId[]): Promise<Hypothesis[]>;
}

export interface EvidenceRepository extends Repository<Evidence> {
  /** Which of `externalIds` are already stored for the source (repeated collection, PHASE 05). */
  knownExternalIds(sourceId: SourceId, externalIds: readonly string[]): Promise<Set<string>>;
}

export interface PrincipalRepository extends VersionedRepository<Principal> {
  /** The identity registered for this actor, whatever its status. */
  getByActor(actor: Actor): Promise<Principal | undefined>;
  /** The people of the team, whatever their status, in the order they came. */
  listMembers(): Promise<Principal[]>;
}

/**
 * Repositories bound to the pool or to an open transaction. Every write appends its event
 * (PHASE 03) in the same transaction, with `context.correlationId`.
 */
export function createRepositories(executor: Executor, context: WriteContext = {}): Repositories {
  return {
    sources: {
      ...createVersionedRepository(executor, sourcesTable, context),
      getByCatalogKey: (catalogKey) =>
        translated(async () => {
          const rows = await executor<Row[]>`
            select * from sources where catalog_key = ${catalogKey}
          `;
          const [source] = await readRows(executor, sourcesTable, rows);
          return source;
        }),
    },
    evidence: {
      ...createRepository(executor, evidenceTable, context),
      knownExternalIds: (sourceId, externalIds) =>
        translated(async () => {
          if (externalIds.length === 0) return new Set<string>();
          const rows = await executor<{ external_id: string }[]>`
            select external_id from evidence
            where source_id = ${sourceId} and external_id = any(${externalIds}::text[])
          `;
          return new Set(rows.map((row) => row.external_id));
        }),
    },
    signals: createVersionedRepository(executor, signalsTable, context),
    pains: createVersionedRepository(executor, painsTable, context),
    opportunities: createVersionedRepository(executor, opportunitiesTable, context),
    decisions: createRepository(executor, decisionsTable, context),
    approvalRequests: createVersionedRepository(executor, approvalRequestsTable, context),
    hypotheses: {
      ...createVersionedRepository(executor, hypothesesTable, context),
      listByOpportunities: (ids) =>
        translated(async () => {
          if (ids.length === 0) return [];
          const rows = await executor<Row[]>`
            select * from hypotheses where opportunity_id = any(${[...ids]}::uuid[])
            order by created_at, id
          `;
          return readRows(executor, hypothesesTable, rows);
        }),
    },
    experiments: createVersionedRepository(executor, experimentsTable, context),
    costEntries: createRepository(executor, costEntriesTable, context),
    revenueEntries: createRepository(executor, revenueEntriesTable, context),
    contributions: createVersionedRepository(executor, contributionsTable, context),
    rewards: createVersionedRepository(executor, rewardsTable, context),
    knowledgeAssets: {
      ...createRepository(executor, knowledgeAssetsTable, context),
      listByTags: (tags, options = {}) =>
        translated(async () => {
          const limit = Math.min(Math.max(Math.trunc(options.limit ?? 20), 1), 1_000);
          const rows = await executor<Row[]>`
            select * from knowledge_assets where tags @> ${[...tags]}::text[]
            ${
              options.opportunityIds === undefined
                ? executor``
                : executor`and opportunity_id = any(${[...options.opportunityIds]}::uuid[])`
            }
            order by created_at desc, id desc
            limit ${limit}
          `;
          return readRows(executor, knowledgeAssetsTable, rows);
        }),
    },
    systemControls: createVersionedRepository(executor, systemControlsTable, context),
    principals: {
      ...createVersionedRepository(executor, principalsTable, context),
      getByActor: (actor) => translated(() => findPrincipal(executor, actor)),
      listMembers: () =>
        translated(async () => {
          const rows = await executor<Row[]>`
            select * from principals where actor_type = 'member' order by created_at, id limit 200
          `;
          return readRows(executor, principalsTable, rows);
        }),
    },
    sourceSnapshots: createRepository(executor, sourceSnapshotsTable, context),
    libraryVerticals: createVersionedRepository(executor, libraryVerticalsTable, context),
    libraryProjects: createVersionedRepository(executor, libraryProjectsTable, context),
    libraryTopics: createVersionedRepository(executor, libraryTopicsTable, context),
    properties: {
      ...createVersionedRepository(executor, propertiesTable, context),
      listByStatuses: (statuses) =>
        translated(async () => {
          const rows = await executor<Row[]>`
            select * from properties where status in ${executor([...statuses])}
            order by updated_at desc, id limit 100
          `;
          return readRows(executor, propertiesTable, rows);
        }),
      getBySlug: (slug) =>
        translated(async () => {
          const rows = await executor<Row[]>`select * from properties where slug = ${slug}`;
          return (await readRows(executor, propertiesTable, rows))[0];
        }),
    },
    clients: {
      ...createVersionedRepository(executor, clientsTable, context),
      listByStatuses: (statuses) =>
        translated(async () => {
          const rows = await executor<Row[]>`
            select * from clients where status in ${executor([...statuses])}
            order by updated_at desc, id limit 100
          `;
          return readRows(executor, clientsTable, rows);
        }),
      getByCode: (code) =>
        translated(async () => {
          const rows = await executor<Row[]>`select * from clients where code = ${code}`;
          return (await readRows(executor, clientsTable, rows))[0];
        }),
      nextNumber: () =>
        translated(async () => {
          const rows = await executor<{ next: number }[]>`
            select coalesce(max(substring(code from 3)::integer), 0) + 1 as next from clients
          `;
          return Number(rows[0]?.next ?? 1);
        }),
    },
    companies: {
      ...createVersionedRepository(executor, companiesTable, context),
      getByCode: (code) =>
        translated(async () => {
          const rows = await executor<Row[]>`select * from companies where code = ${code}`;
          return (await readRows(executor, companiesTable, rows))[0];
        }),
      getBySourceRecord: (source, record) =>
        translated(async () => {
          const rows = await executor<Row[]>`
            select * from companies where source = ${source} and source_record = ${record}
          `;
          return (await readRows(executor, companiesTable, rows))[0];
        }),
      nextNumber: () =>
        translated(async () => {
          const rows = await executor<{ next: number }[]>`
            select coalesce(max(substring(code from 3)::integer), 0) + 1 as next from companies
          `;
          return Number(rows[0]?.next ?? 1);
        }),
    },
    outreachMailboxes: {
      ...createVersionedRepository(executor, outreachMailboxesTable, context),
      getByCode: (code) =>
        translated(async () => {
          const rows = await executor<Row[]>`select * from outreach_mailboxes where code = ${code}`;
          return (await readRows(executor, outreachMailboxesTable, rows))[0];
        }),
      listBySeller: (seller) =>
        translated(async () => {
          const rows = await executor<Row[]>`
            select * from outreach_mailboxes
            where seller_type = ${seller.type} and seller_id = ${seller.id}
            order by code
          `;
          return readRows(executor, outreachMailboxesTable, rows);
        }),
      listAll: () =>
        translated(async () => {
          const rows = await executor<
            Row[]
          >`select * from outreach_mailboxes order by code limit 99`;
          return readRows(executor, outreachMailboxesTable, rows);
        }),
      nextNumber: () =>
        translated(async () => {
          const rows = await executor<{ next: number }[]>`
            select coalesce(max(substring(code from 3)::integer), 0) + 1 as next
            from outreach_mailboxes
          `;
          return Number(rows[0]?.next ?? 1);
        }),
    },
    outreachLetters: {
      ...createVersionedRepository(executor, outreachLettersTable, context),
      listByCompany: (companyId) =>
        translated(async () => {
          const rows = await executor<Row[]>`
            select * from outreach_letters where company_id = ${companyId}
            order by created_at, id
          `;
          return readRows(executor, outreachLettersTable, rows);
        }),
    },
    engagements: {
      ...createVersionedRepository(executor, engagementsTable, context),
      listByClients: (ids) =>
        translated(async () => {
          if (ids.length === 0) return [];
          const rows = await executor<Row[]>`
            select * from engagements where client_id = any(${[...ids]}::uuid[])
            order by created_at, id
          `;
          return readRows(executor, engagementsTable, rows);
        }),
    },
    checkouts: {
      ...createVersionedRepository(executor, checkoutsTable, context),
      listActiveByExperiments: (ids) =>
        translated(async () => {
          if (ids.length === 0) return [];
          const rows = await executor<Row[]>`
            select * from checkouts
            where status = 'active' and experiment_id = any(${[...ids]}::uuid[])
            order by created_at, id
          `;
          return readRows(executor, checkoutsTable, rows);
        }),
    },
    leads: {
      ...createVersionedRepository(executor, leadsTable, context),
      listByExperiments: (ids) =>
        translated(async () => {
          if (ids.length === 0) return [];
          const rows = await executor<Row[]>`
            select * from leads where experiment_id = any(${[...ids]}::uuid[])
            order by created_at, id
          `;
          return readRows(executor, leadsTable, rows);
        }),
      listOpen: (options = {}) =>
        translated(async () => {
          const rows = await executor<Row[]>`
            select * from leads
            where status in ('new', 'contacted') or (status = 'customer' and outcome is null)
            order by created_at desc, id desc
            limit ${options.limit ?? 50}
          `;
          return readRows(executor, leadsTable, rows);
        }),
    },
    mediaAssets: {
      ...createVersionedRepository(executor, mediaAssetsTable, context),
      listByExperiments: (ids) =>
        translated(async () => {
          if (ids.length === 0) return [];
          const rows = await executor<Row[]>`
            select * from media_assets where experiment_id = any(${[...ids]}::uuid[])
            order by created_at, id
          `;
          return readRows(executor, mediaAssetsTable, rows);
        }),
      getBySlug: (slug) =>
        translated(async () => {
          const rows = await executor<Row[]>`select * from media_assets where slug = ${slug}`;
          return (await readRows(executor, mediaAssetsTable, rows))[0];
        }),
      getByPreviewToken: (token) =>
        translated(async () => {
          const rows = await executor<Row[]>`
            select * from media_assets where preview_token = ${token}
          `;
          return (await readRows(executor, mediaAssetsTable, rows))[0];
        }),
    },
  };
}
