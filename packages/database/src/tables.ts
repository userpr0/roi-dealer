import {
  approvalRequestSchema,
  contributionSchema,
  costEntrySchema,
  revenueEntrySchema,
  decisionSchema,
  evidenceSchema,
  experimentSchema,
  hypothesisSchema,
  knowledgeAssetSchema,
  checkoutSchema,
  leadSchema,
  libraryProjectSchema,
  libraryTopicSchema,
  libraryVerticalSchema,
  mediaAssetSchema,
  propertySchema,
  clientSchema,
  companySchema,
  engagementSchema,
  letterSchema,
  mailboxSchema,
  type OutreachLetter,
  type OutreachMailbox,
  type Client,
  type Company,
  type Engagement,
  opportunitySchema,
  painSchema,
  principalSchema,
  rewardSchema,
  signalSchema,
  sourceSchema,
  sourceSnapshotSchema,
  systemControlSchema,
  type ApprovalRequest,
  type Contribution,
  type CostEntry,
  type RevenueEntry,
  type Decision,
  type Evidence,
  type Experiment,
  type Hypothesis,
  type KnowledgeAsset,
  type Checkout,
  type Lead,
  type LibraryProject,
  type LibraryTopic,
  type LibraryVertical,
  type MediaAsset,
  type Property,
  type Metric,
  type Opportunity,
  type Pain,
  type Principal,
  type Reward,
  type Signal,
  type Source,
  type SourceSnapshot,
  type SystemControl,
} from '@roi-dealer/domain';
import type { Row } from './executor.js';
import type { TableSpec } from './repository.js';
import {
  actor,
  actorColumns,
  cents,
  immutableMetaColumns,
  instant,
  money,
  mutableMetaColumns,
  optionalCents,
  readImmutableMeta,
  readMutableMeta,
  when,
  withoutNulls,
  type Columns,
} from './rows.js';

/*
 * Mapping of the 13 PHASE 01 entities (migration 0001), SystemControl (migration 0003, 13b),
 * Principal (migration 0004, PHASE 04), SourceSnapshot (migration 0005, PHASE 05) and later
 * entities (RevenueEntry 0013, MediaAsset 0015) to their tables (database/docs/schema.md).
 * `toColumns` writes every column; `fromRow` rebuilds the domain object for schema validation.
 */

function metricColumns(metric: Metric): Columns {
  return {
    success_metric_name: metric.name,
    success_metric_target: metric.target,
    success_metric_unit: metric.unit,
    success_metric_direction: metric.direction,
  };
}

function readMetric(row: Row): unknown {
  return {
    name: row['success_metric_name'],
    target: row['success_metric_target'],
    unit: row['success_metric_unit'],
    direction: row['success_metric_direction'],
  };
}

function subjectColumns(subject: { readonly type: string; readonly id: string } | undefined) {
  return { subject_type: subject?.type ?? null, subject_id: subject?.id ?? null };
}

function readSubject(row: Row): unknown {
  return when(row['subject_type'], () => ({ type: row['subject_type'], id: row['subject_id'] }));
}

export const sourcesTable: TableSpec<Source> = {
  entity: 'source',
  table: 'sources',
  schema: sourceSchema,
  links: {},
  toColumns: (source) => ({
    id: source.id,
    kind: source.kind,
    name: source.name,
    url: source.url ?? null,
    markets: source.markets,
    languages: source.languages,
    trust: source.trust,
    status: source.status,
    catalog_key: source.catalogKey ?? null,
    ...mutableMetaColumns(source),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      kind: row['kind'],
      name: row['name'],
      url: row['url'],
      markets: row['markets'],
      languages: row['languages'],
      trust: row['trust'],
      status: row['status'],
      catalogKey: row['catalog_key'],
      ...readMutableMeta(row),
    }),
};

export const evidenceTable: TableSpec<Evidence> = {
  entity: 'evidence',
  table: 'evidence',
  schema: evidenceSchema,
  links: {},
  toColumns: (evidence) => ({
    id: evidence.id,
    source_id: evidence.sourceId,
    kind: evidence.kind,
    excerpt: evidence.excerpt,
    url: evidence.url ?? null,
    observed_at: evidence.observedAt,
    market: evidence.market ?? null,
    language: evidence.language ?? null,
    snapshot_id: evidence.snapshotId ?? null,
    external_id: evidence.externalId ?? null,
    ...immutableMetaColumns(evidence),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      sourceId: row['source_id'],
      kind: row['kind'],
      excerpt: row['excerpt'],
      url: row['url'],
      observedAt: instant(row['observed_at']),
      market: row['market'],
      language: row['language'],
      snapshotId: row['snapshot_id'],
      externalId: row['external_id'],
      ...readImmutableMeta(row),
    }),
};

