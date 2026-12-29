import { DomainError, needsPrincipal, type Actor, type Timestamp } from '@roi-dealer/domain';
import { decideAccess } from '@roi-dealer/policies';
import { findPrincipal } from './access.js';
import { translated } from './errors.js';
import type { Executor } from './executor.js';

/*
 * The owner's marks of their open items (/todo, D-098, migration 0039). The items are code in
 * @roi-dealer/command-center; here only the owner's manual "done" / "not done" marks live,
 * append-only, keys only. The latest mark of an item wins.
 */

export interface TodoMark {
  readonly done: boolean;
  readonly markedAt: Timestamp;
}

export interface TodoQueries {
  /** Appends a mark; only the owner marks items. */
  mark(key: string, done: boolean, actor: Actor, at: Timestamp): Promise<void>;
  /** The latest mark of every marked item, by key. */
  marks(): Promise<ReadonlyMap<string, TodoMark>>;
  /** Whether the owner set their letter signature and how many of their mailboxes are active. */
  ownerSetup(): Promise<OwnerLetterSetup>;
}

export interface OwnerLetterSetup {
  readonly signature: boolean;
  readonly activeMailboxes: number;
}

async function authorize(executor: Executor, actor: Actor): Promise<void> {
  const principal = needsPrincipal(actor) ? await findPrincipal(executor, actor) : undefined;
  const decision = decideAccess(actor, 'todo.manage', principal);
  if (!decision.allowed) {
    throw new DomainError('permission_denied', `The ${actor.type} may not mark the owner's items`, {
      actor_type: actor.type,
      permission: 'todo.manage',
      reason: decision.reason,
    });
  }
}

export function createTodoQueries(executor: Executor): TodoQueries {
  return {
    mark: (key, done, actor, at) =>
      translated(async () => {
        await authorize(executor, actor);
        await executor`
          insert into owner_todo_marks (item_key, done, marked_at, actor_type, actor_id)
          values (${key}, ${done}, ${at}, ${actor.type}, ${actor.id})
        `;
      }),

    marks: () =>
      translated(async () => {
        const rows = await executor<{ item_key: string; done: boolean; marked_at: Date }[]>`
          select distinct on (item_key) item_key, done, marked_at
          from owner_todo_marks order by item_key, marked_at desc, id desc
        `;
        return new Map(
          rows.map((row) => [
            row.item_key,
            { done: row.done, markedAt: row.marked_at.toISOString() as Timestamp },
          ]),
        );
      }),

    ownerSetup: () =>
      translated(async () => {
        const [row] = await executor<{ signature: boolean; active_mailboxes: number }[]>`
          select
            exists (select 1 from outreach_senders where seller_type = 'owner') as signature,
            (select count(*) from outreach_mailboxes
             where seller_type = 'owner' and status = 'active')::integer as active_mailboxes
        `;
        return {
          signature: row?.signature === true,
          activeMailboxes: Number(row?.active_mailboxes ?? 0),
        };
      }),
  };
}
