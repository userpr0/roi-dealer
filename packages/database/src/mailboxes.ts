import {
  DomainError,
  SIGN_IN_MINUTES,
  timestampMs,
  toTimestamp,
  type Actor,
  type ActorType,
  type CompanyId,
  type LetterKind,
  type MailKind,
  type MailNews,
  type OutreachLetterId,
  type OutreachMailboxId,
  type SendFailure,
  type SignInFailure,
  type Timestamp,
} from '@roi-dealer/domain';
import { translated } from './errors.js';
import type { Executor } from './executor.js';
import { assertOwnWork, authorize } from './outreach.js';

/*
 * Mailboxes in the system (phase 44, step 2b-4; ADR-0031, D-090; migration 0044). A sign-in at Google
 * lives minutes; Google's key of a mailbox is stored encrypted and deleted when the mailbox is
 * disconnected; a letter given to Google is recorded before and after, so no crash sends it twice;
 * the mail about our letters is a journal of codes and Google's ids — never an address, a subject or
 * a word, and other mail of the mailbox leaves no trace; the news are what the bot tells a seller,
 * each once. A person asks for a sign-in of their own mailbox; everything else is the system's.
 */

/** A sign-in at Google in progress. */
export interface MailboxSignIn {
  readonly mailboxId: OutreachMailboxId;
  readonly status: 'asked' | 'linked' | 'returned';
  readonly askedAt: Timestamp;
  /** Google's one-time code, once the person came back. */
  readonly code?: string | undefined;
}

/** Google's key of a mailbox, encrypted by the worker. */
export interface StoredMailboxKey {
  readonly mailboxId: OutreachMailboxId;
  readonly sealed: Uint8Array;
  /** The mail that came before has been looked at. */
  readonly readTo: Timestamp;
  /** False once the mailbox was disconnected: the key only waits to be revoked at Google. */
  readonly connected: boolean;
}

/** A letter its seller approved that has not left yet. */
export interface ApprovedLetter {
  readonly letterId: OutreachLetterId;
  readonly companyId: CompanyId;
  readonly mailboxId: OutreachMailboxId;
  readonly kind: LetterKind;
  readonly approvedAt: Timestamp;
  /** When it was given to Google, while the answer is unknown. */
  readonly attemptedAt?: Timestamp | undefined;
}

/** The host of a stored site without `www`. */
const SITE_HOST = '^https?://(?:www\\.)?([^/:?#]+)';

/** A message at Google: its id and its thread's. */
export interface GmailIds {
  readonly messageId: string;
  readonly threadId: string;
}

/** What the bot tells a seller about their mailbox. */
export interface MailboxNews {
  readonly id: number;
  readonly kind: MailNews;
  readonly seller: Actor;
  readonly mailboxId: OutreachMailboxId;
  readonly mailboxCode: string;
  readonly at: Timestamp;
  readonly letterId?: OutreachLetterId | undefined;
  readonly letterKind?: LetterKind | undefined;
  readonly companyId?: CompanyId | undefined;
  readonly companyCode?: string | undefined;
  /** Why a sign-in or a letter failed, or how an answer left. */
  readonly reason?: string | undefined;
}

export type NewsReason =
  | SignInFailure
  | SendFailure
  /** The seller answered the client from Gmail. */
  | 'by_hand'
  /** Why code paused the mailbox. */
  | 'bounces'
  /** The secret of our application was changed: the stored key cannot be read any more. */
  | 'secret';

