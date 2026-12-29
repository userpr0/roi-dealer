import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { AiTaskError, type AiRuntime } from '@roi-dealer/ai-runtime';
import { ensureAccessRequest } from '@roi-dealer/command-center';
import type { Database } from '@roi-dealer/database';
import {
  approvePrincipal,
  AUTOMATION_CONTROL_ID,
  companyCode,
  companyIdSchema,
  createCompany,
  pauseSystem,
  resumeSystem,
  toTimestamp,
  type CompanyId,
} from '@roi-dealer/domain';
import {
  checkSite,
  createPageFetcher,
  createSiteRobot,
  runSiteChecks,
  SITE_CHECK_ACCESS,
  SITE_ROBOT,
  SITE_ROBOT_VERSION,
  siteRobotUserAgent,
  type DescribeSiteOutput,
} from '@roi-dealer/outreach';
import { uuidv7 } from '@roi-dealer/shared';
import { OWNER } from '../../support/domain.js';
import { createTestDatabase, type TestDatabase } from '../../support/database.js';
import { homePage, startFakeSite, type FakeSite } from '../../support/fake-sites.js';
import { createCapturingLogger } from '../../support/logger.js';

const USER_AGENT = siteRobotUserAgent('https://api.example.com/robot');
const NOW = Date.parse('2026-12-15T09:00:00Z');
const YEAR = 2026;
const local = createPageFetcher({ publicOnly: false });
const robot = { fetchPage: local, userAgent: USER_AGENT };

const CONTACT_PAGE = [
  '<html lang="en"><body>',
  '<form><label>Email <input type="email" name="email"></label>',
  '<textarea name="message"></textarea></form>',
  '<a href="mailto:info@a-site.example">info@a-site.example</a>',
  '</body></html>',
].join('\n');

const DAY_MS = 86_400_000;

/** A stand-in for the AI runtime: answers `describe-site` in turn and keeps what it was asked. */
function describer(answers: (DescribeSiteOutput | AiTaskError)[]) {
  const inputs: { niche: string; text: string }[] = [];
  const runtime: Pick<AiRuntime, 'runTask'> = {
    runTask: ((task: { name: string }, input: { niche: string; text: string }) => {
      if (task.name !== 'describe-site') throw new Error(`unexpected task ${task.name}`);
      inputs.push(input);
      const next = answers.shift() ?? { business: false, description: '' };
      return next instanceof AiTaskError ? Promise.reject(next) : Promise.resolve(next);
    }) as unknown as AiRuntime['runTask'],
  };
  return { runtime, inputs };
}

const sites: FakeSite[] = [];
async function site(routes: Parameters<typeof startFakeSite>[0]): Promise<FakeSite> {
  const started = await startFakeSite(routes);
  sites.push(started);
  return started;
}

afterAll(async () => {
  await Promise.all(sites.map((item) => item.close()));
});

