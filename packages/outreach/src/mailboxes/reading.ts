import { ConcurrencyError, type GmailIds, type StoredMailboxKey } from '@roi-dealer/database';
import { DomainError, timestampMs, type OutreachLetterId } from '@roi-dealer/domain';
import { leaveToPerson, takeArrival, type Arrival } from './arrivals.js';
import type { MailDeskDeps } from './context.js';
import { GmailError, type GmailMessage } from './gmail.js';
import { addressesIn, isMailServer, readIncoming } from './incoming.js';
import { OUTREACH_MAILER } from './sign-in.js';

/*
 * The new mail of a connected mailbox (ADR-0031). A message in a thread of ours is opened; of any
 * other only the sender is read, and it is opened when the sender is a company this mailbox wrote to
 * or a mail server. The rest of the mailbox is neither opened nor stored. Every message is taken
 * once, the oldest first; a look that did not reach the end starts from the same place again.
 */

/** Mail may appear in the search a little later than it came. */
const OVERLAP_MS = 3_600_000;
/** Senders of other mail asked in one look: Google counts every question. */
const MAX_LOOKS = 200;
const MAX_PAGES = 50;

/**
 * Takes the new mail of one mailbox. `looked` remembers other people's mail between looks, so its
 * senders are asked once. Returns true when the mailbox was read to the end.
 */
export async function readMailbox(
  deps: MailDeskDeps,
  key: StoredMailboxKey,
  looked: Set<string>,
): Promise<boolean> {
  const { database, logger, gmail, access, now } = deps;
  const { mailboxId } = key;
  const startedAt = now();
  const since = Math.floor((timestampMs(key.readTo) - OVERLAP_MS) / 1_000);
  let complete = true;

  const seen = new Set<string>();
  /** The messages of a search nobody has looked at yet, the oldest first. */
  async function fresh(query: string): Promise<GmailIds[]> {
    const found: GmailIds[] = [];
    let page: string | undefined;
    for (let pages = 0; pages < MAX_PAGES; pages += 1) {
      const answer = await access.run(key, (token) => gmail.list(token, query, page));
      found.push(...answer.messages);
      page = answer.next;
      if (page === undefined) break;
    }
    const ids = found.map((item) => item.messageId);
    for (const id of ids) seen.add(id);
    const known = await database.mailboxes.known(mailboxId, ids, OUTREACH_MAILER);
    return found
      .filter(({ messageId }) => !known.has(messageId) && !looked.has(messageId))
      .reverse();
  }

  /** A message the person deleted meanwhile is none. */
  async function open(read: (token: string) => Promise<GmailMessage>) {
    try {
      return await access.run(key, read);
    } catch (error) {
      if (error instanceof GmailError && error.code === 'not_found') return undefined;
      throw error;
    }
  }

  const threads = new Map<string, OutreachLetterId>();
  const letterIn = async (threadId: string): Promise<OutreachLetterId | undefined> =>
    threads.get(threadId) ??
    (await database.mailboxes.letterInThread(mailboxId, threadId, OUTREACH_MAILER));

  /** The letter a message outside our threads is about, by who wrote it. */
  async function letterFrom(ids: GmailIds) {
    const head = await open((token) => gmail.headers(token, ids.messageId, ['From']));
    const [sender] = addressesIn(head?.payload.headers.get('from'));
    if (sender === undefined) return undefined;
    if (!isMailServer(sender)) {
      return database.mailboxes.letterTo(mailboxId, sender, OUTREACH_MAILER);
    }
    const notice = await open((token) => gmail.read(token, ids.messageId));
    const mail = notice === undefined ? undefined : readIncoming(notice);
    return mail === undefined || !('recipient' in mail) || mail.recipient === undefined
      ? undefined
      : database.mailboxes.letterTo(mailboxId, mail.recipient, OUTREACH_MAILER);
  }

  const arrivals: Arrival[] = [];
  let looks = 0;
  for (const ids of await fresh(`after:${String(since)} -in:sent -in:drafts`)) {
    if (deps.signal?.aborted === true) return false;
    let letterId = await letterIn(ids.threadId);
    if (letterId === undefined) {
      if (looks >= MAX_LOOKS) {
        complete = false;
        continue;
      }
      looks += 1;
      letterId = await letterFrom(ids);
    }
    const message =
      letterId === undefined ? undefined : await open((token) => gmail.read(token, ids.messageId));
    if (letterId === undefined || message === undefined) {
      looked.add(ids.messageId);
      continue;
    }
    threads.set(ids.threadId, letterId);
    const [sender] = addressesIn(message.payload.headers.get('from'));
    arrivals.push({
      mailboxId,
      letterId,
      ids,
      receivedAt: message.receivedAt,
      sender,
      mail: readIncoming(message),
    });
  }
  for (const ids of await fresh(`after:${String(since)} in:sent`)) {
    const letterId = await letterIn(ids.threadId);
    const message =
      letterId === undefined
        ? undefined
        : await open((token) => gmail.headers(token, ids.messageId, ['Date']));
    // What a person writes to others is none of our business.
    if (letterId === undefined || message === undefined) continue;
    const { receivedAt } = message;
    arrivals.push({ mailboxId, letterId, ids, receivedAt, mail: { kind: 'sent_by_hand' } });
  }

  arrivals.sort((left, right) => timestampMs(left.receivedAt) - timestampMs(right.receivedAt));
  for (const arrival of arrivals) {
    if (deps.signal?.aborted === true) return false;
    const options = { correlationId: `mail-message-${arrival.ids.messageId}` };
    try {
      const taken = await database.transaction(
        (scope) => takeArrival(scope, arrival, now()),
        options,
      );
      if (!taken) complete = false;
    } catch (error) {
      if (error instanceof ConcurrencyError) {
        // A person changed the company this very moment: the next look sees it as it is.
        complete = false;
        continue;
      }
      if (!(error instanceof DomainError)) throw error;
      logger.error('a message about a letter was left to a person', {
        kind: arrival.mail.kind,
        code: error.code,
      });
      await database.transaction((scope) => leaveToPerson(scope, arrival, now()), options);
    }
  }
  if (complete) await database.mailboxes.readTo(mailboxId, startedAt, OUTREACH_MAILER);
  // Older mail does not come back in a search.
  for (const id of looked) if (!seen.has(id)) looked.delete(id);
  if (arrivals.length > 0) logger.info('mail about letters read', { messages: arrivals.length });
  return complete;
}
