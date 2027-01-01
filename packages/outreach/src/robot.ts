import { AiTaskError, type AiRuntime } from '@roi-dealer/ai-runtime';
import {
  DomainError,
  moveCompany,
  outreachNicheKey,
  SITE_CHECK_INTERVAL_DAYS,
  SITE_CHECK_MAX_BYTES,
  SITE_CHECK_TIMEOUT_MS,
  SITE_ROBOT_TOKEN,
  toTimestamp,
  type Actor,
  type CompanyId,
  type NewPrincipal,
  type OutreachNicheKey,
  type SiteFinding,
  type Timestamp,
} from '@roi-dealer/domain';
import type { Database, SiteDescription, StoredCompanyContact } from '@roi-dealer/database';
import type { EnsureAccess } from '@roi-dealer/evidence';
import { assertModuleOn, createFuse, robotModuleKey } from '@roi-dealer/modules';
import type { Logger } from '@roi-dealer/observability';
import { assertRunning } from './collect.js';
import { businessAddresses } from './emails.js';
import type { PageFetcher } from './fetch-page.js';
import { siteFindings, type ContactPageResult, type SiteCheckResult } from './findings.js';
import { analyzePage, siteText, type PageSignals } from './page.js';
import { ALLOW_ALL, DISALLOW_ALL, parseRobots, robotsAllows, type RobotsRules } from './robots.js';
import {
  describeSiteTask,
  toSiteDescription,
  type DescribeSiteInput,
} from './tasks/describe-site.js';

/*
 * The site robot (phase 44 part 1, ADR-0028): reads the home page and the contact page of a
 * company's public site — robots.txt first, its name and a page about it in the User-Agent, 10
 * seconds and 1 MB per page — and records what it found as codes and numbers, never page text. A
 * site is read at most once in 30 days, also when several companies share it. It takes a business
 * address only one the company published itself, and none from a site that asks for no offers. It
 * writes as its own integration, which the owner grants in /decisions.
 *
 * Part 2b (D-077, D-086): for a company it can write to, the robot asks the AI right after the
 * check what the business does (`describe-site`) from the home page text it has just read — the
 * page is never read twice and its text is never stored; only a description code accepts is kept,
 * with the company's contacts.
 */

export const SITE_ROBOT: Actor = { type: 'integration', id: 'robot:site-check' };
export const SITE_CHECK_MODULE_KEY = robotModuleKey('site-check');
/** The version of the robot's rules: a new finding or rule is a new version. */
export const SITE_ROBOT_VERSION = '1.1';
/**
 * The oldest version whose reading a letter may name. 1.0 missed some booking buttons and counted
 * images nobody sees, so a site it read waits for its next check (D-100).
 */
export const LETTER_ROBOT_VERSION = '1.1';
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
    'хранит. Для компаний с почтой просит AI коротко описать, чем занята компания, — по тексту ' +
    'главной, которую уже прочитал; AI — в пределах 2 % дневной квоты.',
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
  /** The visible text of the home page (`siteText`), for its description; never stored. */
  readonly homeText?: string | undefined;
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
  const homeText = siteText(answer.text);
  return {
    findings: siteFindings(result),
    pages,
    blocked: false,
    ...(homeText === '' ? {} : { homeText }),
  };
}

// ---------------------------------------------------------------- Runs

export interface SiteRobotDeps extends SiteCheckDeps {
  readonly database: Database;
  readonly logger: Logger;
  /** Writes the sites' descriptions; without it the robot only checks. */
  readonly runtime?: Pick<AiRuntime, 'runTask'> | undefined;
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
      /** Sites the AI described, or judged not a business site of the niche. */
      readonly described: number;
    }
  | { readonly status: 'skipped'; readonly reason: 'access_missing' | 'access_not_active' };

/**
 * What the robot's reading changes in the contact's email: a site that asks for no offers loses
 * the address taken from open data or a site (a person's own entry stays); a contact without an
 * address gets the first business address the site published.
 */
