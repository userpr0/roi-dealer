import {
  authorizePanel,
  createSenderThrottle,
  panelCard,
  panelSnapshot,
} from '@roi-dealer/command-center';
import type { Database } from '@roi-dealer/database';
import { workQuerySchema, type Actor } from '@roi-dealer/domain';
import type { Logger } from '@roi-dealer/observability';
import type { ApiResponse, PanelRoute } from './router.js';

export interface PanelRouteOptions {
  readonly database: Database;
  readonly botToken: string;
  readonly ownerUserId: number;
  readonly origins: readonly string[];
  readonly logger: Logger;
  readonly now?: () => number;
}

/**
 * The panel's data (PHASE 13, ADR-0008; D-107): `GET /api/panel` — the read-only snapshot, and
 * `GET /api/panel/card` — the card of a participant for a period. The owner's Telegram signature
 * comes first. Every owner view is recorded in the access log, a refused Telegram account at most
 * once per 10 minutes (as in the bot); the token and `initData` are never logged.
 */
export function createPanelRoute(options: PanelRouteOptions): PanelRoute {
  const { database, logger } = options;
  const now = options.now ?? Date.now;
  const shouldRecord = createSenderThrottle();

  /** The owner behind the signature, or the refusal to answer with. */
  async function owner(
    authorization: string | undefined,
    correlationId: string | undefined,
  ): Promise<{ readonly actor: Actor } | { readonly refused: ApiResponse }> {
    const access = authorizePanel(authorization, {
      botToken: options.botToken,
      ownerUserId: options.ownerUserId,
      nowMs: now(),
    });
    const correlation = correlationId === undefined ? undefined : `miniapp-${correlationId}`;
    if (access.status === 401) {
      logger.warn('mini app request refused', { reason: access.reason });
      return { refused: { status: 401, body: { error: 'unauthorized' } } };
    }
    if (access.status === 403) {
      const actorId = `telegram:${String(access.userId)}`;
      if (shouldRecord(actorId, now())) {
        await database.access.record({
          channel: 'telegram',
          actorId,
          permission: 'status.read',
          decision: 'denied',
          reason: 'not_owner',
          correlationId: correlation,
        });
      }
      return { refused: { status: 403, body: { error: 'forbidden' } } };
    }
    await database.access.record({
      channel: 'telegram',
      actorType: access.actor.type,
      actorId: access.actor.id,
      permission: 'status.read',
      decision: 'allowed',
      correlationId: correlation,
    });
    return { actor: access.actor };
  }

  return {
    origins: options.origins,
    async read(authorization, correlationId) {
      const access = await owner(authorization, correlationId);
      if ('refused' in access) return access.refused;
      return { status: 200, body: await panelSnapshot(database, access.actor, now()) };
    },
    async card(query, authorization, correlationId) {
      const access = await owner(authorization, correlationId);
      if ('refused' in access) return access.refused;
      const parsed = workQuerySchema.safeParse(query);
      if (!parsed.success) return { status: 400, body: { error: 'bad_query' } };
      const card = await panelCard(database, access.actor, parsed.data, now());
      return card === undefined
        ? { status: 404, body: { error: 'not_found' } }
        : { status: 200, body: card };
    },
  };
}
