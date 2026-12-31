import type { GmailIds, NewsReason, TransactionScope } from '@roi-dealer/database';
import {
  lettersDay,
  markLetter,
  MAX_CLIENT_TEXT,
  outreachLetterIdSchema,
  recordSentAnswer,
  timestampMs,
  type CompanyId,
  type MailKind,
  type MailNews,
  type OutreachLetterId,
  type OutreachMailboxId,
  type Timestamp,
} from '@roi-dealer/domain';
import { uuidv7 } from '@roi-dealer/shared';
import { REPLY_TEMPLATE } from '../drafts.js';
import {
  cancelOpenLetters,
  draftAnswer,
  markCompany,
  NO_WORDS,
  openConversation,
  stopWaiting,
} from '../progress.js';
import type { IncomingMail } from './incoming.js';
import { OUTREACH_MAILER } from './sign-in.js';

/*
 * What a message about our letters changes (ADR-0031), one transaction each: a letter that came back
 * may pause its mailbox, a plain «stop» closes the address at once, an answer stops the chain, keeps
 * the client's words for the draft and calls the seller. What a person has already marked in the bot
 * is only recorded. Automatic answers change nothing; one that a person may have written is shown
 * to its seller.
 */

/** A message about our letter, found in a connected mailbox. */
export interface Arrival {
  readonly mailboxId: OutreachMailboxId;
  /** The last letter we sent in its thread, or to its writer. */
  readonly letterId: OutreachLetterId;
  readonly ids: GmailIds;
  readonly receivedAt: Timestamp;
  /** Who wrote it. */
  readonly sender?: string | undefined;
  /** `sent_by_hand`: the seller wrote it in Gmail. */
  readonly mail: IncomingMail | { readonly kind: 'sent_by_hand' };
}

/** Letters a client sends one after another are answered together. */
const SAME_LETTER_MS = 3_600_000;

const record = (scope: TransactionScope, arrival: Arrival, kind: MailKind): Promise<boolean> =>
  scope.mailboxes.recordMessage(
    {
      ...arrival.ids,
      mailboxId: arrival.mailboxId,
      letterId: arrival.letterId,
      kind,
      receivedAt: arrival.receivedAt,
    },
    OUTREACH_MAILER,
  );

/** The client's words, after those they sent within the hour and nobody has answered yet. */
async function wordsOf(
  scope: TransactionScope,
  companyId: CompanyId,
  text: string,
  at: Timestamp,
): Promise<{ readonly text: string; readonly keptSince: Timestamp }> {
  const open = await scope.outreachReplies.openReply(companyId, OUTREACH_MAILER, at);
  const before =
    open === undefined
      ? undefined
      : await scope.outreachReplies.clientText(open.letterId, OUTREACH_MAILER, at);
  if (
    before === undefined ||
    before.text === NO_WORDS ||
    timestampMs(at) - timestampMs(before.recordedAt) > SAME_LETTER_MS
  ) {
    return { text, keptSince: at };
  }
  return {
    text: `${before.text}\n\n${text}`.trim().slice(-MAX_CLIENT_TEXT),
    // The first words are deleted in time: the new ones go with them.
    keptSince: before.recordedAt,
  };
}

/**
 * Applies a message to the company it came from. Returns false when it has to wait for the next
 * look at the mailbox: the seller's answer to this company is leaving right now.
 */
