import { expect } from 'vitest';
import type { Database, MailboxNews } from '@roi-dealer/database';
import {
  approveLetter,
  LETTER_PACE_SECONDS,
  MAILBOX_CALLBACK_PATH,
  toTimestamp,
  type Actor,
  type Company,
  type OutreachLetter,
  type OutreachLetterId,
  type OutreachMailbox,
  type Timestamp,
} from '@roi-dealer/domain';
import {
  createGmailClient,
  createKeyBox,
  createMailDesk,
  returnFromGoogle,
  SITE_ROBOT,
  type MailDesk,
  type ResolveMx,
} from '@roi-dealer/outreach';
import { createTestDatabase, registerPrincipal } from './database.js';
import { MEMBER, OWNER } from './domain.js';
import { startFakeGmail, type FakeGmail, type FakeMail, type FakeMessage } from './fake-gmail.js';
import { addDrafted, addMailbox, DRAFTED_TEXT, OPEN_DATA } from './letters.js';
import { createCapturingLogger } from './logger.js';

/*
 * The mail desk of the worker with a local Google (ADR-0031), and what a test does there as people
 * do it: a seller connects a mailbox and approves letters, a company answers.
 */

export const MINUTE = 60_000;
export const LOOK_MS = 5 * MINUTE;
/** The seller of every letter here, unless a bench names another. */
export const SELLER: Actor = MEMBER;
export const REDIRECT = `https://api.example${MAILBOX_CALLBACK_PATH}`;

export interface Connected {
  readonly mailbox: OutreachMailbox;
  readonly address: string;
}

export interface MailBench {
  readonly db: Database;
  readonly google: FakeGmail;
  readonly desk: MailDesk;
  /** Everything the desk logged. */
  readonly records: ReturnType<typeof createCapturingLogger>['records'];
  /** The mail servers of the companies: a domain that starts with `dead` has none. */
  readonly resolveMx: ResolveMx;
  /** The time of the test, in milliseconds. */
  now(): number;
  time(): Timestamp;
  setTime(iso: string): void;
  pass(ms: number): void;
  /** Another worker whose application has this secret. */
  deskWith(secret: string): MailDesk;
  /** A mailbox of the seller, not connected yet. */
  newMailbox(): Promise<Connected>;
  /** The person opens the link at Google, the api brings Google's answer back. */
  openLink(
    link: string,
    as: string,
    options?: Parameters<FakeGmail['consent']>[2],
  ): ReturnType<typeof returnFromGoogle>;
  /** The bot asks for a link, the person opens it at Google. */
  signIn(
    mailbox: OutreachMailbox,
    as: string,
    options?: Parameters<FakeGmail['consent']>[2],
  ): ReturnType<typeof returnFromGoogle>;
  /** A connected mailbox; its news are told. */
  connected(): Promise<Connected>;
  mailboxNow(mailbox: OutreachMailbox): Promise<OutreachMailbox>;
  letterNow(id: OutreachLetterId): Promise<OutreachLetter>;
  companyNow(letter: OutreachLetter): Promise<Company>;
  lettersOf(letter: OutreachLetter): Promise<OutreachLetter[]>;
  /** The seller presses «Отправить». */
  approve(
    letter: { readonly id: OutreachLetterId },
    mailbox: OutreachMailbox,
  ): Promise<OutreachLetter>;
  /** The news the bot has not told yet; it tells them now. */
  news(): Promise<Pick<MailboxNews, 'kind' | 'reason' | 'letterId'>[]>;
  /** The first letter to a new company left the mailbox. */
  written(record: string, from: Connected): Promise<OutreachLetter>;
  /** The next look at the new mail. */
  look(): Promise<void>;
  /** The company answers in the thread of the letter; `over` changes the message. */
  answer(from: Connected, record: string, text: string, over?: Partial<FakeMail>): FakeMessage;
  close(): Promise<void>;
}

const resolveMx: ResolveMx = (domain) =>
  Promise.resolve(domain.startsWith('dead') ? [] : [{ exchange: `mx.${domain}`, priority: 1 }]);

