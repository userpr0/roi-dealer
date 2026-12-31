import type { Conversation, TransactionScope } from '@roi-dealer/database';
import {
  cancelLetter,
  COMPANY_AFTER_OUTCOME,
  draftLetter,
  lettersDay,
  mailboxPauseReason,
  markLetter,
  moveCompany,
  nextStepDue,
  outreachLetterIdSchema,
  pauseMailbox,
  returnLetter,
  sendLetter,
  type Actor,
  type CalendarDay,
  type Company,
  type CompanyId,
  type CompanyStatus,
  type LetterKind,
  type OutreachLetter,
  type OutreachLetterId,
  type OutreachMailbox,
  type OutreachMailboxId,
  type Timestamp,
} from '@roi-dealer/domain';
import { uuidv7 } from '@roi-dealer/shared';
import { OUTREACH_GUARD, OUTREACH_PLANNER, REPLY_TEMPLATE } from './drafts.js';
import { CHAIN_TEMPLATE, followUpBody } from './follow-ups.js';
import { letterMaterial } from './letter-text.js';

/*
 * What follows a letter (phase 44 part 2b; D-068, D-086, ADR-0031): the next letter of the chain after
 * one that left, the end of a chain after an answer, a refusal or a letter that came back, the answer
 * to a client who wrote. The same steps whoever saw it happen — a person who marks it in the bot, or
 * the worker that sends and reads the mail of a connected mailbox. Each runs inside the caller's
 * transaction; the words for a seller are the bot's.
 */

type LetterScope = Pick<
  TransactionScope,
  | 'repositories'
  | 'outreach'
  | 'outreachVariants'
  | 'outreachReplies'
  | 'outreachResults'
  | 'companies'
  | 'clients'
  | 'mailboxes'
>;

/** Who does it and when. */
export interface Doing {
  readonly actor: Actor;
  readonly at: Timestamp;
}

/** A company somebody wrote to, read again inside the transaction that changes it. */
export interface OpenConversation {
  readonly company: Company;
  readonly conversation: Conversation;
  /** The last letter of its chain that went out, and the mailbox it left from. */
  readonly letter: OutreachLetter;
  readonly mailbox: OutreachMailbox;
}

export async function openConversation(
  scope: Pick<LetterScope, 'repositories' | 'outreachResults'>,
  companyId: CompanyId,
  actor: Actor,
): Promise<OpenConversation | undefined> {
  const [conversation] = await scope.outreachResults.conversations(
    { by: 'company', companyId },
    1,
    actor,
  );
  if (conversation === undefined) return undefined;
  const { companies, outreachLetters, outreachMailboxes } = scope.repositories;
  const company = await companies.getById(companyId);
  const letter = await outreachLetters.getById(conversation.letterId);
  const mailbox = await outreachMailboxes.getById(conversation.mailboxId);
  if (company === undefined || letter === undefined || mailbox === undefined) return undefined;
  return { company, conversation, letter, mailbox };
}

/**
 * Cancels the letters for a company that have not left: of the chain, answers, or both. The draft of
 * an answer takes the client's words with it — nobody needs them any more. A letter already given to
 * Google may have left, so it stays until that is known.
 */
export async function cancelOpenLetters(
  scope: Pick<LetterScope, 'repositories' | 'outreachReplies' | 'mailboxes'>,
  companyId: CompanyId,
  { actor, at }: Doing,
  kinds: readonly LetterKind[] = ['chain', 'answer'],
): Promise<void> {
  const { outreachLetters } = scope.repositories;
  for (const letter of await outreachLetters.listByCompany(companyId)) {
    if (!kinds.includes(letter.kind)) continue;
    if (letter.status !== 'draft') {
      if (letter.status !== 'approved' || (await scope.mailboxes.inFlight(letter.id))) continue;
    }
    await outreachLetters.update(cancelLetter(letter, { actor, at }), actor);
    if (letter.kind === 'answer') await scope.outreachReplies.forgetTexts(letter.id, actor);
  }
}

