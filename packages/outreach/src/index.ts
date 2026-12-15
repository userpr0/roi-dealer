export { ALLOW_ALL, DISALLOW_ALL, parseRobots, robotsAllows } from './robots.js';
export type { RobotsGroup, RobotsRule, RobotsRules } from './robots.js';
export { analyzePage } from './page.js';
export type { PageSignals } from './page.js';
export { siteFindings } from './findings.js';
export type { ContactPageResult, SiteCheckResult } from './findings.js';
export { businessAddresses, MAX_BUSINESS_ADDRESSES, normalizeEmail } from './emails.js';
export type { BusinessAddressInput } from './emails.js';

export const PACKAGE_NAME = '@roi-dealer/outreach';
