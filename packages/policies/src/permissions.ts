import {
  DomainError,
  needsPrincipal,
  type Actor,
  type ActorType,
  type EntityType,
  type Principal,
} from '@roi-dealer/domain';

/*
 * Roles and permissions (PHASE 04, constitution §2.3, §2.11): what each kind of actor may do.
 * The role of an actor is its type; members, agents and integrations additionally need an
 * active Principal. The domain still decides the details (who may resolve, which transitions).
 */

export const PERMISSIONS = [
  // Owner command center: using the bot at all, then views, audited in access_log.
  'panel.use',
  'status.read',
  'decisions.read',
  'journal.read',
  'history.read',
  'digest.read',
  'access.read',
  // Research: sources, signals, pains, opportunities, hypotheses, knowledge.
  'research.read',
  'research.write',
  'evidence.write',
  // Human gates.
  'approval.request',
  'approval.update',
  'decision.record',
  // Experiments, money and contribution.
  'experiment.write',
  /** Funnel events of own pages (PHASE 21): the page tracker writes only these. */
  'funnel.track',
  'cost.record',
  /**
   * The revenue ledger (PHASE 16): money that came in — recorded by the owner, or by the payment
   * provider's signed webhook (PHASE 20b, ADR-0009).
   */
  'revenue.record',
  /** Orders, refunds and test payments the payment provider reports (PHASE 20b). */
  'payment.record',
  'contribution.write',
  'reward.write',
  // CRM (PHASE 20): a sign-up from a page; reading, moving and erasing leads and contacts.
  'lead.capture',
  'lead.manage',
  /** The owner's own real estate (phase 36, ADR-0016): only the owner adds and changes it. */
  'property.manage',
  /** Agency clients, engagements and their contacts (phase 20c, ADR-0020). */
  'client.manage',
  /** The outreach base (phase 44, ADR-0028): adding, checking and moving companies. */
  'company.write',
  /** Contacts of the outreach base: the site the robot reads, the address a person writes to. */
  'company.contacts',
  /** Letters to companies (phase 44 part 2b): drafting a letter — code and AI propose. */
  'outreach.draft',
  /** A seller's work: sending a letter, marking what came back, answering a client. */
  'outreach.work',
  /** The letters' mailboxes: the owner adds and resumes them; the system's guard pauses them. */
  'outreach.manage',
  /** The owner's open items in the bot: only the owner sees and marks them (/todo, D-098). */
  'todo.manage',
  // Controls.
  'system.control',
  'access.propose',
  'access.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Views of the owner command center. */
export const PANEL_READS = [
  'status.read',
  'decisions.read',
  'journal.read',
  'history.read',
  'digest.read',
  'access.read',
  'research.read',
] as const satisfies readonly Permission[];

/**
 * Least privilege: every role gets only what its work needs. An AI agent proposes and never
 * decides, approves, stops the system or grants access (§2.3); an integration only delivers
 * evidence, costs, the funnel events of own pages and their sign-ups, and the payments the provider
 * reports (the database lets only `integration:lemonsqueezy` write revenue).
 */
export const ROLE_PERMISSIONS: Readonly<Record<ActorType, readonly Permission[]>> = {
  owner: PERMISSIONS,
  system: [
    'digest.read',
    'research.write',
    'evidence.write',
    'approval.request',
    'approval.update',
    'experiment.write',
    'funnel.track',
    'cost.record',
    'contribution.write',
    'reward.write',
    // The retention period erases contacts (PHASE 20, phase 20c).
    'lead.manage',
    'client.manage',
    // Queues companies for operators and erases their contacts after the retention (phase 44).
    'company.write',
    'company.contacts',
    // Drafts the later letters of a chain, cancels stopped ones, pauses a mailbox (phase 44).
    'outreach.draft',
    'outreach.work',
    'outreach.manage',
    'system.control',
    'access.propose',
  ],
  agent: [
    'research.write',
    'evidence.write',
    'approval.request',
    'experiment.write',
    // A drafted letter is a proposal: a person reads and sends it (phase 44).
    'outreach.draft',
  ],
  integration: [
    'evidence.write',
    'cost.record',
    'funnel.track',
    'lead.capture',
    'revenue.record',
    'payment.record',
    // Open data adds companies; the site robot reads their sites and records what it found.
    'company.write',
    'company.contacts',
  ],
  member: [
    'decisions.read',
    'journal.read',
    'history.read',
    'research.write',
    'evidence.write',
    'approval.request',
    'client.manage',
    'company.write',
    'company.contacts',
    'outreach.draft',
    'outreach.work',
  ],
};

export type WriteOperation = 'create' | 'update';

/** The permission each write needs; append-only records are only created. */
export const ENTITY_WRITE_PERMISSIONS: Readonly<
  Record<EntityType, { readonly create: Permission; readonly update?: Permission }>
> = {
  source: { create: 'research.write', update: 'research.write' },
  evidence: { create: 'evidence.write' },
  signal: { create: 'research.write', update: 'research.write' },
  pain: { create: 'research.write', update: 'research.write' },
  opportunity: { create: 'research.write', update: 'research.write' },
  decision: { create: 'decision.record' },
  approval_request: { create: 'approval.request', update: 'approval.update' },
  hypothesis: { create: 'research.write', update: 'research.write' },
  experiment: { create: 'experiment.write', update: 'experiment.write' },
  cost_entry: { create: 'cost.record' },
  contribution: { create: 'contribution.write', update: 'contribution.write' },
  reward: { create: 'reward.write', update: 'reward.write' },
  knowledge_asset: { create: 'research.write' },
  system_control: { create: 'system.control', update: 'system.control' },
  principal: { create: 'access.propose', update: 'access.manage' },
  source_snapshot: { create: 'evidence.write' },
  revenue_entry: { create: 'revenue.record' },
  // An agent's proposal like a hypothesis; only the owner approves it (domain, PHASE 19a).
  media_asset: { create: 'research.write', update: 'research.write' },
  // A sign-up from a page; only the owner (and the retention period) changes it (PHASE 20).
  lead: { create: 'lead.capture', update: 'lead.manage' },
  // The owner sets the payment link; the provider's test payment marks it tested (PHASE 20b).
  checkout: { create: 'experiment.write', update: 'payment.record' },
  // The librarian agent and code file things; only the owner archives (domain, phase 35).
  library_vertical: { create: 'research.write', update: 'research.write' },
  library_project: { create: 'research.write', update: 'research.write' },
  library_topic: { create: 'research.write', update: 'research.write' },
  // Only the owner adds an own object and changes it (domain, phase 36).
  property: { create: 'property.manage', update: 'property.manage' },
  // The owner or a team member adds and moves clients and their work (domain, phase 20c).
  client: { create: 'client.manage', update: 'client.manage' },
  engagement: { create: 'client.manage', update: 'client.manage' },
  // Integrations and people add companies; the domain decides who may move them (phase 44).
  company: { create: 'company.write', update: 'company.write' },
  // The owner adds mailboxes; the domain lets the system only pause them (phase 44).
  outreach_mailbox: { create: 'outreach.manage', update: 'outreach.manage' },
  // Code and AI draft; the domain lets only a letter's seller send it or mark it (phase 44).
  outreach_letter: { create: 'outreach.draft', update: 'outreach.work' },
};

export function writePermission(entity: EntityType, operation: WriteOperation): Permission {
  const permissions = ENTITY_WRITE_PERMISSIONS[entity];
  const permission = operation === 'create' ? permissions.create : permissions.update;
  if (permission === undefined) {
    throw new DomainError('invariant_violation', `${entity} records are never updated`, {
      entity,
    });
  }
  return permission;
}

export function isPermitted(actor: Actor, permission: Permission): boolean {
  return ROLE_PERMISSIONS[actor.type].includes(permission);
}

/** Why access was refused; stored in access_log. */
export const DENIAL_REASONS = [
  'missing_permission',
  'unknown_principal',
  'principal_not_active',
  'not_owner',
  'not_private_chat',
] as const;
export type DenialReason = (typeof DENIAL_REASONS)[number];

export type AccessDecision =
  { readonly allowed: true } | { readonly allowed: false; readonly reason: DenialReason };

/**
 * The full check: the role grants the permission and, for members, agents and integrations,
 * their Principal (looked up by the caller) is active.
 */
export function decideAccess(
  actor: Actor,
  permission: Permission,
  principal: Principal | undefined,
): AccessDecision {
  if (!isPermitted(actor, permission)) return { allowed: false, reason: 'missing_permission' };
  if (needsPrincipal(actor)) {
    if (principal === undefined) return { allowed: false, reason: 'unknown_principal' };
    if (principal.status !== 'active') return { allowed: false, reason: 'principal_not_active' };
  }
  return { allowed: true };
}

/** Throws `permission_denied` unless the role grants the permission (no principal lookup). */
export function assertPermitted(actor: Actor, permission: Permission): void {
  if (!isPermitted(actor, permission)) {
    throw new DomainError('permission_denied', `The ${actor.type} role may not ${permission}`, {
      actor_type: actor.type,
      permission,
    });
  }
}
