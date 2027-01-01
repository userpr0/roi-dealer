import { toTimestamp, type Actor, type Timestamp } from '@roi-dealer/domain';
import type { Database } from '@roi-dealer/database';
import type { Logger } from '@roi-dealer/observability';
import type {
  BotCommandDefinition,
  CallbackContext,
  CallbackHandlerDefinition,
  CommandContext,
  InlineKeyboard,
  PhotoHandlerDefinition,
  TextHandlerDefinition,
} from '@roi-dealer/telegram';
import type { Permission } from '@roi-dealer/policies';
import { systemResolveMx, type ResolveMx } from '@roi-dealer/outreach';
import {
  ACCESS_PREFIX,
  createAccessAudit,
  handleAccessButton,
  sendAccessOverview,
  type RefusedAttempt,
} from './access.js';
import {
  APPROVAL_PREFIX,
  decidableRequests,
  handleApprovalButton,
  sendDecisionCards,
} from './approvals.js';
import { createDayFlow } from './day.js';
import { DAY_PREFIX } from './day-button.js';
import { buildDigest, createDigestScheduler, sendDailyDigest } from './digest.js';
import {
  callbackPrefix,
  choosePeriodText,
  isPeriod,
  journalText,
  periodKeyboard,
  type JournalKind,
} from './journal.js';
import { agentsText } from './agents.js';
import { pulseText } from './pulse.js';
import { roiText } from './roi.js';
import { ALLOCATE_PREFIX, createAllocateFlow } from './allocate.js';
import { createModelsFlow, MODELS_PREFIX } from './models.js';
import { createWatchlistFlow, WATCHLIST_PREFIX } from './watchlist.js';
import { createSeekFlow, SEEK_PREFIX } from './seek.js';
import { createModulesFlow, MODULES_PREFIX } from './modules.js';
import { createTodoFlow, OFFLINE_TODO_PROBES, TODO_PREFIX, type TodoProbes } from './todo.js';
import { radarText } from './radar.js';
import { createLetterAnswers } from './letter-variants.js';
import { createLibraryFlow, LIBRARY_PREFIX } from './library.js';
import { createPropertyFlow, PROPERTY_PREFIX } from './properties.js';
import { audienceText } from './audience.js';
import { sourcesText } from './sources.js';
import {
  createFunnelFlow,
  EXPERIMENT_PREFIX,
  FUNNEL_PREFIX,
  handleExperimentButton,
  sendExperiments,
} from './experiments.js';
import { handleHypothesisButton, HYPOTHESIS_PREFIX, sendHypotheses } from './hypotheses.js';
import { COST_PREFIX, createCostFlow, economicsReply } from './economics.js';
import { createIncomeFlow, INCOME_PREFIX } from './income.js';
import { CLIENTS_PREFIX, createClientsFlow } from './clients.js';
import { COMPANIES_PREFIX, createCompaniesFlow } from './companies.js';
import { OUTREACH_OUTCOMES_PREFIX } from './outreach-marks.js';
import { createOutreachOutcomesFlow } from './outreach-outcomes.js';
import {
  createOutreachQueueFlow,
  openLetterButton,
  OUTREACH_QUEUE_PREFIX,
} from './outreach-queue.js';
import { createOutreachMailboxesFlow, MAILBOXES_PREFIX } from './outreach-mailboxes.js';
import { createMailboxNews } from './mailbox-news.js';
import { createOutreachRepliesFlow, OUTREACH_REPLIES_PREFIX } from './outreach-replies.js';
import { createReplyReminders } from './reply-reminders.js';
import {
  createSiteReviewAnswers,
  createSiteReviewsFlow,
  SITE_REVIEWS_PREFIX,
} from './site-reviews.js';
import { outreachText } from './outreach-report.js';
import { aiStatusLine } from './ai-status.js';
import { askReply, createNoteFlow, NOTE_PREFIX, searchReply } from './brain.js';
import { opportunitiesText } from './opportunities.js';
import {
  createDecisionCardNotifier,
  handleOpportunityButton,
  MAX_OPPORTUNITY_CARDS,
  OPPORTUNITY_PREFIX,
  reviewQueue,
  sendOpportunityCards,
} from './opportunity-cards.js';
import { handlePainButton, PAIN_PREFIX, painsReply } from './pains.js';
import { handlePortfolioButton, PORTFOLIO_PREFIX, sendPortfolio } from './portfolio.js';
import {
  createForgetFlow,
  FORGET_PREFIX,
  handleLeadButton,
  LEADS_PREFIX,
  sendLeads,
} from './leads.js';
import { handleMediaButton, MEDIA_PREFIX } from './media.js';
import { CHECKOUT_PREFIX, createCheckoutFlow } from './payments.js';
import { CONTRIBUTION_PREFIX, createRewardFlow, REWARD_PREFIX } from './rewards.js';
import { weeklyImprovement } from './improvement.js';
import { isReviewDay, sendWeeklyReview, statsText, weeklyReviewText } from './stats.js';
import { createKillSwitchFlow, KILL_SWITCH_PREFIX, killSwitchStatus } from './kill-switch.js';
import { NO_DATABASE_TEXT } from './texts.js';
import { backupStatusLine, createServiceWatchdog, setupStatus, type Hosting } from './watchdog.js';

