import {
  siteReviewSchema,
  toTimestamp,
  type Actor,
  type ActorType,
  type CompanyId,
  type SiteReview,
  type SiteReviewFailure,
  type Timestamp,
} from '@roi-dealer/domain';
import type { AiProvider } from './ai-calls.js';
import { translated } from './errors.js';
import type { Executor } from './executor.js';
import { assertOwnWork, authorize } from './outreach.js';
import type { LetterAuthor } from './outreach-variants.js';

/*
 * The reviews of companies' sites (phase 44, step 3a; migration 0045): who asked, which model
 * wrote, why there is none — codes only. The words live in `site_review_texts` and go with the
 * company's contacts.
 */

export interface SiteReviewVariant {
  readonly id: number;
  readonly number: number;
  /** Absent when code wrote the review alone: the company has no page to read. */
  readonly author?: LetterAuthor | undefined;
}

export interface SiteReviews {
  /** Every review of the company whose text is still kept, the first one first. */
  readonly written: readonly SiteReviewVariant[];
  readonly waiting: boolean;
  /** Presses answered after the first review: `ASKS_PER_LETTER` at most. */
  readonly asks: number;
}

/** A press that waits for the worker. */
export interface SiteReviewRequest {
  readonly id: number;
  readonly companyId: CompanyId;
  readonly code: string;
  readonly niche: string;
  /** The company's contacts are still kept; otherwise nobody waits for the review. */
  readonly open: boolean;
  /** Models that already wrote a review of this site, refused by the checks or not. */
  readonly tried: readonly string[];
  /** No review of this site was written yet. */
  readonly first: boolean;
}

/** The answer to a press, to be shown to the person who asked. */
export interface SiteReviewAnswer {
  readonly id: number;
  readonly companyId: CompanyId;
  readonly companyCode: string;
  readonly askedBy: Actor;
  readonly failure?: SiteReviewFailure | undefined;
}

export interface StoredSiteReview {
  readonly companyId: CompanyId;
  readonly review: SiteReview;
  /** When the site was read. */
  readonly recordedAt: Timestamp;
}

export interface SiteReviewQueries {
  /** A person asks for a review; false when one is already on its way or the contacts are gone. */
  ask(companyId: CompanyId, actor: Actor, at: Timestamp): Promise<boolean>;
  of(companyId: CompanyId, actor: Actor): Promise<SiteReviews>;
  anyAsked(): Promise<boolean>;
  /** The presses that wait, the oldest first. */
  asked(limit: number, actor: Actor): Promise<SiteReviewRequest[]>;
  /**
   * Stores a review; false when the company's contacts were deleted meanwhile, and the press is
   * closed. Runs in a transaction.
   */
  written(
    requestId: number,
    result: { readonly author?: LetterAuthor | undefined; readonly review: SiteReview },
    actor: Actor,
    at: Timestamp,
  ): Promise<boolean>;
  failed(
    requestId: number,
    result: { readonly failure: SiteReviewFailure; readonly author?: LetterAuthor | undefined },
    actor: Actor,
    at: Timestamp,
  ): Promise<void>;
  /** The words of a review — only for the person who works with the company, or the owner. */
  text(reviewId: number, actor: Actor): Promise<StoredSiteReview | undefined>;
  /** The answers the person who asked has not seen yet, the oldest first. */
  unshown(limit: number, actor: Actor): Promise<SiteReviewAnswer[]>;
  markShown(requestId: number, actor: Actor, at: Timestamp): Promise<void>;
}

interface AuthorRow {
  readonly provider: AiProvider | null;
  readonly model: string | null;
  readonly task_version: number | null;
}

function authorOf(row: AuthorRow): LetterAuthor | undefined {
  if (row.provider === null || row.model === null || row.task_version === null) return undefined;
  return { provider: row.provider, model: row.model, taskVersion: row.task_version };
}

