import { createHash, randomBytes } from 'node:crypto';
import type { Database, MailboxSignIn } from '@roi-dealer/database';
import {
  CHAIN_FINISHED_AFTER_DAYS,
  connectMailbox,
  SIGN_IN_MINUTES,
  timestampMs,
  toTimestamp,
  type Actor,
  type OutreachMailboxId,
  type SignInFailure,
  type Timestamp,
} from '@roi-dealer/domain';
import type { Logger } from '@roi-dealer/observability';
import { GmailError, type GmailClient } from './gmail.js';
import type { KeyBox } from './key-box.js';

/*
 * A person connects a mailbox (ADR-0031): the bot asks, the worker makes a link to Google with a
 * one-time state, the api brings Google's code back and the worker takes the key for it. The key is
 * kept only when the person signed in with the address of this very mailbox and allowed both
 * reading and sending; any other key is forgotten at once. The api's part is `returnFromGoogle`:
 * it stores the code and knows neither keys nor secrets.
 */

/** The system's mail clerk: sends what people approved, reads what came back. */
export const OUTREACH_MAILER: Actor = { type: 'system', id: 'outreach-mailer' };

/** Google's one-time codes and our states are short. */
const MAX_CODE = 1_000;
const STATE_BYTES = 32;
const DAY_MS = 86_400_000;

const stateHash = (state: string): string => createHash('sha256').update(state).digest('hex');

export interface SignInDeps {
  readonly database: Database;
  readonly logger: Logger;
  readonly gmail: Pick<GmailClient, 'signInUrl' | 'exchange' | 'address'>;
  readonly box: Pick<KeyBox, 'seal'>;
  /** Where Google sends the person back: `MAILBOX_CALLBACK_PATH` of the api. */
  readonly redirectUri: string;
  readonly now: () => Timestamp;
}

/** The sign-in ended without a key; the person learns why. */
async function endWithout(
  database: Database,
  mailboxId: OutreachMailboxId,
  reason: SignInFailure,
  at: Timestamp,
): Promise<void> {
  await database.transaction(async (scope) => {
    await scope.mailboxes.endSignIn(mailboxId, OUTREACH_MAILER);
    await scope.mailboxes.addNews(
      { kind: 'not_connected', mailboxId, reason },
      OUTREACH_MAILER,
      at,
    );
  });
}

async function link({ database, gmail, redirectUri, now }: SignInDeps, signIn: MailboxSignIn) {
  const { mailboxId } = signIn;
  const state = randomBytes(STATE_BYTES).toString('base64url');
  const address = await database.outreach.mailboxAddress(mailboxId, OUTREACH_MAILER);
  const url = gmail.signInUrl({ redirectUri, state, address });
  await database.transaction(async (scope) => {
    await scope.mailboxes.linkSignIn(
      mailboxId,
      { url, stateSha256: stateHash(state) },
      OUTREACH_MAILER,
    );
    await scope.mailboxes.addNews({ kind: 'sign_in', mailboxId }, OUTREACH_MAILER, now());
  });
}

async function connect(deps: SignInDeps, signIn: MailboxSignIn, code: string): Promise<void> {
  const { database, gmail, box, now } = deps;
  const { mailboxId } = signIn;
  const fail = (reason: SignInFailure): Promise<void> =>
    endWithout(database, mailboxId, reason, now());
  let refreshToken: string;
  try {
    const grant = await gmail.exchange(code, deps.redirectUri);
    if (!grant.complete) return await fail('no_rights');
    if (grant.refreshToken === undefined) return await fail('google');
    const own = await database.outreach.mailboxAddress(mailboxId, OUTREACH_MAILER);
    if ((await gmail.address(grant.access.token)) !== own) return await fail('other_address');
    refreshToken = grant.refreshToken;
  } catch (error) {
    if (!(error instanceof GmailError)) throw error;
    // Google's code works once and for minutes: an unclear answer is asked again until then.
    if (error.code === 'unavailable' || error.code === 'rate_limited') return;
    deps.logger.warn('Google gave no key of a mailbox', { ...error.details, code: error.code });
    return fail(
      error.code === 'settings' ? 'settings' : error.code === 'revoked' ? 'expired' : 'google',
    );
  }
  const at = now();
  await database.transaction(
    async (scope) => {
      await scope.mailboxes.endSignIn(mailboxId, OUTREACH_MAILER);
      const mailbox = await scope.repositories.outreachMailboxes.getById(mailboxId);
      if (mailbox === undefined) return;
      // Answers that came before are looked at too: a chain lives two weeks, and what a person has
      // already marked is not told twice.
      const readFrom = toTimestamp(new Date(timestampMs(at) - CHAIN_FINISHED_AFTER_DAYS * DAY_MS));
      const sealed = box.seal(String(mailboxId), refreshToken);
      await scope.mailboxes.saveKey(mailboxId, { sealed, readFrom }, OUTREACH_MAILER, at);
      await scope.repositories.outreachMailboxes.update(
        connectMailbox(mailbox, { actor: OUTREACH_MAILER, at }),
        OUTREACH_MAILER,
      );
      await scope.mailboxes.addNews({ kind: 'connected', mailboxId }, OUTREACH_MAILER, at);
    },
    { correlationId: `mailbox-connect-${mailboxId}` },
  );
}

/** Takes every sign-in in progress one step further. */
export async function runSignIns(deps: SignInDeps): Promise<void> {
  const { database, now } = deps;
  for (const signIn of await database.mailboxes.signIns(OUTREACH_MAILER)) {
    const at = now();
    if (timestampMs(at) - timestampMs(signIn.askedAt) > SIGN_IN_MINUTES * 60_000) {
      await endWithout(database, signIn.mailboxId, 'expired', at);
    } else if (signIn.status === 'asked') {
      await link(deps, signIn);
    } else if (signIn.code !== undefined) {
      await connect(deps, signIn, signIn.code);
    }
  }
}

/** What Google's page sent the person back with. */
export interface GoogleReturn {
  readonly state: string | undefined;
  readonly code: string | undefined;
}

/**
 * The api's part of the sign-in: keeps Google's code for the worker. `declined` when the person
 * did not allow it, `unknown` when no live link has this state — nothing is stored then.
 */
export async function returnFromGoogle(
  database: Database,
  { state, code }: GoogleReturn,
  at: Timestamp,
): Promise<'returned' | 'declined' | 'unknown'> {
  if (state === undefined || state === '') return 'unknown';
  const hash = stateHash(state);
  if (code !== undefined && code !== '' && code.length <= MAX_CODE) {
    const mailboxId = await database.mailboxes.returnSignIn(hash, code, OUTREACH_MAILER, at);
    return mailboxId === undefined ? 'unknown' : 'returned';
  }
  const mailboxId = await database.mailboxes.signInOf(hash, OUTREACH_MAILER, at);
  if (mailboxId === undefined) return 'unknown';
  await endWithout(database, mailboxId, 'declined', at);
  return 'declined';
}