export interface CommandCenterOptions {
  /** Without a database the panel commands explain that it is not connected. */
  readonly database?: Database | undefined;
  readonly logger: Logger;
  /** Delivers the scheduled digest to the owner; must throw when delivery fails. */
  readonly deliverDigest: (text: string) => Promise<void>;
  /** Delivers a decision card with its buttons to the owner (PHASE 12); must throw on failure. */
  readonly deliverCard?: ((text: string, keyboard?: InlineKeyboard) => Promise<void>) | undefined;
  /** How often new decision cards are looked for; default 5 minutes. */
  readonly cardIntervalMs?: number | undefined;
  /** The api's public address (`PUBLIC_API_URL`): preview links of landings (PHASE 19a). */
  readonly publicApiUrl?: string | undefined;
  /** The DNS lookup of companies' mail servers for the letters' queue; default: the system's DNS. */
  readonly resolveMx?: ResolveMx | undefined;
  /**
   * The lookups of /todo's checks (D-098): the bot passes `systemTodoProbes()`. Without them every
   * outside check answers «could not check», so tests never reach the network.
   */
  readonly todoProbes?: TodoProbes | undefined;
  /** Where the services run (D-029, D-032): the watchdog's hints name its steps. */
  readonly hosting?: Hosting | undefined;
  /**
   * The bot's version and start (13c): the watchdog compares the services' versions with it.
   * Without them the watchdog does not run.
   */
  readonly watchdog?:
    | {
        readonly version: string;
        readonly startedAtMs: number;
        /** Default: one minute. */
        readonly intervalMs?: number | undefined;
      }
    | undefined;
  readonly now?: () => number;
}

export interface CommandCenter {
  /**
   * /day, /decisions, /todo, /stop, /resume, /journal, /history, /digest, /access, /pains, /opportunities,
   * /search, /ask, /note, /hypotheses, /experiments, /funnel, /economics, /cost, /income, /client, /clients, /work, /portfolio,
   * /stats, /review, /agents, /sources, /companies, /queue, /edit, /reply, /deal, /outreach,
   * /mailbox, /signature
   */
  readonly commands: readonly BotCommandDefinition[];
  readonly callbacks: readonly CallbackHandlerDefinition[];
  /** Photos of own objects the owner sends (phase 36); absent without a database. */
  readonly photo?: PhotoHandlerDefinition | undefined;
  /** Letters of clients the owner pastes (step 2b-3c); absent without a database. */
  readonly text?: TextHandlerDefinition | undefined;
  /**
   * Lines for /status: the kill switch, or that the database is not connected.
   * With the request, the view is recorded in the access log.
   */
  statusLines(request?: { readonly userId: number; readonly updateId: number }): Promise<string[]>;
  /** Records a message or button press the router refused (PHASE 04). */
  refused(attempt: RefusedAttempt): Promise<void>;
  /** Starts the daily digest at 10:00 Kyiv (no-op without a database). */
  startDigest(): void;
  stopDigest(): Promise<void>;
  /**
   * Sends the cards of opportunities under review, the drafts and answers of AI, the news of the
   * connected mailboxes and the reminders of clients who wait (no-op without a database).
   */
  startCards(): void;
  stopCards(): Promise<void>;
  /** Watches the worker and the api and tells the owner about incidents (13c). */
  startWatchdog(): void;
  stopWatchdog(): Promise<void>;
}