export function createSiteReviewQueries(executor: Executor): SiteReviewQueries {
  /** A company belongs to the seller of its last letter that went out. */
  async function assertOwnCompany(companyId: CompanyId, actor: Actor): Promise<void> {
    const rows = await executor<{ seller_type: string; seller_id: string }[]>`
      select seller_type, seller_id from outreach_letters
      where company_id = ${companyId} and kind = 'chain' and sent_at is not null
      order by sent_at desc, id desc limit 1
    `;
    const [seller] = rows;
    assertOwnWork(actor, { type: seller?.seller_type ?? '', id: seller?.seller_id ?? '' });
  }

  /** Locks the contacts against their deletion; false when they are gone. */
  async function contactsKept(companyId: CompanyId): Promise<boolean> {
    const rows = await executor`
      select 1 from company_contacts where company_id = ${companyId} for key share
    `;
    return rows.length > 0;
  }

  return {
    ask: (companyId, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        await assertOwnCompany(companyId, actor);
        if (!(await contactsKept(companyId))) return false;
        const rows = await executor`
          insert into site_reviews (company_id, status, asked_at, actor_type, actor_id)
          values (${companyId}, 'asked', ${at}, ${actor.type}, ${actor.id})
          on conflict do nothing returning id
        `;
        return rows.length > 0;
      }),

    of: (companyId, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        await assertOwnCompany(companyId, actor);
        const rows = await executor<
          (AuthorRow & {
            id: string;
            status: 'asked' | 'written' | 'failed';
            number: number | null;
            failure: SiteReviewFailure | null;
            kept: boolean;
          })[]
        >`
          select r.id::text as id, r.status, r.number, r.provider, r.model, r.task_version,
            r.failure, t.review_id is not null as kept
          from site_reviews r left join site_review_texts t on t.review_id = r.id
          where r.company_id = ${companyId} order by r.id
        `;
        const answered = rows.filter(
          (row) => row.status === 'written' || row.failure === 'rejected',
        );
        return {
          written: rows.flatMap((row) => {
            if (row.number === null || !row.kept) return [];
            const author = authorOf(row);
            return [
              {
                id: Number(row.id),
                number: row.number,
                ...(author === undefined ? {} : { author }),
              },
            ];
          }),
          waiting: rows.some((row) => row.status === 'asked'),
          asks: Math.max(0, answered.length - 1),
        };
      }),

    anyAsked: () =>
      translated(async () => {
        const rows = await executor<{ waits: boolean }[]>`
          select exists (select 1 from site_reviews where status = 'asked') as waits
        `;
        return rows[0]?.waits ?? false;
      }),

    asked: (limit, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.draft');
        const rows = await executor<
          {
            id: string;
            company_id: CompanyId;
            code: string;
            niche: string;
            open: boolean;
            tried: string[];
            first: boolean;
          }[]
        >`
          select r.id::text as id, r.company_id, k.code, k.niche,
            exists (select 1 from company_contacts c where c.company_id = k.id) as open,
            array(
              select distinct o.model from site_reviews o
              where o.company_id = r.company_id and o.model is not null order by o.model
            ) as tried,
            not exists (
              select 1 from site_reviews o
              where o.company_id = r.company_id and o.status = 'written'
            ) as first
          from site_reviews r join companies k on k.id = r.company_id
          where r.status = 'asked'
          order by r.id limit ${Math.max(0, Math.min(limit, 50))}
        `;
        return rows.map((row) => ({
          id: Number(row.id),
          companyId: row.company_id,
          code: row.code,
          niche: row.niche,
          open: row.open,
          tried: row.tried,
          first: row.first,
        }));
      }),

    written: (requestId, { author, review }, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.draft');
        const requests = await executor<{ company_id: CompanyId }[]>`
          select company_id from site_reviews
          where id = ${requestId} and status = 'asked' for update
        `;
        const companyId = requests[0]?.company_id;
        if (companyId === undefined) return false;
        if (!(await contactsKept(companyId))) {
          await executor`
            update site_reviews
            set status = 'failed', failure = 'closed', finished_at = ${at}, shown_at = ${at}
            where id = ${requestId}
          `;
          return false;
        }
        await executor`
          update site_reviews
          set status = 'written', provider = ${author?.provider ?? null},
            model = ${author?.model ?? null}, task_version = ${author?.taskVersion ?? null},
            number = (
              select coalesce(max(o.number), 0) + 1 from site_reviews o
              where o.company_id = ${companyId}
            ),
            finished_at = ${at}
          where id = ${requestId}
        `;
        await executor`
          insert into site_review_texts (review_id, company_id, content, recorded_at)
          values (${requestId}, ${companyId},
            ${executor.json(siteReviewSchema.parse(review))}, ${at})
        `;
        return true;
      }),

    failed: (requestId, { failure, author }, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.draft');
        await executor`
          update site_reviews
          set status = 'failed', failure = ${failure}, provider = ${author?.provider ?? null},
            model = ${author?.model ?? null}, task_version = ${author?.taskVersion ?? null},
            finished_at = ${at}, shown_at = ${failure === 'closed' ? at : null}
          where id = ${requestId} and status = 'asked'
        `;
      }),

    text: (reviewId, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'company.contacts');
        const rows = await executor<
          { company_id: CompanyId; content: unknown; recorded_at: Date }[]
        >`
          select company_id, content, recorded_at from site_review_texts
          where review_id = ${reviewId}
        `;
        const [row] = rows;
        if (row === undefined) return undefined;
        await assertOwnCompany(row.company_id, actor);
        const review = siteReviewSchema.safeParse(row.content);
        if (!review.success) return undefined;
        return {
          companyId: row.company_id,
          review: review.data as SiteReview,
          recordedAt: toTimestamp(row.recorded_at),
        };
      }),

    unshown: (limit, actor) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        const rows = await executor<
          {
            id: string;
            company_id: CompanyId;
            code: string;
            actor_type: ActorType;
            actor_id: string;
            failure: SiteReviewFailure | null;
          }[]
        >`
          select r.id::text as id, r.company_id, k.code, r.actor_type, r.actor_id, r.failure
          from site_reviews r join companies k on k.id = r.company_id
          where r.shown_at is null and r.status <> 'asked'
          order by r.id limit ${Math.max(0, Math.min(limit, 50))}
        `;
        return rows.map((row) => ({
          id: Number(row.id),
          companyId: row.company_id,
          companyCode: row.code,
          askedBy: { type: row.actor_type, id: row.actor_id },
          ...(row.failure === null ? {} : { failure: row.failure }),
        }));
      }),

    markShown: (requestId, actor, at) =>
      translated(async () => {
        await authorize(executor, actor, 'outreach.work');
        await executor`
          update site_reviews set shown_at = ${at}
          where id = ${requestId} and shown_at is null and status <> 'asked'
        `;
      }),
  };
}
