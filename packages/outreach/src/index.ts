import type { AnyAiTask } from '@roi-dealer/ai-runtime';
import { describeSiteTask } from './tasks/describe-site.js';
import { draftReplyTask } from './tasks/draft-reply.js';
import { reviewOutreachTask } from './tasks/review-outreach.js';
import { reviewReplyTask } from './tasks/review-reply.js';
import { checkReviewTask } from './tasks/check-review.js';
import { reviewSiteTask } from './tasks/review-site.js';
import { writeOutreachTask } from './tasks/write-outreach.js';

export { ALLOW_ALL, DISALLOW_ALL, parseRobots, robotsAllows } from './robots.js';
export type { RobotsGroup, RobotsRule, RobotsRules } from './robots.js';
export { analyzePage } from './page.js';
export type { PageSignals } from './page.js';
export { siteFindings } from './findings.js';
export type { ContactPageResult, SiteCheckResult } from './findings.js';
export { businessAddresses, MAX_BUSINESS_ADDRESSES, normalizeEmail } from './emails.js';
export type { BusinessAddressInput } from './emails.js';
export { OUTREACH_ERROR_CODES, OutreachError } from './errors.js';
export type { OutreachErrorCode } from './errors.js';
export {
  groupTouches,
  latestPlacesFiles,
  OVERTURE_BUCKET,
  OVERTURE_LICENCES,
  OVERTURE_REQUEST_TIMEOUT_MS,
  readPlaces,
} from './overture.js';
export type {
  OvertureAccess,
  OvertureFile,
  OverturePlace,
  ReadPlacesOptions,
  ReadPlacesStats,
} from './overture.js';

export {
  assertRunning,
  collectCompanies,
  createCompanyCollector,
  OVERTURE_MODULE_KEY,
  OVERTURE_PLACES_CATALOG_KEY,
} from './collect.js';
export type {
  CollectCompaniesDeps,
  CompanyCollection,
  CompanyCollectionOutcome,
  CompanyCollector,
  CompanyCollectorOptions,
} from './collect.js';
export {
  contactText,
  normalizePhone,
  normalizeSite,
  NOT_OWN_SITE_HOSTS,
  ownSite,
} from './contact.js';

export { createPageFetcher, isPrivateAddress } from './fetch-page.js';
export type { FetchPageOptions, PageFetcher, PageFetchOutcome } from './fetch-page.js';
export {
  checkSite,
  createSiteRobot,
  runSiteChecks,
  SITE_CHECK_ACCESS,
  SITE_CHECK_MODULE_KEY,
  SITE_CHECKS_PER_RUN,
  SITE_ROBOT,
  LETTER_ROBOT_VERSION,
  readInvitedSite,
  SITE_ROBOT_VERSION,
  siteRobotUserAgent,
} from './robot.js';
export type {
  InvitedReading,
  SiteCheck,
  SiteCheckDeps,
  SiteCheckRun,
  SiteRobot,
  SiteRobotDeps,
  SiteRobotOptions,
} from './robot.js';