/**
 * The owner acts from Telegram as `owner`; the actor id records the channel and the account
 * (audit, §2.11). The router has already checked that the sender is the owner.
 */
export function ownerActor(telegramUserId: number): Actor {
  return { type: 'owner', id: `telegram:${telegramUserId}` };
}

const DESCRIPTIONS = {
  day: 'Мой день: что сделать сейчас, цель недели и месяца',
  decisions: 'Решения, которые ждут вас',
  todo: 'Ваши открытые дела: что сделано, что ждёт',
  stop: 'Стоп-кран: остановить автоматизации',
  resume: 'Возобновить автоматизации',
  journal: 'Журнал изменений: день, неделя, месяц',
  history: 'История решений и денег',
  digest: 'Дайджест сейчас',
  access: 'Доступы агентов и интеграций',
  pains: 'Боли, которые нашла система',
  opportunities: 'Возможности с оценкой',
  search: 'Поиск по базе',
  ask: 'Спросить систему',
  note: 'Записать знание',
  hypotheses: 'Гипотезы проверки одобренных возможностей',
  experiments: 'Тесты: чек-лист, запуск, итог',
  funnel: 'Внести цифры теста: воронка, траты, выручка',
  economics: 'Экономика месяца: расходы, лимиты, выручка, ROI',
  cost: 'Записать расход вне тестов',
  income: 'Записать доход: услуги, партнёрки, прямые клиенты',
  client: 'Новый клиент агентства',
  clients: 'Клиенты агентства: воронка, оплаты, кнопки',
  work: 'Работы клиента: цена и статус',
  portfolio: 'Возможности в работе: пауза, продолжить, закрыть',
  stats: 'Статистика цикла и метрики системы',
  review: 'Недельный разбор сейчас',
  agents: 'Агенты: доступ, работа, AI за сутки',
  sources: 'Источники данных: разрешены, ждут проверки, отклонены',
  pulse: 'Пульс на 6 недель: праздники рынков и растущие темы',
  roi: 'ROI процессов: что сколько стоило и что дало',
  allocate: 'Портфель тестов: бюджет месяца и что получит деньги',
  models: 'Модели AI: паспорт, допуск, претенденты по эталонам',
  watchlist: 'Лист наблюдения: отсечённое, которое снова растёт',
  seek: 'Тема поиска для агента исследований',
  radar: 'Радар вертикали: ищейки и главные боли',
  modules: 'Модули системы: что есть, выключатели',
  library: 'Библиотека: вертикаль → проект → тема',
  property: 'Добавить свой объект недвижимости (анкета)',
  properties: 'Свои объекты: продажа, торг, сделка, снятие',
  audience: 'Своя аудитория: подписчики по темам',
  rewards: 'Вклады и вознаграждения',
  contribution: 'Записать вклад участника',
  reward: 'Начислить вознаграждение за вклады',
  paid: 'Отметить выплату вознаграждения',
  leads: 'Заявки со страниц тестов: связаться, клиент, итог',
  forget: 'Удалить почту человека по его просьбе',
  checkout: 'Ссылка на оплату предзаказа (Lemon Squeezy)',
  companies: 'База писем: компании, проверки сайтов, находки',
  queue: 'Очередь писем: следующее письмо, адрес, отправка',
  edit: 'Изменить текст письма из очереди',
  reply: 'Компания ответила: отметить ответ, отказ, сделку',
  deal: 'Сделка с компанией: клиент, работа, цена по прайсу',
  outreach: 'Письма в цифрах: ответы, сделки, ящики, разрезы',
  mailbox: 'Ящики для писем: место на сегодня, подключить, пауза',
  signature: 'Подпись писем: имя, должность, адрес, сайт',
} as const;

