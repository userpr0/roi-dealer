import {
  DomainError,
  moveCompany,
  SITE_CHECK_INTERVAL_DAYS,
  SITE_CHECK_MAX_BYTES,
  SITE_CHECK_TIMEOUT_MS,
  SITE_ROBOT_TOKEN,
  toTimestamp,
  type Actor,
  type CompanyId,
  type NewPrincipal,
  type SiteFinding,
  type Timestamp,
} from '@roi-dealer/domain';
import type { CompanyContact, Database } from '@roi-dealer/database';
import type { EnsureAccess } from '@roi-dealer/evidence';
import { assertModuleOn, createFuse, robotModuleKey } from '@roi-dealer/modules';
import type { Logger } from '@roi-dealer/observability';
import { assertRunning } from './collect.js';
import { businessAddresses } from './emails.js';
import type { PageFetcher } from './fetch-page.js';
import { siteFindings, type ContactPageResult, type SiteCheckResult } from './findings.js';
import { analyzePage, type PageSignals } from './page.js';
import { ALLOW_ALL, DISALLOW_ALL, parseRobots, robotsAllows, type RobotsRules } from './robots.js';

/*
 * The site robot (phase 44 part 1, ADR-0028): reads the home page and the contact page of a
 * company's public site — robots.txt first, its name and a page about it in the User-Agent, 10
 * seconds and 1 MB per page — and records what it found as codes and numbers, never page text. A
 * site is read at most once in 30 days, also when several companies share it. It takes a business
 * address only one the company published itself, and none from a site that asks for no offers. It
 * writes as its own integration, which the owner grants in /decisions.
 */

export const SITE_ROBOT: Actor = { type: 'integration', id: 'robot:site-check' };
export const SITE_CHECK_MODULE_KEY = robotModuleKey('site-check');
/** The version of the robot's rules: a new finding or rule is a new version. */
export const SITE_ROBOT_VERSION = '1.0';
/** Companies one run checks: a run every 10 minutes stays under ~3 000 a day. */
export const SITE_CHECKS_PER_RUN = 20;
const ROBOTS_MAX_BYTES = 512 * 1024;
const DAY_MS = 86_400_000;

export function siteRobotUserAgent(infoUrl: string): string {
  return `${SITE_ROBOT_TOKEN}/${SITE_ROBOT_VERSION} (+${infoUrl})`;
}

export const SITE_CHECK_ACCESS: NewPrincipal = {
  actor: SITE_ROBOT,
  displayName: 'Робот проверки сайтов',
  purpose:
    'Проверяет публичные сайты компаний базы писем (фаза 44): главная и страница контактов — не ' +
    'больше 2 страниц на сайт раз в 30 дней, сначала robots.txt, называет себя. Записывает находки ' +
    'кодами и числами и деловую почту, которую компания опубликовала сама. Текст страниц не ' +
    'хранит. Ничего не тратит.',
};

export interface SiteCheckDeps {
  readonly fetchPage: PageFetcher;
  readonly userAgent: string;
  readonly signal?: AbortSignal | undefined;
}

export interface SiteCheck {
  readonly findings: readonly SiteFinding[];
  /** The pages read and analysed: home and contact. */
  readonly pages: readonly PageSignals[];
  /** robots.txt does not let the robot in: nothing was read. */
  readonly blocked: boolean;
}

/** The same host and port; `www.` does not make another site. */
function sameSite(a: URL, b: URL): boolean {
  const host = (url: URL) => url.host.toLowerCase().replace(/^www\./, '');
  return host(a) === host(b);
}

