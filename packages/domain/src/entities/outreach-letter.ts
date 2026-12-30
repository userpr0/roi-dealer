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
  type Timestamp,
} from '../primitives.js';
import { defineStateMachine } from '../state-machine.js';

/*
 * The letters to companies (phase 44 part 2b, D-068, D-086). A mailbox is a work address on the
 * letters' domain, held by one seller; its address lives apart (`mailbox_contacts`). A letter is
 * one step of a company's chain, or a seller's answer to a client: a code, the company, the step,
 * the template and where it was sent from — never its text, which lives apart and is deleted with
 * the company's contacts. AI only drafts; a person sends every letter — by hand, or by approving it
 * for the system to send from a connected mailbox (step 2b-4, ADR-0031): nothing leaves without the
 * press of its seller or the owner.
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
    /** When the owner last lifted a pause: letters that came back before it do not count again. */
    resumedAt: timestampSchema.optional(),
    /** Since when the system reads and sends the mail of this mailbox (ADR-0031). */
    connectedAt: timestampSchema.optional(),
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
  return transition(rest as OutreachMailbox, mailboxLifecycle, mailboxSchema, 'active', context, {
    resumedAt: context.at,
  });
}

/** The mailbox with other facts and the same status: a new version, validated again. */
function revisedMailbox(
  mailbox: OutreachMailbox,
  connectedAt: Timestamp | undefined,
  context: DomainContext,
): OutreachMailbox {
  const { connectedAt: _before, ...rest } = mailbox;
  return parseEntity(mailboxSchema, 'outreach_mailbox', {
    ...rest,
    ...(connectedAt === undefined ? {} : { connectedAt }),
    updatedAt: context.at,
    version: mailbox.version + 1,
  });
}

/**
 * A person signed in at Google and the system checked that the address is this mailbox's own
 * (ADR-0031): from now on the system sends its approved letters and reads its answers.
 */
export function connectMailbox(mailbox: OutreachMailbox, context: DomainContext): OutreachMailbox {
  if (context.actor.type !== 'system') {
    throw new DomainError('permission_denied', 'The system records the connection of a mailbox', {
      actor_type: context.actor.type,
    });
  }
  return revisedMailbox(mailbox, context.at, context);
}

/** The owner takes the mailbox back at once, or Google does and the system records it. */
export function disconnectMailbox(
  mailbox: OutreachMailbox,
  context: DomainContext,
): OutreachMailbox {
  const { actor } = context;
  if (actor.type !== 'owner' && actor.type !== 'system') {
    throw new DomainError('permission_denied', 'Only the owner disconnects a mailbox', {
      actor_type: actor.type,
    });
  }
  if (mailbox.connectedAt === undefined) {
    throw new DomainError('invariant_violation', 'The mailbox is not connected', {});
  }
  return revisedMailbox(mailbox, undefined, context);
}

// Letters.

export const LETTER_KINDS = ['chain', 'answer'] as const;
export type LetterKind = (typeof LETTER_KINDS)[number];

export const LETTER_STATUSES = [
  'draft',
  'approved',
  'sent',
  'bounced',
  'complained',
  'cancelled',
] as const;
export type LetterStatus = (typeof LETTER_STATUSES)[number];

/**
 * A draft is sent by hand, approved for the system to send, or cancelled; an approved letter leaves
 * or comes back to the drafts. A sent letter came back, or its company complained.
 */