export async function takeArrival(
  scope: TransactionScope,
  arrival: Arrival,
  at: Timestamp,
): Promise<boolean> {
  const doing = { actor: OUTREACH_MAILER, at };
  const { outreachLetters, outreachMailboxes } = scope.repositories;
  const letter = await outreachLetters.getById(arrival.letterId);
  const mailbox = await outreachMailboxes.getById(arrival.mailboxId);
  const opened =
    letter === undefined
      ? undefined
      : await openConversation(scope, letter.companyId, OUTREACH_MAILER);
  if (letter === undefined || mailbox === undefined || opened === undefined) return true;
  const { company, conversation } = opened;
  const letters = await outreachLetters.listByCompany(company.id);
  if (letters.some((item) => item.kind === 'answer' && item.status === 'approved')) return false;
  const tell = (kind: MailNews, letterId: OutreachLetterId, reason?: NewsReason): Promise<void> =>
    scope.mailboxes.addNews({ kind, mailboxId: mailbox.id, letterId, reason }, OUTREACH_MAILER, at);
  const { mail, receivedAt } = arrival;

  if (mail.kind === 'delay') {
    await record(scope, arrival, 'delay');
    return true;
  }
  if (mail.kind === 'auto_reply') {
    const fresh = await record(scope, arrival, 'auto_reply');
    if (fresh && !mail.sure && company.status !== 'do_not_contact') {
      await tell('auto_reply', opened.letter.id);
    }
    return true;
  }
  if (mail.kind === 'bounce') {
    if (!(await record(scope, arrival, 'bounce')) || letter.status !== 'sent') return true;
    if (letter.kind === 'answer') {
      await outreachLetters.update(markLetter(letter, 'bounced', doing), OUTREACH_MAILER);
      await tell('not_sent', letter.id, 'returned');
    } else if (company.status === 'contacted') {
      const { paused } = await markCompany(scope, { ...opened, letter, mailbox }, 'bounced', doing);
      if (paused) await tell('paused', letter.id, 'bounces');
    }
    return true;
  }
  if (mail.kind === 'sent_by_hand') {
    if (!(await record(scope, arrival, 'sent_by_hand'))) return true;
    const { answeredAt } = conversation;
    if (
      company.status !== 'replied' ||
      answeredAt === undefined ||
      timestampMs(receivedAt) < timestampMs(answeredAt)
    ) {
      return true;
    }
    await cancelOpenLetters(scope, company.id, doing, ['answer']);
    const answer = recordSentAnswer(
      {
        companyId: company.id,
        seller: opened.letter.seller,
        template: REPLY_TEMPLATE,
        offerKind: opened.letter.offerKind,
        ...(opened.letter.introVariant === undefined
          ? {}
          : { introVariant: opened.letter.introVariant }),
        dueOn: lettersDay(at),
      },
      mailbox,
      { id: outreachLetterIdSchema.parse(uuidv7()), ...doing },
    );
    await outreachLetters.insert(answer);
    await stopWaiting(scope, company.id, doing);
    await tell('answer_sent', answer.id, 'by_hand');
    return true;
  }

  // A client's «no» to our question is not a refusal of letters: a person reads it.
  const optedOut =
    mail.kind === 'stop' && (mail.said === 'stop' || conversation.answeredAt === undefined);
  if (company.status === 'won' || company.status === 'do_not_contact') {
    const fresh = await record(scope, arrival, 'client');
    // «Stop» once more changes nothing: the address is closed already.
    if (fresh && !(optedOut && company.status === 'do_not_contact')) {
      await tell('client', opened.letter.id);
    }
    return true;
  }
  if (optedOut) {
    if (!(await record(scope, arrival, 'stop'))) return true;
    if (arrival.sender !== undefined) {
      await scope.clients.refuse(arrival.sender, OUTREACH_MAILER, at);
      await scope.companies.forgetEmail(arrival.sender, OUTREACH_MAILER);
    }
    await markCompany(scope, opened, 'stop', { ...doing, heardAt: receivedAt });
    await tell('stop', opened.letter.id);
    return true;
  }
  if (!(await record(scope, arrival, 'reply'))) return true;
  if (await scope.outreachResults.markedSince(company.id, receivedAt, OUTREACH_MAILER)) return true;
  const words = await wordsOf(scope, company.id, mail.text, at);
  if (company.status !== 'replied') {
    await markCompany(scope, opened, 'replied', { ...doing, heardAt: receivedAt });
  }
  const answerId = await draftAnswer(scope, opened.letter, words, doing);
  await tell('reply', answerId);
  return true;
}

/** The usual steps cannot be taken: the message is recorded and a person is asked to read it. */
export async function leaveToPerson(
  scope: TransactionScope,
  arrival: Arrival,
  at: Timestamp,
): Promise<void> {
  if (!(await record(scope, arrival, 'client'))) return;
  const { mailboxId, letterId } = arrival;
  await scope.mailboxes.addNews({ kind: 'client', mailboxId, letterId }, OUTREACH_MAILER, at);
}