/** Reads one site the way the spec allows and computes its findings. */
export async function checkSite(
  site: string | undefined,
  year: number,
  deps: SiteCheckDeps,
): Promise<SiteCheck> {
  if (site === undefined) {
    return {
      findings: siteFindings({ hasSite: false, reachable: false, https: false, year }),
      pages: [],
      blocked: false,
    };
  }
  let home: URL;
  try {
    home = new URL(site);
  } catch {
    return {
      findings: siteFindings({ hasSite: false, reachable: false, https: false, year }),
      pages: [],
      blocked: false,
    };
  }
  const options = {
    userAgent: deps.userAgent,
    timeoutMs: SITE_CHECK_TIMEOUT_MS,
    maxBytes: SITE_CHECK_MAX_BYTES,
    signal: deps.signal,
  };
  const unreachable = (https: boolean): SiteCheck => ({
    findings: siteFindings({ hasSite: true, reachable: false, https, year }),
    pages: [],
    blocked: false,
  });

  // RFC 9309: 4xx — no rules; 5xx — nothing allowed; a site that does not answer is unreachable.
  const robots = new Map<string, RobotsRules | 'unreachable'>();
  const rulesOf = async (url: URL): Promise<RobotsRules | 'unreachable'> => {
    const known = robots.get(url.origin);
    if (known !== undefined) return known;
    const answer = await deps.fetchPage(new URL('/robots.txt', url).toString(), {
      ...options,
      maxBytes: ROBOTS_MAX_BYTES,
    });
    const rules =
      answer.kind === 'failed'
        ? 'unreachable'
        : answer.kind === 'blocked' || answer.status >= 500
          ? DISALLOW_ALL
          : answer.status >= 400
            ? ALLOW_ALL
            : parseRobots(answer.text ?? '');
    robots.set(url.origin, rules);
    return rules;
  };
  const allowed = async (url: URL): Promise<boolean> => {
    const rules = await rulesOf(url);
    return (
      rules !== 'unreachable' &&
      robotsAllows(rules, SITE_ROBOT_TOKEN, `${url.pathname}${url.search}`)
    );
  };

  const homeRules = await rulesOf(home);
  if (homeRules === 'unreachable') return unreachable(home.protocol === 'https:');
  if (!robotsAllows(homeRules, SITE_ROBOT_TOKEN, `${home.pathname}${home.search}`)) {
    return { findings: [], pages: [], blocked: true };
  }
  const answer = await deps.fetchPage(home.toString(), { ...options, allow: allowed });
  if (answer.kind === 'blocked') return { findings: [], pages: [], blocked: true };
  if (answer.kind === 'failed') return unreachable(home.protocol === 'https:');
  const https = answer.url.protocol === 'https:';
  if (answer.status >= 400 || answer.text === undefined) return unreachable(https);
  const homeSignals = analyzePage(answer.text);
  const pages: PageSignals[] = [homeSignals];

  let contactPage: ContactPageResult | undefined;
  for (const link of homeSignals.contactLinks) {
    let target: URL;
    try {
      target = new URL(link, answer.url);
    } catch {
      continue;
    }
    target.hash = '';
    if (
      (target.protocol !== 'http:' && target.protocol !== 'https:') ||
      !sameSite(target, answer.url) ||
      (target.pathname === answer.url.pathname && target.search === answer.url.search)
    ) {
      continue;
    }
    if (!(await allowed(target))) break;
    const contact = await deps.fetchPage(target.toString(), { ...options, allow: allowed });
    if (contact.kind === 'answer') {
      const signals =
        contact.status < 400 && contact.text !== undefined ? analyzePage(contact.text) : undefined;
      contactPage = { status: contact.status, signals };
      if (signals !== undefined) pages.push(signals);
    }
    break;
  }

  const result: SiteCheckResult = {
    hasSite: true,
    reachable: true,
    https,
    firstResponseMs: answer.firstResponseMs,
    home: homeSignals,
    contactPage,
    year,
  };
  return { findings: siteFindings(result), pages, blocked: false };
}

// ---------------------------------------------------------------- Runs

export interface SiteRobotDeps extends SiteCheckDeps {
  readonly database: Database;
  readonly logger: Logger;
  /** Default: `Date.now`. */
  readonly now?: (() => number) | undefined;
  /** Default: `SITE_CHECKS_PER_RUN`. */
  readonly limit?: number | undefined;
}

export type SiteCheckRun =
  | {
      readonly status: 'checked';
      readonly checked: number;
      /** Sites read in this run (others had no site, were shared or blocked us). */
      readonly sitesRead: number;
      readonly blocked: number;
      /** Business addresses taken from the sites. */
      readonly emailsFound: number;
      /** Addresses removed because the site asks for no offers. */
      readonly emailsDropped: number;
    }
  | { readonly status: 'skipped'; readonly reason: 'access_missing' | 'access_not_active' };

/**
 * What the robot's reading changes in the contact's email: a site that asks for no offers loses
 * the address taken from open data or a site (a person's own entry stays); a contact without an
 * address gets the first business address the site published.
 */
function emailAfterCheck(
  contact: CompanyContact | undefined,
  pages: readonly PageSignals[],
): {
  readonly change: 'found' | 'dropped' | 'none';
  readonly email?: string | undefined;
  readonly emailSource?: CompanyContact['emailSource'];
} {
  if (contact === undefined || pages.length === 0) return { change: 'none' };
  if (pages.some((page) => page.noSolicitation)) {
    return contact.email !== undefined && contact.emailSource !== 'manual'
      ? { change: 'dropped' }
      : { change: 'none' };
  }
  if (contact.email !== undefined) return { change: 'none' };
  const found = businessAddresses({ pages, openData: [], site: contact.site })[0];
  return found === undefined
    ? { change: 'none' }
    : { change: 'found', email: found, emailSource: 'site' };
}

async function recordCheck(
  database: Database,
  company: { readonly companyId: CompanyId; readonly code: string },
  check: { readonly findings: readonly SiteFinding[]; readonly pages: readonly PageSignals[] },
  at: Timestamp,
): Promise<'found' | 'dropped' | 'none'> {
  return database.transaction(
    async (scope) => {
      await scope.companies.recordCheck(
        {
          companyId: company.companyId,
          checkedAt: at,
          robotVersion: SITE_ROBOT_VERSION,
          pages: check.pages.length,
          findings: check.findings,
        },
        SITE_ROBOT,
      );
      const stored = await scope.repositories.companies.getById(company.companyId);
      if (stored?.status === 'found') {
        await scope.repositories.companies.update(
          moveCompany(stored, 'checked', { actor: SITE_ROBOT, at }),
          SITE_ROBOT,
        );
      }
      const contact = await scope.companies.contact(company.companyId, SITE_ROBOT);
      const email = emailAfterCheck(contact, check.pages);
      if (contact !== undefined && email.change !== 'none') {
        // A dropped address leaves no trace: `saveContact` stores the contact without it.
        await scope.companies.saveContact(
          { ...contact, email: email.email, emailSource: email.emailSource },
          SITE_ROBOT,
          at,
        );
      }
      return email.change;
    },
    { correlationId: `site-check-${company.code}-${String(at)}` },
  );
}

