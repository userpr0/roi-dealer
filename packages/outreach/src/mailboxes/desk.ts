import {
  ConcurrencyError,
  type ApprovedLetter,
  type Database,
  type StoredMailboxKey,
} from '@roi-dealer/database';
import {
  disconnectMailbox,
  DomainError,
  toTimestamp,
  type OutreachMailboxId,
  type Timestamp,
} from '@roi-dealer/domain';
import { assertModuleOn, createFuse, robotModuleKey } from '@roi-dealer/modules';
import type { Logger } from '@roi-dealer/observability';
import { assertRunning } from '../collect.js';
import { systemResolveMx, type ResolveMx } from '../mail-domain.js';
import { returnApproved } from '../progress.js';
import { createMailboxAccess, SealedOtherwiseError } from './access.js';
import type { MailDeskDeps } from './context.js';
import { GmailError, type GmailClient } from './gmail.js';
import type { KeyBox } from './key-box.js';
import { readMailbox } from './reading.js';
import { sendFrom } from './sending.js';
import { OUTREACH_MAILER, runSignIns } from './sign-in.js';

/*
 * The mail desk of the worker (phase 44, step 2b-4; ADR-0031): one loop that connects mailboxes,
 * sends what people approved and reads what came back, one mailbox after another, so a letter is
 * never sent and read about at the same time. It stops with the kill switch and with its own switch
 * in `/modules`. A mailbox Google does not answer for waits by itself; wrong settings of our
 * application and errors of our own count for the fuse.
 */

export const MAILBOX_MODULE_KEY = robotModuleKey('mailbox');

const MINUTE_MS = 60_000;
/** Google is silent or asks to wait: longer every time. */
const MAILBOX_WAITS_MS = [1, 2, 4, 8, 15].map((minutes) => minutes * MINUTE_MS);
/** Three failures in a row switch the desk off: a short outage must not look like three. */
const FAILED_PASS_WAITS_MS = [1, 5].map((minutes) => minutes * MINUTE_MS);
/** A look that did not reach the end goes on after Google's limit of requests per minute. */
const NEXT_LOOK_MS = MINUTE_MS;

export interface MailDeskOptions {
  readonly database: Database;
  readonly logger: Logger;
  readonly gmail: GmailClient;
  readonly box: KeyBox;
  /** Where Google sends a person back: `MAILBOX_CALLBACK_PATH` of the api. */
  readonly redirectUri: string;
  /** Between passes: sign-ins and letters that wait to leave. */
  readonly intervalMs: number;
  /** Between looks at the new mail of a mailbox. */
  readonly readIntervalMs: number;
  /** Default: the system's DNS; tests pass their own. */
  readonly resolveMx?: ResolveMx | undefined;
  /** Default: `Date.now`. */
  readonly now?: (() => number) | undefined;
}

export interface MailDesk {
  start(): void;
  runOnce(): Promise<void>;
  stop(): Promise<void>;
}

/** What the desk remembers about a mailbox between passes. */
interface MailboxMemory {
  waitUntil: number;
  failures: number;
  nextLook: number;
  /** Other people's mail whose sender was read already. */
  readonly looked: Set<string>;
}

const waitOf = (waits: readonly number[], failures: number): number =>
  waits[Math.min(failures, waits.length) - 1] ?? 0;

/** Codes of an error for the log: never a key, an address or a word of a letter. */
function codesOf(error: unknown): Record<string, unknown> {
  if (error instanceof GmailError) {
    const { status, reason } = error.details;
    return { code: `gmail_${error.code}`, status, reason };
  }
  return { code: error instanceof DomainError ? error.code : 'unknown' };
}

