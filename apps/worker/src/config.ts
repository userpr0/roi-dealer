import { z } from 'zod';
import { databaseConfigShape } from '@roi-dealer/database';
import {
  GOV_UK_URL,
  HACKER_NEWS_API_URL,
  HACKER_NEWS_SEARCH_URL,
  LEMMY_API_URL,
  WIKIMEDIA_API_URL,
  wikipediaArticleSchema,
} from '@roi-dealer/evidence';
import { LOG_LEVELS } from '@roi-dealer/observability';
import { OVERTURE_BUCKET } from '@roi-dealer/outreach';
import { loadConfig, nodeEnvSchema, railwayCommitSchema, type EnvSource } from '@roi-dealer/shared';

const workerConfigSchema = z.object({
  NODE_ENV: nodeEnvSchema.default('development'),
  LOG_LEVEL: z.enum(LOG_LEVELS).default('info'),
  /** The version the watchdog compares (13c); default: the commit Railway deployed. */
  APP_VERSION: z.string().trim().min(1).max(64).optional(),
  RAILWAY_GIT_COMMIT_SHA: railwayCommitSchema,
  WORKER_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().min(100).default(60_000),
  /** Optional: without it the worker only keeps its heartbeat (no evidence collection). */
  DATABASE_URL: databaseConfigShape.DATABASE_URL.optional(),
  DATABASE_POOL_MAX: databaseConfigShape.DATABASE_POOL_MAX,
  DATABASE_CONNECT_TIMEOUT_SECONDS: databaseConfigShape.DATABASE_CONNECT_TIMEOUT_SECONDS,
  /** How often the evidence scheduler wakes up; each source keeps its catalog interval. */
  EVIDENCE_COLLECT_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(15 * 60_000),
  /** Official API by default; tests point it to a local fake. */
  HACKER_NEWS_API_URL: z.url({ protocol: /^https?$/ }).default(HACKER_NEWS_API_URL),
  /** HN Search (Algolia) for the research agent (PHASE 10); tests point it to a local fake. */
  HACKER_NEWS_SEARCH_URL: z.url({ protocol: /^https?$/ }).default(HACKER_NEWS_SEARCH_URL),
  /** Lemmy API of lemmy.world, the second pain source (05b); tests point it to a local fake. */
  LEMMY_API_URL: z.url({ protocol: /^https?$/ }).default(LEMMY_API_URL),
  /** How often the Pulse scheduler wakes up (05c); each source keeps its catalog interval. */
  PULSE_COLLECT_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(6 * 3_600_000),
  /** gov.uk (UK bank holidays, 05c); tests point it to a local fake. */
  GOV_UK_URL: z.url({ protocol: /^https?$/ }).default(GOV_UK_URL),
  /** Wikimedia Analytics API (05c); tests point it to a local fake. */
  WIKIMEDIA_API_URL: z.url({ protocol: /^https?$/ }).default(WIKIMEDIA_API_URL),
  /**
   * English Wikipedia articles whose daily views the Pulse follows, comma-separated (05c), e.g.
   * `Tax_return,Bookkeeping`. Names only, set by the owner; at most 50.
   */
  PULSE_WIKIPEDIA_ARTICLES: z
    .string()
    .trim()
    .default('')
    .transform((value) =>
      value
        .split(',')
        .map((item) => item.trim())
        .filter((item) => item !== ''),
    )
    .pipe(z.array(wikipediaArticleSchema).max(50)),
  /**
   * The owner's public contact: Wikimedia asks for it in the User-Agent (catalog condition).
   * Without it the Pulse does not read Wikipedia. Never logged.
   */
  PUBLIC_CONTACT_EMAIL: z.email().optional(),
  /**
   * AI providers (PHASE 09, ADR-0006, D-021): optional; without a key its models are not used.
   * Secrets.
   */
  ANTHROPIC_API_KEY: z.string().trim().min(1).optional(),
  OPENAI_API_KEY: z.string().trim().min(1).optional(),
  GEMINI_API_KEY: z.string().trim().min(1).optional(),
  /**
   * A Gemini key of a project without billing (D-025): simple tasks try it first and fall back
   * to `GEMINI_API_KEY` when its free quota ends. Used only together with `GEMINI_API_KEY`.
   */
  GEMINIFREE_API_KEY: z.string().trim().min(1).optional(),
  /** Official APIs by default; tests point them to local fakes. */
  ANTHROPIC_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
  OPENAI_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
  GEMINI_BASE_URL: z.url({ protocol: /^https?$/ }).optional(),
  /**
   * D-007: at most $50 a month, spread over the days left (D-021); the daily cap keeps a day's
   * cost entry under the $20 gate (D-006).
   */
  AI_MONTHLY_LIMIT_USD: z.coerce.number().positive().max(50).default(50),
  AI_DAILY_LIMIT_USD: z.coerce.number().positive().max(20).default(20),
  /** How often the pain analyst looks for new evidence (PHASE 06). Default: 15 minutes. */
  SIGNALS_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(15 * 60_000),
  /** How often the opportunity analyst assesses pains (PHASE 07). Default: one hour. */
  OPPORTUNITIES_INTERVAL_MS: z.coerce.number().int().min(100).default(3_600_000),
  /** How often the research agent searches for more posts about pains (PHASE 10). Default: 6 h. */
  RESEARCH_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(6 * 3_600_000),
  /** How often the market context agent reads draft opportunities (PHASE 10). Default: 6 h. */
  MARKET_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(6 * 3_600_000),
  /** How often the judges assess draft opportunities (PHASE 11). Default: 3 hours. */
  JUDGES_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(3 * 3_600_000),
  /** How often the hypothesis agent looks for approved opportunities (PHASE 14). Default: 1 h. */
  HYPOTHESES_INTERVAL_MS: z.coerce.number().int().min(100).default(3_600_000),
  /** How often the landing writer looks for tests that need a page (PHASE 19a). Default: 15 min. */
  LANDING_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(15 * 60_000),
  /** How often the librarian files new pains and opportunities (phase 35). Default: 30 min. */
  LIBRARY_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(30 * 60_000),
  /** How often the letters' writer drafts first letters for the mailboxes (phase 44). Default: 30 min. */
  OUTREACH_WRITER_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(30 * 60_000),
  /** How often the worker looks for a press of «Спросить другую AI» (D-109). Default: 10 s. */
  LETTER_ASKS_INTERVAL_MS: z.coerce.number().int().min(100).default(10_000),
  /** How often the spend guard checks automated spend (PHASE 16, D-014 п.10). Default: 15 min. */
  SPEND_GUARD_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(15 * 60_000),
  /** How often emails past the retention period are deleted (PHASE 20). Default: 6 hours. */
  LEAD_RETENTION_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(6 * 3_600_000),
  /** How often models, evals and the daily cost are maintained. Default: one hour. */
  AI_MAINTENANCE_INTERVAL_MS: z.coerce.number().int().min(100).default(3_600_000),
  /**
   * The company base (phase 44): how often the collector wakes up; it reads Overture at most once
   * a day (catalog interval). Default: one hour.
   */
  COMPANIES_COLLECT_INTERVAL_MS: z.coerce.number().int().min(100).default(3_600_000),
  /** The public Overture bucket by default; tests point it to a local fake. */
  OVERTURE_BUCKET_URL: z.url({ protocol: /^https?$/ }).default(OVERTURE_BUCKET),
  /** How often the site robot checks the next companies (phase 44). Default: 10 minutes. */
  SITE_CHECK_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(10 * 60_000),
  /**
   * The application of our Google Cloud project that connects the letters' mailboxes (ADR-0031):
   * internal, with the rights to read and to send. Without both values nothing is connected; the
   * keys of the mailboxes are sealed with the secret. Secrets.
   */
  GMAIL_CLIENT_ID: z.string().trim().min(1).optional(),
  GMAIL_CLIENT_SECRET: z.string().trim().min(1).optional(),
  /** How often approved letters and sign-ins are looked for. Default: 3 seconds. */
  MAIL_DESK_INTERVAL_MS: z.coerce.number().int().min(100).default(3_000),
  /** How often the new mail of a connected mailbox is read (ADR-0031). Default: 5 minutes. */
  MAIL_READ_INTERVAL_MS: z.coerce
    .number()
    .int()
    .min(100)
    .default(5 * 60_000),
  /**
   * The public https address of `apps/api`: the robot's User-Agent links to its `/robot` page
   * there, and Google sends a person back to it after they connect a mailbox. Without it neither
   * runs; an invalid value counts as not set, so the rest of the worker keeps running.
   */
  PUBLIC_API_URL: z
    .url({ protocol: /^https$/ })
    .optional()
    .catch(undefined),
});

export type WorkerConfig = z.infer<typeof workerConfigSchema>;

export function loadWorkerConfig(env: EnvSource): WorkerConfig {
  return loadConfig(workerConfigSchema, env);
}