describe('the robot’s page reader', () => {
  it('refuses a private address before any request', async () => {
    const target = await site({ '/': { body: homePage({}) } });
    const guarded = createPageFetcher({ publicOnly: true });
    const options = { userAgent: USER_AGENT, timeoutMs: 2_000, maxBytes: 10_000 };
    await expect(guarded(target.url, options)).resolves.toMatchObject({
      kind: 'failed',
      reason: 'refused',
    });
    const named = target.url.replace('127.0.0.1', 'localhost');
    await expect(guarded(named, options)).resolves.toMatchObject({
      kind: 'failed',
      reason: 'refused',
    });
    expect(target.requests).toEqual([]);
  });

  it('names itself, follows a few redirects, unpacks gzip and stops at the size and time limits', async () => {
    const target = await site({
      '/': { status: 301, headers: { location: '/home' } },
      '/home': { body: homePage({}), gzip: true },
      '/big': { body: 'x'.repeat(50_000) },
      '/slow': { body: 'late', delayMs: 2_000 },
      '/loop': { status: 302, headers: { location: '/loop' } },
      '/file': { body: '%PDF', headers: { 'content-type': 'application/pdf' } },
    });
    const options = { userAgent: USER_AGENT, timeoutMs: 500, maxBytes: 10_000 };
    const home = await local(target.url, options);
    expect(home).toMatchObject({ kind: 'answer', status: 200, truncated: false });
    expect(home.kind === 'answer' ? home.url.pathname : '').toBe('/home');
    expect(home.kind === 'answer' ? home.text : '').toContain('Fixture Roofing');
    expect(target.requests.every((request) => request.userAgent === USER_AGENT)).toBe(true);

    const big = await local(`${target.url}big`, options);
    expect(big).toMatchObject({ kind: 'answer', truncated: true });
    expect(big.kind === 'answer' ? big.text?.length : 0).toBe(10_000);
    await expect(local(`${target.url}slow`, options)).resolves.toMatchObject({
      kind: 'failed',
      reason: 'timeout',
    });
    await expect(local(`${target.url}loop`, options)).resolves.toMatchObject({
      kind: 'failed',
      reason: 'redirects',
    });
    const file = await local(`${target.url}file`, options);
    expect(file).toMatchObject({ kind: 'answer', status: 200 });
    expect(file.kind === 'answer' ? file.text : 'text').toBeUndefined();
    await expect(
      local(target.url, { ...options, allow: () => Promise.resolve(false) }),
    ).resolves.toMatchObject({ kind: 'blocked' });
  });
});

describe('one site check (phase 44 part 1)', () => {
  it('reads robots.txt first and never enters a site that forbids it', async () => {
    const closed = await site({
      '/robots.txt': {
        body: 'User-agent: ROIDealerSiteCheck\nDisallow: /\n\nUser-agent: *\nAllow: /\n',
        headers: { 'content-type': 'text/plain' },
      },
      '/': { body: homePage({}) },
    });
    await expect(checkSite(closed.url, YEAR, robot)).resolves.toEqual({
      findings: [],
      pages: [],
      blocked: true,
    });
    expect(closed.requests.map((request) => request.path)).toEqual(['/robots.txt']);

    const failing = await site({ '/robots.txt': { status: 503 }, '/': { body: homePage({}) } });
    await expect(checkSite(failing.url, YEAR, robot)).resolves.toMatchObject({ blocked: true });
    expect(failing.requests.map((request) => request.path)).toEqual(['/robots.txt']);
  });

  it('reads the home and contact pages and turns them into findings', async () => {
    const target = await site({
      '/': { body: homePage({ contactHref: '/contact#form' }) },
      '/contact': { body: CONTACT_PAGE },
    });
    const check = await checkSite(target.url, YEAR, robot);
    expect(target.requests.map((request) => request.path)).toEqual([
      '/robots.txt',
      '/',
      '/contact',
    ]);
    expect(check.blocked).toBe(false);
    expect(check.pages).toHaveLength(2);
    expect(check.findings).toEqual([
      { code: 'no_https' },
      { code: 'missing_alt', count: 1 },
      { code: 'unlabeled_inputs', count: 1 },
      { code: 'no_booking' },
      { code: 'outdated' },
      { code: 'no_click_to_call' },
    ]);
  });

  it('stays on the company’s site and counts a broken contact page', async () => {
    const other = await site({ '/': { body: homePage({}) } });
    const away = await site({ '/': { body: homePage({ contactHref: `${other.url}contact` }) } });
    const check = await checkSite(away.url, YEAR, robot);
    expect(check.pages).toHaveLength(1);
    expect(other.requests).toEqual([]);
    expect(check.findings).toContainEqual({ code: 'no_contact_form' });

    const broken = await site({ '/': { body: homePage({ contactHref: '/contact' }) } });
    const result = await checkSite(broken.url, YEAR, robot);
    expect(result.findings).toContainEqual({ code: 'broken_links', count: 1 });
  });

  it('calls a site that does not answer or fails unreachable, and a missing site no_site', async () => {
    const down = await site({});
    const url = down.url;
    await down.close();
    sites.splice(sites.indexOf(down), 1);
    await expect(checkSite(url, YEAR, robot)).resolves.toEqual({
      findings: [{ code: 'unreachable' }, { code: 'no_https' }],
      pages: [],
      blocked: false,
    });
    const failing = await site({ '/': { status: 500, body: 'error' } });
    await expect(checkSite(failing.url, YEAR, robot)).resolves.toMatchObject({
      findings: [{ code: 'unreachable' }, { code: 'no_https' }],
    });
    await expect(checkSite(undefined, YEAR, robot)).resolves.toEqual({
      findings: [{ code: 'no_site' }],
      pages: [],
      blocked: false,
    });
  });
});

