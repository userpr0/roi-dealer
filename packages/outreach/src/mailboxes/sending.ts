import type { ApprovedLetter, GmailIds, StoredMailboxKey } from '@roi-dealer/database';
import {
  APPROVAL_LIVES_DAYS,
  LETTER_PACE_SECONDS,
  lettersDay,
  mailboxDailyCap,
  returnLetter,
  sendingSlot,
  timestampMs,
  type OutreachLetter,
  type OutreachMailbox,
  type SendFailure,
  type Timestamp,
} from '@roi-dealer/domain';
import { composedLetter, letterMaterial } from '../letter-text.js';
import { checkMailDomain } from '../mail-domain.js';
import { answerLeft, chainLetterLeft } from '../progress.js';
import type { MailDeskDeps } from './context.js';
import { GmailError, type GmailMessage } from './gmail.js';
import { addressesIn } from './incoming.js';
import { rawMessage, type OutgoingMessage } from './message.js';
import { OUTREACH_MAILER } from './sign-in.js';

/*
 * Letters a person approved leave from their mailbox (ADR-0031, option B). Everything is checked
 * again right before the letter goes — the address, the refusals, the text, the day's limit, the
 * hours of the companies and the pace; an answer to a client goes at any hour. The letter is recorded
 * as given to Google before Google gets it: when nobody knows the answer, the sent mail of the
 * mailbox tells whether it left, so no failure sends a letter twice. A letter that cannot go is a
 * draft again and its seller is told why.
 */

const DAY_MS = 86_400_000;
/** The sent mail shows a letter within seconds; after this long it surely did not leave. */
const UNKNOWN_FOR_MS = 120_000;
/** Google's clock and ours differ a little. */
const CLOCKS_DIFFER_MS = 60_000;
const MAX_REFERENCES = 20;
const MESSAGE_ID = /^<[^<>\s]{1,250}>$/;

/** A letter ready to be given to Google. */
interface Ready {
  readonly to: string;
  readonly raw: string;
  readonly threadId?: string | undefined;
}
type Prepared = Ready | { readonly failure: SendFailure };

/** The conversation a letter goes into. */
interface Thread {
  readonly threadId: string;
  readonly subject: string;
  /** Whom the last message was with: a client may answer from another address than we wrote to. */
  readonly correspondent: string | undefined;
  readonly answers: NonNullable<OutgoingMessage['answers']>;
}

const THREAD_HEADERS = ['Message-ID', 'References', 'Subject', 'From', 'To', 'Reply-To'];

function threadOf({ threadId, payload }: GmailMessage, own: string): Thread | undefined {
  const { headers } = payload;
  const messageId = headers.get('message-id')?.trim() ?? '';
  if (!MESSAGE_ID.test(messageId)) return undefined;
  const [from] = addressesIn(headers.get('from'));
  const [correspondent] =
    from === own
      ? addressesIn(headers.get('to'))
      : [...addressesIn(headers.get('reply-to')), ...(from === undefined ? [] : [from])];
  const references = (headers.get('references') ?? '')
    .split(/\s+/)
    .filter((id) => MESSAGE_ID.test(id))
    .slice(-MAX_REFERENCES)
    .join(' ');
  const subject = (headers.get('subject') ?? '').trim();
  return {
    threadId,
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
    correspondent,
    answers: { messageId, ...(references === '' ? {} : { references }) },
  };
}

/** The last message between us and the company, or the letter a person sent before the connection. */
async function findThread(
  { database, gmail, access }: MailDeskDeps,
  key: StoredMailboxKey,
  letter: OutreachLetter,
  { own, email }: { readonly own: string; readonly email: string | undefined },
): Promise<Thread | undefined> {
  const head = async (ids: GmailIds | undefined): Promise<GmailMessage | undefined> => {
    if (ids === undefined) return undefined;
    try {
      return await access.run(key, (token) => gmail.headers(token, ids.messageId, THREAD_HEADERS));
    } catch (error) {
      // The person deleted it.
      if (error instanceof GmailError && error.code === 'not_found') return undefined;
      throw error;
    }
  };
  const last = await head(
    await database.mailboxes.lastMessage(letter.companyId, key.mailboxId, OUTREACH_MAILER),
  );
  if (last !== undefined) return threadOf(last, own);
  if (email === undefined) return undefined;
  const { messages } = await access.run(key, (token) => gmail.list(token, `in:sent to:${email}`));
  const sent = await head(messages[0]);
  return sent === undefined ? undefined : threadOf(sent, own);
}