export interface MailboxQueries {
  // Signing in.
  /** The mailbox's own seller, or the owner, asks for a link; an older sign-in of it ends. */
  askSignIn(mailboxId: OutreachMailboxId, actor: Actor, at: Timestamp): Promise<void>;
  /** The sign-ins in progress, the oldest first. */
  signIns(actor: Actor): Promise<MailboxSignIn[]>;
  /** The link is ready: only the hash of its one-time state is kept beside it. */
  linkSignIn(
    mailboxId: OutreachMailboxId,
    link: { readonly url: string; readonly stateSha256: string },
    actor: Actor,
  ): Promise<void>;
  /** The link for the person who asked; `undefined` when it was used or is too old. */
  signInLink(
    mailboxId: OutreachMailboxId,
    actor: Actor,
    at: Timestamp,
  ): Promise<string | undefined>;
  /**
   * The person came back from Google: keeps the code for the worker. Returns the mailbox, or
   * `undefined` when no live link has this state — the state works once.
   */
  returnSignIn(
    stateSha256: string,
    code: string,
    actor: Actor,
    at: Timestamp,
  ): Promise<OutreachMailboxId | undefined>;
  /** The mailbox of a live link by its state: for a person who refused at Google. */
  signInOf(
    stateSha256: string,
    actor: Actor,
    at: Timestamp,
  ): Promise<OutreachMailboxId | undefined>;
  endSignIn(mailboxId: OutreachMailboxId, actor: Actor): Promise<void>;

  // Keys.
  /** Stores the key of a mailbox; its mail is read from `readFrom` on. */
  saveKey(
    mailboxId: OutreachMailboxId,
    key: { readonly sealed: Uint8Array; readonly readFrom: Timestamp },
    actor: Actor,
    at: Timestamp,
  ): Promise<void>;
  keys(actor: Actor): Promise<StoredMailboxKey[]>;
  dropKey(mailboxId: OutreachMailboxId, actor: Actor): Promise<void>;
  readTo(mailboxId: OutreachMailboxId, at: Timestamp, actor: Actor): Promise<void>;

  // Sending.
  /** The letters that wait to leave: answers first, then the oldest approval. */
  approved(actor: Actor): Promise<ApprovedLetter[]>;
  /** When the last letter to a new company left the mailbox. */
  lastLetterAt(mailboxId: OutreachMailboxId, actor: Actor): Promise<Timestamp | undefined>;
  /**
   * The letter is about to be given to Google; false when it was given before and nobody knows the
   * answer: two processes never send one letter.
   */
  attempt(
    letterId: OutreachLetterId,
    mailboxId: OutreachMailboxId,
    actor: Actor,
    at: Timestamp,
  ): Promise<boolean>;
  /** Google surely did not take the letter: it may be given again. */
  forgetAttempt(letterId: OutreachLetterId, actor: Actor): Promise<void>;
  delivered(letterId: OutreachLetterId, ids: GmailIds, actor: Actor): Promise<void>;
  /**
   * The letter was given to Google and the answer is unknown: it may have left. Inside a transaction
   * the letter cannot be given to Google until the transaction ends.
   */
  inFlight(letterId: OutreachLetterId): Promise<boolean>;
  /** The approved letters of a person's mailbox, less those that may have left already. */
  waitingIn(mailboxId: OutreachMailboxId, actor: Actor): Promise<OutreachLetterId[]>;
  /** The last message between us and a company in a mailbox: the next letter answers it. */
  lastMessage(
    companyId: CompanyId,
    mailboxId: OutreachMailboxId,
    actor: Actor,
  ): Promise<GmailIds | undefined>;

  // Reading.
  /** Which of these messages of a mailbox are ours or were looked at already. */
  known(
    mailboxId: OutreachMailboxId,
    messageIds: readonly string[],
    actor: Actor,
  ): Promise<ReadonlySet<string>>;
  /** The last letter in a thread of a mailbox; `undefined` when the thread is not ours. */
  letterInThread(
    mailboxId: OutreachMailboxId,
    threadId: string,
    actor: Actor,
  ): Promise<OutreachLetterId | undefined>;
  /**
   * The last letter a mailbox sent to this address, or to the company whose site is on its domain:
   * a colleague may answer from another address. A shared mail service is nobody's site.
   */
  letterTo(
    mailboxId: OutreachMailboxId,
    address: string,
    actor: Actor,
  ): Promise<OutreachLetterId | undefined>;
  /** Records a message about our letter; false when it was recorded before. */
  recordMessage(
    entry: GmailIds & {
      readonly mailboxId: OutreachMailboxId;
      readonly letterId: OutreachLetterId;
      readonly kind: MailKind;
      readonly receivedAt: Timestamp;
    },
    actor: Actor,
  ): Promise<boolean>;

