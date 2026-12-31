import { z } from 'zod';
import {
  mutableMeta,
  mutableMetaShape,
  parseEntity,
  transition,
  type CreateContext,
  type DomainContext,
} from '../entity.js';
import { DomainError } from '../errors.js';
import {
  OUTREACH_AREAS,
  OUTREACH_NICHES,
  type OutreachAreaKey,
  type OutreachNicheKey,
} from '../outreach.js';
import { companyIdSchema, type Actor, type CompanyId } from '../primitives.js';
import { defineStateMachine } from '../state-machine.js';

/*
 * Companies of the outreach base (phase 44, ADR-0028, ADR-0029): businesses — not people — found in
 * open data or added by hand. A company is only a code, a niche, an area, its source record and a
 * status. Its name, site, phone, address and business email live apart in `company_contacts`: no
 * events, deleted for real. Integrations add companies and the robot marks them checked; people
 * move them along the letters; AI never does.
 */

export const COMPANY_STATUSES = [
  'found',
  'checked',
  'queued',
  'contacted',
  'replied',
  'won',
  'lost',
  'do_not_contact',
] as const;
export type CompanyStatus = (typeof COMPANY_STATUSES)[number];

/** `P-000001`: the only name of a company outside `company_contacts`. */
export const companyCodeSchema = z.string().regex(/^P-\d{6}$/);

export function companyCode(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 999_999) {
    throw new DomainError('invariant_violation', 'A company number is 1–999999', { sequence });
  }
  return `P-${String(sequence).padStart(6, '0')}`;
}

const slug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(60);

export const newCompanySchema = z.strictObject({
  code: companyCodeSchema,
  niche: z.enum(
    OUTREACH_NICHES.map((niche) => niche.key) as [OutreachNicheKey, ...OutreachNicheKey[]],
  ),
  area: z.enum(OUTREACH_AREAS.map((area) => area.key) as [OutreachAreaKey, ...OutreachAreaKey[]]),
  /** The `SOURCE_CATALOG` key of the open data, or `manual`. */
  source: slug,
  /** The record id in that source, so a company is added once. */
  sourceRecord: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .regex(/^[A-Za-z0-9._:-]+$/),
});
export type NewCompany = z.infer<typeof newCompanySchema>;

export const companySchema = z.object({
  ...newCompanySchema.shape,
  id: companyIdSchema,
  status: z.enum(COMPANY_STATUSES),
  ...mutableMetaShape,
});
export type Company = z.infer<typeof companySchema>;

/**
 * Along the letters; `do_not_contact` is final; a lost company may answer after all, or be queued
 * again.
 */
export const companyLifecycle = defineStateMachine<CompanyStatus>('company', {
  found: ['checked', 'do_not_contact'],
  checked: ['queued', 'lost', 'do_not_contact'],
  queued: ['contacted', 'checked', 'lost', 'do_not_contact'],
  contacted: ['replied', 'lost', 'do_not_contact'],
  replied: ['contacted', 'won', 'lost', 'do_not_contact'],
  won: ['lost'],
  lost: ['queued', 'replied', 'do_not_contact'],
  do_not_contact: [],
});

/** Who adds companies: an integration from open data, or a person by hand — never AI. */
function assertCompanyCreator(actor: Actor): void {
  if (actor.type !== 'integration' && actor.type !== 'owner' && actor.type !== 'member') {
    throw new DomainError('permission_denied', 'Only an integration or a person adds companies', {
      actor_type: actor.type,
    });
  }
}

/**
 * What the system may record about a company: it queues it for an operator, and a connected mailbox
 * shows by itself that a letter left, came back or was answered (ADR-0031).
 */
const SYSTEM_MOVES: readonly CompanyStatus[] = [
  'queued',
  'contacted',
  'replied',
  'lost',
  'do_not_contact',
];

/**
 * Who moves a company (ADR-0028, ADR-0029, ADR-0031): the robot only marks it checked; the system
 * records what it did or read itself; people do the rest — a deal is always theirs. AI never.
 */
function assertCompanyMover(actor: Actor, status: CompanyStatus): void {
  if (actor.type === 'owner' || actor.type === 'member') return;
  if (actor.type === 'integration' && status === 'checked') return;
  if (actor.type === 'system' && SYSTEM_MOVES.includes(status)) return;
  throw new DomainError(
    'permission_denied',
    `The ${actor.type} may not move a company to ${status}`,
    {
      actor_type: actor.type,
      status,
    },
  );
}

export function createCompany(data: NewCompany, context: CreateContext<CompanyId>): Company {
  assertCompanyCreator(context.actor);
  const parsed = newCompanySchema.parse(data);
  return parseEntity(companySchema, 'company', {
    ...parsed,
    id: context.id,
    status: 'found',
    ...mutableMeta(context),
  });
}

export function moveCompany(
  company: Company,
  status: CompanyStatus,
  context: DomainContext,
): Company {
  assertCompanyMover(context.actor, status);
  return transition(company, companyLifecycle, companySchema, status, context);
}

/**
 * Contacts of companies are deleted this long after they were recorded when no letter was sent,
 * and this long after a company was lost or became a client (the D-063 periods of clients: until
 * then the address keeps other records of the same business out of the letters).
 */
export const UNCONTACTED_COMPANY_RETENTION_DAYS = 365;
export const LOST_COMPANY_RETENTION_DAYS = 365;
export const WON_COMPANY_RETENTION_DAYS = 1_095;
