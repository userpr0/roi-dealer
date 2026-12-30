import type { Database, LetterText } from '@roi-dealer/database';
import {
  clientCode,
  clientIdSchema,
  companyCode,
  companyIdSchema,
  createClient,
  createCompany,
  createMailbox,
  draftLetter,
  lettersDay,
  mailboxCode,
  moveCompany,
  outreachLetterIdSchema,
  outreachMailboxIdSchema,
  recordRevenueEntry,
  revenueEntryIdSchema,
  sendLetter,
  timestampMs,
  toTimestamp,
  usd,
  type Actor,
  type Client,
  type Company,
  type CompanyId,
  type NewLetter,
  type OutreachLetter,
  type OutreachMailbox,
  type SiteFinding,
  type Timestamp,
} from '@roi-dealer/domain';
import { SITE_ROBOT, SITE_ROBOT_VERSION } from '@roi-dealer/outreach';
import { uuidv7 } from '@roi-dealer/shared';
import { OWNER, SYSTEM } from './domain.js';

/*
 * Mailboxes, companies and letters for the tests of the panel and of a participant's numbers: every
 * record goes through the domain and the repositories, as in the bot.
 */

/** Collects companies in the tests; register it with `registerPrincipal`. */
export const OPEN_DATA: Actor = { type: 'integration', id: 'source:overture-places' };

const before = (at: Timestamp, minutes: number): Timestamp =>
  toTimestamp(new Date(timestampMs(at) - minutes * 60_000));

export async function addMailbox(
  database: Database,
  seller: Actor,
  at: Timestamp,
): Promise<OutreachMailbox> {
  const mailbox = createMailbox(
    { code: mailboxCode(await database.repositories.outreachMailboxes.nextNumber()), seller },
    { id: outreachMailboxIdSchema.parse(uuidv7()), actor: OWNER, at },
  );
  await database.repositories.outreachMailboxes.insert(mailbox);
  return mailbox;
}

export interface LetterOptions {
  readonly seller: Actor;
  /** When the draft appeared: an hour before the letter went out by default. */
  readonly draftedAt?: Timestamp;
  /** Without it the letter stays a draft with a text. */
  readonly sent?: { readonly mailbox: OutreachMailbox; readonly at: Timestamp };
  readonly letter?: Partial<NewLetter>;
  /** The text of a draft; `none` for an answer to a client that is not written yet. */
  readonly text?: LetterText | 'none';
}

/** A letter of the chain, or an answer, to a company; a draft waits in the queue with its text. */
export async function addLetter(
  database: Database,
  companyId: CompanyId,
  options: LetterOptions,
): Promise<OutreachLetter> {
  const { seller, sent } = options;
  const draftedAt = options.draftedAt ?? (sent === undefined ? undefined : before(sent.at, 60));
  if (draftedAt === undefined) throw new Error('A draft needs its time');
  const letter = draftLetter(
    {
      companyId,
      seller,
      kind: 'chain',
      step: 1,
      template: 'write-outreach@3',
      offerKind: 'fixes',
      introVariant: 'fixed',
      dueOn: draftedAt.slice(0, 10),
      ...options.letter,
    },
    { id: outreachLetterIdSchema.parse(uuidv7()), actor: SYSTEM, at: draftedAt },
  );
  await database.repositories.outreachLetters.insert(letter);
  if (sent === undefined) {
    const text = options.text ?? {
      subject: 'Your website',
      body: 'Hi Fixture team,\n\nA fixture letter.',
    };
    if (text !== 'none') {
      await database.outreach.saveLetterText(letter.id, text, SYSTEM, draftedAt);
    }
    return letter;
  }
  const done = sendLetter(letter, sent.mailbox, { actor: seller, at: sent.at });
  await database.repositories.outreachLetters.update(done, seller);
  return done;
}

let records = 0;

/** A company the seller writes to: checked, queued, contacted. */
export async function addCompany(
  database: Database,
  seller: Actor,
  at: Timestamp,
): Promise<Company> {
  records += 1;
  let company: Company = createCompany(
    {
      code: companyCode(await database.repositories.companies.nextNumber()),
      niche: 'roofing',
      area: 'tampa-fl',
      source: 'overture-places',
      sourceRecord: `fixture-${records}`,
    },
    { id: companyIdSchema.parse(uuidv7()), actor: OPEN_DATA, at: before(at, 200) },
  );
  await database.repositories.companies.insert(company);
  for (const [status, actor] of [
    ['checked', OPEN_DATA],
    ['queued', SYSTEM],
    ['contacted', seller],
  ] as const) {
    company = moveCompany(company, status, { actor, at: before(at, 90) });
    await database.repositories.companies.update(company, actor);
  }
  return company;
}

