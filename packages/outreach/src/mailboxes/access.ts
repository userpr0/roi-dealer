import type { StoredMailboxKey } from '@roi-dealer/database';
import type { OutreachMailboxId } from '@roi-dealer/domain';
import { GmailError, type GmailAccess, type GmailClient } from './gmail.js';
import type { KeyBox } from './key-box.js';

/*
 * The short-lived keys of the requests (ADR-0031): made from the stored key of a mailbox when they
 * are needed, kept in the memory of the worker only and renewed once when Google calls one expired.
 */

/** The stored key was sealed with another secret of our application: the mailbox is lost to us. */
export class SealedOtherwiseError extends Error {
  constructor() {
    super('the key of a mailbox was sealed with another secret');
    this.name = 'SealedOtherwiseError';
  }
}

export interface MailboxAccess {
  /** Makes sure a request can be made now; a letter is given to Google only after it. */
  ready(key: StoredMailboxKey): Promise<void>;
  run<T>(key: StoredMailboxKey, request: (access: string) => Promise<T>): Promise<T>;
  forget(mailboxId: OutreachMailboxId): void;
}

/** A key this close to its end is not used any more. */
const MARGIN_MS = 60_000;

export function createMailboxAccess(
  gmail: Pick<GmailClient, 'refresh'>,
  box: Pick<KeyBox, 'open'>,
  nowMs: () => number,
): MailboxAccess {
  const live = new Map<OutreachMailboxId, { readonly token: string; readonly untilMs: number }>();

  const keep = (mailboxId: OutreachMailboxId, { token, expiresInMs }: GmailAccess): string => {
    live.set(mailboxId, { token, untilMs: nowMs() + expiresInMs - MARGIN_MS });
    return token;
  };

  async function access(key: StoredMailboxKey): Promise<string> {
    const kept = live.get(key.mailboxId);
    if (kept !== undefined && kept.untilMs > nowMs()) return kept.token;
    const refreshToken = box.open(String(key.mailboxId), key.sealed);
    if (refreshToken === undefined) throw new SealedOtherwiseError();
    return keep(key.mailboxId, await gmail.refresh(refreshToken));
  }

  return {
    async ready(key) {
      await access(key);
    },
    async run(key, request) {
      try {
        return await request(await access(key));
      } catch (error) {
        if (!(error instanceof GmailError) || error.code !== 'expired') throw error;
        live.delete(key.mailboxId);
        return request(await access(key));
      }
    },
    forget(mailboxId) {
      live.delete(mailboxId);
    },
  };
}
