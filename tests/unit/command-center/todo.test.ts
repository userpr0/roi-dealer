import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OUTREACH_WRITER } from '@roi-dealer/agents';
import {
  DNS_CANARY,
  LETTER_DOMAINS,
  OFFLINE_TODO_PROBES,
  OUTREACH_WRITER_ACTOR,
  OWNER_MAIL_DOMAIN,
  OWNER_TODO_ITEMS,
  REPOSITORY_PAGE,
  runTodoChecks,
  SITE_PAGES,
  TODO_CHECKS,
  TODO_PREFIX,
  todoDigestLine,
  todoLines,
  todoView,
  type TodoCheck,
  type TodoCheckName,
  type TodoProbes,
} from '@roi-dealer/command-center';
import type { Database, TodoMark } from '@roi-dealer/database';
import { toTimestamp, type Actor } from '@roi-dealer/domain';
import { SITE_ROBOT } from '@roi-dealer/outreach';

/*
 * /todo (D-098): the owner's open items. The bot checks from outside what it can and never calls a
 * failed lookup done; the owner marks the rest. The keys are the same as in docs/OWNER_TODO.md.
 */

/** The place of an item in the list, as the owner sees it. */
const itemNumber = (key: string): string =>
  String(OWNER_TODO_ITEMS.findIndex((item) => item.key === key) + 1);

interface World {
  readonly domains: readonly string[];
  readonly mx: readonly string[];
  readonly txt: Readonly<Record<string, readonly string[]>>;
  readonly pages: Readonly<Record<string, number>>;
  readonly worker?: Readonly<Record<string, boolean | string[]>> | undefined;
  readonly active: readonly string[];
  readonly signature: boolean;
  readonly mailboxes: number;
  /** Mailboxes the system sends from and reads (ADR-0031). */
  readonly connected: number;
  /** Lookups that fail as if DNS or the network were down. */
  readonly broken?: readonly string[];
}

const NOTHING: World = {
  domains: [],
  mx: [],
  txt: {},
  pages: { [REPOSITORY_PAGE]: 200 },
  active: [],
  signature: false,
  mailboxes: 0,
  connected: 0,
};

const EVERYTHING: World = {
  domains: [...LETTER_DOMAINS],
  mx: ['smtp.google.com'],
  txt: {
    [OWNER_MAIL_DOMAIN]: ['google-site-verification=abc', 'v=spf1 include:_spf.google.com ~all'],
    [`_dmarc.${OWNER_MAIL_DOMAIN}`]: ['v=DMARC1; p=none; rua=mailto:me@aizonehq.com'],
    [`google._domainkey.${OWNER_MAIL_DOMAIN}`]: ['v=DKIM1; k=rsa; p=MIIBIjANBgkqhkiG9w0BAQEFAAOC'],
  },
  pages: Object.fromEntries([
    ...SITE_PAGES.map((page) => [page.url, 200] as const),
    [REPOSITORY_PAGE, 404] as const,
  ]),
  worker: { ai: ['anthropic'], ai_free: true, site_robot: true, mailboxes: true },
  active: [SITE_ROBOT.id, OUTREACH_WRITER_ACTOR.id],
  signature: true,
  mailboxes: 1,
  connected: 1,
};

function fail(name: string, world: World): void {
  if (world.broken?.includes(name) === true) {
    throw Object.assign(new Error('DNS down'), { code: 'ETIMEOUT' });
  }
}

function probes(world: World): TodoProbes {
  return {
    nameServers: (domain) => {
      fail(domain, world);
      return Promise.resolve(
        domain === DNS_CANARY || world.domains.includes(domain) ? ['gwen.ns.cloudflare.com'] : [],
      );
    },
    mailServers: (domain) => {
      fail(`mx:${domain}`, world);
      return Promise.resolve(domain === OWNER_MAIL_DOMAIN ? world.mx : []);
    },
    texts: (name) => {
      fail(name, world);
      return Promise.resolve(world.txt[name] ?? []);
    },
    pageStatus: (url) => {
      fail(url, world);
      return Promise.resolve(world.pages[url] ?? 0);
    },
  };
}