/** Every approved letter of a mailbox that no longer sends is a draft again; returns how many. */
export async function returnApproved(
  scope: Pick<LetterScope, 'repositories' | 'mailboxes'>,
  mailboxId: OutreachMailboxId,
  { actor, at }: Doing,
  kinds: readonly LetterKind[] = ['chain', 'answer'],
): Promise<number> {
  const { outreachLetters } = scope.repositories;
  let returned = 0;
  for (const letterId of await scope.mailboxes.waitingIn(mailboxId, actor)) {
    const letter = await outreachLetters.getById(letterId);
    if (letter === undefined || !kinds.includes(letter.kind)) continue;
    await outreachLetters.update(returnLetter(letter, { actor, at }), actor);
    returned += 1;
  }
  return returned;
}

/** What a chain does after its letter left. */
export type ChainStep =
  | { readonly kind: 'next'; readonly step: number; readonly dueOn: CalendarDay }
  /** It was the last letter, the company has answered meanwhile, or there is nothing to write from. */
  | { readonly kind: 'last' | 'answered' | 'no_data' };

/**
 * A letter to a new company left the mailbox: the company is written to, and code drafts the next
 * letter for its day. The chain goes on only while the company keeps silent.
 */
export async function chainLetterLeft(
  scope: LetterScope,
  letter: OutreachLetter,
  mailbox: OutreachMailbox,
  { actor, at }: Doing,
): Promise<ChainStep> {
  const { companies, outreachLetters } = scope.repositories;
  await outreachLetters.update(sendLetter(letter, mailbox, { actor, at }), actor);
  const step = letter.step ?? 1;
  let company = await companies.getById(letter.companyId);
  if (step === 1) {
    await scope.outreachVariants.take(letter.id, actor, at);
    if (company?.status === 'queued') {
      company = moveCompany(company, 'contacted', { actor, at });
      await companies.update(company, actor);
    }
  }
  if (step >= 3) return { kind: 'last' };
  if (company?.status !== 'contacted') return { kind: 'answered' };
  const facts = await scope.outreach.letterFacts(letter.id, actor);
  const material = facts === undefined ? undefined : letterMaterial(facts, letter);
  if (material === undefined) return { kind: 'no_data' };
  const today = lettersDay(at);
  const letters = await outreachLetters.listByCompany(letter.companyId);
  const firstSent = letters.find((item) => item.step === 1 && item.sentAt !== undefined);
  const next = step === 1 ? 2 : 3;
  const dueOn = nextStepDue(next, {
    first: step === 1 ? today : lettersDay(firstSent?.sentAt ?? at),
    second: step === 2 ? today : undefined,
  });
  const draft = draftLetter(
    {
      companyId: letter.companyId,
      seller: letter.seller,
      kind: 'chain',
      step: next,
      template: CHAIN_TEMPLATE,
      offerKind: letter.offerKind,
      ...(letter.introVariant === undefined ? {} : { introVariant: letter.introVariant }),
      dueOn,
    },
    { id: outreachLetterIdSchema.parse(uuidv7()), actor: OUTREACH_PLANNER, at },
  );
  await outreachLetters.insert(draft);
  await scope.outreach.saveLetterText(
    draft.id,
    { body: followUpBody(next, material) },
    OUTREACH_PLANNER,
    at,
  );
  return { kind: 'next', step: next, dueOn };
}

/** The client has our answer: nobody waits until they write again. */
export async function stopWaiting(
  scope: Pick<LetterScope, 'repositories'>,
  companyId: CompanyId,
  { actor, at }: Doing,
): Promise<void> {
  const { companies } = scope.repositories;
  const company = await companies.getById(companyId);
  if (company?.status !== 'replied') return;
  await companies.update(moveCompany(company, 'contacted', { actor, at }), actor);
}

/** An answer to a client left: the client's words and every draft of the answer are deleted. */
export async function answerLeft(
  scope: LetterScope,
  answer: OutreachLetter,
  mailbox: OutreachMailbox,
  { actor, at }: Doing,
): Promise<void> {
  await scope.repositories.outreachLetters.update(
    sendLetter(answer, mailbox, { actor, at }),
    actor,
  );
  await scope.outreachVariants.take(answer.id, actor, at);
  await scope.outreachReplies.forgetTexts(answer.id, actor);
  await stopWaiting(scope, answer.companyId, { actor, at });
}

/** The card's text for a letter without words. */
export const NO_WORDS = '(A letter without text: a picture or a file.)';

