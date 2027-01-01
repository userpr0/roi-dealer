import { z } from 'zod';
import { SITE_FINDINGS, type SiteFinding } from './outreach.js';

/*
 * The review of a company's site, the gift of the first letter (phase 44, step 3a; D-105): for a
 * company that answered. What the robot found, why it matters, how to fix it and every price are
 * code; the model adds only what it read on the page, and a model of another provider confirms it.
 */

/** What a review may say at most: one page a busy owner reads to the end. */
export const REVIEW_LIMITS = { strengths: 2, changes: 5, observations: 3, additions: 2 } as const;

/** Services a model may suggest adding; online booking is added by code from the finding. */
export const REVIEW_ADDITIONS = ['ai_helper', 'creatives'] as const;
export type ReviewAddition = (typeof REVIEW_ADDITIONS)[number];

/** Why a press brought no review. */
export const SITE_REVIEW_FAILURES = [
  /** Every other model that passed the exam has already written this review. */
  'no_model',
  /** The AI limit of the day or the month. */
  'budget',
  /** A model wrote a review, and the checks kept nothing of it. */
  'rejected',
  /** The site's robots.txt keeps our robot out. */
  'blocked',
  /** The site that worked before did not open now. */
  'unreachable',
  /** No model answered. */
  'failed',
  /** The company's contacts were deleted before the answer. */
  'closed',
] as const;
export type SiteReviewFailure = (typeof SITE_REVIEW_FAILURES)[number];

const line = z.string().min(1).max(240);

/**
 * The stored content of a review. Lines are in English for the client, `ru` says the same to the
 * seller who checks it. It never holds the company's name, its site or a contact; it lives and dies
 * with the company's contacts.
 */
export const siteReviewSchema = z.strictObject({
  /** What the robot found when it read the site for this review. */
  findings: z
    .array(
      z.strictObject({
        code: z.enum(SITE_FINDINGS),
        count: z.number().int().positive().optional(),
      }),
    )
    .max(SITE_FINDINGS.length),
  strengths: z
    .array(z.strictObject({ quote: line, text: line, ru: line }))
    .max(REVIEW_LIMITS.strengths),
  observations: z
    .array(z.strictObject({ quote: line, seen: line, why: line, fix: line, ru: line }))
    .max(REVIEW_LIMITS.observations),
  additions: z
    .array(z.strictObject({ service: z.enum(REVIEW_ADDITIONS), why: line, ru: line }))
    .max(REVIEW_LIMITS.additions),
});
type StoredReview = z.infer<typeof siteReviewSchema>;
export type SiteReview = Omit<StoredReview, 'findings'> & {
  readonly findings: readonly SiteFinding[];
};