function database(world: World): Pick<Database, 'services' | 'repositories' | 'todo'> {
  return {
    services: {
      heartbeats: () =>
        Promise.resolve(
          world.worker === undefined
            ? []
            : [
                {
                  service: 'worker',
                  version: '1',
                  startedAt: toTimestamp(new Date(0)),
                  seenAt: toTimestamp(new Date(0)),
                  setup: world.worker,
                },
              ],
        ),
    },
    repositories: {
      principals: {
        getByActor: (actor: Actor) =>
          Promise.resolve(world.active.includes(actor.id) ? { status: 'active' } : undefined),
      },
    },
    todo: {
      ownerSetup: () =>
        Promise.resolve({
          signature: world.signature,
          activeMailboxes: world.mailboxes,
          connectedMailboxes: world.connected,
        }),
    },
  } as unknown as Pick<Database, 'services' | 'repositories' | 'todo'>;
}

const check = (world: World) => runTodoChecks({ database: database(world), probes: probes(world) });
const state = (checks: ReadonlyMap<TodoCheckName, TodoCheck>, name: TodoCheckName) =>
  checks.get(name)?.state;
const NO_MARKS: ReadonlyMap<string, TodoMark> = new Map();
const AT = toTimestamp(new Date('2026-12-24T10:00:00.000Z'));

describe('the checks of /todo (D-098)', () => {
  it('sees nothing done on an empty world, and everything done when it is', async () => {
    const empty = await check(NOTHING);
    for (const name of TODO_CHECKS) expect(state(empty, name)).not.toBe('done');
    expect(empty.get('letter_domains')).toEqual({ state: 'open', detail: 'куплено 0 из 4' });
    expect(empty.get('workspace')).toEqual({ state: 'open', detail: 'у tryaizone.com нет почты' });
    expect(empty.get('mail_records')).toEqual({
      state: 'open',
      detail: 'SPF ❌ · DMARC ❌ · DKIM ❌',
    });
    expect(empty.get('repo_private')).toEqual({ state: 'open', detail: 'репозиторий открыт всем' });
    expect(empty.get('gemini_free')).toEqual({ state: 'unknown', detail: 'worker не отмечался' });
    expect(empty.get('robot')).toEqual({
      state: 'open',
      detail: 'адрес ❓ · робот ❌ · черновики ❌',
    });

    const full = await check(EVERYTHING);
    for (const name of TODO_CHECKS) expect(state(full, name)).toBe('done');
  });

  it('counts the bought letter domains and names them', async () => {
    const checks = await check({ ...NOTHING, domains: ['aizonehq.com', 'tryaizone.com'] });
    expect(checks.get('letter_domains')).toEqual({
      state: 'open',
      detail: 'куплено 2 из 4: aizonehq.com, tryaizone.com',
    });
  });

  it('takes only Google mail as the Workspace mailbox and needs all three records', async () => {
    const elsewhere = await check({ ...NOTHING, mx: ['route1.mx.cloudflare.net'] });
    expect(elsewhere.get('workspace')).toEqual({
      state: 'open',
      detail: 'почта tryaizone.com не у Google',
    });
    expect(state(await check({ ...NOTHING, mx: ['aspmx.l.google.com'] }), 'workspace')).toBe(
      'done',
    );
    const noDkim = await check({
      ...EVERYTHING,
      txt: { ...EVERYTHING.txt, [`google._domainkey.${OWNER_MAIL_DOMAIN}`]: [] },
    });
    expect(noDkim.get('mail_records')).toEqual({
      state: 'open',
      detail: 'SPF ✅ · DMARC ✅ · DKIM ❌',
    });
    const cloudflareSpf = await check({
      ...EVERYTHING,
      txt: {
        ...EVERYTHING.txt,
        [OWNER_MAIL_DOMAIN]: ['v=spf1 include:_spf.mx.cloudflare.net ~all'],
      },
    });
    expect(cloudflareSpf.get('mail_records')?.detail).toBe('SPF ❌ · DMARC ✅ · DKIM ✅');
  });

  it('never calls a failed lookup done', async () => {
    const down = await check({
      ...EVERYTHING,
      broken: [
        ...LETTER_DOMAINS.slice(2),
        `mx:${OWNER_MAIL_DOMAIN}`,
        `_dmarc.${OWNER_MAIL_DOMAIN}`,
        SITE_PAGES[1].url,
        REPOSITORY_PAGE,
      ],
    });
    expect(down.get('letter_domains')).toEqual({
      state: 'unknown',
      detail: 'куплено 2 из 4: aizonehq.com, tryaizone.com, не проверено 2',
    });
    expect(down.get('workspace')).toEqual({ state: 'unknown', detail: 'не удалось проверить' });
    expect(down.get('mail_records')).toEqual({
      state: 'unknown',
      detail: 'SPF ✅ · DMARC ❓ · DKIM ✅',
    });
    expect(down.get('site')).toEqual({ state: 'unknown', detail: 'aizone.pro ✅ · www ❓' });
    expect(state(down, 'repo_private')).toBe('unknown');

    // A known «not done» part outweighs an unknown one.
    const partly = await check({
      ...NOTHING,
      domains: ['aizonehq.com'],
      broken: ['tryaizone.com'],
    });
    expect(state(partly, 'letter_domains')).toBe('open');
  });

  it('reads the site, the repository and the worker as they answer', async () => {
    const site = await check({ ...NOTHING, pages: { [SITE_PAGES[0].url]: 200 } });
    expect(site.get('site')).toEqual({ state: 'open', detail: 'aizone.pro ✅ · www ❌' });
    const limited = await check({ ...NOTHING, pages: { [REPOSITORY_PAGE]: 429 } });
    expect(limited.get('repo_private')).toEqual({
      state: 'unknown',
      detail: 'GitHub ответил 429',
    });
    const worker = await check({ ...NOTHING, worker: { ai_free: false, site_robot: true } });
    expect(worker.get('gemini_free')).toEqual({ state: 'open', detail: 'ключа нет в worker' });
    expect(worker.get('robot')?.detail).toBe('адрес ✅ · робот ❌ · черновики ❌');
    const half = await check({ ...NOTHING, signature: true });
    expect(half.get('letters_setup')).toEqual({ state: 'open', detail: 'подпись ✅ · ящик ❌' });
  });

  it('knows nothing from DNS when even the canary domain does not resolve', async () => {
    const broken = await check({ ...EVERYTHING, broken: [DNS_CANARY] });
    for (const name of ['letter_domains', 'workspace', 'mail_records'] as const) {
      expect(broken.get(name)).toEqual({ state: 'unknown', detail: 'DNS не отвечает' });
    }
    // An empty answer for the canary is the same: a resolver that finds nothing.
    const empty = await runTodoChecks({
      database: database(NOTHING),
      probes: { ...probes(NOTHING), nameServers: () => Promise.resolve([]) },
    });
    expect(empty.get('letter_domains')).toEqual({ state: 'unknown', detail: 'DNS не отвечает' });
    expect(state(empty, 'site')).toBe('open');
  });

  it('answers «could not check» for every outside check when it has no lookups', async () => {
    const offline = await runTodoChecks({
      database: database(EVERYTHING),
      probes: OFFLINE_TODO_PROBES,
    });
    for (const name of ['letter_domains', 'workspace', 'site', 'repo_private'] as const) {
      expect(state(offline, name)).toBe('unknown');
    }
    expect(offline.get('mail_records')?.detail).toBe('DNS не отвечает');
    // What the database knows needs no lookups.
    expect(state(offline, 'letters_setup')).toBe('done');
    expect(state(offline, 'gemini_free')).toBe('done');
  });

  it('checks the outreach writer the agents package runs', () => {
    expect(OUTREACH_WRITER_ACTOR).toEqual(OUTREACH_WRITER);
  });
});

