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
import { INTRO_VARIANTS, OFFER_KINDS } from '../offers.js';
import { MAILBOX_PAUSE_REASONS, type MailboxPauseReason } from '../outreach-chain.js';
import {
  actorSchema,
  companyIdSchema,
  sameActor,
  timestampSchema,
  type Actor,
  type ActorType,
} from '../primitives.js';
import { defineStateMachine } from '../state-machine.js';

/*
 * The letters to companies (phase 44 part 2b, D-068, D-086). A mailbox is a work address on the
 * letters' domain, held by one seller; its address lives apart (`mailbox_contacts`). A letter is
 * one step of a company's chain, or a seller's answer to a client: a code, the company, the step,
 * the template and where it was sent from — never its text, which lives apart and is deleted with
 * the company's contacts. A person sends every letter; AI only drafts.
 */

export const outreachMailboxIdSchema = z.uuid().brand<'OutreachMailboxId'>();
export type OutreachMailboxId = z.infer<typeof outreachMailboxIdSchema>;
export const outreachLetterIdSchema = z.uuid().brand<'OutreachLetterId'>();
export type OutreachLetterId = z.infer<typeof outreachLetterIdSchema>;

/** The person who sends: the owner now, sellers with phase 40. */
const sellerSchema = actorSchema.refine(
  (actor) => actor.type === 'owner' || actor.type === 'member',
  'a seller is the owner or a team member',
);

const dayString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

// Mailboxes.

export const MAILBOX_STATUSES = ['active', 'paused'] as const;
export type MailboxStatus = (typeof MAILBOX_STATUSES)[number];

/** `M-01`: the name of a mailbox everywhere outside `mailbox_contacts`. */
export const mailboxCodeSchema = z.string().regex(/^M-\d{2}$/);

export function mailboxCode(sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > 99) {
    throw new DomainError('invariant_violation', 'A mailbox number is 1–99', { sequence });
  }
  return `M-${String(sequence).padStart(2, '0')}`;
}

export const newMailboxSchema = z.strictObject({
  code: mailboxCodeSchema,
  seller: sellerSchema,
});
export type NewMailbox = z.infer<typeof newMailboxSchema>;

export const mailboxSchema = z
  .object({
    ...newMailboxSchema.shape,
    id: outreachMailboxIdSchema,
    status: z.enum(MAILBOX_STATUSES),
    pauseReason: z.enum(MAILBOX_PAUSE_REASONS).optional(),
    ...mutableMetaShape,
  })
  .refine(
    (mailbox) => (mailbox.status === 'paused') === (mailbox.pauseReason !== undefined),
    'a paused mailbox has a reason, an active one has none',
  );
export type OutreachMailbox = z.infer<typeof mailboxSchema>;

export const mailboxLifecycle = defineStateMachine<MailboxStatus>('outreach_mailbox', {
  active: ['paused'],
  paused: ['active'],
});

/** Only the owner adds mailboxes: they are the company's addresses (D-084). */
export function createMailbox(
  data: NewMailbox,
  context: CreateContext<OutreachMailboxId>,
): OutreachMailbox {
  if (context.actor.type !== 'owner') {
    throw new DomainError('owner_required', 'Only the owner adds a mailbox', {
      actor_type: context.actor.type,
    });
  }
  const parsed = newMailboxSchema.parse(data);
  return parseEntity(mailboxSchema, 'outreach_mailbox', {
    ...parsed,
    id: context.id,
    status: 'active',
    ...mutableMeta(context),
  });
}

/**
 * A mailbox pauses on returned letters or a complaint — by the system's guard — or by the owner.
 * Only the owner resumes it (D-073).
 */
export function pauseMailbox(
  mailbox: OutreachMailbox,
  reason: MailboxPauseReason,
  context: DomainContext,
): OutreachMailbox {
  const allowed =
    context.actor.type === 'owner'
      ? reason === 'owner'
      : context.actor.type === 'system' && reason !== 'owner';
  if (!allowed) {
    throw new DomainError('permission_denied', `The ${context.actor.type} may not pause so`, {
      actor_type: context.actor.type,
      reason,
    });
  }
  return transition(mailbox, mailboxLifecycle, mailboxSchema, 'paused', context, {
    pauseReason: reason,
  });
}

export function resumeMailbox(mailbox: OutreachMailbox, context: DomainContext): OutreachMailbox {
  if (context.actor.type !== 'owner') {
    throw new DomainError('owner_required', 'Only the owner resumes a mailbox', {
      actor_type: context.actor.type,
    });
  }
  const { pauseReason: _reason, ...rest } = mailbox;
  return transition(rest as OutreachMailbox, mailboxLifecycle, mailboxSchema, 'active', context);
}

// Letters.

export const LETTER_KINDS = ['chain', 'answer'] as const;
export type LetterKind = (typeof LETTER_KINDS)[number];