/** Reads the letter again and makes the message; or says why it cannot go. */
async function prepare(
  deps: MailDeskDeps,
  key: StoredMailboxKey,
  letter: OutreachLetter,
): Promise<Prepared> {
  const { database } = deps;
  const { outreach } = database;
  const [address, text, sender, own, facts] = await Promise.all([
    outreach.letterAddress(letter.id, OUTREACH_MAILER),
    outreach.letterText(letter.id, OUTREACH_MAILER),
    outreach.sender(letter.seller, OUTREACH_MAILER),
    outreach.mailboxAddress(key.mailboxId, OUTREACH_MAILER),
    outreach.letterFacts(letter.id, OUTREACH_MAILER),
  ]);
  if (address?.refused === true) return { failure: 'refused' };
  if (text === undefined || sender === undefined || own === undefined || facts === undefined) {
    return { failure: 'no_text' };
  }
  const email = address?.email;
  const composed = composedLetter(
    letter,
    text,
    letterMaterial(facts, letter),
    sender,
    facts.companyCode,
  );
  const from = { name: sender.name, address: own };
  if (composed.subject !== undefined) {
    if (email === undefined) return { failure: 'no_address' };
    if ((await checkMailDomain(email, deps.resolveMx)) === 'no_mail_server') {
      return { failure: 'no_mail_server' };
    }
    return {
      to: email,
      raw: rawMessage({ from, to: email, subject: composed.subject, text: composed.text }),
    };
  }
  if (letter.kind === 'chain' && email === undefined) return { failure: 'no_address' };
  const thread = await findThread(deps, key, letter, { own, email });
  // A later letter of the chain goes to the address we wrote to; an answer — to who wrote to us.
  const to = letter.kind === 'chain' ? email : (thread?.correspondent ?? email);
  if (thread === undefined || to === undefined) return { failure: 'no_thread' };
  if (to !== email && (await database.clients.refused(to, OUTREACH_MAILER))) {
    return { failure: 'refused' };
  }
  return {
    to,
    raw: rawMessage({
      from,
      to,
      subject: thread.subject,
      text: composed.text,
      answers: thread.answers,
    }),
    threadId: thread.threadId,
  };
}

/** The letter is a draft again; its seller is told why it did not go. */
async function giveBack(
  { database, now }: MailDeskDeps,
  { letterId, mailboxId }: ApprovedLetter,
  reason: SendFailure,
): Promise<void> {
  const at = now();
  await database.transaction(
    async (scope) => {
      const { outreachLetters } = scope.repositories;
      if (await scope.mailboxes.inFlight(letterId)) return;
      const letter = await outreachLetters.getById(letterId);
      if (letter?.status !== 'approved') return;
      await outreachLetters.update(
        returnLetter(letter, { actor: OUTREACH_MAILER, at }),
        OUTREACH_MAILER,
      );
      await scope.mailboxes.addNews(
        { kind: 'not_sent', mailboxId, letterId, reason },
        OUTREACH_MAILER,
        at,
      );
    },
    { correlationId: `mail-letter-${letterId}` },
  );
}

/** Google has the letter: it left, and what follows it follows now. */
async function recordSent(
  { database, logger, now }: MailDeskDeps,
  { letterId, mailboxId }: ApprovedLetter,
  ids: GmailIds,
): Promise<void> {
  const doing = { actor: OUTREACH_MAILER, at: now() };
  const sent = await database.transaction(
    async (scope) => {
      await scope.mailboxes.delivered(letterId, ids, OUTREACH_MAILER);
      const letter = await scope.repositories.outreachLetters.getById(letterId);
      const mailbox = await scope.repositories.outreachMailboxes.getById(mailboxId);
      if (letter?.status !== 'approved' || mailbox === undefined) return undefined;
      if (letter.kind === 'chain') {
        await chainLetterLeft(scope, letter, mailbox, doing);
      } else {
        await answerLeft(scope, letter, mailbox, doing);
        await scope.mailboxes.addNews(
          { kind: 'answer_sent', mailboxId, letterId },
          OUTREACH_MAILER,
          doing.at,
        );
      }
      return { mailbox: mailbox.code, kind: letter.kind, step: letter.step };
    },
    { correlationId: `mail-letter-${letterId}` },
  );
  if (sent !== undefined) logger.info('a letter left', sent);
}

/** Gives one letter to Google; true when it left. */
async function send(
  deps: MailDeskDeps,
  key: StoredMailboxKey,
  approved: ApprovedLetter,
): Promise<boolean> {
  const { database, gmail, access, now } = deps;
  const letter = await database.repositories.outreachLetters.getById(approved.letterId);
  if (letter?.status !== 'approved') return false;
  const prepared = await prepare(deps, key, letter);
  if ('failure' in prepared) {
    await giveBack(deps, approved, prepared.failure);
    return false;
  }
  await access.ready(key);
  const { letterId, mailboxId } = approved;
  // From here on the letter may have left whatever happens: only Google's own «no» says it did not.
  if (!(await database.mailboxes.attempt(letterId, mailboxId, OUTREACH_MAILER, now()))) {
    return false;
  }
  let ids: GmailIds;
  try {
    ids = await access.run(key, (token) => gmail.send(token, prepared.raw, prepared.threadId));
  } catch (error) {
    if (!(error instanceof GmailError) || error.code === 'unavailable') throw error;
    await database.mailboxes.forgetAttempt(letterId, OUTREACH_MAILER);
    if (error.code !== 'rejected' && error.code !== 'not_found') throw error;
    deps.logger.warn('Google did not take a letter', { ...error.details });
    await giveBack(deps, approved, error.code === 'not_found' ? 'no_thread' : 'rejected');
    return false;
  }
  await recordSent(deps, approved, ids);
  return true;
}