describe('the list of /todo (D-098)', () => {
  it('takes the owner’s latest mark for the items the bot cannot check', async () => {
    const checks = await check(NOTHING);
    const marks = new Map<string, TodoMark>([
      ['payoneer', { done: true, markedAt: AT }],
      ['lawyer', { done: false, markedAt: AT }],
    ]);
    const lines = todoLines(checks, marks);
    expect(lines.find((line) => line.item.key === 'payoneer')).toMatchObject({
      state: 'done',
      markedAt: AT,
    });
    expect(lines.find((line) => line.item.key === 'lawyer')?.state).toBe('open');
    // A mark never changes an item the bot checks.
    const marked = todoLines(checks, new Map([['site', { done: true, markedAt: AT }]]));
    expect(marked.find((line) => line.item.key === 'site')?.state).toBe('open');
  });

  it('shows what waits for another item and offers the items that can be done now', async () => {
    const lines = todoLines(await check(NOTHING), NO_MARKS);
    const workspace = lines.find((line) => line.item.key === 'workspace');
    expect(workspace?.waitingFor.map((item) => item.key)).toEqual(['letter-domains']);
    const digest = todoDigestLine(lines);
    expect(digest).toBe(
      `📌 Ваши дела: открыто ${String(lines.length)} · сейчас: 1. Домены писем; 3. PUBLIC_API_URL и 2 доступа; 4. Cloudflare к Claude → /todo`,
    );

    const bought = todoLines(await check({ ...NOTHING, domains: [...LETTER_DOMAINS] }), NO_MARKS);
    expect(bought.find((line) => line.item.key === 'workspace')?.waitingFor).toEqual([]);
    expect(todoDigestLine(bought)).toContain(
      'сейчас: 2. Google Workspace; 3. PUBLIC_API_URL и 2 доступа; 4. Cloudflare к Claude',
    );
  });

  it('does not offer an item that waits for someone else', async () => {
    const marks = new Map(
      OWNER_TODO_ITEMS.filter((item) => item.check === undefined && item.waits === undefined).map(
        (item) => [item.key, { done: true, markedAt: AT }] as const,
      ),
    );
    const lines = todoLines(
      await check({ ...EVERYTHING, pages: { [REPOSITORY_PAGE]: 200 } }),
      marks,
    );
    const open = lines.filter((line) => line.state !== 'done');
    expect(open.map((line) => line.item.key)).toEqual(['site', 'repo-private']);
    expect(todoDigestLine(lines)).toBe(
      '📌 Ваши дела: открыто 2 · сейчас: 5. Сайт aizone.pro → /todo',
    );
    expect(todoView(lines).text).toContain(`${itemNumber('repo-private')}. ⏳ Сделать репозиторий`);
    expect(todoView(lines).text).toContain('ждёт: сначала Claude переносит');
  });

  it('says so when everything is done', async () => {
    const marks = new Map(
      OWNER_TODO_ITEMS.filter((item) => item.check === undefined).map(
        (item) => [item.key, { done: true, markedAt: AT }] as const,
      ),
    );
    const lines = todoLines(await check(EVERYTHING), marks);
    expect(todoDigestLine(lines)).toBe('📌 Ваших открытых дел нет.');
    const view = todoView(lines);
    expect(view.text).toContain('📌 Ваши дела: все сделаны.');
    expect(view.text).toContain(`${itemNumber('payoneer')}. Payoneer — отмечено 24.12`);
    expect(view.text).toContain('1. Домены писем — проверено ботом');
    expect(view.keyboard.flat().every((button) => button.text.startsWith('↩️'))).toBe(true);
  });

  it('fits one Telegram message and keeps every button within 64 bytes', async () => {
    const lines = todoLines(await check(NOTHING), NO_MARKS);
    const view = todoView(lines);
    expect(view.text.length).toBeLessThanOrEqual(4_096);
    expect(view.text).toContain('2. ⏳ Google Workspace');
    expect(view.text).toContain('после: п. 1');
    const [first] = lines;
    if (first === undefined) throw new Error('no items');
    const waiting = { ...first, item: { ...first.item, waits: 'ответ сервиса' } };
    expect(todoView([waiting]).text).toContain('ждёт: ответ сервиса');
    const buttons = view.keyboard.flat();
    expect(buttons.map((button) => button.text)).toEqual(
      OWNER_TODO_ITEMS.filter((item) => item.check === undefined).map((item) => `✅ ${item.short}`),
    );
    for (const button of buttons) {
      const data = button.callback_data ?? '';
      expect(data.startsWith(`${TODO_PREFIX}:d:`)).toBe(true);
      expect(Buffer.byteLength(data)).toBeLessThanOrEqual(64);
    }
  });

  it('has unique keys that fit the database check', () => {
    const keys = OWNER_TODO_ITEMS.map((item) => item.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    for (const key of keys) expect(key.length).toBeLessThanOrEqual(40);
    for (const item of OWNER_TODO_ITEMS) {
      for (const before of item.after ?? []) expect(keys).toContain(before);
    }
  });

  it('holds the same items as docs/OWNER_TODO.md', () => {
    const doc = readFileSync(join(process.cwd(), 'docs', 'OWNER_TODO.md'), 'utf8');
    const section = doc.split('\n## ')[1] ?? '';
    expect(section.startsWith('Владелец')).toBe(true);
    const rows = section.split('\n').filter((line) => line.startsWith('|'));
    const header = (rows[0] ?? '').split('|').map((cell) => cell.trim());
    const column = header.indexOf('В боте');
    expect(column).toBeGreaterThan(0);
    const keys = rows
      .slice(2)
      .map((row) => /`([a-z0-9-]+)`/.exec(row.split('|')[column] ?? '')?.[1])
      .filter((key) => key !== undefined);
    expect(keys).toEqual(OWNER_TODO_ITEMS.map((item) => item.key));
  });
});