export const signalsTable: TableSpec<Signal> = {
  entity: 'signal',
  table: 'signals',
  schema: signalSchema,
  links: {
    evidenceIds: {
      table: 'signal_evidence',
      parentColumn: 'signal_id',
      childColumn: 'evidence_id',
      ids: (signal) => signal.evidenceIds,
    },
  },
  toColumns: (signal) => ({
    id: signal.id,
    title: signal.title,
    summary: signal.summary,
    markets: signal.markets,
    strength: signal.strength,
    status: signal.status,
    ...mutableMetaColumns(signal),
  }),
  fromRow: (row, links) => ({
    id: row['id'],
    title: row['title'],
    summary: row['summary'],
    evidenceIds: links['evidenceIds'],
    markets: row['markets'],
    strength: row['strength'],
    status: row['status'],
    ...readMutableMeta(row),
  }),
};

export const painsTable: TableSpec<Pain> = {
  entity: 'pain',
  table: 'pains',
  schema: painSchema,
  links: {
    signalIds: {
      table: 'pain_signals',
      parentColumn: 'pain_id',
      childColumn: 'signal_id',
      ids: (pain) => pain.signalIds,
    },
    evidenceIds: {
      table: 'pain_evidence',
      parentColumn: 'pain_id',
      childColumn: 'evidence_id',
      ids: (pain) => pain.evidenceIds,
    },
  },
  toColumns: (pain) => ({
    id: pain.id,
    title: pain.title,
    description: pain.description,
    audience: pain.audience,
    desired_outcome: pain.desiredOutcome,
    severity: pain.severity,
    frequency: pain.frequency,
    markets: pain.markets,
    status: pain.status,
    ...mutableMetaColumns(pain),
  }),
  fromRow: (row, links) => ({
    id: row['id'],
    title: row['title'],
    description: row['description'],
    audience: row['audience'],
    desiredOutcome: row['desired_outcome'],
    severity: row['severity'],
    frequency: row['frequency'],
    markets: row['markets'],
    signalIds: links['signalIds'],
    evidenceIds: links['evidenceIds'],
    status: row['status'],
    ...readMutableMeta(row),
  }),
};

export const opportunitiesTable: TableSpec<Opportunity> = {
  entity: 'opportunity',
  table: 'opportunities',
  schema: opportunitySchema,
  links: {
    painIds: {
      table: 'opportunity_pains',
      parentColumn: 'opportunity_id',
      childColumn: 'pain_id',
      ids: (opportunity) => opportunity.painIds,
    },
  },
  toColumns: (opportunity) => ({
    id: opportunity.id,
    title: opportunity.title,
    summary: opportunity.summary,
    icp: opportunity.icp,
    markets: opportunity.markets,
    value_problem: opportunity.valueProposition.problem,
    value_change: opportunity.valueProposition.change,
    value_measurable_result: opportunity.valueProposition.measurableResult,
    value_proof: opportunity.valueProposition.proof ?? null,
    business_model: opportunity.businessModel.model,
    pricing_hypothesis: opportunity.businessModel.pricingHypothesis ?? null,
    parent_id: opportunity.parentId ?? null,
    status: opportunity.status,
    last_decision_id: opportunity.lastDecisionId ?? null,
    ...mutableMetaColumns(opportunity),
  }),
  fromRow: (row, links) =>
    withoutNulls({
      id: row['id'],
      title: row['title'],
      summary: row['summary'],
      painIds: links['painIds'],
      icp: row['icp'],
      markets: row['markets'],
      valueProposition: withoutNulls({
        problem: row['value_problem'],
        change: row['value_change'],
        measurableResult: row['value_measurable_result'],
        proof: row['value_proof'],
      }),
      businessModel: withoutNulls({
        model: row['business_model'],
        pricingHypothesis: row['pricing_hypothesis'],
      }),
      parentId: row['parent_id'],
      status: row['status'],
      lastDecisionId: row['last_decision_id'],
      ...readMutableMeta(row),
    }),
};