export const LETTER_STATUSES = ['draft', 'sent', 'bounced', 'complained', 'cancelled'] as const;
export type LetterStatus = (typeof LETTER_STATUSES)[number];

/** A sent letter came back, or its company complained; a draft is sent or cancelled. */
export const letterLifecycle = defineStateMachine<LetterStatus>('outreach_letter', {
  draft: ['sent', 'cancelled'],
  sent: ['bounced', 'complained'],
  bounced: [],
  complained: [],
  cancelled: [],
});

const templateSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*(?:@\d+)?$/)
  .max(60);

export const newLetterSchema = z
  .strictObject({
    companyId: companyIdSchema,
    seller: sellerSchema,
    kind: z.enum(LETTER_KINDS),
    /** The step of the chain, 1–3; an answer has none. */
    step: z.int().min(1).max(3).optional(),
    /** `write-outreach@1` for a first letter, `chain-<n>` for the later ones, `reply` for answers. */
    template: templateSchema,
    offerKind: z.enum(OFFER_KINDS),
    introVariant: z.enum(INTRO_VARIANTS).optional(),
    /** The letters' day it is due (US Eastern). */
    dueOn: dayString,
    /** Its place in the seller's queue (`queueScore`); first letters only. */
    score: z.number().min(0).max(1_000).optional(),
  })
  .refine(
    (letter) => (letter.kind === 'chain') === (letter.step !== undefined),
    'a chain letter has a step, an answer has none',
  );
export type NewLetter = z.infer<typeof newLetterSchema>;

export const letterSchema = z
  .object({
    ...newLetterSchema.shape,
    id: outreachLetterIdSchema,
    status: z.enum(LETTER_STATUSES),
    mailboxId: outreachMailboxIdSchema.optional(),
    sentAt: timestampSchema.optional(),
    ...mutableMetaShape,
  })
  .refine(
    (letter) =>
      (letter.status === 'draft' || letter.status === 'cancelled') ===
      (letter.sentAt === undefined && letter.mailboxId === undefined),
    'a sent letter has its mailbox and time; a draft has neither',
  );
export type OutreachLetter = z.infer<typeof letterSchema>;

/** Who drafts: code and AI propose, a person may write too (an answer). */
const DRAFTERS: readonly ActorType[] = ['system', 'agent', 'owner', 'member'];

export function draftLetter(
  data: NewLetter,
  context: CreateContext<OutreachLetterId>,
): OutreachLetter {
  if (!DRAFTERS.includes(context.actor.type)) {
    throw new DomainError('permission_denied', `The ${context.actor.type} may not draft letters`, {
      actor_type: context.actor.type,
    });
  }
  const parsed = newLetterSchema.parse(data);
  return parseEntity(letterSchema, 'outreach_letter', {
    ...parsed,
    id: context.id,
    status: 'draft',
    ...mutableMeta(context),
  });
}

/**
 * A seller acts only on their own letters — even through a direct button (D-068). The owner sees
 * and may act on every letter.
 */
export function assertSeller(letter: OutreachLetter, actor: Actor): void {
  if (actor.type === 'owner' || sameActor(letter.seller, actor)) return;
  throw new DomainError('permission_denied', 'This letter belongs to another seller', {
    actor_type: actor.type,
  });
}

/**
 * The seller sent the letter from one of their mailboxes. A pause protects a mailbox from new cold
 * letters; an answer to a client who wrote to us goes out from a paused one too.
 */
export function sendLetter(
  letter: OutreachLetter,
  mailbox: OutreachMailbox,
  context: DomainContext,
): OutreachLetter {
  assertSeller(letter, context.actor);
  if (!sameActor(mailbox.seller, letter.seller)) {
    throw new DomainError('permission_denied', 'The mailbox belongs to another seller', {});
  }
  if (mailbox.status !== 'active' && letter.kind !== 'answer') {
    throw new DomainError('invariant_violation', 'The mailbox is paused', {
      reason: mailbox.pauseReason,
    });
  }
  return transition(letter, letterLifecycle, letterSchema, 'sent', context, {
    mailboxId: mailbox.id,
    sentAt: context.at,
  });
}

/** A draft is cancelled when its chain stops — by code, or by its seller. */
export function cancelLetter(letter: OutreachLetter, context: DomainContext): OutreachLetter {
  if (context.actor.type !== 'system') assertSeller(letter, context.actor);
  return transition(letter, letterLifecycle, letterSchema, 'cancelled', context);
}

/** The seller marks that a sent letter came back, or that the company complained about spam. */
export function markLetter(
  letter: OutreachLetter,
  outcome: 'bounced' | 'complained',
  context: DomainContext,
): OutreachLetter {
  assertSeller(letter, context.actor);
  return transition(letter, letterLifecycle, letterSchema, outcome, context);
}

/** Sent letters are kept with their text this long, for the quality checks; then only the code. */
export const LETTER_TEXT_RETENTION_DAYS = 30;
