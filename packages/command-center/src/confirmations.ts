import { randomBytes } from 'node:crypto';
import type { Actor } from '@roi-dealer/domain';
import { CONFIRMATION_TTL_MS } from './kill-switch.js';

/*
 * What a person was asked and has not answered yet. The item waits here behind a short key: a
 * button of Telegram keeps at most 64 bytes. A key lives ten minutes and works only for the person
 * who was asked. It is the memory of the process: after a restart the person opens the card again.
 */

const MAX_WAITING = 30;

export interface Confirmations<Item> {
  /** Keeps the item and returns its key for the buttons. */
  remember(item: Item, actor: Actor): string;
  /** The item of a key, while it is fresh and the same person presses. */
  peek(key: string, actor: Actor): Item | undefined;
  /** The same, once: the key is spent. */
  take(key: string, actor: Actor): Item | undefined;
}

/** `telegram:42` of the owner and of a member are two people. */
export const actorKey = (actor: Actor): string => `${actor.type}:${actor.id}`;

export function createConfirmations<Item>(nowMs: () => number): Confirmations<Item> {
  const waiting = new Map<string, { item: Item; asked: string; expiresAtMs: number }>();

  function peek(key: string, actor: Actor): Item | undefined {
    const entry = waiting.get(key);
    if (entry === undefined || entry.expiresAtMs <= nowMs()) return undefined;
    return entry.asked === actorKey(actor) ? entry.item : undefined;
  }

  return {
    remember(item, actor) {
      const now = nowMs();
      for (const [key, entry] of waiting) if (entry.expiresAtMs <= now) waiting.delete(key);
      while (waiting.size >= MAX_WAITING) {
        const oldest = waiting.keys().next().value;
        if (oldest === undefined) break;
        waiting.delete(oldest);
      }
      const key = randomBytes(8).toString('hex');
      waiting.set(key, { item, asked: actorKey(actor), expiresAtMs: now + CONFIRMATION_TTL_MS });
      return key;
    },
    peek,
    take(key, actor) {
      const item = peek(key, actor);
      if (item !== undefined) waiting.delete(key);
      return item;
    },
  };
}