export const decisionsTable: TableSpec<Decision> = {
  entity: 'decision',
  table: 'decisions',
  schema: decisionSchema,
  links: {
    evidenceIds: {
      table: 'decision_evidence',
      parentColumn: 'decision_id',
      childColumn: 'evidence_id',
      ids: (decision) => decision.evidenceIds,
    },
  },
  toColumns: (decision) => ({
    id: decision.id,
    subject_type: decision.subject.type,
    subject_id: decision.subject.id,
    outcome: decision.outcome,
    rationale: decision.rationale,
    ...immutableMetaColumns(decision),
  }),
  fromRow: (row, links) => ({
    id: row['id'],
    subject: { type: row['subject_type'], id: row['subject_id'] },
    outcome: row['outcome'],
    rationale: row['rationale'],
    evidenceIds: links['evidenceIds'],
    ...readImmutableMeta(row),
  }),
};

export const approvalRequestsTable: TableSpec<ApprovalRequest> = {
  entity: 'approval_request',
  table: 'approval_requests',
  schema: approvalRequestSchema,
  links: {},
  toColumns: (request) => ({
    id: request.id,
    kind: request.kind,
    title: request.title,
    summary: request.summary,
    ...subjectColumns(request.subject),
    amount_usd_cents: optionalCents(request.amount),
    expires_at: request.expiresAt,
    status: request.status,
    decided_by_type: request.resolution?.decidedBy.type ?? null,
    decided_by_id: request.resolution?.decidedBy.id ?? null,
    decided_at: request.resolution?.decidedAt ?? null,
    decision_comment: request.resolution?.comment ?? null,
    ...mutableMetaColumns(request),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      kind: row['kind'],
      title: row['title'],
      summary: row['summary'],
      subject: readSubject(row),
      amount: row['amount_usd_cents'] === null ? null : money(row['amount_usd_cents']),
      expiresAt: instant(row['expires_at']),
      status: row['status'],
      resolution: when(row['decided_at'], () => ({
        decidedBy: actor(row['decided_by_type'], row['decided_by_id']),
        decidedAt: instant(row['decided_at']),
        comment: row['decision_comment'],
      })),
      ...readMutableMeta(row),
    }),
};

export const hypothesesTable: TableSpec<Hypothesis> = {
  entity: 'hypothesis',
  table: 'hypotheses',
  schema: hypothesisSchema,
  links: {},
  toColumns: (hypothesis) => ({
    id: hypothesis.id,
    opportunity_id: hypothesis.opportunityId,
    statement: hypothesis.statement,
    audience: hypothesis.audience,
    geo: hypothesis.geo,
    offer: hypothesis.offer,
    price_usd_cents: cents(hypothesis.price),
    channel: hypothesis.channel,
    creative: hypothesis.creative,
    cta: hypothesis.cta,
    validation_method: hypothesis.validationMethod,
    ...metricColumns(hypothesis.successMetric),
    budget_usd_cents: cents(hypothesis.budget),
    stop_loss_usd_cents: cents(hypothesis.stopLoss),
    minimum_data: hypothesis.minimumData,
    parent_id: hypothesis.parentId ?? null,
    status: hypothesis.status,
    ...mutableMetaColumns(hypothesis),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      opportunityId: row['opportunity_id'],
      statement: row['statement'],
      audience: row['audience'],
      geo: row['geo'],
      offer: row['offer'],
      price: money(row['price_usd_cents']),
      channel: row['channel'],
      creative: row['creative'],
      cta: row['cta'],
      validationMethod: row['validation_method'],
      successMetric: readMetric(row),
      budget: money(row['budget_usd_cents']),
      stopLoss: money(row['stop_loss_usd_cents']),
      minimumData: row['minimum_data'],
      parentId: row['parent_id'],
      status: row['status'],
      ...readMutableMeta(row),
    }),
};