const NO_PERMISSION_TEXT = '⛔ Нет прав на это действие.';

function withoutDatabase(): Pick<
  CommandCenter,
  'commands' | 'callbacks' | 'statusLines' | 'refused'
> {
  const reply = (context: CommandContext): Promise<void> => context.reply(NO_DATABASE_TEXT);
  const answer = (context: CallbackContext): Promise<void> => context.edit(NO_DATABASE_TEXT);
  return {
    commands: Object.entries(DESCRIPTIONS).map(([name, description]) => ({
      name,
      description,
      handler: reply,
    })),
    callbacks: [
      DAY_PREFIX,
      APPROVAL_PREFIX,
      OPPORTUNITY_PREFIX,
      HYPOTHESIS_PREFIX,
      EXPERIMENT_PREFIX,
      FUNNEL_PREFIX,
      COST_PREFIX,
      INCOME_PREFIX,
      CLIENTS_PREFIX,
      ALLOCATE_PREFIX,
      MODELS_PREFIX,
      WATCHLIST_PREFIX,
      SEEK_PREFIX,
      MODULES_PREFIX,
      TODO_PREFIX,
      LIBRARY_PREFIX,
      PROPERTY_PREFIX,
      PORTFOLIO_PREFIX,
      PAIN_PREFIX,
      MEDIA_PREFIX,
      LEADS_PREFIX,
      FORGET_PREFIX,
      CHECKOUT_PREFIX,
      COMPANIES_PREFIX,
      MAILBOXES_PREFIX,
      OUTREACH_QUEUE_PREFIX,
      OUTREACH_OUTCOMES_PREFIX,
      OUTREACH_REPLIES_PREFIX,
      SITE_REVIEWS_PREFIX,
      CONTRIBUTION_PREFIX,
      REWARD_PREFIX,
      KILL_SWITCH_PREFIX,
      ACCESS_PREFIX,
      NOTE_PREFIX,
      'jr',
      'hs',
    ].map((prefix) => ({
      prefix,
      handler: answer,
    })),
    statusLines: () => Promise.resolve(['⚪ База данных не подключена: пульт недоступен']),
    refused: () => Promise.resolve(),
  };
}

/**
 * The owner command center (13b, PHASE 04, 06–08): approvals, kill switch, journal, history,
 * digest, access, the pains and opportunities the system found, and the Company Brain: search,
 * questions answered from the database and the owner's notes. Every command and button is
 * checked against the owner's permissions and recorded in the access log.
 */