export async function startMailBench(startsAt: string, seller = SELLER): Promise<MailBench> {
  const test = await createTestDatabase();
  const db = test.database;
  let clockMs = Date.parse(startsAt);
  const now = () => clockMs;
  const time = () => toTimestamp(new Date(clockMs));
  for (const actor of [OPEN_DATA, SITE_ROBOT]) await registerPrincipal(db, actor);
  const google = await startFakeGmail(now);
  const captured = createCapturingLogger('worker');
  await db.outreach.saveSender(
    seller,
    {
      name: 'John Smith',
      role: 'Web consultant',
      company: 'AI Zone',
      postalAddress: '123 Main St, Suite 4, Tampa, FL 33602',
      site: 'aizone.pro',
    },
    seller,
    time(),
  );
  const deskWith = (secret: string): MailDesk =>
    createMailDesk({
      database: db,
      logger: captured.logger,
      gmail: createGmailClient(google.settings),
      box: createKeyBox(secret),
      redirectUri: REDIRECT,
      intervalMs: 3_000,
      readIntervalMs: LOOK_MS,
      now,
      resolveMx,
    });
  const desk = deskWith(google.settings.clientSecret);
  let mailboxes = 0;

  const bench: MailBench = {
    db,
    google,
    desk,
    records: captured.records,
    resolveMx,
    now,
    time,
    setTime(iso) {
      clockMs = Date.parse(iso);
    },
    pass(ms) {
      clockMs += ms;
    },
    deskWith,
    async newMailbox() {
      mailboxes += 1;
      const mailbox = await addMailbox(db, seller, time());
      const address = `john${String(mailboxes)}@aizonehq.example`;
      await db.outreach.saveMailboxAddress(mailbox.id, address, OWNER, time());
      return { mailbox, address };
    },
    openLink(link, as, options = {}) {
      const back = google.consent(link, as, options);
      expect(`${back.origin}${back.pathname}`).toBe(REDIRECT);
      return returnFromGoogle(
        db,
        {
          state: back.searchParams.get('state') ?? undefined,
          code: back.searchParams.get('code') ?? undefined,
        },
        time(),
      );
    },
    async signIn(mailbox, as, options = {}) {
      await db.mailboxes.askSignIn(mailbox.id, seller, time());
      await desk.runOnce();
      const link = await db.mailboxes.signInLink(mailbox.id, seller, time());
      return bench.openLink(link ?? expect.unreachable(), as, options);
    },
    async connected() {
      const fresh = await bench.newMailbox();
      expect(await bench.signIn(fresh.mailbox, fresh.address)).toBe('returned');
      await desk.runOnce();
      const mailbox = await bench.mailboxNow(fresh.mailbox);
      expect(mailbox.connectedAt).toBeDefined();
      await bench.news();
      return { mailbox, address: fresh.address };
    },
    mailboxNow: async (mailbox) =>
      (await db.repositories.outreachMailboxes.getById(mailbox.id)) ?? expect.unreachable(),
    letterNow: async (id) =>
      (await db.repositories.outreachLetters.getById(id)) ?? expect.unreachable(),
    companyNow: async (letter) =>
      (await db.repositories.companies.getById(letter.companyId)) ?? expect.unreachable(),
    lettersOf: (letter) => db.repositories.outreachLetters.listByCompany(letter.companyId),
    async approve(letter, mailbox) {
      const approved = approveLetter(
        await bench.letterNow(letter.id),
        await bench.mailboxNow(mailbox),
        { actor: seller, at: time() },
      );
      await db.repositories.outreachLetters.update(approved, seller);
      return approved;
    },
    async news() {
      const found = await db.mailboxes.unshownNews(50, OWNER);
      for (const item of found) await db.mailboxes.newsShown(item.id, OWNER, time());
      return found.map(({ kind, reason, letterId }) => ({
        kind,
        ...(reason === undefined ? {} : { reason }),
        ...(letterId === undefined ? {} : { letterId }),
      }));
    },
    async written(record, from) {
      const { letter } = await addDrafted(db, seller, time(), { record });
      await bench.approve(letter, from.mailbox);
      clockMs += LETTER_PACE_SECONDS * 1_000;
      await desk.runOnce();
      const sent = await bench.letterNow(letter.id);
      expect(sent.status).toBe('sent');
      return sent;
    },
    async look() {
      clockMs += LOOK_MS;
      await desk.runOnce();
    },
    answer(from, record, text, over = {}) {
      const letter = google
        .sent(from.address)
        .find((item) => (item.headers['To'] ?? '').includes(`@${record}.`));
      return google.deliver(from.address, {
        from: `Bob Brown <bob@${record}.example>`,
        subject: `Re: ${DRAFTED_TEXT.subject}`,
        text,
        threadId: (letter ?? expect.unreachable()).threadId,
        ...over,
      });
    },
    async close() {
      await desk.stop();
      await google.close();
      await test.drop();
    },
  };
  return bench;
}