/**
 * Drafts the answer to a client who wrote: an older draft goes, the client's words are kept for a
 * short time and the worker is asked to write. A letter without words is for the person to read.
 */
export async function draftAnswer(
  scope: LetterScope,
  letter: OutreachLetter,
  client: { readonly text: string; readonly keptSince?: Timestamp | undefined },
  { actor, at }: Doing,
): Promise<OutreachLetterId> {
  await cancelOpenLetters(scope, letter.companyId, { actor, at }, ['answer']);
  const answer = draftLetter(
    {
      companyId: letter.companyId,
      seller: letter.seller,
      kind: 'answer',
      template: REPLY_TEMPLATE,
      offerKind: letter.offerKind,
      ...(letter.introVariant === undefined ? {} : { introVariant: letter.introVariant }),
      dueOn: lettersDay(at),
    },
    { id: outreachLetterIdSchema.parse(uuidv7()), actor, at },
  );
  await scope.repositories.outreachLetters.insert(answer);
  const words = client.text.trim();
  await scope.outreachReplies.saveClientText(
    answer.id,
    words === '' ? NO_WORDS : words,
    actor,
    client.keptSince ?? at,
  );
  if (words !== '') await scope.outreachVariants.ask(answer.id, actor, at);
  return answer.id;
}

/** What a company answered, or what became of the letter to it. */
export type CompanyMark = 'replied' | 'bounced' | 'not_interested' | 'stop' | 'complaint';

/** The company said no: its address goes to «do not write», every contact with it is deleted. */
async function forgetAddress(
  scope: LetterScope,
  { company, letter }: OpenConversation,
  { actor, at }: Doing,
): Promise<void> {
  const address = await scope.outreach.letterAddress(letter.id, actor);
  if (address?.email !== undefined) {
    await scope.clients.refuse(address.email, actor, at);
    await scope.companies.forgetEmail(address.email, actor);
  }
  await scope.companies.eraseContact(company.id, actor);
}

/**
 * Records what a company answered: its chain stops, a refusal deletes the address for good, returned
 * letters or a complaint pause the mailbox at once — its approved letters are drafts again.
 * `heardAt` is when the company wrote: the client waits since then.
 */
export async function markCompany(
  scope: LetterScope,
  marked: OpenConversation,
  mark: CompanyMark,
  { actor, at, heardAt = at }: Doing & { readonly heardAt?: Timestamp | undefined },
): Promise<{ readonly paused: boolean }> {
  const { company, letter, mailbox } = marked;
  const { companies, outreachLetters, outreachMailboxes } = scope.repositories;
  const move = (status: CompanyStatus) =>
    companies.update(moveCompany(company, status, { actor, at }), actor);
  const pause = async (reason: 'bounces' | 'complaint'): Promise<boolean> => {
    if (mailbox.status !== 'active') return false;
    const guard = { actor: OUTREACH_GUARD, at };
    await outreachMailboxes.update(pauseMailbox(mailbox, reason, guard), OUTREACH_GUARD);
    // An answer to a client leaves from a paused mailbox too.
    await returnApproved(scope, mailbox.id, guard, ['chain']);
    return true;
  };

  await cancelOpenLetters(scope, company.id, { actor, at });
  if (mark === 'bounced') {
    await outreachLetters.update(markLetter(letter, 'bounced', { actor, at }), actor);
    await move('lost');
    const recent = await scope.outreach.mailboxRecent(
      mailbox.id,
      mailbox.resumedAt ?? mailbox.createdAt,
      actor,
    );
    const reason = mailboxPauseReason(recent.letters, recent.complaints);
    return { paused: reason !== undefined && (await pause(reason)) };
  }
  if (mark === 'complaint' && letter.status === 'sent') {
    await outreachLetters.update(markLetter(letter, 'complained', { actor, at }), actor);
  }
  if (mark === 'stop' || mark === 'complaint') await forgetAddress(scope, marked, { actor, at });
  await scope.outreachResults.recordOutcome({ letterId: letter.id, outcome: mark }, actor, heardAt);
  await move(COMPANY_AFTER_OUTCOME[mark]);
  return { paused: mark === 'complaint' && (await pause('complaint')) };
}