export {
  checkFollowUp,
  checkOutreach,
  composeAnswer,
  composeFollowUp,
  composeOutreach,
  giftIssues,
  namesGiftPictures,
  optOutLine,
  OUTREACH_LIMITS,
} from './letter.js';
export {
  checkReply,
  clientText,
  REPLY_KNOWLEDGE,
  REPLY_LIMITS,
  replyBody,
  replyEntry,
} from './replies.js';
export type { CheckedReply, ReplyAnswer, ReplyContext, ReplyDraft, ReplyEntry } from './replies.js';
export { CHAIN_TEMPLATE, findingNote, followUpBody, selfCheckLine } from './follow-ups.js';
export { composedLetter, letterMaterial } from './letter-text.js';
export {
  answerLeft,
  cancelOpenLetters,
  chainLetterLeft,
  draftAnswer,
  markCompany,
  NO_WORDS,
  openConversation,
  returnApproved,
  stopWaiting,
} from './progress.js';
export type { ChainStep, CompanyMark, Doing, OpenConversation } from './progress.js';
export { createGmailClient, GMAIL_SCOPES, GmailError } from './mailboxes/gmail.js';
export type { GmailClient, GmailMessage, GmailPart, GmailSettings } from './mailboxes/gmail.js';
export { createKeyBox } from './mailboxes/key-box.js';
export type { KeyBox } from './mailboxes/key-box.js';
export { rawMessage } from './mailboxes/message.js';
export type { OutgoingMessage } from './mailboxes/message.js';
export { addressesIn, plainOptOut, readIncoming } from './mailboxes/incoming.js';
export type { IncomingMail, OptOut } from './mailboxes/incoming.js';
export { OUTREACH_MAILER, returnFromGoogle } from './mailboxes/sign-in.js';
export type { GoogleReturn } from './mailboxes/sign-in.js';
export { createMailDesk, MAILBOX_MODULE_KEY } from './mailboxes/desk.js';
export type { MailDesk, MailDeskOptions } from './mailboxes/desk.js';
export {
  chainsFinishedBefore,
  draftPlan,
  FIRST_LETTER_TEMPLATE,
  REPLY_TEMPLATE,
  OUTREACH_GUARD,
  OUTREACH_PLANNER,
  rankCandidates,
} from './drafts.js';
export type { DraftPlan, RankedCandidate, SellerRoom } from './drafts.js';
export { checkMailDomain, KNOWN_MAIL_DOMAINS, systemResolveMx } from './mail-domain.js';
export type { MailDomainCheck, MxRecord, ResolveMx } from './mail-domain.js';
export type { OutreachAnswer, OutreachLetter, OutreachSender } from './letter.js';
export { MAX_SITE_TEXT, siteText } from './page.js';
export {
  checkOutreachLetter,
  findingFact,
  letterKeys,
  MAX_DESCRIPTION,
  MAX_NOTE,
  outreachFacts,
  outreachMaterial,
  outreachMaterialSchema,
  scoreWriteOutreach,
  writeOutreachTask,
} from './tasks/write-outreach.js';
export type {
  OutreachCompanyFacts,
  OutreachMaterial,
  WriteOutreachExpected,
  WriteOutreachInput,
  WriteOutreachOutput,
} from './tasks/write-outreach.js';
export { describeSiteTask, scoreDescribeSite, toSiteDescription } from './tasks/describe-site.js';
export type {
  DescribeSiteExpected,
  DescribeSiteInput,
  DescribeSiteOutput,
} from './tasks/describe-site.js';
export {
  REVIEW_GOLDEN_LETTERS,
  REVIEW_PROBLEMS,
  reviewIssues,
  reviewOutreachTask,
  scoreReviewOutreach,
  toReview,
} from './tasks/review-outreach.js';
export type {
  Review,
  ReviewOutreachExpected,
  ReviewOutreachInput,
  ReviewOutreachOutput,
  ReviewProblem,
  ReviewProblemKind,
} from './tasks/review-outreach.js';

export { draftReplyTask, replyNiche, scoreDraftReply } from './tasks/draft-reply.js';
export type { DraftReplyExpected, DraftReplyInput, DraftReplyOutput } from './tasks/draft-reply.js';
export {
  REPLY_PROBLEMS,
  REPLY_REVIEW_GOLDEN,
  replyReviewIssues,
  reviewReplyInput,
  reviewReplyTask,
  scoreReviewReply,
  toReplyReview,
} from './tasks/review-reply.js';
export type {
  ReplyProblem,
  ReplyProblemKind,
  ReviewReplyExpected,
  ReviewReplyInput,
  ReviewReplyOutput,
} from './tasks/review-reply.js';

export {
  composeReview,
  reviewAdditions,
  reviewChanges,
  servicePrice,
  servicePriceLine,
} from './site-review.js';
export type { ReviewAddition, ReviewChange, ReviewPage } from './site-review.js';
export {
  MAX_REVIEW_LINE,
  pointCount,
  reviewSiteTask,
  scoreReviewSite,
  toReviewPoints,
} from './tasks/review-site.js';
export type {
  ReviewPoints,
  ReviewSiteExpected,
  ReviewSiteInput,
  ReviewSiteOutput,
} from './tasks/review-site.js';
export {
  checkReviewTask,
  confirmedPoints,
  reviewPointLines,
  scoreCheckReview,
} from './tasks/check-review.js';
export type {
  CheckReviewExpected,
  CheckReviewInput,
  CheckReviewOutput,
} from './tasks/check-review.js';

/** The AI tasks of the letters (phase 44 part 2), for the worker's evals and budget. */
export const OUTREACH_TASKS: readonly AnyAiTask[] = [
  describeSiteTask,
  writeOutreachTask,
  reviewOutreachTask,
  draftReplyTask,
  reviewReplyTask,
  reviewSiteTask,
  checkReviewTask,
];

export const PACKAGE_NAME = '@roi-dealer/outreach';