export const experimentsTable: TableSpec<Experiment> = {
  entity: 'experiment',
  table: 'experiments',
  schema: experimentSchema,
  links: {
    resultAssetIds: {
      table: 'experiment_result_assets',
      parentColumn: 'experiment_id',
      childColumn: 'knowledge_asset_id',
      ids: (experiment) => experiment.result?.assetIds ?? [],
    },
  },
  toColumns: (experiment) => ({
    id: experiment.id,
    opportunity_id: experiment.opportunityId,
    hypothesis_id: experiment.hypothesisId,
    artifact: experiment.artifact,
    description: experiment.description,
    build_max_money_usd_cents: cents(experiment.buildBudget.maxMoney),
    build_max_ai_cost_usd_cents: cents(experiment.buildBudget.maxAiCost),
    build_max_human_hours: experiment.buildBudget.maxHumanHours,
    build_max_calendar_days: experiment.buildBudget.maxCalendarDays,
    test_budget_usd_cents: cents(experiment.testBudget),
    stop_loss_usd_cents: cents(experiment.stopLoss),
    ...metricColumns(experiment.successMetric),
    kill_criteria: experiment.killCriteria,
    expected_evidence: experiment.expectedEvidence,
    status: experiment.status,
    honest_checks: [...experiment.honestChecks],
    checks_confirmed_at: experiment.checksConfirmedAt ?? null,
    approval_request_id: experiment.approvalRequestId ?? null,
    started_at: experiment.startedAt ?? null,
    ended_at: experiment.endedAt ?? null,
    stop_reason: experiment.stopReason ?? null,
    result_outcome: experiment.result?.outcome ?? null,
    result_summary: experiment.result?.summary ?? null,
    ...mutableMetaColumns(experiment),
  }),
  fromRow: (row, links) =>
    withoutNulls({
      id: row['id'],
      opportunityId: row['opportunity_id'],
      hypothesisId: row['hypothesis_id'],
      artifact: row['artifact'],
      description: row['description'],
      buildBudget: {
        maxMoney: money(row['build_max_money_usd_cents']),
        maxAiCost: money(row['build_max_ai_cost_usd_cents']),
        maxHumanHours: row['build_max_human_hours'],
        maxCalendarDays: row['build_max_calendar_days'],
      },
      testBudget: money(row['test_budget_usd_cents']),
      stopLoss: money(row['stop_loss_usd_cents']),
      successMetric: readMetric(row),
      killCriteria: row['kill_criteria'],
      expectedEvidence: row['expected_evidence'],
      status: row['status'],
      honestChecks: row['honest_checks'],
      checksConfirmedAt: instant(row['checks_confirmed_at']),
      approvalRequestId: row['approval_request_id'],
      startedAt: instant(row['started_at']),
      endedAt: instant(row['ended_at']),
      stopReason: row['stop_reason'],
      result: when(row['result_outcome'], () => ({
        outcome: row['result_outcome'],
        summary: row['result_summary'],
        assetIds: links['resultAssetIds'],
      })),
      ...readMutableMeta(row),
    }),
};

export const costEntriesTable: TableSpec<CostEntry> = {
  entity: 'cost_entry',
  table: 'cost_entries',
  schema: costEntrySchema,
  links: {},
  toColumns: (entry) => ({
    id: entry.id,
    category: entry.category,
    amount_usd_cents: cents(entry.amount),
    description: entry.description,
    incurred_at: entry.incurredAt,
    recurring: entry.recurring,
    opportunity_id: entry.allocation.opportunityId ?? null,
    hypothesis_id: entry.allocation.hypothesisId ?? null,
    experiment_id: entry.allocation.experimentId ?? null,
    approval_request_id: entry.approvalRequestId ?? null,
    reversal_of: entry.reversalOf ?? null,
    ...immutableMetaColumns(entry),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      category: row['category'],
      amount: money(row['amount_usd_cents']),
      description: row['description'],
      incurredAt: instant(row['incurred_at']),
      recurring: row['recurring'],
      allocation: withoutNulls({
        opportunityId: row['opportunity_id'],
        hypothesisId: row['hypothesis_id'],
        experimentId: row['experiment_id'],
      }),
      approvalRequestId: row['approval_request_id'],
      reversalOf: row['reversal_of'],
      ...readImmutableMeta(row),
    }),
};

export const revenueEntriesTable: TableSpec<RevenueEntry> = {
  entity: 'revenue_entry',
  table: 'revenue_entries',
  schema: revenueEntrySchema,
  links: {},
  toColumns: (entry) => ({
    id: entry.id,
    kind: entry.kind,
    amount_usd_cents: cents(entry.amount),
    customers: entry.customers,
    description: entry.description,
    received_at: entry.receivedAt,
    opportunity_id: entry.allocation.opportunityId ?? null,
    hypothesis_id: entry.allocation.hypothesisId ?? null,
    experiment_id: entry.allocation.experimentId ?? null,
    client_id: entry.allocation.clientId ?? null,
    reversal_of: entry.reversalOf ?? null,
    ...immutableMetaColumns(entry),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      kind: row['kind'],
      amount: money(row['amount_usd_cents']),
      customers: row['customers'],
      description: row['description'],
      receivedAt: instant(row['received_at']),
      allocation: withoutNulls({
        opportunityId: row['opportunity_id'],
        hypothesisId: row['hypothesis_id'],
        experimentId: row['experiment_id'],
        clientId: row['client_id'],
      }),
      reversalOf: row['reversal_of'],
      ...readImmutableMeta(row),
    }),
};

