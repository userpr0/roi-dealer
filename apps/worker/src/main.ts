import { createLeadRetention } from '@roi-dealer/crm';
import {
  AGENT_TASKS,
  createAgentScheduler,
  hypothesisDesignerAgent,
  landingWriterAgent,
  letterAsked,
  letterVariantsAgent,
  librarianAgent,
  marketAnalystAgent,
  opportunityAnalystAgent,
  outreachWriterAgent,
  painAnalystAgent,
  replyAsked,
  replyWriterAgent,
  siteReviewAsked,
  siteReviewerAgent,
  researcherAgent,
} from '@roi-dealer/agents';
import {
  AI_TASKS,
  createAiMaintenance,
  createAiRuntime,
  createAnthropicProvider,
  createGoogleProvider,
  createOpenAiProvider,
  redactNames,
  type AiProviderClient,
} from '@roi-dealer/ai-runtime';
import { ensureAccessRequest } from '@roi-dealer/command-center';
import { JUDGE_TASKS, judgesAgent } from '@roi-dealer/judges';
import { createDatabase, createServiceHeartbeat } from '@roi-dealer/database';
import { createSpendGuard } from '@roi-dealer/economics';
import {
  createEvidenceScheduler,
  createHackerNewsConnector,
  createHackerNewsSearchConnector,
  createLemmyConnector,
  createPulseScheduler,
  createUkBankHolidaysCollector,
  createUsFederalHolidaysCollector,
  createWikipediaPageviewsCollector,
  EVIDENCE_ENGINE_ACTOR,
  type PulseCollector,
} from '@roi-dealer/evidence';
import { MEDIA_TASKS } from '@roi-dealer/media';
import {
  createCompanyCollector,
  createGmailClient,
  createKeyBox,
  createMailDesk,
  createPageFetcher,
  createSiteRobot,
  OUTREACH_TASKS,
  siteRobotUserAgent,
} from '@roi-dealer/outreach';
import { createLogger } from '@roi-dealer/observability';
import {
  createShutdownManager,
  exitProcess,
  installProcessHandlers,
  serviceVersion,
} from '@roi-dealer/shared';
import { OPPORTUNITY_TASKS } from '@roi-dealer/opportunities';
import { MAILBOX_CALLBACK_PATH, SITE_ROBOT_PAGE_PATH } from '@roi-dealer/domain';
import { SIGNAL_TASKS } from '@roi-dealer/signals';
import { loadWorkerConfig } from './config.js';
import { createWorker } from './worker.js';

const SERVICE = 'worker';
const USD = 1_000_000;