/**
 * Nobody knows whether the letter left: the sent mail of the mailbox tells. Returns false while it
 * is too early to say.
 */
async function resolve(
  deps: MailDeskDeps,
  key: StoredMailboxKey,
  approved: ApprovedLetter,
  attemptedAt: Timestamp,
): Promise<boolean> {
  const { database, gmail, access, now } = deps;
  const attemptedMs = timestampMs(attemptedAt);
  const since = Math.floor((attemptedMs - CLOCKS_DIFFER_MS) / 1_000);
  const { messages } = await access.run(key, (token) =>
    gmail.list(token, `in:sent after:${String(since)}`),
  );
  const known = await database.mailboxes.known(
    key.mailboxId,
    messages.map((ids) => ids.messageId),
    OUTREACH_MAILER,
  );
  const letter = await database.repositories.outreachLetters.getById(approved.letterId);
  const address = await database.outreach.letterAddress(approved.letterId, OUTREACH_MAILER);
  const last =
    letter?.kind === 'answer'
      ? await database.mailboxes.lastMessage(approved.companyId, key.mailboxId, OUTREACH_MAILER)
      : undefined;
  for (const ids of messages) {
    if (known.has(ids.messageId)) continue;
    // An answer went into the thread of the client's letter, maybe to another address than ours.
    const inThread = last !== undefined && ids.threadId === last.threadId;
    const to = inThread
      ? []
      : addressesIn(
          (
            await access.run(key, (token) => gmail.headers(token, ids.messageId, ['To']))
          ).payload.headers.get('to'),
        );
    if (inThread || (address?.email !== undefined && to.includes(address.email))) {
      await recordSent(deps, approved, ids);
      return true;
    }
  }
  if (timestampMs(now()) - attemptedMs < UNKNOWN_FOR_MS) return false;
  await database.mailboxes.forgetAttempt(approved.letterId, OUTREACH_MAILER);
  return true;
}

/** Whether a letter to a new company may leave the mailbox at this very moment. */
async function mayLeaveNow(
  { database }: MailDeskDeps,
  mailbox: OutreachMailbox,
  at: Timestamp,
): Promise<boolean> {
  if (!sendingSlot(at).open) return false;
  const last = await database.mailboxes.lastLetterAt(mailbox.id, OUTREACH_MAILER);
  if (last !== undefined && timestampMs(at) - timestampMs(last) < LETTER_PACE_SECONDS * 1_000) {
    return false;
  }
  const today = lettersDay(at);
  const day = await database.outreach.mailboxDay(mailbox.id, today, OUTREACH_MAILER);
  return day.sentToday < mailboxDailyCap(day.firstSentOn, today);
}

/** Why a letter cannot wait any longer, whatever the hour is. */
function outOfTime(
  mailbox: OutreachMailbox | undefined,
  approved: ApprovedLetter,
  at: Timestamp,
): SendFailure | undefined {
  if (mailbox?.connectedAt === undefined) return 'mailbox_off';
  if (approved.kind === 'chain' && mailbox.status !== 'active') return 'mailbox_off';
  const waited = timestampMs(at) - timestampMs(approved.approvedAt);
  return waited > APPROVAL_LIVES_DAYS * DAY_MS ? 'late' : undefined;
}

/**
 * Sends what waits in one mailbox: every answer to a client at once, then at most one letter to a
 * new company — the next one goes after its pace. Returns false while a letter's fate is unknown.
 */
export async function sendFrom(
  deps: MailDeskDeps,
  key: StoredMailboxKey | undefined,
  waiting: readonly ApprovedLetter[],
): Promise<boolean> {
  const { database, now } = deps;
  const [first] = waiting;
  if (first === undefined) return true;
  const mailbox = await database.repositories.outreachMailboxes.getById(first.mailboxId);
  const ready: ApprovedLetter[] = [];
  for (const approved of waiting) {
    if (approved.attemptedAt !== undefined) {
      if (key === undefined) {
        // The mailbox was taken back in these very seconds: its sent mail is closed to us.
        await database.mailboxes.forgetAttempt(approved.letterId, OUTREACH_MAILER);
        await giveBack(deps, approved, 'unknown');
        continue;
      }
      if (!(await resolve(deps, key, approved, approved.attemptedAt))) return false;
      // It left, or it waits like the others from the next pass on.
      continue;
    }
    const failure = outOfTime(mailbox, approved, now());
    if (failure === undefined) ready.push(approved);
    else await giveBack(deps, approved, failure);
  }
  if (key?.connected !== true || mailbox === undefined) return true;
  for (const answer of ready.filter((item) => item.kind === 'answer')) {
    if (deps.signal?.aborted === true) return true;
    await send(deps, key, answer);
  }
  for (const letter of ready.filter((item) => item.kind === 'chain')) {
    if (deps.signal?.aborted === true || !(await mayLeaveNow(deps, mailbox, now()))) break;
    if (await send(deps, key, letter)) break;
  }
  return true;
}
