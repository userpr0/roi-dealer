/**
 * @roi-dealer/command-center — the owner's command center in Telegram (13b, D-002, D-009, D-010;
 * access and its audit — PHASE 04; evidence in the digest and runs in the journal — PHASE 05).
 *
 * Approvals with a confirmation, the automation kill switch, the journal and history for a day,
 * week or month, and the daily digest at 10:00 Kyiv. Every change runs as an idempotent database
 * command through @roi-dealer/domain with the `owner` actor; apps/bot only wires it to Telegram.
 */
export {
  ACCESS_PREFIX,
  ACCESS_REQUEST_TTL_MS,
  applyAccessDecision,
  createAccessAudit,
  createSenderThrottle,
  ensureAccessRequest,
  handleAccessButton,
  principalCardText,
  REFUSED_THROTTLE_MS,
  requestAccess,
  sendAccessOverview,
  type AccessAudit,
  type AccessFlowDeps,
  type AccessRequestState,
  type RefusedAttempt,
} from './access.js';
export {
  APPROVAL_PREFIX,
  cardKeyboard,
  cardText,
  decidableRequests,
  handleApprovalButton,
  MAX_CARDS,
  sendDecisionCards,
  type ApprovalFlowDeps,
} from './approvals.js';
export {
  createCommandCenter,
  ownerActor,
  type CommandCenter,
  type CommandCenterOptions,
} from './command-center.js';
export {
  handlePainButton,
  NO_PAINS_TEXT,
  PAIN_PREFIX,
  painsReply,
  painsText,
  PAINS_SHOWN,
} from './pains.js';
export {
  handlePortfolioButton,
  MAX_PORTFOLIO_CARDS,
  PORTFOLIO_PREFIX,
  portfolioKeyboard,
  sendPortfolio,
} from './portfolio.js';
export {
  authorizePanel,
  panelSnapshot,
  type PanelAccess,
  type PanelCycle,
  type PanelLetterNumbers,
  type PanelLetters,
  type PanelSnapshot,
} from './panel.js';
export {
  EVERYONE,
  panelCard,
  panelTeam,
  type PanelBucket,
  type PanelCard,
  type PanelChange,
  type PanelPayouts,
  type PanelPersonRow,
  type PanelScore,
  type PanelTeamItem,
  type PanelTotals,
} from './panel-team.js';
export {
  panelSystem,
  type PanelAiTask,
  type PanelModuleProblem,
  type PanelService,
  type PanelServiceState,
  type PanelSystem,
} from './panel-system.js';
export { AI_TASK_GUIDE, type AiTaskGuide } from './ai-guide.js';
export { improvementText, weeklyImprovement, type ImprovementFacts } from './improvement.js';
export {
  isReviewDay,
  REVIEW_DAYS,
  sendWeeklyReview,
  STATS_DAYS,
  statsText,
  weeklyProposals,
  weeklyReviewText,
  type ReviewProposal,
  type WeeklyReviewDelivery,
} from './stats.js';
export {
  answerText,
  ASK_USAGE,
  askReply,
  createNoteFlow,
  NOTE_PREFIX,
  NOTE_USAGE,
  SEARCH_USAGE,
  searchReply,
  searchResultText,
} from './brain.js';
export {
  CRITERION_LABELS,
  judgesLines,
  marketLine,
  NO_OPPORTUNITIES_TEXT,
  OPPORTUNITIES_SHOWN,
  opportunitiesText,
} from './opportunities.js';
export { agentsText, NO_AGENTS_TEXT } from './agents.js';
export { sourcesText } from './sources.js';
export {
  adUrl,
  costPerApprovedLanding,
  handleMediaButton,
  LANDING_TASK,
  landingCardText,
  landingCostLine,
  landingKeyboard,
  landingLine,
  MEDIA_PREFIX,
  previewUrl,
  publicUrl,
  RELEASE_CHECK_LABELS,
  RELEASE_OWNER_LABELS,
  releaseFacts,
  releaseGateText,
  type MediaFlowDeps,
} from './media.js';
export {
  applyPayoutDecision,
  CONTRIBUTION_KIND_LABELS,
  CONTRIBUTION_PREFIX,
  CONTRIBUTION_USAGE,
  createRewardFlow,
  memberActor,
  NO_CONTRIBUTIONS_TEXT,
  PAID_USAGE,
  parseContribution,
  parsePaid,
  parseRewardCommand,
  PAYOUT_REQUEST_DAYS,
  REWARD_PREFIX,
  REWARD_USAGE,
  rewardsDigestLine,
  rewardsReply,
  type ContributionInput,
  type PaidInput,
  type RewardFlow,
  type RewardFlowDeps,
  type RewardInput,
} from './rewards.js';
export {
  handleHypothesisButton,
  HYPOTHESES_SHOWN,
  hypothesesReadyText,
  hypothesesText,
  hypothesisCards,
  HYPOTHESIS_PREFIX,
  NO_HYPOTHESES_TEXT,
  sendHypotheses,
  type HypothesisCard,
} from './hypotheses.js';
export {
  COST_LABELS,
  COST_PREFIX,
  COST_USAGE,
  createCostFlow,
  economicsReply,
  economicsText,
  MAX_RECORDED_COST_USD,
  parseCostReport,
  type CostReport,
} from './economics.js';
export {
  createIncomeFlow,
  INCOME_CHANNEL_LABELS,
  INCOME_CHANNELS,
  INCOME_PREFIX,
  INCOME_USAGE,
  incomeDescription,
  MAX_RECORDED_INCOME_USD,
  parseIncomeReport,
  type IncomeChannel,
  type IncomeFlow,
  type IncomeFlowDeps,
  type IncomeReport,
} from './income.js';
export {
  CLIENT_CHANNEL_LABELS,
  CLIENT_FORM,
  CLIENT_STATUS_LABELS,
  CLIENTS_PREFIX,
  clientCard,
  createClientsFlow,
  parseClientForm,
  WORK_USAGE,
  type ClientForm,
  type ClientsFlow,
  type ClientsFlowDeps,
} from './clients.js';
export {
  companiesText,
  COMPANIES_PREFIX,
  createCompaniesFlow,
  FINDING_LABELS,
  type CompaniesFlow,
  type CompaniesFlowDeps,
} from './companies.js';
export {
  dealUsage,
  parseDeal,
  quoteDeal,
  type DealQuote,
  type DealTerms,
} from './outreach-deals.js';
export {
  createOutreachOutcomesFlow,
  REPLY_USAGE,
  replySearch,
  type OutreachOutcomesDeps,
  type OutreachOutcomesFlow,
} from './outreach-outcomes.js';
export {
  EDIT_REASON_LABELS,
  OUTREACH_OUTCOMES_PREFIX,
  WAIT_MARKS,
  waitText,
} from './outreach-marks.js';
export { DAY_PREFIX, nextThingButton } from './day-button.js';
export {
  createDayFlow,
  dayFacts,
  dayText,
  dayThings,
  goalLine,
  LETTERS_HOUR,
  type DayCompany,
  type DayFacts,
  type DayFlow,
  type DayFlowDeps,
  type DayLetters,
} from './day.js';
export {
  createReplyReminders,
  REMINDERS_INTERVAL_MS,
  type ReplyReminders,
  type ReplyRemindersOptions,
} from './reply-reminders.js';
export {
  createOutreachRepliesFlow,
  looksEnglish,
  OUTREACH_REPLIES_PREFIX,
  type OutreachRepliesDeps,
  type OutreachRepliesFlow,
  type ReplyOffer,
} from './outreach-replies.js';
export {
  alarmKey,
  alarmText,
  answersLines,
  bookingLines,
  outreachAlarms,
  outreachText,
  outreachWeekLines,
  sharePercent,
  type OutreachAlarm,
} from './outreach-report.js';
export {
  authorsLine,
  createLetterAnswers,
  failureText,
  variantLabel,
  variantName,
  type ChatMessage,
  type LetterAnswers,
  type LetterAnswersOptions,
} from './letter-variants.js';
export { MAX_OWN_ANSWER, ownAnswer } from './answer-words.js';
export { deskState, type DeskState } from './mail-desk-state.js';
export {
  createMailboxNews,
  type MailboxNewsLoop,
  type MailboxNewsOptions,
} from './mailbox-news.js';
export {
  createOutreachMailboxesFlow,
  MAILBOX_USAGE,
  MAILBOXES_PREFIX,
  type OutreachMailboxesDeps,
  type OutreachMailboxesFlow,
} from './outreach-mailboxes.js';
export {
  addressProblem,
  fullText,
  leavesText,
  letterRoute,
  textMark,
  type LetterRoute,
} from './outreach-sending.js';
export {
  createOutreachQueueFlow,
  openLetterButton,
  OUTREACH_QUEUE_PREFIX,
  parseEdit,
  parseSignature,
  SIGNATURE_USAGE,
  signatureText,
  type OutreachQueueDeps,
  type OutreachQueueFlow,
} from './outreach-queue.js';
export { parseRadar, RADAR_USAGE, radarText, weeklyRadarText } from './radar.js';
export { createModulesFlow, MODULES_PREFIX, modulesView } from './modules.js';
export {
  createTodoFlow,
  DNS_CANARY,
  LETTER_DOMAINS,
  OFFLINE_TODO_PROBES,
  OUTREACH_WRITER_ACTOR,
  OWNER_MAIL_DOMAIN,
  OWNER_TODO_ITEMS,
  REPOSITORY_PAGE,
  runTodoChecks,
  SITE_PAGES,
  readyNow,
  recentTodoProbes,
  systemTodoProbes,
  TODO_CHECKS,
  TODO_PREFIX,
  todoCard,
  todoDigestLine,
  todoLines,
  todoView,
  type OwnerTodoItem,
  type TodoCheck,
  type TodoCheckName,
  type TodoFlow,
  type TodoFlowDeps,
  type TodoLine,
  type TodoProbes,
  type TodoState,
} from './todo.js';
export { fuseClosedText, fuseText } from './watchdog.js';
export {
  applyExperimentLaunchDecision,
  ARTIFACT_LABELS,
  CHECK_LABELS,
  createFunnelFlow,
  EXPERIMENT_PREFIX,
  experimentCardText,
  experimentKeyboard,
  FUNNEL_PREFIX,
  FUNNEL_USAGE,
  FunnelRefusedError,
  handleExperimentButton,
  LAUNCH_REQUEST_DAYS,
  MAX_EXPERIMENT_CARDS,
  METHOD_LABELS,
  activeExperimentViews,
  EXPERIMENT_STATUS_LABELS,
  metricText,
  moneyLine,
  proposalKeyboard,
  parseFunnelReport,
  sendExperiments,
  STAGE_LABELS,
  type ExperimentView,
  type FunnelReport,
} from './experiments.js';
export {
  CARD_INTERVAL_MS,
  cardKeyboard as opportunityCardKeyboard,
  cardText as opportunityCardText,
  createDecisionCardNotifier,
  decisionRationale,
  handleOpportunityButton,
  loadCard,
  MAX_OPPORTUNITY_CARDS,
  OPPORTUNITY_PREFIX,
  reviewCount,
  reviewQueue,
  sendOpportunityCards,
  type CardData,
  type DecisionCardNotifier,
  type DecisionCardNotifierOptions,
  type OpportunityFlowDeps,
} from './opportunity-cards.js';
export {
  buildDigest,
  createDigestScheduler,
  DIGEST_HOUR,
  DIGEST_RETRY_MS,
  DIGEST_WINDOW_MS,
  sendDailyDigest,
  type DigestScheduler,
  type DigestSchedulerOptions,
} from './digest.js';
export {
  collectEvents,
  isHistoryEvent,
  isPeriod,
  journalText,
  MAX_LINES,
  PERIODS,
  type CollectedEvents,
  type JournalKind,
  type Period,
} from './journal.js';
export {
  CONFIRMATION_TTL_MS,
  createKillSwitchFlow,
  KILL_SWITCH_PREFIX,
  killSwitchStatus,
  loadAutomationControl,
  type KillSwitchDeps,
  type KillSwitchFlow,
} from './kill-switch.js';
export {
  formatKyivDate,
  formatKyivDateTime,
  formatKyivTime,
  KYIV_TIME_ZONE,
  kyivDate,
  kyivInstant,
  kyivTimeToday,
  nextKyivTime,
} from './kyiv-time.js';
export {
  actorLabel,
  APPROVAL_KIND_LABELS,
  describeEvent,
  ENTITY_LABELS,
  eventLine,
  NO_DATABASE_TEXT,
  shorten,
} from './texts.js';

