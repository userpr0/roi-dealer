import type { Database } from '@roi-dealer/database';
import type { Timestamp } from '@roi-dealer/domain';
import type { Logger } from '@roi-dealer/observability';
import type { ResolveMx } from '../mail-domain.js';
import type { MailboxAccess } from './access.js';
import type { GmailClient } from './gmail.js';

/** What sending and reading work with. */
export interface MailDeskDeps {
  readonly database: Database;
  readonly logger: Logger;
  readonly gmail: Pick<GmailClient, 'list' | 'headers' | 'read' | 'send'>;
  readonly access: Pick<MailboxAccess, 'ready' | 'run'>;
  readonly resolveMx: ResolveMx;
  readonly now: () => Timestamp;
  /** The worker stops: the work ends after the message in hand. */
  readonly signal?: AbortSignal | undefined;
}
