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
  SITE_ROBOT_VERSION,
  siteRobotUserAgent,
} from './robot.js';
export type {
  SiteCheck,
  SiteCheckDeps,
  SiteCheckRun,
  SiteRobot,
  SiteRobotDeps,
  SiteRobotOptions,
} from './robot.js';

export const PACKAGE_NAME = '@roi-dealer/outreach';