export function createMailDesk(options: MailDeskOptions): MailDesk {
  const { database, logger, gmail, box } = options;
  const resolveMx = options.resolveMx ?? systemResolveMx();
  const nowMs = options.now ?? Date.now;
  const now = (): Timestamp => toTimestamp(new Date(nowMs()));
  const access = createMailboxAccess(gmail, box, nowMs);
  const fuse = createFuse({ database, logger, now: nowMs });
  const memories = new Map<OutreachMailboxId, MailboxMemory>();
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let stopped = true;
  let abort = new AbortController();
  /** Failed passes in a row. */
  let failures = 0;
  let paused: string | undefined;

  const deps = (): MailDeskDeps => ({
    database,
    logger,
    gmail,
    access,
    resolveMx,
    now,
    signal: abort.signal,
  });

  function memoryOf(mailboxId: OutreachMailboxId): MailboxMemory {
    const kept = memories.get(mailboxId);
    if (kept !== undefined) return kept;
    const memory = { waitUntil: 0, failures: 0, nextLook: 0, looked: new Set<string>() };
    memories.set(mailboxId, memory);
    return memory;
  }

  function forget(mailboxId: OutreachMailboxId): void {
    memories.delete(mailboxId);
    access.forget(mailboxId);
  }

  /** The kill switch and the desk's own switch, before every mailbox. */
  async function assertOn(): Promise<void> {
    await assertRunning(database);
    await assertModuleOn(database, MAILBOX_MODULE_KEY);
  }

  /** Google does not know the key any more, or we cannot read it: the person connects again. */
  async function lose(mailboxId: OutreachMailboxId, reason: 'google' | 'secret'): Promise<void> {
    const doing = { actor: OUTREACH_MAILER, at: now() };
    await database.transaction(
      async (scope) => {
        const { outreachMailboxes } = scope.repositories;
        await scope.mailboxes.dropKey(mailboxId, OUTREACH_MAILER);
        const mailbox = await outreachMailboxes.getById(mailboxId);
        if (mailbox?.connectedAt === undefined) return;
        await returnApproved(scope, mailboxId, doing);
        await outreachMailboxes.update(disconnectMailbox(mailbox, doing), OUTREACH_MAILER);
        await scope.mailboxes.addNews(
          { kind: 'disconnected', mailboxId, reason },
          OUTREACH_MAILER,
          doing.at,
        );
      },
      { correlationId: `mailbox-disconnect-${mailboxId}` },
    );
    forget(mailboxId);
    logger.warn('a mailbox was disconnected', { reason });
  }

  /** A person took the mailbox back: Google forgets the key, then we do. */
  async function letGo(key: StoredMailboxKey): Promise<void> {
    const lasting = box.open(String(key.mailboxId), key.sealed);
    if (lasting !== undefined) {
      try {
        await gmail.revoke(lasting);
      } catch (error) {
        const again =
          !(error instanceof GmailError) ||
          error.code === 'unavailable' ||
          error.code === 'rate_limited';
        // Any other answer means that Google does not know the key: there is nothing to take back.
        if (again) throw error;
      }
    }
    await database.mailboxes.dropKey(key.mailboxId, OUTREACH_MAILER);
    forget(key.mailboxId);
  }

  async function tend(
    mailboxId: OutreachMailboxId,
    key: StoredMailboxKey | undefined,
    letters: readonly ApprovedLetter[],
  ): Promise<void> {
    const memory = memoryOf(mailboxId);
    if (nowMs() < memory.waitUntil) return;
    try {
      const settled = await sendFrom(deps(), key, letters);
      if (key !== undefined && settled) {
        if (!key.connected) {
          await letGo(key);
        } else if (nowMs() >= memory.nextLook) {
          const complete = await readMailbox(deps(), key, memory.looked);
          memory.nextLook = nowMs() + (complete ? options.readIntervalMs : NEXT_LOOK_MS);
        }
      }
      memory.failures = 0;
    } catch (error) {
      if (error instanceof SealedOtherwiseError) return lose(mailboxId, 'secret');
      if (!(error instanceof GmailError) || error.code === 'settings') throw error;
      if (error.code === 'revoked' || error.code === 'rejected') return lose(mailboxId, 'google');
      memory.failures += 1;
      const wait = error.details.retryAfterMs ?? waitOf(MAILBOX_WAITS_MS, memory.failures);
      memory.waitUntil = nowMs() + wait;
      logger.warn('a mailbox waits', { ...codesOf(error), wait_ms: wait });
    }
  }

  async function pass(): Promise<boolean> {
    let ok = true;
    const step = async (name: string, work: () => Promise<void>): Promise<void> => {
      try {
        await work();
      } catch (error) {
        // A person changed the same thing this very moment: the next pass sees it as it is.
        if (error instanceof ConcurrencyError) return;
        ok = false;
        logger.error('the mail desk failed', { step: name, ...codesOf(error) });
      }
    };
    await assertOn();
    await step('sign_in', () =>
      runSignIns({ database, logger, gmail, box, redirectUri: options.redirectUri, now }),
    );
    const keys = await database.mailboxes.keys(OUTREACH_MAILER);
    const approved = await database.mailboxes.approved(OUTREACH_MAILER);
    for (const mailboxId of new Set([...keys, ...approved].map((item) => item.mailboxId))) {
      if (abort.signal.aborted) break;
      await assertOn();
      const key = keys.find((item) => item.mailboxId === mailboxId);
      const letters = approved.filter((letter) => letter.mailboxId === mailboxId);
      await step('mailbox', () => tend(mailboxId, key, letters));
    }
    return ok;
  }

  async function runOnce(): Promise<void> {
    let ok = false;
    try {
      ok = await pass();
      paused = undefined;
    } catch (error) {
      if (
        error instanceof DomainError &&
        (error.code === 'automation_paused' || error.code === 'module_paused')
      ) {
        failures = 0;
        if (paused !== error.code) logger.info('the mail desk is stopped', { code: error.code });
        paused = error.code;
        return;
      }
      logger.error('the mail desk failed', { step: 'pass', ...codesOf(error) });
    }
    if (abort.signal.aborted) return;
    failures = ok ? 0 : failures + 1;
    await fuse.record(MAILBOX_MODULE_KEY, ok);
  }

  function schedule(delayMs: number): void {
    if (stopped) return;
    timer = setTimeout(() => {
      running = runOnce().finally(() => {
        running = undefined;
        schedule(failures === 0 ? options.intervalMs : waitOf(FAILED_PASS_WAITS_MS, failures));
      });
    }, delayMs);
    timer.unref();
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      abort = new AbortController();
      schedule(0);
      logger.info('the mail desk is open', {
        interval_ms: options.intervalMs,
        read_interval_ms: options.readIntervalMs,
      });
    },
    runOnce,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      abort.abort();
      await running;
    },
  };
}