/** What the robot found on the site of every company of `addDrafted`. */
export const DRAFTED_FINDINGS: readonly SiteFinding[] = [
  { code: 'not_mobile' },
  { code: 'no_https' },
];
/** The words of its first letter; its offer is the gift (D-105). */
export const DRAFTED_TEXT = {
  subject: 'Your site on phones',
  body: 'Hi there,\n\nI looked at your website: it is not set up for phone screens.\n\nMay I send you a short review with what to change, and five pictures made for your business?',
} as const;

export interface DraftedOptions {
  /** Its site is `https://<record>.example/`. */
  readonly record: string;
  /** `info@<record>.example` by default; `none` for a company without an address. */
  readonly email?: string;
}

/** A company with its contact, whose first letter waits in the seller's queue. */
export async function addDrafted(
  database: Database,
  seller: Actor,
  at: Timestamp,
  { record, email = `info@${record}.example` }: DraftedOptions,
): Promise<{ readonly company: Company; readonly letter: OutreachLetter }> {
  let company: Company = createCompany(
    {
      code: companyCode(await database.repositories.companies.nextNumber()),
      niche: 'roofing',
      area: 'tampa-fl',
      source: 'overture-places',
      sourceRecord: record,
    },
    { id: companyIdSchema.parse(uuidv7()), actor: OPEN_DATA, at },
  );
  await database.repositories.companies.insert(company);
  await database.companies.saveContact(
    {
      companyId: company.id,
      business: `Sunny Roofing ${record}`,
      site: `https://www.${record}.example/`,
      ...(email === 'none' ? {} : { email, emailSource: 'site' }),
    },
    OWNER,
    at,
  );
  await database.companies.recordCheck(
    {
      companyId: company.id,
      checkedAt: at,
      robotVersion: SITE_ROBOT_VERSION,
      pages: 2,
      findings: [...DRAFTED_FINDINGS],
    },
    SITE_ROBOT,
  );
  for (const status of ['checked', 'queued'] as const) {
    company = moveCompany(company, status, { actor: OWNER, at });
    await database.repositories.companies.update(company, OWNER);
  }
  const letter = await addLetter(database, company.id, {
    seller,
    draftedAt: at,
    letter: { dueOn: lettersDay(at), score: 10 },
    text: DRAFTED_TEXT,
  });
  return { company, letter };
}

/** A company that answered the seller's first letter of yesterday. */
export async function addReplied(
  database: Database,
  { seller, mailbox, at }: { seller: Actor; mailbox: OutreachMailbox; at: Timestamp },
): Promise<Company> {
  const company = await addCompany(database, seller, before(at, 24 * 60));
  const letter = await addLetter(database, company.id, {
    seller,
    sent: { mailbox, at: before(at, 20 * 60) },
  });
  const replied = moveCompany(company, 'replied', { actor: seller, at });
  await database.transaction(async (scope) => {
    const answered = { letterId: letter.id, outcome: 'replied' } as const;
    await scope.outreachResults.recordOutcome(answered, seller, at);
    await scope.repositories.companies.update(replied, seller);
  });
  return replied;
}

/** The seller pastes what the client wrote: the answer waits for its first draft. */
export async function pasteReply(
  database: Database,
  company: Company,
  { seller, at, words }: { seller: Actor; at: Timestamp; words: string },
): Promise<OutreachLetter> {
  const letter = await addLetter(database, company.id, {
    seller,
    draftedAt: at,
    letter: { kind: 'answer', step: undefined, template: 'draft-reply@1' },
    text: 'none',
  });
  await database.transaction(async (scope) => {
    await scope.outreachReplies.saveClientText(letter.id, words, seller, at);
    await scope.outreachVariants.ask(letter.id, seller, at);
  });
  return letter;
}

export async function addClient(database: Database, at: Timestamp): Promise<Client> {
  const client = createClient(
    {
      code: clientCode(await database.repositories.clients.nextNumber()),
      vertical: 'кровля',
      market: 'US',
      channel: 'direct',
    },
    { id: clientIdSchema.parse(uuidv7()), actor: OWNER, at },
  );
  await database.repositories.clients.insert(client);
  return client;
}

export async function addPayment(
  database: Database,
  client: Client,
  cents: number,
  at: Timestamp,
): Promise<void> {
  await database.repositories.revenueEntries.insert(
    recordRevenueEntry(
      {
        kind: 'payment',
        amount: usd(cents),
        customers: 1,
        description: 'Fixture order',
        receivedAt: at,
        allocation: { clientId: client.id },
      },
      { id: revenueEntryIdSchema.parse(uuidv7()), actor: OWNER, at },
    ),
  );
}