/**
 * One run: kill switch → module → the robot's access → up to `limit` companies that are due,
 * each checked and recorded in its own transaction.
 */
export async function runSiteChecks(deps: SiteRobotDeps): Promise<SiteCheckRun> {
  const { database } = deps;
  const now = deps.now ?? Date.now;
  await assertRunning(database);
  await assertModuleOn(database, SITE_CHECK_MODULE_KEY);
  const principal = await database.repositories.principals.getByActor(SITE_ROBOT);
  if (principal === undefined) return { status: 'skipped', reason: 'access_missing' };
  if (principal.status !== 'active') return { status: 'skipped', reason: 'access_not_active' };

  const due = await database.companies.dueForCheck(
    toTimestamp(new Date(now())),
    deps.limit ?? SITE_CHECKS_PER_RUN,
    SITE_ROBOT,
  );
  const totals = { checked: 0, sitesRead: 0, blocked: 0, emailsFound: 0, emailsDropped: 0 };
  for (const company of due) {
    if (deps.signal?.aborted === true) break;
    // A run may take minutes: the kill switch and the module switch stop it between sites.
    await assertRunning(database);
    await assertModuleOn(database, SITE_CHECK_MODULE_KEY);
    const nowMs = now();
    const at = toTimestamp(new Date(nowMs));
    const since = toTimestamp(new Date(nowMs - SITE_CHECK_INTERVAL_DAYS * DAY_MS));
    const shared =
      company.site === undefined
        ? undefined
        : await database.companies.lastCheckOfSite(company.site, since, SITE_ROBOT);
    let check: SiteCheck;
    if (shared === undefined) {
      check = await checkSite(company.site, new Date(nowMs).getUTCFullYear(), deps);
      if (check.blocked) totals.blocked += 1;
      else if (company.site !== undefined) totals.sitesRead += 1;
    } else {
      // Another company of the same site was checked lately: its findings, no new reading.
      check = { findings: shared.findings, pages: [], blocked: false };
    }
    const email = await recordCheck(database, company, check, at);
    if (email === 'found') totals.emailsFound += 1;
    if (email === 'dropped') totals.emailsDropped += 1;
    totals.checked += 1;
  }
  deps.logger.info('company sites checked', { ...totals });
  return { status: 'checked', ...totals };
}

// ---------------------------------------------------------------- Scheduler

export interface SiteRobotOptions extends SiteRobotDeps {
  readonly ensureAccess: EnsureAccess;
  readonly intervalMs: number;
}

export interface SiteRobot {
  start(): void;
  runOnce(): Promise<void>;
  stop(): Promise<void>;
}

/** Asks the owner for the robot's access, then checks due companies on its interval. */
export function createSiteRobot(options: SiteRobotOptions): SiteRobot {
  const { logger } = options;
  const now = options.now ?? Date.now;
  const fuse = createFuse({ database: options.database, logger, now });
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let stopped = true;
  let abort = new AbortController();

  async function runOnce(): Promise<void> {
    try {
      await assertRunning(options.database);
      await assertModuleOn(options.database, SITE_CHECK_MODULE_KEY);
      const { state } = await options.ensureAccess(options.database, SITE_CHECK_ACCESS, {
        at: toTimestamp(new Date(now())),
        correlationId: 'site-robot-access',
      });
      const run = await runSiteChecks({ ...options, signal: abort.signal });
      if (run.status === 'checked') await fuse.record(SITE_CHECK_MODULE_KEY, true);
      else logger.info('site checks skipped', { reason: run.reason, access: state });
    } catch (error) {
      if (error instanceof DomainError && error.code === 'automation_paused') {
        logger.info('site checks paused by the kill switch');
        return;
      }
      if (error instanceof DomainError && error.code === 'module_paused') {
        logger.info('site checks switched off');
        return;
      }
      if (abort.signal.aborted) return;
      await fuse.record(SITE_CHECK_MODULE_KEY, false);
      logger.error('site checks failed', {
        code: error instanceof DomainError ? error.code : 'unknown',
      });
    }
  }

  function schedule(delayMs: number): void {
    if (stopped) return;
    timer = setTimeout(() => {
      running = runOnce().finally(() => {
        running = undefined;
        schedule(options.intervalMs);
      });
    }, delayMs);
    timer.unref();
  }

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      abort = new AbortController();
      schedule(0);
      logger.info('site checks scheduled', { interval_ms: options.intervalMs });
    },
    runOnce,
    async stop() {
      stopped = true;
      clearTimeout(timer);
      abort.abort();
      await running;
    },
  };
}