export const PACKAGE_NAME = '@roi-dealer/command-center';
export {
  createForgetFlow,
  FORGET_PREFIX,
  FORGET_USAGE,
  handleLeadButton,
  leadCardText,
  leadKeyboard,
  LEADS_PREFIX,
  MAX_LEAD_CARDS,
  newLeadText,
  sendLeads,
  type ForgetFlow,
  type LeadFlowDeps,
} from './leads.js';
export {
  CHECKOUT_PREFIX,
  CHECKOUT_USAGE,
  createCheckoutFlow,
  paymentLine,
  paymentNoticeText,
  sendPaymentNotices,
  type CheckoutFlow,
  type PaymentFlowDeps,
} from './payments.js';
export { pulseDigestLine, pulseText } from './pulse.js';
export {
  batchLine,
  forecastLines,
  forecastReviewLine,
  monthTitle,
  roiDigestLine,
  roiReportText,
  roiText,
} from './roi.js';
export { audienceText } from './audience.js';
export {
  createSeekFlow,
  SEEK_PREFIX,
  SEEK_USAGE,
  seekListText,
  shelfMark,
  seekQuery,
  parseSeek,
  type SeekRequest,
  type SeekFlow,
  type SeekFlowDeps,
} from './seek.js';
export {
  createLibraryFlow,
  LIBRARY_PREFIX,
  LIBRARY_USAGE,
  libraryDigestLine,
  libraryPlaceOf,
  libraryTopicView,
  libraryVerticalView,
  libraryView,
  type LibraryFlow,
  type LibraryFlowDeps,
  type LibraryView,
} from './library.js';
export {
  createPropertyFlow,
  parsePropertyForm,
  propertiesView,
  propertyCard,
  propertyLeadKeyboard,
  propertyLeadText,
  PROPERTY_FORM,
  PROPERTY_PREFIX,
  PROPERTY_VERTICAL,
  type PropertyFlow,
  type PropertyFlowDeps,
  type PropertyForm,
} from './properties.js';
export {
  createWatchlistFlow,
  WATCHLIST_PREFIX,
  watchItems,
  watchlistDigestLine,
  watchlistView,
  type WatchItem,
  type WatchlistFlow,
  type WatchlistFlowDeps,
  type WatchlistView,
} from './watchlist.js';
export {
  createModelsFlow,
  MODELS_PREFIX,
  modelsDigestLine,
  modelsView,
  type ModelsFlow,
  type ModelsFlowDeps,
  type ModelsView,
} from './models.js';
export {
  ALLOCATE_PREFIX,
  ALLOCATE_USAGE,
  allocateText,
  createAllocateFlow,
  parseAllocate,
  portfolioLaunchLines,
  portfolioMonth,
  type AllocateFlow,
  type AllocateFlowDeps,
} from './allocate.js';
export {
  aiKeyFixedText,
  aiKeyText,
  AI_PROVIDER_SETUP,
  BACKUP_SILENT_AFTER_MS,
  backupMissedText,
  backupRecoveredText,
  backupStatusLine,
  createServiceWatchdog,
  HOSTING_HINTS,
  HOSTINGS,
  recoveredText,
  SETUP_COMPLETE_TEXT,
  setupStatus,
  SILENT_AFTER_MS,
  silentText,
  VERSION_GRACE_MS,
  versionFixedText,
  versionText,
  type Hosting,
  type ServiceWatchdog,
  type ServiceWatchdogOptions,
  type SetupFacts,
  type SetupStatus,
} from './watchdog.js';
export {
  createSiteReviewAnswers,
  createSiteReviewsFlow,
  SITE_REVIEWS_PREFIX,
  type SiteReviewAnswers,
  type SiteReviewsFlow,
} from './site-reviews.js';