function main(): void {
  const config = loadWorkerConfig(process.env);
  const logger = createLogger({ service: SERVICE, level: config.LOG_LEVEL });

  const shutdown = createShutdownManager({ logger });
  installProcessHandlers(shutdown, { logger });

  const worker = createWorker({ logger, heartbeatIntervalMs: config.WORKER_HEARTBEAT_INTERVAL_MS });
  worker.start();
  shutdown.register('worker', () => worker.stop());

  // Evidence collection (PHASE 05) needs PostgreSQL: the catalog, grants and evidence live there.
  if (config.DATABASE_URL === undefined) {
    logger.info('database not configured: evidence collection is off');
    return;
  }
  const database = createDatabase({
    url: config.DATABASE_URL,
    applicationName: 'roi-dealer-worker',
    maxConnections: config.DATABASE_POOL_MAX,
    connectTimeoutSeconds: config.DATABASE_CONNECT_TIMEOUT_SECONDS,
    logger,
  });
  shutdown.register('database', () => database.close());

  // AI (PHASE 09): only providers with a key; without any, tasks are unavailable and evidence is
  // redacted by rules only.
  const providers: AiProviderClient[] = [];
  if (config.ANTHROPIC_API_KEY !== undefined) {
    providers.push(
      createAnthropicProvider({
        apiKey: config.ANTHROPIC_API_KEY,
        baseUrl: config.ANTHROPIC_BASE_URL,
      }),
    );
  }
  if (config.OPENAI_API_KEY !== undefined) {
    providers.push(
      createOpenAiProvider({ apiKey: config.OPENAI_API_KEY, baseUrl: config.OPENAI_BASE_URL }),
    );
  }
  if (config.GEMINI_API_KEY !== undefined) {
    providers.push(
      createGoogleProvider({
        apiKey: config.GEMINI_API_KEY,
        freeApiKey: config.GEMINIFREE_API_KEY,
        baseUrl: config.GEMINI_BASE_URL,
      }),
    );
  } else if (config.GEMINIFREE_API_KEY !== undefined) {
    logger.warn('GEMINIFREE_API_KEY is used only together with GEMINI_API_KEY');
  }
  // The free Gemini quota (D-025): simple tasks try it first.
  const freeTier =
    config.GEMINI_API_KEY !== undefined && config.GEMINIFREE_API_KEY !== undefined
      ? ['google']
      : [];
  const ai = createAiRuntime({
    database,
    logger,
    providers,
    limits: {
      monthlyMicroUsd: Math.round(config.AI_MONTHLY_LIMIT_USD * USD),
      dailyCapMicroUsd: Math.round(config.AI_DAILY_LIMIT_USD * USD),
    },
  });
  logger.info('ai providers configured', {
    providers: providers.map((provider) => provider.provider),
    free_tier: freeTier,
  });
  const maintenance = createAiMaintenance({
    runtime: ai,
    database,
    logger,
    tasks: [
      ...AI_TASKS,
      ...SIGNAL_TASKS,
      ...OPPORTUNITY_TASKS,
      ...AGENT_TASKS,
      ...JUDGE_TASKS,
      ...MEDIA_TASKS,
      ...OUTREACH_TASKS,
    ],
    intervalMs: config.AI_MAINTENANCE_INTERVAL_MS,
  });

  const namesPass =
    providers.length === 0
      ? undefined
      : (text: string) => redactNames(ai, text, { actor: EVIDENCE_ENGINE_ACTOR });
  const evidence = createEvidenceScheduler({
    database,
    logger,
    connectors: [
      createHackerNewsConnector({ baseUrl: config.HACKER_NEWS_API_URL }),
      createLemmyConnector({ baseUrl: config.LEMMY_API_URL }),
    ],
    ensureAccess: ensureAccessRequest,
    intervalMs: config.EVIDENCE_COLLECT_INTERVAL_MS,
    redactNames: namesPass,
  });
  // The Pulse (05c): holidays of the markets and, with the owner's articles and public contact,
  // daily Wikipedia views. Each source asks for access in /decisions first.
  const pulseCollectors: PulseCollector[] = [
    createUkBankHolidaysCollector({ baseUrl: config.GOV_UK_URL }),
    createUsFederalHolidaysCollector(),
  ];
  if (config.PULSE_WIKIPEDIA_ARTICLES.length > 0 && config.PUBLIC_CONTACT_EMAIL !== undefined) {
    pulseCollectors.push(
      createWikipediaPageviewsCollector({
        baseUrl: config.WIKIMEDIA_API_URL,
        articles: config.PULSE_WIKIPEDIA_ARTICLES,
        userAgent: `roi-dealer/${serviceVersion(config)} (${config.PUBLIC_CONTACT_EMAIL})`,
      }),
    );
  }
  const pulse = createPulseScheduler({
    database,
    logger,
    collectors: pulseCollectors,
    ensureAccess: ensureAccessRequest,
    intervalMs: config.PULSE_COLLECT_INTERVAL_MS,
  });
  // The agents (PHASE 06, 07, 10, 11, 14, 35, 44) need AI: without a provider they do not even ask for access.
  const agents = createAgentScheduler({
    database,
    logger,
    runtime: ai,
    ensureAccess: ensureAccessRequest,
    agents:
      providers.length === 0
        ? []
        : [
            { agent: painAnalystAgent(), intervalMs: config.SIGNALS_INTERVAL_MS },
            { agent: opportunityAnalystAgent(), intervalMs: config.OPPORTUNITIES_INTERVAL_MS },
            {
              agent: researcherAgent({
                search: createHackerNewsSearchConnector({
                  baseUrl: config.HACKER_NEWS_SEARCH_URL,
                }),
                redactNames: namesPass,
              }),
              intervalMs: config.RESEARCH_INTERVAL_MS,
            },
            { agent: marketAnalystAgent(), intervalMs: config.MARKET_INTERVAL_MS },
            { agent: judgesAgent(), intervalMs: config.JUDGES_INTERVAL_MS },
            { agent: hypothesisDesignerAgent(), intervalMs: config.HYPOTHESES_INTERVAL_MS },
            { agent: landingWriterAgent(), intervalMs: config.LANDING_INTERVAL_MS },
            { agent: librarianAgent(), intervalMs: config.LIBRARY_INTERVAL_MS },
            { agent: outreachWriterAgent(), intervalMs: config.OUTREACH_WRITER_INTERVAL_MS },
          ],
  });
  // The site robot names itself with a link to its page on the api; without that page it waits.
  const robotInfo =
    config.PUBLIC_API_URL === undefined
      ? undefined
      : new URL(SITE_ROBOT_PAGE_PATH, config.PUBLIC_API_URL).toString();
  const siteReader =
    robotInfo === undefined
      ? undefined
      : {
          fetchPage: createPageFetcher({ publicOnly: true }),
          userAgent: siteRobotUserAgent(robotInfo),
        };
  // A person waits in the bot for a draft of an answer to a client (step 2b-3c), another AI's
  // letter (D-109) or the review of a client's site (step 3a), so their own scheduler looks for
  // presses every few seconds and never stands behind a long run of the others. The client comes
  // first.
  const answers = createAgentScheduler({
    database,
    logger,
    runtime: ai,
    ensureAccess: ensureAccessRequest,
    agents:
      providers.length === 0
        ? []
        : [
            {
              agent: replyWriterAgent(),
              intervalMs: config.LETTER_ASKS_INTERVAL_MS,
              due: replyAsked,
            },
            {
              agent: letterVariantsAgent(),
              intervalMs: config.LETTER_ASKS_INTERVAL_MS,
              due: letterAsked,
            },
            // The review of a client's site (step 3a) needs the robot's name, as the robot does.
            ...(siteReader === undefined
              ? []
              : [
                  {
                    agent: siteReviewerAgent(siteReader),
                    intervalMs: config.LETTER_ASKS_INTERVAL_MS,
                    due: siteReviewAsked,
                  },
                ]),
          ],
  });
  // The spend guard (PHASE 16) pauses automation when it spends twice its usual (D-014 п.10).
  const spendGuard = createSpendGuard({
    database,
    logger,
    intervalMs: config.SPEND_GUARD_INTERVAL_MS,
  });
  // The retention period (PHASE 20): emails of leads that did not become customers.
  const retention = createLeadRetention({
    database,
    logger,
    intervalMs: config.LEAD_RETENTION_INTERVAL_MS,
  });
  // The company base (phase 44): Overture asks for access in /decisions first, then adds the
  // companies of our niches and areas at most once a day.
  const companies = createCompanyCollector({
    database,
    logger,
    overture: { bucket: config.OVERTURE_BUCKET_URL },
    ensureAccess: ensureAccessRequest,
    intervalMs: config.COMPANIES_COLLECT_INTERVAL_MS,
  });
  const robot =
    siteReader === undefined
      ? undefined
      : createSiteRobot({
          database,
          logger,
          ...siteReader,
          // Describes the sites it reads (D-077); without AI it only checks.
          runtime: providers.length === 0 ? undefined : ai,
          ensureAccess: ensureAccessRequest,
          intervalMs: config.SITE_CHECK_INTERVAL_MS,
        });
  if (robot === undefined) logger.info('site robot waits for PUBLIC_API_URL');
  // The mail desk (step 2b-4, ADR-0031): sends what people approved from their connected mailboxes
  // and reads what comes back. Without the application of our Google Cloud project it waits.
  const { GMAIL_CLIENT_ID: clientId, GMAIL_CLIENT_SECRET: clientSecret } = config;
  const desk =
    config.PUBLIC_API_URL === undefined || clientId === undefined || clientSecret === undefined
      ? undefined
      : createMailDesk({
          database,
          logger,
          gmail: createGmailClient({ clientId, clientSecret }),
          box: createKeyBox(clientSecret),
          redirectUri: new URL(MAILBOX_CALLBACK_PATH, config.PUBLIC_API_URL).toString(),
          intervalMs: config.MAIL_DESK_INTERVAL_MS,
          readIntervalMs: config.MAIL_READ_INTERVAL_MS,
        });
  if (desk === undefined) {
    logger.info('mail desk waits for its settings', {
      client_id: clientId !== undefined,
      client_secret: clientSecret !== undefined,
      public_api_url: config.PUBLIC_API_URL !== undefined,
    });
  }
  // The bot's watchdog (13c): the worker marks that it runs and which AI providers it has.
  const heartbeat = createServiceHeartbeat({
    watch: database.services,
    service: SERVICE,
    version: serviceVersion(config),
    setup: {
      ai: providers.map((provider) => provider.provider),
      ai_free: freeTier,
      site_robot: robot !== undefined,
      mailboxes: desk !== undefined,
    },
    logger,
    intervalMs: config.WORKER_HEARTBEAT_INTERVAL_MS,
  });
  heartbeat.start();
  maintenance.start();
  evidence.start();
  pulse.start();
  agents.start();
  answers.start();
  spendGuard.start();
  retention.start();
  companies.start();
  robot?.start();
  desk?.start();
  // Registered last, so they stop first: work finishes before the database closes.
  shutdown.register('ai-maintenance', () => maintenance.stop());
  shutdown.register('evidence-collection', () => evidence.stop());
  shutdown.register('pulse-collection', () => pulse.stop());
  shutdown.register('agents', () => agents.stop());
  shutdown.register('letter-variants', () => answers.stop());
  shutdown.register('spend-guard', () => spendGuard.stop());
  shutdown.register('lead-retention', () => retention.stop());
  shutdown.register('company-collection', () => companies.stop());
  if (robot !== undefined) shutdown.register('site-robot', () => robot.stop());
  if (desk !== undefined) shutdown.register('mail-desk', () => desk.stop());
  shutdown.register('heartbeat', () => heartbeat.stop());
}

try {
  main();
} catch (error) {
  createLogger({ service: SERVICE }).fatal('worker failed to start', { error });
  exitProcess(1);
}