export function createCommandCenter(options: CommandCenterOptions): CommandCenter {
  const { database, logger } = options;
  const nowMs = options.now ?? Date.now;
  if (database === undefined) {
    return {
      ...withoutDatabase(),
      startDigest: () => undefined,
      stopDigest: () => Promise.resolve(),
      startCards: () => undefined,
      stopCards: () => Promise.resolve(),
      startWatchdog: () => undefined,
      stopWatchdog: () => Promise.resolve(),
    };
  }

  const now = (): Timestamp => toTimestamp(new Date(nowMs()));
  const deps = { database, now, owner: ownerActor };
  const killSwitch = createKillSwitchFlow(deps);
  const notes = createNoteFlow(deps);
  const funnel = createFunnelFlow(deps);
  const costs = createCostFlow(deps);
  const incomes = createIncomeFlow(deps);
  const clientFlow = createClientsFlow(deps);
  const allocations = createAllocateFlow(deps);
  const modelFlow = createModelsFlow(deps);
  const watch = createWatchlistFlow(deps);
  const seeker = createSeekFlow(deps);
  const moduleFlow = createModulesFlow(deps);
  const libraryFlow = createLibraryFlow(deps);
  const propertyFlow = createPropertyFlow(deps);
  const rewards = createRewardFlow(deps);
  const forget = createForgetFlow(deps);
  const checkouts = createCheckoutFlow(deps);
  const companyFlow = createCompaniesFlow(deps);
  const letterQueue = createOutreachQueueFlow({
    database,
    now,
    seller: ownerActor,
    resolveMx: options.resolveMx ?? systemResolveMx(),
  });
  const mailboxFlow = createOutreachMailboxesFlow({ database, now, seller: ownerActor });
  const letterReplies = createOutreachRepliesFlow({ database, now, seller: ownerActor });
  const siteReviews = createSiteReviewsFlow({ database, now, seller: ownerActor });
  const letterOutcomes = createOutreachOutcomesFlow({
    database,
    now,
    seller: ownerActor,
    replies: letterReplies,
    reviews: siteReviews,
  });
  const todo = createTodoFlow({
    database,
    now,
    owner: ownerActor,
    probes: options.todoProbes ?? OFFLINE_TODO_PROBES,
  });
  const audit = createAccessAudit({ database, logger, now, owner: ownerActor });

  /** Everything that waits for the owner's decision, each on its own card. */
  const sendDecisions = async (
    reply: (text: string, keyboard?: InlineKeyboard) => Promise<void>,
  ): Promise<void> => {
    const queue = await reviewQueue(database.repositories);
    const requests = await decidableRequests(database.repositories, now());
    if (queue.length === 0 || requests.length > 0) await sendDecisionCards(deps, reply);
    if (queue.length === 0) return;
    await reply(
      `⚖️ Возможностей на решение: ${String(queue.length)}` +
        (queue.length > MAX_OPPORTUNITY_CARDS
          ? ` · показаны ${String(MAX_OPPORTUNITY_CARDS)}, старые — первыми`
          : ''),
    );
    await sendOpportunityCards(deps, queue, reply);
  };

  const myDay = createDayFlow({
    database,
    now,
    person: ownerActor,
    cards: {
      client: letterOutcomes.waitingCard,
      letter: letterQueue.nextLetter,
      works: clientFlow.openWorks,
      decisions: sendDecisions,
    },
    todo: todo.lines,
  });

  /** The digest's line of the owner's open items (D-098); a failed check never stops the digest. */
  async function todoLine(): Promise<string | undefined> {
    try {
      return await todo.digestLine();
    } catch (error) {
      logger.warn('open items not checked for the digest', { error });
      return undefined;
    }
  }

  /** Checks the permission and records the use before running the handler. */
  function command(
    name: keyof typeof DESCRIPTIONS,
    permission: Permission,
    handler: (context: CommandContext) => Promise<void>,
  ): BotCommandDefinition {
    return {
      name,
      description: DESCRIPTIONS[name],
      handler: async (context) => {
        if (await audit.allow(context.userId, context.updateId, permission)) {
          await handler(context);
        } else {
          await context.reply(NO_PERMISSION_TEXT);
        }
      },
    };
  }
  function button(
    prefix: string,
    permission: Permission,
    handler: (context: CallbackContext) => Promise<void>,
  ): CallbackHandlerDefinition {
    return {
      prefix,
      handler: async (context) => {
        if (await audit.allow(context.userId, context.updateId, permission)) {
          await handler(context);
        } else {
          await context.answer(NO_PERMISSION_TEXT);
        }
      },
    };
  }

  const JOURNAL_PERMISSIONS = { journal: 'journal.read', history: 'history.read' } as const;
  const journal = (kind: JournalKind): BotCommandDefinition =>
    command(kind, JOURNAL_PERMISSIONS[kind], (context) =>
      context.reply(choosePeriodText(kind), periodKeyboard(kind)),
    );
  const journalButton = (kind: JournalKind): CallbackHandlerDefinition =>
    button(callbackPrefix(kind), JOURNAL_PERMISSIONS[kind], async (context) => {
      if (!isPeriod(context.data)) {
        await context.answer('Кнопка устарела');
        return;
      }
      const text = await journalText(database.events, kind, context.data, nowMs());
      await context.edit(text, periodKeyboard(kind, context.data));
    });

  const scheduler = createDigestScheduler({
    logger,
    now: nowMs,
    send: async (date) => {
      // D-014 п.12: on Monday the weekly review replaces the daily digest.
      const outcome = isReviewDay(date)
        ? await sendWeeklyReview(database, date, nowMs(), {
            deliver: options.deliverDigest,
            deliverCard: options.deliverCard,
            logger,
            todo: await todoLine(),
          })
        : await sendDailyDigest(database, date, nowMs(), options.deliverDigest, await todoLine());
      logger.info('daily digest', { date, outcome, correlation_id: `digest-${date}` });
    },
  });

  const deliverCard = options.deliverCard;
  const cards =
    deliverCard === undefined
      ? undefined
      : createDecisionCardNotifier({
          database,
          logger,
          deliver: deliverCard,
          now: nowMs,
          intervalMs: options.cardIntervalMs,
          publicApiUrl: options.publicApiUrl,
        });
  // «Спросить другую AI» (D-109): the finished variant comes to the person who asked.
  const answers =
    deliverCard === undefined
      ? undefined
      : createLetterAnswers({
          database,
          logger,
          letterCard: letterQueue.letterCard,
          openButton: openLetterButton,
          answerMessages: letterReplies.answerMessages,
          deliver: deliverCard,
          now: nowMs,
        });
  // The review of a client's site (step 3a).
  const reviewAnswers =
    deliverCard === undefined
      ? undefined
      : createSiteReviewAnswers({
          database,
          logger,
          answerMessage: siteReviews.answerMessage,
          deliver: deliverCard,
          now: nowMs,
        });
  // What the worker did with the connected mailboxes (step 2b-4).
  const news =
    deliverCard === undefined
      ? undefined
      : createMailboxNews({
          database,
          logger,
          letterArrived: letterReplies.letterArrived,
          afterAnswer: letterOutcomes.afterAnswer,
          deliver: deliverCard,
          now: nowMs,
        });
  // Clients who wait, and a look into the mailbox (step 2b-3c).
  const reminders =
    deliverCard === undefined
      ? undefined
      : createReplyReminders({
          database,
          logger,
          deliver: deliverCard,
          offer: async (companyId, seller) =>
            (await letterReplies.offer({ companyId, status: 'replied' }, seller)).buttons,
          morning: myDay.lettersMorning,
          now: nowMs,
        });
  const setup = { publicApiUrl: options.publicApiUrl !== undefined, hosting: options.hosting };
  const watchdog =
    options.watchdog === undefined
      ? undefined
      : createServiceWatchdog({
          database,
          logger,
          deliver: options.deliverDigest,
          version: options.watchdog.version,
          startedAtMs: options.watchdog.startedAtMs,
          intervalMs: options.watchdog.intervalMs,
          now: nowMs,
          setup,
        });

  return {
    photo: {
      handler: async (context) => {
        if (await audit.allow(context.userId, context.updateId, 'property.manage')) {
          await propertyFlow.handlePhoto(context);
        } else {
          await context.reply(NO_PERMISSION_TEXT);
        }
      },
    },
    text: {
      handler: async (context) => {
        if (!(await audit.allow(context.userId, context.updateId, 'outreach.work'))) return false;
        return letterReplies.text(context);
      },
    },
    commands: [
      command('day', 'outreach.work', myDay.day),
      command('decisions', 'decisions.read', (context) =>
        sendDecisions((text, keyboard) => context.reply(text, keyboard)),
      ),
      command('todo', 'todo.manage', todo.todo),
      command('stop', 'system.control', killSwitch.stop),
      command('resume', 'system.control', killSwitch.resume),
      journal('journal'),
      journal('history'),
      command('digest', 'digest.read', async (context) =>
        context.reply(await buildDigest(database, nowMs(), await todoLine())),
      ),
      command('access', 'access.read', (context) =>
        sendAccessOverview(deps, (text, keyboard) => context.reply(text, keyboard)),
      ),
      command('pains', 'research.read', async (context) => {
        const reply = await painsReply(database.repositories);
        await context.reply(reply.text, reply.keyboard);
      }),
      command('opportunities', 'research.read', async (context) =>
        context.reply(
          await opportunitiesText(
            database.repositories,
            database.opportunityAssessments,
            database.judgements,
          ),
        ),
      ),
      command('search', 'research.read', async (context) =>
        context.reply(await searchReply(database, context.args)),
      ),
      command('ask', 'research.read', async (context) =>
        context.reply(await askReply(database, context.args, nowMs())),
      ),
      command('note', 'research.write', notes.note),
      command('hypotheses', 'research.read', (context) =>
        sendHypotheses(database.repositories, (text, keyboard) => context.reply(text, keyboard)),
      ),
      command('experiments', 'research.read', (context) =>
        sendExperiments(deps, (text, keyboard) => context.reply(text, keyboard)),
      ),
      command('funnel', 'experiment.write', funnel.funnel),
      command('economics', 'history.read', async (context) =>
        context.reply(await economicsReply(database, nowMs())),
      ),
      command('cost', 'cost.record', costs.cost),
      command('income', 'revenue.record', incomes.income),
      command('client', 'client.manage', clientFlow.client),
      command('clients', 'client.manage', clientFlow.clients),
      command('work', 'client.manage', clientFlow.work),
      command('portfolio', 'research.read', (context) =>
        sendPortfolio(deps, (text, keyboard) => context.reply(text, keyboard)),
      ),
      command('stats', 'history.read', async (context) =>
        context.reply(await statsText(database, nowMs())),
      ),
      command('review', 'history.read', async (context) => {
        await context.reply(await weeklyReviewText(database, nowMs()));
        const improvement = await weeklyImprovement(database, nowMs());
        if (improvement !== undefined) await context.reply(improvement);
      }),
      command('agents', 'status.read', async (context) =>
        context.reply(await agentsText(database, nowMs())),
      ),
      command('sources', 'status.read', async (context) =>
        context.reply(await sourcesText(database)),
      ),
      command('pulse', 'status.read', async (context) =>
        context.reply(await pulseText(database, nowMs())),
      ),
      command('roi', 'history.read', async (context) =>
        context.reply(await roiText(database, nowMs(), context.args)),
      ),
      command('allocate', 'research.read', allocations.allocate),
      command('models', 'status.read', modelFlow.models),
      command('watchlist', 'research.read', watch.watchlist),
      command('seek', 'research.read', seeker.seek),
      command('radar', 'research.read', async (context) =>
        context.reply(await radarText(database, context.args, nowMs())),
      ),
      command('modules', 'status.read', moduleFlow.modules),
      command('library', 'research.read', libraryFlow.library),
      command('property', 'property.manage', propertyFlow.property),
      command('properties', 'property.manage', propertyFlow.properties),
      command('audience', 'lead.manage', async (context) =>
        context.reply(await audienceText(database, ownerActor(context.userId))),
      ),
      command('rewards', 'history.read', rewards.rewards),
      command('contribution', 'contribution.write', rewards.contribution),
      command('reward', 'reward.write', rewards.reward),
      command('paid', 'reward.write', rewards.paid),
      command('leads', 'lead.manage', (context) => sendLeads(deps, context)),
      command('forget', 'lead.manage', forget.forget),
      command('checkout', 'experiment.write', checkouts.checkout),
      command('companies', 'company.write', companyFlow.companies),
      command('queue', 'outreach.work', letterQueue.queue),
      command('edit', 'outreach.work', letterQueue.edit),
      command('reply', 'outreach.work', letterOutcomes.reply),
      command('deal', 'outreach.work', letterOutcomes.deal),
      command('outreach', 'outreach.manage', async (context) =>
        context.reply(await outreachText(database, ownerActor(context.userId), nowMs())),
      ),
      command('mailbox', 'outreach.work', mailboxFlow.mailbox),
      command('signature', 'outreach.work', letterQueue.signature),
    ],
    callbacks: [
      button(DAY_PREFIX, 'outreach.work', myDay.handleButton),
      button(APPROVAL_PREFIX, 'approval.update', (context) => handleApprovalButton(deps, context)),
      button(OPPORTUNITY_PREFIX, 'decision.record', (context) =>
        handleOpportunityButton(deps, context),
      ),
      button(HYPOTHESIS_PREFIX, 'experiment.write', (context) =>
        handleHypothesisButton(deps, context),
      ),
      button(EXPERIMENT_PREFIX, 'experiment.write', (context) =>
        handleExperimentButton(deps, context),
      ),
      button(FUNNEL_PREFIX, 'experiment.write', funnel.handleButton),
      button(COST_PREFIX, 'cost.record', costs.handleButton),
      button(INCOME_PREFIX, 'revenue.record', incomes.handleButton),
      button(CLIENTS_PREFIX, 'client.manage', clientFlow.handleButton),
      button(ALLOCATE_PREFIX, 'decision.record', allocations.handleButton),
      button(MODELS_PREFIX, 'decision.record', modelFlow.handleButton),
      button(WATCHLIST_PREFIX, 'decision.record', watch.handleButton),
      button(SEEK_PREFIX, 'research.write', seeker.handleButton),
      button(MODULES_PREFIX, 'system.control', moduleFlow.handleButton),
      button(TODO_PREFIX, 'todo.manage', todo.handleButton),
      button(LIBRARY_PREFIX, 'research.write', libraryFlow.handleButton),
      button(PROPERTY_PREFIX, 'property.manage', propertyFlow.handleButton),
      button(PORTFOLIO_PREFIX, 'decision.record', (context) =>
        handlePortfolioButton(deps, context),
      ),
      button(PAIN_PREFIX, 'research.write', (context) => handlePainButton(deps, context)),
      button(MEDIA_PREFIX, 'research.write', (context) =>
        handleMediaButton({ ...deps, publicApiUrl: options.publicApiUrl }, context),
      ),
      button(LEADS_PREFIX, 'lead.manage', (context) => handleLeadButton(deps, context)),
      button(FORGET_PREFIX, 'lead.manage', forget.handleButton),
      button(CHECKOUT_PREFIX, 'experiment.write', checkouts.handleButton),
      button(COMPANIES_PREFIX, 'company.contacts', companyFlow.handleButton),
      button(MAILBOXES_PREFIX, 'outreach.work', mailboxFlow.handleButton),
      button(OUTREACH_QUEUE_PREFIX, 'outreach.work', letterQueue.handleButton),
      button(OUTREACH_OUTCOMES_PREFIX, 'outreach.work', letterOutcomes.handleButton),
      button(OUTREACH_REPLIES_PREFIX, 'outreach.work', letterReplies.handleButton),
      button(SITE_REVIEWS_PREFIX, 'outreach.work', siteReviews.handleButton),
      button(CONTRIBUTION_PREFIX, 'contribution.write', rewards.handleContributionButton),
      button(REWARD_PREFIX, 'reward.write', rewards.handleRewardButton),
      button(KILL_SWITCH_PREFIX, 'system.control', killSwitch.handleButton),
      button(ACCESS_PREFIX, 'access.manage', (context) => handleAccessButton(deps, context)),
      button(NOTE_PREFIX, 'research.write', notes.handleButton),
      journalButton('journal'),
      journalButton('history'),
    ],
    async statusLines(request) {
      if (request !== undefined) await audit.allow(request.userId, request.updateId, 'status.read');
      return [
        await killSwitchStatus(database.repositories, database.events),
        await aiStatusLine(database.aiCalls, nowMs()),
        ...(await setupStatus(database, setup, nowMs())).lines,
        backupStatusLine(await database.services.heartbeats(), nowMs(), options.hosting),
      ];
    },
    refused: (attempt) => audit.refused(attempt),
    startDigest: () => scheduler.start(),
    stopDigest: () => scheduler.stop(),
    startCards: () => {
      cards?.start();
      answers?.start();
      reviewAnswers?.start();
      news?.start();
      reminders?.start();
    },
    stopCards: async () => {
      await Promise.all([
        cards?.stop(),
        answers?.stop(),
        reviewAnswers?.stop(),
        news?.stop(),
        reminders?.stop(),
      ]);
    },
    startWatchdog: () => watchdog?.start(),
    stopWatchdog: () => watchdog?.stop() ?? Promise.resolve(),
  };
}