function emailAfterCheck(
  contact: StoredCompanyContact | undefined,
  pages: readonly PageSignals[],
): {
  readonly change: 'found' | 'dropped' | 'none';
  readonly email?: string | undefined;
  readonly emailSource?: StoredCompanyContact['emailSource'];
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

/** What a recorded check leaves for the site's description. */
interface Recorded {
  readonly email: 'found' | 'dropped' | 'none';
  /** The company's niche when it has a business address to write to after the check. */
  readonly writableNiche?: OutreachNicheKey | undefined;
  /** It has a description that the check made stale: no working site any more. */
  readonly staleDescription: boolean;
}

/** No working site: a description of an earlier reading no longer holds. */
function siteGone(findings: readonly SiteFinding[]): boolean {
  return findings.some((finding) => finding.code === 'no_site' || finding.code === 'unreachable');
}

async function recordCheck(
  database: Database,
  company: { readonly companyId: CompanyId; readonly code: string },
  check: {
    readonly findings: readonly SiteFinding[];
    readonly pages: readonly PageSignals[];
    /** The version that read the site: an older one for findings taken from an earlier check. */
    readonly robotVersion: string;
  },
  at: Timestamp,
): Promise<Recorded> {
  return database.transaction(
    async (scope): Promise<Recorded> => {
      await scope.companies.recordCheck(
        {
          companyId: company.companyId,
          checkedAt: at,
          robotVersion: check.robotVersion,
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
      const writable =
        contact !== undefined &&
        stored !== undefined &&
        email.change !== 'dropped' &&
        (email.change === 'found' || contact.email !== undefined);
      return {
        email: email.change,
        writableNiche: writable ? outreachNicheKey(stored.niche) : undefined,
        staleDescription: contact?.description !== undefined && siteGone(check.findings),
      };
    },
    { correlationId: `site-check-${company.code}-${String(at)}` },
  );
}

export interface InvitedReading {
  readonly check: SiteCheck;
  readonly checkedAt: Timestamp;
}

/**
 * Reads the site of a company that answered our letter and waits for the review we offered (phase
 * 44, step 3a): the only reading outside `SITE_CHECK_INTERVAL_DAYS`, at the company's request and
 * by the same rules — robots.txt first, the robot's name, its limits. It records the findings and
 * leaves the contacts alone. `gone` — the site worked at the last check and did not open now: a
 * short failure, nothing is recorded; `undefined` — the company's contacts were deleted.
 */
export async function readInvitedSite(
  companyId: CompanyId,
  deps: SiteCheckDeps & {
    readonly database: Database;
    readonly now: () => number;
  },
): Promise<InvitedReading | 'gone' | undefined> {
  const { database } = deps;
  await assertRunning(database);
  await assertModuleOn(database, SITE_CHECK_MODULE_KEY);
  const contact = await database.companies.contact(companyId, SITE_ROBOT);
  if (contact === undefined) return undefined;
  const year = new Date(deps.now()).getUTCFullYear();
  const check = await checkSite(contact.site, year, deps);
  const checkedAt = toTimestamp(new Date(deps.now()));
  if (check.blocked || deps.signal?.aborted === true) return { check, checkedAt };
  const failed = ({ code }: SiteFinding): boolean => code === 'unreachable';
  if (check.findings.some(failed)) {
    const last = await database.companies.lastCheck(companyId, SITE_ROBOT);
    if (last?.findings.some(failed) !== true) return 'gone';
  }
  await database.companies.recordCheck(
    {
      companyId,
      checkedAt,
      robotVersion: SITE_ROBOT_VERSION,
      pages: check.pages.length,
      findings: check.findings,
    },
    SITE_ROBOT,
  );
  return { check, checkedAt };
}

/**
 * The site's description from the home page text the robot has just read (D-077): what code
 * accepts of the AI's answer. A page that is not a working site of the niche is recorded as such;
 * a description that breaks a rule is dropped.
 */
async function describeSite(
  runtime: Pick<AiRuntime, 'runTask'>,
  input: DescribeSiteInput,
  context: { readonly correlationId: string; readonly signal?: AbortSignal | undefined },
): Promise<SiteDescription> {
  const answer = await runtime.runTask(describeSiteTask, input, {
    actor: SITE_ROBOT,
    correlationId: context.correlationId,
    signal: context.signal,
  });
  const kept = toSiteDescription(input.text, answer);
  if (kept === undefined) return { business: false };
  if (kept === 'rejected') return { business: true };
  return { business: true, text: kept.description };
}

/**
 * One run: kill switch → module → the robot's access → up to `limit` companies that are due,
 * each checked and recorded in its own transaction; then, for a company it can write to, the
 * description of the site it has just read. Out of AI budget, the robot goes on checking.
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
  const totals = {
    checked: 0,
    sitesRead: 0,
    blocked: 0,
    emailsFound: 0,
    emailsDropped: 0,
    described: 0,
  };
  // The AI may describe until it runs out of budget or models in this run.
  let describing = deps.runtime !== undefined;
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
    const robotVersion = shared?.robotVersion ?? SITE_ROBOT_VERSION;
    const recorded = await recordCheck(database, company, { ...check, robotVersion }, at);
    if (recorded.email === 'found') totals.emailsFound += 1;
    if (recorded.email === 'dropped') totals.emailsDropped += 1;
    totals.checked += 1;
    if (recorded.staleDescription) {
      await database.companies.saveSiteDescription(company.companyId, undefined, SITE_ROBOT, at);
    }
    if (
      !describing ||
      deps.runtime === undefined ||
      recorded.writableNiche === undefined ||
      check.homeText === undefined
    ) {
      continue;
    }
    try {
      const description = await describeSite(
        deps.runtime,
        { niche: recorded.writableNiche, text: check.homeText },
        { correlationId: `site-describe-${company.code}`, signal: deps.signal },
      );
      await database.companies.saveSiteDescription(
        company.companyId,
        description,
        SITE_ROBOT,
        toTimestamp(new Date(now())),
      );
      totals.described += 1;
    } catch (error) {
      if (!(error instanceof AiTaskError)) throw error;
      // Out of budget or models: the rest of the run only checks. A failed call skips one site.
      if (error.code === 'budget' || error.code === 'unavailable') describing = false;
      deps.logger.warn('site description skipped', { code: error.code });
    }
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