describe('robot runs over the company base', () => {
  let test: TestDatabase;
  let db: Database;
  const { logger, records } = createCapturingLogger('worker');
  const at = toTimestamp(new Date(NOW));

  beforeAll(async () => {
    test = await createTestDatabase();
    db = test.database;
  });

  afterAll(async () => {
    await test.drop();
  });

  afterEach(() => {
    records.length = 0;
  });

  async function company(
    record: string,
    contact: { site?: string; email?: string },
  ): Promise<CompanyId> {
    const id = companyIdSchema.parse(uuidv7());
    await db.transaction(async (scope) => {
      const created = createCompany(
        {
          code: companyCode(await scope.repositories.companies.nextNumber()),
          niche: 'roofing',
          area: 'tampa-fl',
          source: 'manual',
          sourceRecord: record,
        },
        { id, actor: OWNER, at },
      );
      await scope.repositories.companies.insert(created);
      await scope.companies.saveContact(
        {
          companyId: id,
          business: `Fixture ${record}`,
          site: contact.site,
          email: contact.email,
          emailSource: contact.email === undefined ? undefined : 'open_data',
        },
        OWNER,
        at,
      );
    });
    return id;
  }

  const deps = () => ({ database: db, logger, now: () => NOW, ...robot });

  it('asks the owner for its access and checks nothing without it', async () => {
    const scheduler = createSiteRobot({
      ...deps(),
      ensureAccess: ensureAccessRequest,
      intervalMs: 60_000,
    });
    await scheduler.runOnce();
    expect((await db.repositories.principals.getByActor(SITE_ROBOT))?.status).toBe('pending');
    await expect(runSiteChecks(deps())).resolves.toEqual({
      status: 'skipped',
      reason: 'access_not_active',
    });
    const principal = await db.repositories.principals.getByActor(SITE_CHECK_ACCESS.actor);
    if (principal === undefined) throw new Error('no access request');
    await db.repositories.principals.update(
      approvePrincipal(principal, { actor: OWNER, at }),
      OWNER,
    );
  });

  it('records findings, marks companies checked and takes only published addresses', async () => {
    const good = await site({
      '/': { body: homePage({ contactHref: '/contact' }) },
      '/contact': { body: CONTACT_PAGE },
    });
    const refusing = await site({
      '/': { body: homePage({ extra: '<p>No solicitations, please.</p>' }) },
    });
    const closed = await site({
      '/robots.txt': {
        body: 'User-agent: *\nDisallow: /\n',
        headers: { 'content-type': 'text/plain' },
      },
    });
    const a = await company('robot-a', { site: good.url });
    const b = await company('robot-b', {});
    const c = await company('robot-c', { site: refusing.url, email: 'owner@refusing.example' });
    const d = await company('robot-d', { site: closed.url });

    await expect(runSiteChecks(deps())).resolves.toEqual({
      status: 'checked',
      checked: 4,
      sitesRead: 2,
      blocked: 1,
      emailsFound: 1,
      emailsDropped: 1,
      described: 0,
    });
    expect(await db.companies.lastCheck(a, OWNER)).toMatchObject({
      robotVersion: SITE_ROBOT_VERSION,
      pages: 2,
      findings: expect.arrayContaining([{ code: 'no_booking' }]) as unknown,
    });
    expect(await db.companies.lastCheck(b, OWNER)).toMatchObject({
      pages: 0,
      findings: [{ code: 'no_site' }],
    });
    expect(await db.companies.lastCheck(d, OWNER)).toMatchObject({ pages: 0, findings: [] });
    for (const id of [a, b, c, d]) {
      expect((await db.repositories.companies.getById(id))?.status).toBe('checked');
    }
    expect(await db.companies.contact(a, OWNER)).toMatchObject({
      email: 'info@a-site.example',
      emailSource: 'site',
    });
    expect((await db.companies.contact(c, OWNER))?.email).toBeUndefined();

    // Nothing is due again for 30 days.
    await expect(runSiteChecks(deps())).resolves.toMatchObject({ checked: 0 });
    // Logs carry counts only.
    expect(JSON.stringify(records)).not.toMatch(/127\.0\.0\.1|@|Fixture/);
  });

  it('reads a site shared by several companies once in 30 days', async () => {
    const shared = await site({ '/': { body: homePage({}) } });
    const first = await company('robot-chain-1', { site: shared.url });
    await expect(runSiteChecks(deps())).resolves.toMatchObject({ checked: 1, sitesRead: 1 });
    const before = shared.requests.length;
    const second = await company('robot-chain-2', { site: shared.url });
    await expect(runSiteChecks(deps())).resolves.toMatchObject({ checked: 1, sitesRead: 0 });
    expect(shared.requests.length).toBe(before);
    expect((await db.companies.lastCheck(second, OWNER))?.findings).toEqual(
      (await db.companies.lastCheck(first, OWNER))?.findings,
    );

    // Findings of an older robot keep its version: a letter must not name them (D-100).
    const old = await site({ '/': { body: homePage({}) } });
    const read = await company('robot-chain-3', { site: old.url });
    await db.companies.recordCheck(
      {
        companyId: read,
        checkedAt: toTimestamp(new Date()),
        robotVersion: '1.0',
        pages: 1,
        findings: [{ code: 'no_booking' }],
      },
      SITE_ROBOT,
    );
    const copy = await company('robot-chain-4', { site: old.url });
    await runSiteChecks(deps());
    expect(old.requests).toHaveLength(0);
    expect(await db.companies.lastCheck(copy, OWNER)).toMatchObject({
      robotVersion: '1.0',
      pages: 0,
      findings: [{ code: 'no_booking' }],
    });
  });

  it('describes the site of a company it can write to, from the page it has just read (D-077)', async () => {
    const withAddress = await site({
      '/': { body: homePage({ contactHref: '/contact' }) },
      '/contact': { body: CONTACT_PAGE },
    });
    const noAddress = await site({ '/': { body: homePage({}) } });
    const parked = await site({
      '/': { body: '<html><body><h1>This domain is for sale</h1></body></html>' },
    });
    const sloppy = await site({ '/': { body: homePage({}) } });
    const found = await company('describe-found', { site: withAddress.url });
    const silent = await company('describe-silent', { site: noAddress.url });
    const forSale = await company('describe-parked', {
      site: parked.url,
      email: 'office@parked.example',
    });
    const rejected = await company('describe-rejected', {
      site: sloppy.url,
      email: 'office@sloppy.example',
    });
    const ai = describer([
      {
        business: true,
        description: 'Roof repair and replacement in Tampa, with free inspections after storms.',
      },
      { business: false, description: '' },
      { business: true, description: 'Roofing company in Tampa; call (813) 555-0101 today.' },
    ]);

    await expect(runSiteChecks({ ...deps(), runtime: ai.runtime })).resolves.toMatchObject({
      checked: 4,
      emailsFound: 1,
      described: 3,
    });
    // The AI read the text of the page the robot had just fetched, without its phone numbers.
    expect(ai.inputs).toHaveLength(3);
    expect(ai.inputs[0]).toMatchObject({ niche: 'roofing' });
    expect(ai.inputs[0]?.text).toContain('Fixture Roofing');
    expect(ai.inputs[0]?.text).not.toContain('555-0101');
    expect(ai.inputs[1]?.text).toContain('This domain is for sale');
    // Each page once: no second reading for the description.
    expect(withAddress.requests.map((request) => request.path)).toEqual([
      '/robots.txt',
      '/',
      '/contact',
    ]);

    expect((await db.companies.contact(found, OWNER))?.description).toEqual({
      business: true,
      text: 'Roof repair and replacement in Tampa, with free inspections after storms.',
    });
    // No address to write to: no AI call, no description.
    expect((await db.companies.contact(silent, OWNER))?.description).toBeUndefined();
    expect((await db.companies.contact(forSale, OWNER))?.description).toEqual({
      business: false,
    });
    // A description with a phone number is dropped; the site still counts as a business site.
    expect((await db.companies.contact(rejected, OWNER))?.description).toEqual({ business: true });
    // Logs carry counts and codes, never the description.
    expect(JSON.stringify(records)).not.toMatch(/inspections|Roof repair/);

    // A person's change of the site clears the description; the same site keeps it.
    const contact = await db.companies.contact(found, OWNER);
    if (contact === undefined) throw new Error('no contact');
    await db.companies.saveContact({ ...contact, phone: '+18135550199' }, OWNER, at);
    expect((await db.companies.contact(found, OWNER))?.description).toMatchObject({
      business: true,
    });
    await db.companies.saveContact({ ...contact, site: 'https://new-site.example' }, OWNER, at);
    expect((await db.companies.contact(found, OWNER))?.description).toBeUndefined();
  });

  it('goes on checking without descriptions when the AI is out of budget', async () => {
    const first = await site({ '/': { body: homePage({}) } });
    const second = await site({ '/': { body: homePage({}) } });
    const one = await company('budget-1', { site: first.url, email: 'one@budget.example' });
    const two = await company('budget-2', { site: second.url, email: 'two@budget.example' });
    const ai = describer([new AiTaskError('budget', 'describe-site')]);
    await expect(runSiteChecks({ ...deps(), runtime: ai.runtime })).resolves.toMatchObject({
      checked: 2,
      sitesRead: 2,
      described: 0,
    });
    // After the budget error the run stopped asking the AI.
    expect(ai.inputs).toHaveLength(1);
    for (const id of [one, two]) {
      expect((await db.repositories.companies.getById(id))?.status).toBe('checked');
      expect((await db.companies.contact(id, OWNER))?.description).toBeUndefined();
    }
    expect(records.some((record) => record.message === 'site description skipped')).toBe(true);
  });

  it('drops the description of a site that stopped working', async () => {
    const closing = await site({ '/': { body: homePage({}) } });
    const id = await company('describe-gone', { site: closing.url, email: 'gone@closing.example' });
    const ai = describer([
      { business: true, description: 'Roof repair in Tampa for homes and small businesses.' },
    ]);
    await runSiteChecks({ ...deps(), runtime: ai.runtime });
    expect((await db.companies.contact(id, OWNER))?.description).toMatchObject({ business: true });

    await closing.close();
    sites.splice(sites.indexOf(closing), 1);
    const later = NOW + 31 * DAY_MS;
    await runSiteChecks({
      ...deps(),
      now: () => later,
      limit: 100,
      runtime: describer([]).runtime,
    });
    expect((await db.companies.lastCheck(id, OWNER))?.findings).toContainEqual({
      code: 'unreachable',
    });
    expect((await db.companies.contact(id, OWNER))?.description).toBeUndefined();
  });

  it('stops with the kill switch', async () => {
    const control = await db.repositories.systemControls.getById(AUTOMATION_CONTROL_ID);
    if (control === undefined) throw new Error('kill switch missing');
    const paused = pauseSystem(control, 'test', { actor: OWNER, at: toTimestamp(new Date()) });
    await db.repositories.systemControls.update(paused, OWNER);
    try {
      await expect(runSiteChecks(deps())).rejects.toMatchObject({ code: 'automation_paused' });
    } finally {
      await db.repositories.systemControls.update(
        resumeSystem(paused, { actor: OWNER, at: toTimestamp(new Date()) }),
        OWNER,
      );
    }
  });
});