  // News for the bot.
  addNews(
    news: {
      readonly kind: MailNews;
      readonly mailboxId: OutreachMailboxId;
      readonly letterId?: OutreachLetterId | undefined;
      readonly reason?: NewsReason | undefined;
    },
    actor: Actor,
    at: Timestamp,
  ): Promise<void>;
  /** The news nobody has been told yet, the oldest first. */
  unshownNews(limit: number, actor: Actor): Promise<MailboxNews[]>;
  newsShown(id: number, actor: Actor, at: Timestamp): Promise<void>;
}

export function createMailboxQueries(executor: Executor): MailboxQueries {
  /** The worker's own steps, and what the api keeps for it. */
  const system = (actor: Actor): Promise<void> => authorize(executor, actor, 'outreach.manage');

  /** Links older than this do not work. */
  const linksSince = (at: Timestamp): Timestamp =>
    toTimestamp(new Date(timestampMs(at) - SIGN_IN_MINUTES * 60_000));

  /** A person works only with their own mailbox. */
  async function assertOwnMailbox(mailboxId: OutreachMailboxId, actor: Actor): Promise<void> {
    await authorize(executor, actor, 'outreach.work');
    const rows = await executor<{ seller_type: string; seller_id: string }[]>`
      select seller_type, seller_id from outreach_mailboxes where id = ${mailboxId}
    `;
    const [row] = rows;
    if (row === undefined) {
      throw new DomainError('invariant_violation', 'There is no such mailbox', {});
    }
    assertOwnWork(actor, { type: row.seller_type, id: row.seller_id });
  }

  return {
    askSignIn: (mailboxId, actor, at) =>
      translated(async () => {
        await assertOwnMailbox(mailboxId, actor);
        await executor`
          insert into mailbox_sign_ins (mailbox_id, status, asked_at, actor_type, actor_id)
          values (${mailboxId}, 'asked', ${at}, ${actor.type}, ${actor.id})
          on conflict (mailbox_id) do update set
            status = 'asked', asked_at = excluded.asked_at, actor_type = excluded.actor_type,
            actor_id = excluded.actor_id, state_sha256 = null, link = null, code = null
        `;
      }),

    signIns: (actor) =>
      translated(async () => {
        await system(actor);
        const rows = await executor<
          {
            mailbox_id: OutreachMailboxId;
            status: MailboxSignIn['status'];
            asked_at: Date;
            code: string | null;
          }[]
        >`
          select mailbox_id, status, asked_at, code from mailbox_sign_ins
          order by asked_at, mailbox_id
        `;
        return rows.map((row) => ({
          mailboxId: row.mailbox_id,
          status: row.status,
          askedAt: toTimestamp(row.asked_at),
          ...(row.code === null ? {} : { code: row.code }),
        }));
      }),

    linkSignIn: (mailboxId, link, actor) =>
      translated(async () => {
        await system(actor);
        await executor`
          update mailbox_sign_ins
          set status = 'linked', link = ${link.url}, state_sha256 = ${link.stateSha256}
          where mailbox_id = ${mailboxId} and status = 'asked'
        `;
      }),

    signInLink: (mailboxId, actor, at) =>
      translated(async () => {
        await assertOwnMailbox(mailboxId, actor);
        const rows = await executor<{ link: string | null }[]>`
          select link from mailbox_sign_ins
          where mailbox_id = ${mailboxId} and status = 'linked' and asked_at >= ${linksSince(at)}
        `;
        return rows[0]?.link ?? undefined;
      }),

    returnSignIn: (stateSha256, code, actor, at) =>
      translated(async () => {
        await system(actor);
        const rows = await executor<{ mailbox_id: OutreachMailboxId }[]>`
          update mailbox_sign_ins set status = 'returned', code = ${code}, link = null
          where state_sha256 = ${stateSha256} and status = 'linked'
            and asked_at >= ${linksSince(at)}
          returning mailbox_id
        `;
        return rows[0]?.mailbox_id;
      }),

    signInOf: (stateSha256, actor, at) =>
      translated(async () => {
        await system(actor);
        const rows = await executor<{ mailbox_id: OutreachMailboxId }[]>`
          select mailbox_id from mailbox_sign_ins
          where state_sha256 = ${stateSha256} and status = 'linked'
            and asked_at >= ${linksSince(at)}
        `;
        return rows[0]?.mailbox_id;
      }),

    endSignIn: (mailboxId, actor) =>
      translated(async () => {
        await system(actor);
        await executor`delete from mailbox_sign_ins where mailbox_id = ${mailboxId}`;
      }),

    saveKey: (mailboxId, { sealed, readFrom }, actor, at) =>
      translated(async () => {
        await system(actor);
        await executor`
          insert into mailbox_keys (mailbox_id, sealed, connected_at, read_to)
          values (${mailboxId}, ${Buffer.from(sealed)}, ${at}, ${readFrom})
          on conflict (mailbox_id) do update set
            sealed = excluded.sealed, connected_at = excluded.connected_at,
            read_to = excluded.read_to
        `;
      }),

    keys: (actor) =>
      translated(async () => {
        await system(actor);
        const rows = await executor<
          { mailbox_id: OutreachMailboxId; sealed: Buffer; read_to: Date; connected: boolean }[]
        >`
          select k.mailbox_id, k.sealed, k.read_to, m.connected_at is not null as connected
          from mailbox_keys k join outreach_mailboxes m on m.id = k.mailbox_id order by m.code
        `;
        return rows.map((row) => ({
          mailboxId: row.mailbox_id,
          sealed: row.sealed,
          readTo: toTimestamp(row.read_to),
          connected: row.connected,
        }));
      }),

    dropKey: (mailboxId, actor) =>
      translated(async () => {
        await system(actor);
        await executor`delete from mailbox_keys where mailbox_id = ${mailboxId}`;
      }),

    readTo: (mailboxId, at, actor) =>
      translated(async () => {
        await system(actor);
        await executor`
          update mailbox_keys set read_to = ${at} where mailbox_id = ${mailboxId}
        `;
      }),

    approved: (actor) =>
      translated(async () => {
        await system(actor);
        const rows = await executor<
          {
            id: OutreachLetterId;
            company_id: CompanyId;
            mailbox_id: OutreachMailboxId;
            kind: LetterKind;
            updated_at: Date;
            attempted_at: Date | null;
          }[]
        >`
          select l.id, l.company_id, l.mailbox_id, l.kind, l.updated_at, d.attempted_at
          from outreach_letters l left join outreach_deliveries d on d.letter_id = l.id
          where l.status = 'approved'
          order by (l.kind = 'chain'), l.updated_at, l.id limit 500
        `;
        return rows.map((row) => ({
          letterId: row.id,
          companyId: row.company_id,
          mailboxId: row.mailbox_id,
          kind: row.kind,
          approvedAt: toTimestamp(row.updated_at),
          ...(row.attempted_at === null ? {} : { attemptedAt: toTimestamp(row.attempted_at) }),
        }));
      }),

    lastLetterAt: (mailboxId, actor) =>
      translated(async () => {
        await system(actor);
        const rows = await executor<{ last: Date | null }[]>`
          select max(sent_at) as last from outreach_letters
          where mailbox_id = ${mailboxId} and kind = 'chain' and sent_at is not null
        `;
        const last = rows[0]?.last ?? undefined;
        return last === undefined ? undefined : toTimestamp(last);
      }),

    attempt: (letterId, mailboxId, actor, at) =>
      translated(async () => {
        await system(actor);
        // The lock waits for a person who is taking the letter back this very moment.
        const rows = await executor`
          with letter as (
            select id from outreach_letters
            where id = ${letterId} and status = 'approved' and mailbox_id = ${mailboxId}
            for update
          )
          insert into outreach_deliveries (letter_id, mailbox_id, attempted_at)
          select id, ${mailboxId}, ${at} from letter
          on conflict (letter_id) do nothing returning letter_id
        `;
        return rows.length > 0;
      }),

    forgetAttempt: (letterId, actor) =>
      translated(async () => {
        await system(actor);
        await executor`
          delete from outreach_deliveries
          where letter_id = ${letterId} and gmail_message_id is null
        `;
      }),

    delivered: (letterId, ids, actor) =>
      translated(async () => {
        await system(actor);
        await executor`
          update outreach_deliveries
          set gmail_message_id = ${ids.messageId}, gmail_thread_id = ${ids.threadId}
          where letter_id = ${letterId}
        `;
      }),

    inFlight: (letterId) =>
      translated(async () => {
        await executor`select 1 from outreach_letters where id = ${letterId} for update`;
        const rows = await executor`
          select 1 from outreach_deliveries
          where letter_id = ${letterId} and gmail_message_id is null
        `;
        return rows.length > 0;
      }),

    waitingIn: (mailboxId, actor) =>
      translated(async () => {
        await assertOwnMailbox(mailboxId, actor);
        // Locked first, looked at after: none of them is given to Google in between.
        await executor`
          select 1 from outreach_letters
          where mailbox_id = ${mailboxId} and status = 'approved' order by id for update
        `;
        const rows = await executor<{ id: OutreachLetterId }[]>`
          select l.id from outreach_letters l
          where l.mailbox_id = ${mailboxId} and l.status = 'approved' and not exists (
            select 1 from outreach_deliveries d
            where d.letter_id = l.id and d.gmail_message_id is null
          )
          order by l.updated_at, l.id
        `;
        return rows.map((row) => row.id);
      }),

    lastMessage: (companyId, mailboxId, actor) =>
      translated(async () => {
        await system(actor);
        const rows = await executor<{ message_id: string; thread_id: string }[]>`
          select message_id, thread_id from (
            select d.gmail_message_id as message_id, d.gmail_thread_id as thread_id,
              d.attempted_at as at
            from outreach_deliveries d join outreach_letters l on l.id = d.letter_id
            where l.company_id = ${companyId} and d.mailbox_id = ${mailboxId}
              and d.gmail_message_id is not null
            union all
            select m.gmail_message_id, m.gmail_thread_id, m.received_at
            from mailbox_messages m join outreach_letters l on l.id = m.letter_id
            where l.company_id = ${companyId} and m.mailbox_id = ${mailboxId}
              and m.kind in ('reply', 'client', 'sent_by_hand')
          ) x order by at desc limit 1
        `;
        const [row] = rows;
        return row === undefined
          ? undefined
          : { messageId: row.message_id, threadId: row.thread_id };
      }),

    known: (mailboxId, messageIds, actor) =>
      translated(async () => {
        await system(actor);
        const rows = await executor<{ id: string }[]>`
          select gmail_message_id as id from mailbox_messages
          where mailbox_id = ${mailboxId} and gmail_message_id = any(${[...messageIds]}::text[])
          union
          select gmail_message_id from outreach_deliveries
          where mailbox_id = ${mailboxId} and gmail_message_id = any(${[...messageIds]}::text[])
        `;
        return new Set(rows.map((row) => row.id));
      }),

    letterInThread: (mailboxId, threadId, actor) =>
      translated(async () => {
        await system(actor);
        const rows = await executor<{ letter_id: OutreachLetterId }[]>`
          select letter_id from (
            select letter_id, attempted_at as at from outreach_deliveries
            where mailbox_id = ${mailboxId} and gmail_thread_id = ${threadId}
            union all
            select letter_id, received_at from mailbox_messages
            where mailbox_id = ${mailboxId} and gmail_thread_id = ${threadId}
          ) x order by at desc limit 1
        `;
        return rows[0]?.letter_id;
      }),

    letterTo: (mailboxId, address, actor) =>
      translated(async () => {
        await system(actor);
        const email = address.trim().toLowerCase();
        const rows = await executor<{ id: OutreachLetterId }[]>`
          select l.id from outreach_letters l
          join company_contacts c on c.company_id = l.company_id
          where l.mailbox_id = ${mailboxId} and l.sent_at is not null
            and (lower(c.email) = ${email}
              or substring(lower(c.site) from ${SITE_HOST}::text) = split_part(${email}, '@', 2))
          order by (lower(c.email) = ${email}) desc, l.sent_at desc, l.id desc limit 1
        `;
        return rows[0]?.id;
      }),

    recordMessage: (entry, actor) =>
      translated(async () => {
        await system(actor);
        const rows = await executor`
          insert into mailbox_messages
            (mailbox_id, gmail_message_id, gmail_thread_id, letter_id, kind, received_at)
          values (${entry.mailboxId}, ${entry.messageId}, ${entry.threadId}, ${entry.letterId},
            ${entry.kind}, ${entry.receivedAt})
          on conflict do nothing returning gmail_message_id
        `;
        return rows.length > 0;
      }),

    addNews: (news, actor, at) =>
      translated(async () => {
        await system(actor);
        await executor`
          insert into mailbox_news
            (seller_type, seller_id, kind, mailbox_id, letter_id, reason, recorded_at)
          select seller_type, seller_id, ${news.kind}, id, ${news.letterId ?? null}::uuid,
            ${news.reason ?? null}::text, ${at}
          from outreach_mailboxes where id = ${news.mailboxId}
        `;
      }),

    unshownNews: (limit, actor) =>
      translated(async () => {
        await system(actor);
        const rows = await executor<
          {
            id: string;
            kind: MailNews;
            seller_type: ActorType;
            seller_id: string;
            mailbox_id: OutreachMailboxId;
            mailbox_code: string;
            recorded_at: Date;
            letter_id: OutreachLetterId | null;
            letter_kind: LetterKind | null;
            company_id: CompanyId | null;
            company_code: string | null;
            reason: string | null;
          }[]
        >`
          select n.id::text as id, n.kind, n.seller_type, n.seller_id, n.mailbox_id,
            m.code as mailbox_code, n.recorded_at, n.letter_id, l.kind as letter_kind,
            k.id as company_id, k.code as company_code, n.reason
          from mailbox_news n
          join outreach_mailboxes m on m.id = n.mailbox_id
          left join outreach_letters l on l.id = n.letter_id
          left join companies k on k.id = l.company_id
          where n.shown_at is null order by n.id limit ${Math.max(0, Math.min(limit, 50))}
        `;
        return rows.map((row) => ({
          id: Number(row.id),
          kind: row.kind,
          seller: { type: row.seller_type, id: row.seller_id },
          mailboxId: row.mailbox_id,
          mailboxCode: row.mailbox_code,
          at: toTimestamp(row.recorded_at),
          ...(row.letter_id === null ? {} : { letterId: row.letter_id }),
          ...(row.letter_kind === null ? {} : { letterKind: row.letter_kind }),
          ...(row.company_id === null ? {} : { companyId: row.company_id }),
          ...(row.company_code === null ? {} : { companyCode: row.company_code }),
          ...(row.reason === null ? {} : { reason: row.reason }),
        }));
      }),

    newsShown: (id, actor, at) =>
      translated(async () => {
        await system(actor);
        await executor`
          update mailbox_news set shown_at = ${at} where id = ${id} and shown_at is null
        `;
      }),
  };
}
