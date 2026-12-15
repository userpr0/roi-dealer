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
  clientIdSchema,
  engagementIdSchema,
  type Actor,
  type ClientId,
  type EngagementId,
} from '../primitives.js';
import { defineStateMachine } from '../state-machine.js';
import { hasContactOrLink } from './property.js';

/*
 * Clients of the agency (phase 20c, ADR-0020, D-044 line 1): small businesses that buy content,
 * sites, automations and support. A client is only a code, a vertical, a market, a channel and a
 * status — names, sites, emails and phones live apart in `client_contacts` and are deleted for
 * real. Only the owner (or a team member with the right) moves clients; AI never does.
 */

export const CLIENT_CHANNELS = ['fiverr', 'upwork', 'direct', 'referral', 'inbound'] as const;
export type ClientChannel = (typeof CLIENT_CHANNELS)[number];

/** The markets of D-008: the US first, then the English-speaking Tier-1. */
export const CLIENT_MARKETS = ['US', 'GB', 'CA', 'AU'] as const;
export type ClientMarket = (typeof CLIENT_MARKETS)[number];

export const CLIENT_STATUSES = [
  'prospect',
  'contacted',
  'proposal',
  'won',
  'active',
  'done',
  'lost',
] as const;
export type ClientStatus = (typeof CLIENT_STATUSES)[number];

export const ENGAGEMENT_STATUSES = ['proposed', 'active', 'delivered', 'cancelled'] as const;
export type EngagementStatus = (typeof ENGAGEMENT_STATUSES)[number];

/** The highest price of one engagement: $1 000 000 in cents. */
export const MAX_ENGAGEMENT_PRICE_CENTS = 100_000_000;

/** `C-0001`: the only name of a client outside `client_contacts`. */
export const clientCodeSchema = z.string().regex(/^C-\d{4,6}$/);

export function clientCode(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 999_999) {
    throw new DomainError('invariant_violation', 'A client number is 1–999999', { sequence });
  }
  return `C-${String(sequence).padStart(4, '0')}`;
}

/** A short line without contacts or links: a vertical or a service package. */
const plainLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/[\r\n]/.test(value), { message: 'one line' })
    .refine((value) => !hasContactOrLink(value), { message: 'no contacts or links' });

export const newClientSchema = z.strictObject({
  code: clientCodeSchema,
  vertical: plainLine(60),
  market: z.enum(CLIENT_MARKETS),
  channel: z.enum(CLIENT_CHANNELS),
});
export type NewClient = z.infer<typeof newClientSchema>;

export const clientSchema = z.object({
  ...newClientSchema.shape,
  id: clientIdSchema,
  status: z.enum(CLIENT_STATUSES),
  ...mutableMetaShape,
});
export type Client = z.infer<typeof clientSchema>;

/** ADR-0020 §1: forward along the funnel; `lost` from anywhere; a lost or done client may return. */
export const clientLifecycle = defineStateMachine<ClientStatus>('client', {
  prospect: ['contacted', 'proposal', 'won', 'lost'],
  contacted: ['proposal', 'won', 'lost'],
  proposal: ['contacted', 'won', 'lost'],
  won: ['active', 'done', 'lost'],
  active: ['done', 'lost'],
  done: ['active', 'lost'],
  lost: ['contacted'],
});

export const newEngagementSchema = z.strictObject({
  clientId: clientIdSchema,
  package: plainLine(120),
  priceCents: z.int().min(1).max(MAX_ENGAGEMENT_PRICE_CENTS),
});
export type NewEngagement = z.infer<typeof newEngagementSchema>;

export const engagementSchema = z.object({
  ...newEngagementSchema.shape,
  id: engagementIdSchema,
  status: z.enum(ENGAGEMENT_STATUSES),
  ...mutableMetaShape,
});
export type Engagement = z.infer<typeof engagementSchema>;

export const engagementLifecycle = defineStateMachine<EngagementStatus>('engagement', {
  proposed: ['active', 'cancelled'],
  active: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
});

/** Clients are people's business: the owner or a team member moves them, never AI (ADR-0020 §1). */
function assertClientManager(actor: Actor, action: string): void {
  if (actor.type !== 'owner' && actor.type !== 'member') {
    throw new DomainError('owner_required', `Only the owner or a team member may ${action}`, {
      action,
      actor_type: actor.type,
    });
  }
}

export function createClient(data: NewClient, context: CreateContext<ClientId>): Client {
  assertClientManager(context.actor, 'add a client');
  const parsed = newClientSchema.parse(data);
  return parseEntity(clientSchema, 'client', {
    ...parsed,
    id: context.id,
    status: 'prospect',
    ...mutableMeta(context),
  });
}

export function moveClient(client: Client, status: ClientStatus, context: DomainContext): Client {
  assertClientManager(context.actor, 'move a client');
  return transition(client, clientLifecycle, clientSchema, status, context);
}

export function createEngagement(
  data: NewEngagement,
  context: CreateContext<EngagementId>,
): Engagement {
  assertClientManager(context.actor, 'add an engagement');
  const parsed = newEngagementSchema.parse(data);
  return parseEntity(engagementSchema, 'engagement', {
    ...parsed,
    id: context.id,
    status: 'proposed',
    ...mutableMeta(context),
  });
}

export function moveEngagement(
  engagement: Engagement,
  status: EngagementStatus,
  context: DomainContext,
): Engagement {
  assertClientManager(context.actor, 'move an engagement');
  return transition(engagement, engagementLifecycle, engagementSchema, status, context);
}

/**
 * Contacts are deleted this long after a client was lost (12 months), or after the work was done
 * (36 months) — D-048, lengthened by D-063.
 */
export const LOST_CLIENT_RETENTION_DAYS = 365;
export const DONE_CLIENT_RETENTION_DAYS = 1_095;

/** Where a contact came from (ADR-0020 §4): only lawful ways, entered by hand. */
export const CLIENT_CONTACT_SOURCES = ['platform', 'inbound', 'referral', 'public_site'] as const;
export type ClientContactSource = (typeof CLIENT_CONTACT_SOURCES)[number];