/** JSON text read back for schema validation; text that is not JSON fails validation. */
function jsonText(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

export const mediaAssetsTable: TableSpec<MediaAsset> = {
  entity: 'media_asset',
  table: 'media_assets',
  schema: mediaAssetSchema,
  links: {},
  toColumns: (asset) => ({
    id: asset.id,
    kind: asset.kind,
    experiment_id: asset.experimentId,
    hypothesis_id: asset.hypothesisId,
    opportunity_id: asset.opportunityId,
    content: JSON.stringify(asset.content),
    slug: asset.slug,
    preview_token: asset.previewToken,
    status: asset.status,
    release_checks: [...asset.releaseChecks],
    released_at: asset.releasedAt ?? null,
    ...mutableMetaColumns(asset),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      kind: row['kind'],
      experimentId: row['experiment_id'],
      hypothesisId: row['hypothesis_id'],
      opportunityId: row['opportunity_id'],
      content: jsonText(row['content']),
      slug: row['slug'],
      previewToken: row['preview_token'],
      status: row['status'],
      releaseChecks: row['release_checks'],
      releasedAt: instant(row['released_at']),
      ...readMutableMeta(row),
    }),
};

export const contributionsTable: TableSpec<Contribution> = {
  entity: 'contribution',
  table: 'contributions',
  schema: contributionSchema,
  links: {},
  toColumns: (contribution) => ({
    id: contribution.id,
    ...actorColumns('contributor', contribution.contributor),
    kind: contribution.kind,
    description: contribution.description,
    ...subjectColumns(contribution.subject),
    occurred_at: contribution.occurredAt,
    status: contribution.status,
    reviewed_by_type: contribution.review?.reviewedBy.type ?? null,
    reviewed_by_id: contribution.review?.reviewedBy.id ?? null,
    reviewed_at: contribution.review?.reviewedAt ?? null,
    review_note: contribution.review?.note ?? null,
    ...mutableMetaColumns(contribution),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      contributor: actor(row['contributor_type'], row['contributor_id']),
      kind: row['kind'],
      description: row['description'],
      subject: readSubject(row),
      occurredAt: instant(row['occurred_at']),
      status: row['status'],
      review: when(row['reviewed_at'], () => ({
        reviewedBy: actor(row['reviewed_by_type'], row['reviewed_by_id']),
        reviewedAt: instant(row['reviewed_at']),
        note: row['review_note'],
      })),
      ...readMutableMeta(row),
    }),
};

export const rewardsTable: TableSpec<Reward> = {
  entity: 'reward',
  table: 'rewards',
  schema: rewardSchema,
  links: {
    contributionIds: {
      table: 'reward_contributions',
      parentColumn: 'reward_id',
      childColumn: 'contribution_id',
      ids: (reward) => reward.contributionIds,
    },
  },
  toColumns: (reward) => ({
    id: reward.id,
    ...actorColumns('contributor', reward.contributor),
    amount_usd_cents: cents(reward.amount),
    rule_id: reward.ruleId,
    note: reward.note ?? null,
    status: reward.status,
    approval_request_id: reward.approvalRequestId ?? null,
    paid_at: reward.payment?.paidAt ?? null,
    payment_reference: reward.payment?.reference ?? null,
    ...mutableMetaColumns(reward),
  }),
  fromRow: (row, links) =>
    withoutNulls({
      id: row['id'],
      contributor: actor(row['contributor_type'], row['contributor_id']),
      contributionIds: links['contributionIds'],
      amount: money(row['amount_usd_cents']),
      ruleId: row['rule_id'],
      note: row['note'],
      status: row['status'],
      approvalRequestId: row['approval_request_id'],
      payment: when(row['paid_at'], () => ({
        paidAt: instant(row['paid_at']),
        reference: row['payment_reference'],
      })),
      ...readMutableMeta(row),
    }),
};

export const knowledgeAssetsTable: TableSpec<KnowledgeAsset> = {
  entity: 'knowledge_asset',
  table: 'knowledge_assets',
  schema: knowledgeAssetSchema,
  links: {
    evidenceIds: {
      table: 'knowledge_asset_evidence',
      parentColumn: 'knowledge_asset_id',
      childColumn: 'evidence_id',
      ids: (asset) => asset.links.evidenceIds,
    },
  },
  toColumns: (asset) => ({
    id: asset.id,
    kind: asset.kind,
    title: asset.title,
    summary: asset.summary,
    body: asset.body ?? null,
    opportunity_id: asset.links.opportunityId ?? null,
    hypothesis_id: asset.links.hypothesisId ?? null,
    experiment_id: asset.links.experimentId ?? null,
    tags: asset.tags,
    supersedes: asset.supersedes ?? null,
    ...immutableMetaColumns(asset),
  }),
  fromRow: (row, links) =>
    withoutNulls({
      id: row['id'],
      kind: row['kind'],
      title: row['title'],
      summary: row['summary'],
      body: row['body'],
      links: withoutNulls({
        evidenceIds: links['evidenceIds'],
        opportunityId: row['opportunity_id'],
        hypothesisId: row['hypothesis_id'],
        experimentId: row['experiment_id'],
      }),
      tags: row['tags'],
      supersedes: row['supersedes'],
      ...readImmutableMeta(row),
    }),
};

export const systemControlsTable: TableSpec<SystemControl> = {
  entity: 'system_control',
  table: 'system_controls',
  schema: systemControlSchema,
  links: {},
  toColumns: (control) => ({
    id: control.id,
    key: control.key,
    status: control.status,
    reason: control.reason ?? null,
    ...mutableMetaColumns(control),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      key: row['key'],
      status: row['status'],
      reason: row['reason'],
      ...readMutableMeta(row),
    }),
};

export const principalsTable: TableSpec<Principal> = {
  entity: 'principal',
  table: 'principals',
  schema: principalSchema,
  links: {},
  toColumns: (principal) => ({
    id: principal.id,
    actor_type: principal.actor.type,
    actor_id: principal.actor.id,
    display_name: principal.displayName,
    purpose: principal.purpose,
    status: principal.status,
    ...mutableMetaColumns(principal),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      actor: actor(row['actor_type'], row['actor_id']),
      displayName: row['display_name'],
      purpose: row['purpose'],
      status: row['status'],
      ...readMutableMeta(row),
    }),
};

export const sourceSnapshotsTable: TableSpec<SourceSnapshot> = {
  entity: 'source_snapshot',
  table: 'source_snapshots',
  schema: sourceSnapshotSchema,
  links: {},
  toColumns: (snapshot) => ({
    id: snapshot.id,
    source_id: snapshot.sourceId,
    request_url: snapshot.requestUrl,
    fetched_at: snapshot.fetchedAt,
    content_sha256: snapshot.contentSha256,
    item_count: snapshot.itemCount,
    evidence_count: snapshot.evidenceCount,
    ...immutableMetaColumns(snapshot),
  }),
  fromRow: (row) => ({
    id: row['id'],
    sourceId: row['source_id'],
    requestUrl: row['request_url'],
    fetchedAt: instant(row['fetched_at']),
    contentSha256: row['content_sha256'],
    itemCount: row['item_count'],
    evidenceCount: row['evidence_count'],
    ...readImmutableMeta(row),
  }),
};

export const leadsTable: TableSpec<Lead> = {
  entity: 'lead',
  table: 'leads',
  schema: leadSchema,
  links: {},
  toColumns: (lead) => ({
    id: lead.id,
    experiment_id: lead.experimentId,
    hypothesis_id: lead.hypothesisId,
    opportunity_id: lead.opportunityId,
    media_asset_id: lead.mediaAssetId,
    channel: lead.channel,
    utm_source: lead.utmSource ?? null,
    consent_at: lead.consentAt,
    status: lead.status,
    outcome: lead.outcome ?? null,
    outcome_at: lead.outcomeAt ?? null,
    contact_erased_at: lead.contactErasedAt ?? null,
    ...mutableMetaColumns(lead),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      experimentId: row['experiment_id'],
      hypothesisId: row['hypothesis_id'],
      opportunityId: row['opportunity_id'],
      mediaAssetId: row['media_asset_id'],
      channel: row['channel'],
      utmSource: row['utm_source'],
      consentAt: instant(row['consent_at']),
      status: row['status'],
      outcome: row['outcome'],
      outcomeAt: instant(row['outcome_at']),
      contactErasedAt: instant(row['contact_erased_at']),
      ...readMutableMeta(row),
    }),
};

export const checkoutsTable: TableSpec<Checkout> = {
  entity: 'checkout',
  table: 'checkouts',
  schema: checkoutSchema,
  links: {},
  toColumns: (checkout) => ({
    id: checkout.id,
    experiment_id: checkout.experimentId,
    hypothesis_id: checkout.hypothesisId,
    opportunity_id: checkout.opportunityId,
    provider: checkout.provider,
    url: checkout.url,
    status: checkout.status,
    tested_at: checkout.testedAt ?? null,
    ...mutableMetaColumns(checkout),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      experimentId: row['experiment_id'],
      hypothesisId: row['hypothesis_id'],
      opportunityId: row['opportunity_id'],
      provider: row['provider'],
      url: row['url'],
      status: row['status'],
      testedAt: instant(row['tested_at']),
      ...readMutableMeta(row),
    }),
};

// The library (phase 35, ADR-0016): vertical → project → topic.

export const libraryVerticalsTable: TableSpec<LibraryVertical> = {
  entity: 'library_vertical',
  table: 'library_verticals',
  schema: libraryVerticalSchema,
  links: {},
  toColumns: (vertical) => ({
    id: vertical.id,
    name: vertical.name,
    status: vertical.status,
    ...mutableMetaColumns(vertical),
  }),
  fromRow: (row) => ({
    id: row['id'],
    name: row['name'],
    status: row['status'],
    ...readMutableMeta(row),
  }),
};

export const libraryProjectsTable: TableSpec<LibraryProject> = {
  entity: 'library_project',
  table: 'library_projects',
  schema: libraryProjectSchema,
  links: {},
  toColumns: (project) => ({
    id: project.id,
    vertical_id: project.verticalId,
    name: project.name,
    status: project.status,
    ...mutableMetaColumns(project),
  }),
  fromRow: (row) => ({
    id: row['id'],
    verticalId: row['vertical_id'],
    name: row['name'],
    status: row['status'],
    ...readMutableMeta(row),
  }),
};

export const libraryTopicsTable: TableSpec<LibraryTopic> = {
  entity: 'library_topic',
  table: 'library_topics',
  schema: libraryTopicSchema,
  links: {},
  toColumns: (topic) => ({
    id: topic.id,
    project_id: topic.projectId,
    name: topic.name,
    status: topic.status,
    ...mutableMetaColumns(topic),
  }),
  fromRow: (row) => ({
    id: row['id'],
    projectId: row['project_id'],
    name: row['name'],
    status: row['status'],
    ...readMutableMeta(row),
  }),
};

// The owner's own real estate (phase 36, ADR-0016 part 2).

export const propertiesTable: TableSpec<Property> = {
  entity: 'property',
  table: 'properties',
  schema: propertySchema,
  links: {},
  toColumns: (property) => ({
    id: property.id,
    slug: property.slug,
    title: property.title,
    kind: property.kind,
    deal: property.deal,
    region: property.region,
    settlement: property.settlement,
    street: property.street ?? null,
    area_m2: property.areaM2,
    rooms: property.rooms ?? null,
    floor: property.floor ?? null,
    floors: property.floors ?? null,
    land_sotky: property.landSotky ?? null,
    separate_entrance: property.separateEntrance ?? null,
    price_cents: property.priceCents,
    negotiable: property.negotiable,
    condition: property.condition ?? null,
    utilities: property.utilities ?? null,
    rent_terms: property.rentTerms ?? null,
    purpose: property.purpose ?? null,
    nearby: property.nearby ?? null,
    offer: property.offer ?? null,
    cons: property.cons ?? null,
    status: property.status,
    ...mutableMetaColumns(property),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      slug: row['slug'],
      title: row['title'],
      kind: row['kind'],
      deal: row['deal'],
      region: row['region'],
      settlement: row['settlement'],
      street: row['street'],
      areaM2: row['area_m2'],
      rooms: row['rooms'],
      floor: row['floor'],
      floors: row['floors'],
      landSotky: row['land_sotky'],
      separateEntrance: row['separate_entrance'],
      priceCents: row['price_cents'],
      negotiable: row['negotiable'],
      condition: row['condition'],
      utilities: row['utilities'],
      rentTerms: row['rent_terms'],
      purpose: row['purpose'],
      nearby: row['nearby'],
      offer: row['offer'],
      cons: row['cons'],
      status: row['status'],
      ...readMutableMeta(row),
    }),
};

// Agency clients and their work (phase 20c, ADR-0020): codes, never names.

export const clientsTable: TableSpec<Client> = {
  entity: 'client',
  table: 'clients',
  schema: clientSchema,
  links: {},
  toColumns: (client) => ({
    id: client.id,
    code: client.code,
    vertical: client.vertical,
    market: client.market,
    channel: client.channel,
    status: client.status,
    ...mutableMetaColumns(client),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      code: row['code'],
      vertical: row['vertical'],
      market: row['market'],
      channel: row['channel'],
      status: row['status'],
      ...readMutableMeta(row),
    }),
};

export const engagementsTable: TableSpec<Engagement> = {
  entity: 'engagement',
  table: 'engagements',
  schema: engagementSchema,
  links: {},
  toColumns: (engagement) => ({
    id: engagement.id,
    client_id: engagement.clientId,
    package: engagement.package,
    price_cents: engagement.priceCents,
    status: engagement.status,
    ...mutableMetaColumns(engagement),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      clientId: row['client_id'],
      package: row['package'],
      priceCents: row['price_cents'],
      status: row['status'],
      ...readMutableMeta(row),
    }),
};

// The outreach base (phase 44, ADR-0028): businesses by code, never a name.

export const companiesTable: TableSpec<Company> = {
  entity: 'company',
  table: 'companies',
  schema: companySchema,
  links: {},
  toColumns: (company) => ({
    id: company.id,
    code: company.code,
    niche: company.niche,
    area: company.area,
    source: company.source,
    source_record: company.sourceRecord,
    status: company.status,
    ...mutableMetaColumns(company),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      code: row['code'],
      niche: row['niche'],
      area: row['area'],
      source: row['source'],
      sourceRecord: row['source_record'],
      status: row['status'],
      ...readMutableMeta(row),
    }),
};

// Letters to companies (phase 44 part 2b, D-086): codes, steps and mailboxes, never texts.

/** Postgres returns `date` as a Date at midnight UTC (sessions run in UTC). */
function calendarDay(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return typeof value === 'string' ? value.slice(0, 10) : value;
}

export const outreachMailboxesTable: TableSpec<OutreachMailbox> = {
  entity: 'outreach_mailbox',
  table: 'outreach_mailboxes',
  schema: mailboxSchema,
  links: {},
  toColumns: (mailbox) => ({
    id: mailbox.id,
    code: mailbox.code,
    ...actorColumns('seller', mailbox.seller),
    status: mailbox.status,
    pause_reason: mailbox.pauseReason ?? null,
    resumed_at: mailbox.resumedAt ?? null,
    connected_at: mailbox.connectedAt ?? null,
    ...mutableMetaColumns(mailbox),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      code: row['code'],
      seller: actor(row['seller_type'], row['seller_id']),
      status: row['status'],
      pauseReason: row['pause_reason'],
      resumedAt: instant(row['resumed_at']),
      connectedAt: instant(row['connected_at']),
      ...readMutableMeta(row),
    }),
};

export const outreachLettersTable: TableSpec<OutreachLetter> = {
  entity: 'outreach_letter',
  table: 'outreach_letters',
  schema: letterSchema,
  links: {},
  toColumns: (letter) => ({
    id: letter.id,
    company_id: letter.companyId,
    ...actorColumns('seller', letter.seller),
    kind: letter.kind,
    step: letter.step ?? null,
    template: letter.template,
    offer_kind: letter.offerKind,
    intro_variant: letter.introVariant ?? null,
    due_on: letter.dueOn,
    score: letter.score ?? null,
    status: letter.status,
    mailbox_id: letter.mailboxId ?? null,
    sent_at: letter.sentAt ?? null,
    ...mutableMetaColumns(letter),
  }),
  fromRow: (row) =>
    withoutNulls({
      id: row['id'],
      companyId: row['company_id'],
      seller: actor(row['seller_type'], row['seller_id']),
      kind: row['kind'],
      step: row['step'],
      template: row['template'],
      offerKind: row['offer_kind'],
      introVariant: row['intro_variant'],
      dueOn: calendarDay(row['due_on']),
      score: row['score'] === null || row['score'] === undefined ? null : Number(row['score']),
      status: row['status'],
      mailboxId: row['mailbox_id'],
      sentAt: instant(row['sent_at']),
      ...readMutableMeta(row),
    }),
};