export const letterLifecycle = defineStateMachine<LetterStatus>('outreach_letter', {
  draft: ['approved', 'sent', 'cancelled'],
  approved: ['sent', 'draft', 'cancelled'],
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
        (letter.mailboxId === undefined) &&
      ['draft', 'cancelled', 'approved'].includes(letter.status) === (letter.sentAt === undefined),
    'a sent letter has its mailbox and time, an approved one its mailbox; a draft has neither',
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
 * A letter leaves only from a mailbox of its own seller. A pause protects a mailbox from new cold
 * letters; an answer to a client who wrote to us goes out from a paused one too.
 */
function assertMayLeave(
  letter: Pick<OutreachLetter, 'seller' | 'kind'>,
  mailbox: OutreachMailbox,
): void {
  if (!sameActor(mailbox.seller, letter.seller)) {
    throw new DomainError('permission_denied', 'The mailbox belongs to another seller', {});
  }
  if (mailbox.status !== 'active' && letter.kind !== 'answer') {
    throw new DomainError('invariant_violation', 'The mailbox is paused', {
      reason: mailbox.pauseReason,
    });
  }
}

/** The letter without its mailbox: it is a draft again, or it will never leave. */
function withoutMailbox(letter: OutreachLetter): OutreachLetter {
  const { mailboxId: _mailbox, ...rest } = letter;
  return rest;
}

/**
 * The seller read the letter and pressed «Отправить»: the system sends exactly it, from this
 * connected mailbox (ADR-0031, option B). Only this press lets a letter out of the system.
 */
export function approveLetter(
  letter: OutreachLetter,
  mailbox: OutreachMailbox,
  context: DomainContext,
): OutreachLetter {
  assertSeller(letter, context.actor);
  assertMayLeave(letter, mailbox);
  if (mailbox.connectedAt === undefined) {
    throw new DomainError('invariant_violation', 'The mailbox is not connected', {});
  }
  return transition(letter, letterLifecycle, letterSchema, 'approved', context, {
    mailboxId: mailbox.id,
  });
}

/** An approved letter is a draft again: its seller took it back, or the system could not send it. */
export function returnLetter(letter: OutreachLetter, context: DomainContext): OutreachLetter {
  if (context.actor.type !== 'system') assertSeller(letter, context.actor);
  return transition(withoutMailbox(letter), letterLifecycle, letterSchema, 'draft', context);
}

/**
 * The letter left: a draft was sent by its seller by hand, an approved letter by the system from the
 * mailbox it was approved for.
 */
export function sendLetter(
  letter: OutreachLetter,
  mailbox: OutreachMailbox,
  context: DomainContext,
): OutreachLetter {
  if (letter.status === 'approved') {
    if (context.actor.type !== 'system') {
      throw new DomainError('permission_denied', 'The system sends an approved letter', {
        actor_type: context.actor.type,
      });
    }
    // It has already left: a pause that came in the same seconds changes nothing.
    if (letter.mailboxId !== mailbox.id) {
      throw new DomainError('invariant_violation', 'Approved for another mailbox', {});
    }
  } else {
    assertSeller(letter, context.actor);
    assertMayLeave(letter, mailbox);
  }
  return transition(letter, letterLifecycle, letterSchema, 'sent', context, {
    mailboxId: mailbox.id,
    sentAt: context.at,
  });
}

/**
 * An answer its seller sent to a client from Gmail itself, seen among the sent mail of a connected
 * mailbox: a person already sent it, the system only records it.
 */
export function recordSentAnswer(
  data: Omit<NewLetter, 'kind' | 'step' | 'score'>,
  mailbox: OutreachMailbox,
  context: CreateContext<OutreachLetterId>,
): OutreachLetter {
  if (context.actor.type !== 'system') {
    throw new DomainError('permission_denied', 'The system records an answer it saw as sent', {
      actor_type: context.actor.type,
    });
  }
  const parsed = newLetterSchema.parse({ ...data, kind: 'answer' });
  assertMayLeave(parsed, mailbox);
  return parseEntity(letterSchema, 'outreach_letter', {
    ...parsed,
    id: context.id,
    status: 'sent',
    mailboxId: mailbox.id,
    sentAt: context.at,
    ...mutableMeta(context),
  });
}

/** A letter that has not left is cancelled when its chain stops — by code, or by its seller. */
export function cancelLetter(letter: OutreachLetter, context: DomainContext): OutreachLetter {
  if (context.actor.type !== 'system') assertSeller(letter, context.actor);
  return transition(withoutMailbox(letter), letterLifecycle, letterSchema, 'cancelled', context);
}

/**
 * A sent letter came back, or the company complained about spam: its seller marks it, or the system
 * read the return in a connected mailbox. A complaint is always read by a person.
 */
export function markLetter(
  letter: OutreachLetter,
  outcome: 'bounced' | 'complained',
  context: DomainContext,
): OutreachLetter {
  if (context.actor.type !== 'system' || outcome !== 'bounced') {
    assertSeller(letter, context.actor);
  }
  return transition(letter, letterLifecycle, letterSchema, outcome, context);
}

/** Sent letters are kept with their text this long, for the quality checks; then only the code. */
export const LETTER_TEXT_RETENTION_DAYS = 30;
