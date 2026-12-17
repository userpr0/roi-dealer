/*
 * Outreach to US businesses (phase 44, ADR-0028, ADR-0029): the niches and areas the company base
 * covers and what the site robot may find. These lists are code: a change is a PR the owner merges
 * (D-073: the three-niche test — house cleaning, roofing, heating and air conditioning).
 */

export interface OutreachNiche {
  readonly key: string;
  readonly label: string;
  /** The Overture Places `taxonomy.primary` values that belong to the niche. */
  readonly overtureCategories: readonly string[];
}

export const OUTREACH_NICHES = [
  { key: 'house-cleaning', label: 'House cleaning', overtureCategories: ['home_cleaning'] },
  { key: 'roofing', label: 'Roofing', overtureCategories: ['roofing'] },
  { key: 'hvac', label: 'Heating and air conditioning', overtureCategories: ['hvac_service'] },
] as const satisfies readonly OutreachNiche[];

export type OutreachNicheKey = (typeof OUTREACH_NICHES)[number]['key'];

/** A rectangle in degrees: longitude `x`, latitude `y`. */
export interface BoundingBox {
  readonly xmin: number;
  readonly xmax: number;
  readonly ymin: number;
  readonly ymax: number;
}

export interface OutreachArea {
  readonly key: string;
  readonly label: string;
  /** The US state, two letters. */
  readonly state: string;
  readonly bbox: BoundingBox;
}

export const OUTREACH_AREAS = [
  {
    key: 'tampa-fl',
    label: 'Tampa, FL',
    state: 'FL',
    bbox: { xmin: -82.85, xmax: -82.05, ymin: 27.6, ymax: 28.25 },
  },
  {
    key: 'charlotte-nc',
    label: 'Charlotte, NC',
    state: 'NC',
    bbox: { xmin: -81.1, xmax: -80.5, ymin: 34.95, ymax: 35.45 },
  },
  {
    key: 'columbus-oh',
    label: 'Columbus, OH',
    state: 'OH',
    bbox: { xmin: -83.25, xmax: -82.75, ymin: 39.8, ymax: 40.2 },
  },
  // D-086: six more cities before February, so the base does not run out in March.
  {
    key: 'orlando-fl',
    label: 'Orlando, FL',
    state: 'FL',
    bbox: { xmin: -81.65, xmax: -81.1, ymin: 28.3, ymax: 28.8 },
  },
  {
    key: 'jacksonville-fl',
    label: 'Jacksonville, FL',
    state: 'FL',
    bbox: { xmin: -81.9, xmax: -81.38, ymin: 30.1, ymax: 30.55 },
  },
  {
    key: 'raleigh-nc',
    label: 'Raleigh, NC',
    state: 'NC',
    bbox: { xmin: -78.9, xmax: -78.45, ymin: 35.65, ymax: 35.99 },
  },
  {
    key: 'atlanta-ga',
    label: 'Atlanta, GA',
    state: 'GA',
    bbox: { xmin: -84.6, xmax: -84.2, ymin: 33.6, ymax: 34.0 },
  },
  {
    key: 'nashville-tn',
    label: 'Nashville, TN',
    state: 'TN',
    bbox: { xmin: -87.05, xmax: -86.5, ymin: 35.9, ymax: 36.35 },
  },
  {
    key: 'indianapolis-in',
    label: 'Indianapolis, IN',
    state: 'IN',
    bbox: { xmin: -86.4, xmax: -85.95, ymin: 39.6, ymax: 39.99 },
  },
] as const satisfies readonly OutreachArea[];

export type OutreachAreaKey = (typeof OUTREACH_AREAS)[number]['key'];

export function outreachNiche(key: string): OutreachNiche | undefined {
  return OUTREACH_NICHES.find((niche) => niche.key === key);
}

export function outreachArea(key: string): OutreachArea | undefined {
  return OUTREACH_AREAS.find((area) => area.key === key);
}

/** The key of a niche on the list; `undefined` for a key that is not on it (any more). */
export function outreachNicheKey(key: string): OutreachNicheKey | undefined {
  return OUTREACH_NICHES.find((niche) => niche.key === key)?.key;
}

/** The key of an area on the list; `undefined` for a key that is not on it (any more). */
export function outreachAreaKey(key: string): OutreachAreaKey | undefined {
  return OUTREACH_AREAS.find((area) => area.key === key)?.key;
}

/** The niche of an Overture category, when the category belongs to one. */
export function nicheOfCategory(category: string): OutreachNiche | undefined {
  return OUTREACH_NICHES.find((niche) =>
    (niche.overtureCategories as readonly string[]).includes(category),
  );
}

export function boxContains(box: BoundingBox, longitude: number, latitude: number): boolean {
  return (
    longitude >= box.xmin && longitude <= box.xmax && latitude >= box.ymin && latitude <= box.ymax
  );
}

/**
 * What the site robot may find (phase 44 part 1, D-070): every finding is a reason for an offer,
 * computed in code from the public page — never by AI.
 */
export const SITE_FINDINGS = [
  'no_site',
  'unreachable',
  'no_https',
  'not_mobile',
  'slow',
  'missing_alt',
  'no_lang',
  'unlabeled_inputs',
  'no_booking',
  'outdated',
  'no_contact_form',
  'no_click_to_call',
  'no_meta',
  'broken_links',
  'old_tech',
] as const;
export type SiteFindingCode = (typeof SITE_FINDINGS)[number];

/** Findings that carry a number: how many images, fields or links. */
export const COUNTED_FINDINGS: ReadonlySet<SiteFindingCode> = new Set([
  'missing_alt',
  'unlabeled_inputs',
  'broken_links',
]);

export interface SiteFinding {
  readonly code: SiteFindingCode;
  readonly count?: number;
}

/** The site robot's name in its User-Agent and in robots.txt (ADR-0028). */
export const SITE_ROBOT_TOKEN = 'ROIDealerSiteCheck';
/** The public page about the robot (`apps/api`): who runs it, what it reads, how to keep it away. */
export const SITE_ROBOT_PAGE_PATH = '/robot';

/** The robot reads the home page and the contact page — at most two pages of a site per check. */
export const SITE_CHECK_PAGES = 2;
/** A site is checked at most once in this many days (ADR-0028). */
export const SITE_CHECK_INTERVAL_DAYS = 30;
export const SITE_CHECK_TIMEOUT_MS = 10_000;
/** A page larger than this is not read. */
export const SITE_CHECK_MAX_BYTES = 1_000_000;
/** A first response slower than this is `slow`. */
export const SLOW_FIRST_RESPONSE_MS = 3_000;
/** A copyright year older than this many years is `outdated`. */
export const OUTDATED_YEARS = 2;
