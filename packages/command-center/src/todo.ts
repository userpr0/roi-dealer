import { randomBytes } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import type { Database, TodoMark } from '@roi-dealer/database';
import { timestampMs, type Actor, type Timestamp } from '@roi-dealer/domain';
import { SITE_ROBOT } from '@roi-dealer/outreach';
import {
  callbackButton,
  type CallbackContext,
  type CommandContext,
  type InlineKeyboardButton,
} from '@roi-dealer/telegram';
import { nextThingButton } from './day-button.js';
import { CONFIRMATION_TTL_MS } from './kill-switch.js';
import { formatKyivDate } from './kyiv-time.js';
import type { ChatMessage } from './letter-variants.js';

/*
 * /todo (D-098): the owner's open items — the same list as docs/OWNER_TODO.md, whose keys a test
 * keeps equal to these. The bot checks from outside what it can: the letter domains, the mail
 * records, the site, the robot's accesses, the free Gemini key, the signature and the mailbox, its
 * connection to the system and whether the repository is closed. The owner marks the rest with a button: confirmation, then one
 * owner command. The morning digest names the open items that can be done now.
 */

export const TODO_PREFIX = 'td';
const MAX_PENDING = 20;

export const TODO_CHECKS = [
  'letter_domains',
  'workspace',
  'mail_records',
  'robot',
  'site',
  'letters_setup',
  'gmail',
  'repo_private',
  'gemini_free',
] as const;
export type TodoCheckName = (typeof TODO_CHECKS)[number];

export interface OwnerTodoItem {
  /** Also the key of the item in docs/OWNER_TODO.md. */
  readonly key: string;
  /** For the digest and the buttons. */
  readonly short: string;
  readonly title: string;
  /** What waits for it. */
  readonly blocks: string;
  /** The day it was asked (`YYYY-MM-DD`). */
  readonly since?: string;
  /** How the bot checks it itself; without a check the owner marks it. */
  readonly check?: TodoCheckName;
  /** Items to be done first. */
  readonly after?: readonly string[];
  /** What else it waits for. */
  readonly waits?: string;
}

/** In order of importance; the same order as docs/OWNER_TODO.md. */
export const OWNER_TODO_ITEMS: readonly OwnerTodoItem[] = [
  {
    key: 'letter-domains',
    short: 'Домены писем',
    title:
      'Купить 4 домена писем: aizonehq.com, tryaizone.com, meetaizone.com, aizoneteam.com (D-101)',
    blocks: 'ящик, прогрев, все письма',
    since: '2026-12-22',
    check: 'letter_domains',
  },
  {
    key: 'workspace',
    short: 'Google Workspace',
    title:
      'Google Workspace: новый отдельный аккаунт (не личный Gmail), ящик на tryaizone.com, тариф Starter (docs/deploy/letters-mail.md, шаг 2)',
    blocks: 'прогрев',
    since: '2026-12-21',
    check: 'workspace',
    after: ['letter-domains'],
  },
  {
    key: 'worker-robot',
    short: 'PUBLIC_API_URL и 2 доступа',
    title:
      'В /decisions одобрить «Черновики писем компаниям» и «Робот проверки сайтов»; если адреса нет — Railway → worker → PUBLIC_API_URL',
    blocks: 'проверки сайтов и черновики писем',
    since: '2026-12-18',
    check: 'robot',
  },
  {
    key: 'cloudflare-claude',
    short: 'Cloudflare к Claude',
    title:
      'Cloudflare к Claude: подключён, но без права на домены — переподключить с правами Zone, DNS, Pages и Redirect: claude.ai/customize/connectors (docs/deploy/aizone-site.md)',
    blocks: 'записи почты и домен сайта — руками',
    since: '2026-12-29',
  },
  {
    key: 'site',
    short: 'Сайт aizone.pro',
    title:
      'Сайт aizone.pro: подключить GitHub в Cloudflare Pages, проект aizone-site, домены aizone.pro и www (docs/deploy/aizone-site.md)',
    blocks: 'сайт не открывается; заявки в гранты',
    since: '2026-12-22',
    check: 'site',
  },
  {
    key: 'mail-records',
    short: 'Записи почты',
    title:
      'Записи почты: DKIM для tryaizone.com — имя записи ровно google._domainkey, потом Start authentication в Google; остальные домены — Claude через Cloudflare или файлы docs/deploy/dns; потом Postmaster Tools',
    blocks: 'письма уйдут в спам',
    since: '2026-12-21',
    check: 'mail_records',
    after: ['workspace'],
  },
  {
    key: 'letters-setup',
    short: 'Подпись и ящик в боте',
    title:
      'В боте: /signature и /mailbox add; для подписи — почтовый адрес ФОП или виртуальный ящик в США',
    blocks: 'первые черновики писем',
    since: '2026-12-22',
    check: 'letters_setup',
    after: ['workspace'],
  },
  {
    key: 'backups',
    short: 'Копии базы',
    title:
      'Копии базы: на тарифе Railway Hobby их нет. Railway Pro ($20 в месяц) → Postgres → Backups → Daily, или переезд на Hetzner (docs/deploy/START.md, шаг 3)',
    blocks: 'сбой сотрёт клиентов, письма и деньги',
    since: '2026-12-30',
  },
  {
    key: 'upwork',
    short: 'Upwork',
    title:
      'Upwork: профиль — до 2 января, на следующий день — подключить к Claude и первая заявка вместе (docs/sales/upwork.md)',
    blocks: 'вторая дорога к клиентам (D-100)',
    since: '2026-12-29',
  },
  {
    key: 'first-works',
    short: 'Знакомые с бизнесом',
    title:
      '4 января — написать 5 знакомым с бизнесом: сайт или правки за право показать работу (D-100)',
    blocks: 'примеры работ для сайта и Upwork',
    since: '2026-12-29',
  },
  {
    key: 'lawyer',
    short: 'Юрист',
    title:
      'Юрист: до 31 декабря отправить задание (docs/legal/lawyer-brief.md) — договор с клиентом и заказ, договор с продавцом-ФОП, соглашение о данных',
    blocks: 'первая сделка и ваш человек',
    since: '2026-12-22',
  },
  {
    key: 'payoneer',
    short: 'Payoneer',
    title: 'Payoneer: выставить себе счёт на $20 и посмотреть, что видит клиент',
    blocks: 'оплата первых клиентов',
    since: '2026-12-16',
  },
  {
    key: 'accountant',
    short: 'Бухгалтер',
    title:
      'Бухгалтер: отправить вопросы (docs/legal/accountant-questions.md) — налоги ФОП, учёт Payoneer, выплаты команде',
    blocks: 'первые деньги',
    since: '2026-12-16',
  },
  {
    key: 'first-team',
    short: 'Ваш человек',
    title:
      'Ваш человек: написать Claude, что он возьмёт — письма или заказы — и с какого дня; пока оператор — вы (D-103)',
    blocks: 'договор, ящики, доступ и курс для него',
    since: '2026-12-29',
  },
  {
    key: 'answers',
    short: 'Ответы Claude',
    title:
      'Ответить Claude: «одна цена» — первая работа $149 всем (docs/SYSTEM_REVIEW.md); «да ключи» — ключи из пульта (ADR-0034); «да соцсети» — 5 соцсетей персонажа (D-099)',
    blocks: 'цена в ответах клиентам, ключи из пульта, AI-персонаж',
    since: '2026-12-29',
  },
  {
    key: 'google-cloud',
    short: 'Google Cloud',
    title:
      'Google Cloud: свой проект и два значения в Railway, 15 минут (docs/deploy/gmail-api.md); потом в боте /mailbox → «🔗 Подключить»',
    blocks: 'письма копируете руками, ответы ищете в Gmail',
    since: '2026-12-29',
    check: 'gmail',
    after: ['letters-setup'],
  },
  {
    key: 'repo-private',
    short: 'Закрыть репозиторий',
    title: 'Сделать репозиторий закрытым (D-084)',
    blocks: 'стратегия, сетка и бюджет видны всем',
    since: '2026-12-16',
    check: 'repo_private',
    waits: 'сначала Claude переносит «Пульт» с GitHub в Cloudflare',
  },
  {
    key: 'census-key',
    short: 'Ключ Census',
    title: 'Ключ Census API',
    blocks: 'портреты городов',
    since: '2026-12-16',
  },
  {
    key: 'gemini-free',
    short: 'Ключ Gemini',
    title: 'GEMINIFREE_API_KEY в worker',
    blocks: 'бесплатные вызовы Gemini',
    check: 'gemini_free',
  },
  {
    key: 'hub-move',
    short: 'Хаб на свой домен',
    title: 'Хаб с roidealer.com — на свой домен (D-093)',
    blocks: 'ничего срочного, клиенты видят aizone.pro',
    since: '2026-12-22',
  },
  {
    key: 'hetzner',
    short: 'Hetzner',
    title: 'Переезд на Hetzner',
    blocks: 'ночные копии базы; до марта не срочно',
    since: '2026-12-12',
  },
];

/** The letter domains (D-097, D-101): the owner's, two of the first person the owner brings, the second's. */
export const LETTER_DOMAINS = [
  'aizonehq.com',
  'tryaizone.com',
  'meetaizone.com',
  'aizoneteam.com',
] as const;
/** The domain of the owner's mailbox (D-120). */
export const OWNER_MAIL_DOMAIN = 'tryaizone.com';
/** The agency site (D-094, D-096). */
export const SITE_PAGES = [
  { label: 'aizone.pro', url: 'https://aizone.pro/' },
  { label: 'www', url: 'https://www.aizone.pro/' },
] as const;
/** Anyone may open the page of a public repository; a closed one answers 404 (D-084). */
export const REPOSITORY_PAGE = 'https://github.com/userpr0/roi-dealer';
/** A domain that always has name servers: when even it shows none, DNS itself is broken. */
export const DNS_CANARY = 'google.com';
/** The outreach writer agent (`OUTREACH_WRITER` of @roi-dealer/agents). */
export const OUTREACH_WRITER_ACTOR: Actor = { type: 'agent', id: 'outreach-writer' };

export type TodoState = 'done' | 'open' | 'unknown';

export interface TodoCheck {
  readonly state: TodoState;
  /** What the check saw, in a few words. */
  readonly detail?: string | undefined;
}

/** Lookups of the checks; tests pass local fakes. */
export interface TodoProbes {
  /** Name servers of a domain; empty when the domain does not exist. Throws when DNS fails. */
  readonly nameServers: (domain: string) => Promise<readonly string[]>;
  /** Mail servers of a domain, lower case; empty when it has none. */
  readonly mailServers: (domain: string) => Promise<readonly string[]>;
  /** TXT records of a name; empty when it has none. */
  readonly texts: (name: string) => Promise<readonly string[]>;
  /** The HTTP status of a page after redirects; 0 when its name does not resolve. */
  readonly pageStatus: (url: string) => Promise<number>;
}

/** No lookups: every outside check answers «could not check». For a command center given none. */
export const OFFLINE_TODO_PROBES: TodoProbes = {
  nameServers: () => Promise.reject(new Error('todo lookups are off')),
  mailServers: () => Promise.reject(new Error('todo lookups are off')),
  texts: () => Promise.reject(new Error('todo lookups are off')),
  pageStatus: () => Promise.reject(new Error('todo lookups are off')),
};

const LOOKUPS_FRESH_MS = 5 * 60_000;

/**
 * The same lookups, each asked anew only after five minutes: /day opens many times an hour. A
 * failed one is asked again at once.
 */
export function recentTodoProbes(probes: TodoProbes, nowMs: () => number): TodoProbes {
  function remember<T>(lookup: (name: string) => Promise<T>): (name: string) => Promise<T> {
    const answers = new Map<string, { readonly atMs: number; readonly answer: Promise<T> }>();
    return (name) => {
      const known = answers.get(name);
      if (known !== undefined && nowMs() - known.atMs < LOOKUPS_FRESH_MS) return known.answer;
      const answer = lookup(name);
      answers.set(name, { atMs: nowMs(), answer });
      answer.catch(() => answers.delete(name));
      return answer;
    };
  }
  return {
    nameServers: remember(probes.nameServers),
    mailServers: remember(probes.mailServers),
    texts: remember(probes.texts),
    pageStatus: remember(probes.pageStatus),
  };
}

const DNS_TIMEOUT_MS = 3_000;
const PAGE_TIMEOUT_MS = 8_000;
/** Answers that mean the name does not exist or has no such records. */
const NOT_FOUND_CODES = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN']);

function errorCode(error: unknown, depth = 0): string | undefined {
  if (depth > 3 || typeof error !== 'object' || error === null) return undefined;
  const { code, cause } = error as { code?: unknown; cause?: unknown };
  return typeof code === 'string' ? code : errorCode(cause, depth + 1);
}

async function orEmpty<T>(lookup: () => Promise<T[]>): Promise<T[]> {
  try {
    return await lookup();
  } catch (error) {
    if (NOT_FOUND_CODES.has(errorCode(error) ?? '')) return [];
    throw error;
  }
}

/** Real DNS and HTTPS lookups. Only the fixed names and pages above are ever asked. */
export function systemTodoProbes(): TodoProbes {
  const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 2 });
  return {
    nameServers: (domain) => orEmpty(() => resolver.resolveNs(domain)),
    mailServers: async (domain) =>
      (await orEmpty(() => resolver.resolveMx(domain))).map((record) =>
        record.exchange.toLowerCase(),
      ),
    texts: async (name) =>
      (await orEmpty(() => resolver.resolveTxt(name))).map((chunks) => chunks.join('')),
    pageStatus: async (url) => {
      try {
        const response = await fetch(url, {
          method: 'HEAD',
          redirect: 'follow',
          signal: AbortSignal.timeout(PAGE_TIMEOUT_MS),
        });
        return response.status;
      } catch (error) {
        if (NOT_FOUND_CODES.has(errorCode(error) ?? '')) return 0;
        throw error;
      }
    },
  };
}

const UNKNOWN: TodoCheck = { state: 'unknown', detail: 'не удалось проверить' };
const NO_DNS: TodoCheck = { state: 'unknown', detail: 'DNS не отвечает' };

function parts(entries: readonly (readonly [string, boolean | undefined])[]): TodoCheck {
  const detail = entries
    .map(([label, ok]) => `${label} ${ok === undefined ? '❓' : ok ? '✅' : '❌'}`)
    .join(' · ');
  if (entries.some(([, ok]) => ok === false)) return { state: 'open', detail };
  if (entries.some(([, ok]) => ok === undefined)) return { state: 'unknown', detail };
  return { state: 'done', detail };
}

/** The lookup's answer, or undefined when it fails — even when it throws before its promise. */
async function settled<T>(lookup: () => Promise<T>): Promise<T | undefined> {
  try {
    return await lookup();
  } catch {
    return undefined;
  }
}

const isGoogleMail = (host: string): boolean =>
  host === 'smtp.google.com' || host.endsWith('.google.com') || host.endsWith('.googlemail.com');
const pageUp = (status: number | undefined): boolean | undefined =>
  status === undefined ? undefined : status >= 200 && status < 300;

/** Runs every check; a failed lookup makes its check `unknown`, never `done`. */
export async function runTodoChecks(deps: {
  readonly database: Pick<Database, 'services' | 'repositories' | 'todo'>;
  readonly probes: TodoProbes;
}): Promise<ReadonlyMap<TodoCheckName, TodoCheck>> {
  const { database, probes } = deps;
  const worker = settled(() =>
    database.services
      .heartbeats()
      .then((beats) => beats.find((beat) => beat.service === 'worker')?.setup),
  );
  // A broken resolver says «no such domain» about everything: then the DNS checks know nothing.
  const dns = settled(() => probes.nameServers(DNS_CANARY)).then(
    (servers) => servers !== undefined && servers.length > 0,
  );

  const checks: Record<TodoCheckName, () => Promise<TodoCheck>> = {
    letter_domains: async () => {
      if (!(await dns)) return NO_DNS;
      const found = await Promise.all(
        LETTER_DOMAINS.map((domain) => settled(() => probes.nameServers(domain))),
      );
      const bought = LETTER_DOMAINS.filter((_, index) => (found[index]?.length ?? 0) > 0);
      const unknown = found.filter((servers) => servers === undefined).length;
      const detail = `куплено ${String(bought.length)} из ${String(LETTER_DOMAINS.length)}${
        bought.length > 0 && bought.length < LETTER_DOMAINS.length ? `: ${bought.join(', ')}` : ''
      }`;
      if (bought.length === LETTER_DOMAINS.length) return { state: 'done', detail };
      if (unknown > 0 && bought.length + unknown === LETTER_DOMAINS.length) {
        return { state: 'unknown', detail: `${detail}, не проверено ${String(unknown)}` };
      }
      return { state: 'open', detail };
    },
    workspace: async () => {
      if (!(await dns)) return NO_DNS;
      const servers = await probes.mailServers(OWNER_MAIL_DOMAIN);
      if (servers.some(isGoogleMail)) return { state: 'done' };
      return {
        state: 'open',
        detail:
          servers.length === 0
            ? `у ${OWNER_MAIL_DOMAIN} нет почты`
            : `почта ${OWNER_MAIL_DOMAIN} не у Google`,
      };
    },
    mail_records: async () => {
      if (!(await dns)) return NO_DNS;
      const [spf, dmarc, dkim] = await Promise.all([
        settled(() => probes.texts(OWNER_MAIL_DOMAIN)),
        settled(() => probes.texts(`_dmarc.${OWNER_MAIL_DOMAIN}`)),
        settled(() => probes.texts(`google._domainkey.${OWNER_MAIL_DOMAIN}`)),
      ]);
      return parts([
        [
          'SPF',
          spf?.some(
            (text) => /^v=spf1\b/i.test(text) && /\binclude:_spf\.google\.com\b/i.test(text),
          ),
        ],
        ['DMARC', dmarc?.some((text) => /^v=DMARC1\b/i.test(text))],
        [
          'DKIM',
          dkim?.some((text) => /^v=DKIM1\b/i.test(text) || /(^|;)\s*p=[\w+/]{20}/.test(text)),
        ],
      ]);
    },
    robot: async () => {
      const [setup, robot, writer] = await Promise.all([
        worker,
        settled(() => database.repositories.principals.getByActor(SITE_ROBOT)),
        settled(() => database.repositories.principals.getByActor(OUTREACH_WRITER_ACTOR)),
      ]);
      return parts([
        ['адрес', setup === undefined ? undefined : setup['site_robot'] === true],
        ['робот', robot?.status === 'active'],
        ['черновики', writer?.status === 'active'],
      ]);
    },
    site: async () => {
      const statuses = await Promise.all(
        SITE_PAGES.map((page) => settled(() => probes.pageStatus(page.url))),
      );
      return parts(SITE_PAGES.map((page, index) => [page.label, pageUp(statuses[index])]));
    },
    letters_setup: async () => {
      const setup = await database.todo.ownerSetup();
      return parts([
        ['подпись', setup.signature],
        ['ящик', setup.activeMailboxes > 0],
      ]);
    },
    gmail: async () => {
      const [setup, mailboxes] = await Promise.all([worker, database.todo.ownerSetup()]);
      return parts([
        ['проект', setup === undefined ? undefined : setup['mailboxes'] === true],
        ['ящик подключён', mailboxes.connectedMailboxes > 0],
      ]);
    },
    repo_private: async () => {
      const status = await probes.pageStatus(REPOSITORY_PAGE);
      if (status === 404) return { state: 'done' };
      if (status >= 200 && status < 300)
        return { state: 'open', detail: 'репозиторий открыт всем' };
      return { state: 'unknown', detail: `GitHub ответил ${String(status)}` };
    },
    gemini_free: async () => {
      const setup = await worker;
      if (setup === undefined) return { state: 'unknown', detail: 'worker не отмечался' };
      return setup['ai_free'] === true
        ? { state: 'done' }
        : { state: 'open', detail: 'ключа нет в worker' };
    },
  };

  const results = await Promise.all(
    TODO_CHECKS.map(
      async (name) => [name, (await settled(() => checks[name]())) ?? UNKNOWN] as const,
    ),
  );
  return new Map(results);
}

export interface TodoLine {
  readonly item: OwnerTodoItem;
  readonly number: number;
  readonly state: TodoState;
  readonly detail?: string | undefined;
  /** The owner's mark of an item the bot does not check. */
  readonly markedAt?: Timestamp | undefined;
  /** Items to be done first that are not done yet. */
  readonly waitingFor: readonly OwnerTodoItem[];
}

/** The state of every item: the check when it has one, else the owner's latest mark. */
export function todoLines(
  checks: ReadonlyMap<TodoCheckName, TodoCheck>,
  marks: ReadonlyMap<string, TodoMark>,
): TodoLine[] {
  const states = new Map<string, Omit<TodoLine, 'waitingFor'>>();
  OWNER_TODO_ITEMS.forEach((item, index) => {
    const number = index + 1;
    if (item.check !== undefined) {
      const check = checks.get(item.check) ?? UNKNOWN;
      states.set(item.key, { item, number, state: check.state, detail: check.detail });
      return;
    }
    const mark = marks.get(item.key);
    states.set(
      item.key,
      mark?.done === true
        ? { item, number, state: 'done', markedAt: mark.markedAt }
        : { item, number, state: 'open' },
    );
  });
  return OWNER_TODO_ITEMS.map((item) => {
    const line = states.get(item.key) ?? { item, number: 0, state: 'unknown' as const };
    const waitingFor = (item.after ?? []).flatMap((key) => {
      const before = states.get(key);
      return before === undefined || before.state === 'done' ? [] : [before.item];
    });
    return { ...line, waitingFor };
  });
}

const dayMonth = (day: string): string => `${day.slice(8, 10)}.${day.slice(5, 7)}`;
/** Nothing to wait for: neither another item nor anyone else. */
const ready = (line: TodoLine): boolean =>
  line.state !== 'done' && line.waitingFor.length === 0 && line.item.waits === undefined;

function stateMark(line: TodoLine): string {
  if (line.state === 'done') return '✅';
  if (line.waitingFor.length > 0 || line.item.waits !== undefined) return '⏳';
  return line.state === 'unknown' ? '❓' : '❌';
}

function openLine(line: TodoLine): string {
  const facts = [
    ...(line.detail === undefined ? [] : [line.detail]),
    ...(line.waitingFor.length === 0
      ? []
      : [
          `после: ${line.waitingFor.map((item) => `п. ${String(OWNER_TODO_ITEMS.indexOf(item) + 1)}`).join(', ')}`,
        ]),
    ...(line.item.waits === undefined ? [] : [`ждёт: ${line.item.waits}`]),
    `без этого: ${line.item.blocks}`,
    ...(line.item.since === undefined ? [] : [`с ${dayMonth(line.item.since)}`]),
  ];
  return `${String(line.number)}. ${stateMark(line)} ${line.item.title}\n   ${facts.join(' · ')}`;
}

function doneLine(line: TodoLine): string {
  const how =
    line.markedAt === undefined
      ? 'проверено ботом'
      : `отмечено ${formatKyivDate(timestampMs(line.markedAt)).slice(0, 5)}`;
  return `${String(line.number)}. ${line.item.short} — ${how}`;
}

/** The /todo message and the buttons of the items the owner marks. */
export function todoView(lines: readonly TodoLine[]): {
  readonly text: string;
  readonly keyboard: InlineKeyboardButton[][];
} {
  const open = lines.filter((line) => line.state !== 'done');
  const done = lines.filter((line) => line.state === 'done');
  const text = [
    open.length === 0
      ? '📌 Ваши дела: все сделаны.'
      : `📌 Ваши дела: открыто ${String(open.length)} из ${String(lines.length)}`,
    ...(open.length === 0 ? [] : ['', ...open.map(openLine)]),
    ...(done.length === 0 ? [] : ['', '✅ Сделано:', ...done.map(doneLine)]),
    '',
    '❌ не сделано · ⏳ чего-то ждёт · ❓ бот не смог проверить.',
    'Бот сам проверяет домены, почту, сайт, доступы, подпись и ящик, ключ Gemini и репозиторий. Остальное отметьте кнопкой.',
  ].join('\n');
  const buttons = lines
    .filter((line) => line.item.check === undefined)
    .map((line) =>
      line.state === 'done'
        ? callbackButton(`↩️ ${line.item.short}`, `${TODO_PREFIX}:u:${line.item.key}`)
        : callbackButton(`✅ ${line.item.short}`, `${TODO_PREFIX}:d:${line.item.key}`),
    );
  const keyboard: InlineKeyboardButton[][] = [];
  for (let index = 0; index < buttons.length; index += 2) {
    keyboard.push(buttons.slice(index, index + 2));
  }
  return { text, keyboard };
}

/** The open items the owner can do right now, in order of importance. */
export const readyNow = (lines: readonly TodoLine[]): TodoLine[] => lines.filter(ready);

/** One open item, for «Следующее дело» (/day). */
export function todoCard({ detail, item }: TodoLine): ChatMessage {
  return {
    text: [
      `📌 ${item.title}`,
      '',
      ...(detail === undefined ? [] : [`Сейчас: ${detail}`]),
      `Без этого: ${item.blocks}.`,
      ...(item.check === undefined ? [] : ['Сделаете — бот увидит сам, отмечать не нужно.']),
    ].join('\n'),
    keyboard:
      item.check === undefined
        ? [[callbackButton('✅ Сделано', `${TODO_PREFIX}:d:${item.key}`)]]
        : [],
  };
}

/** The digest line: how many items are open and the first three that can be done now. */
export function todoDigestLine(lines: readonly TodoLine[]): string {
  const open = lines.filter((line) => line.state !== 'done');
  if (open.length === 0) return '📌 Ваших открытых дел нет.';
  const now = readyNow(open).slice(0, 3);
  return `📌 Ваши дела: открыто ${String(open.length)}${
    now.length === 0
      ? ''
      : ` · сейчас: ${now.map((line) => `${String(line.number)}. ${line.item.short}`).join('; ')}`
  } → /todo`;
}

export interface TodoFlowDeps {
  readonly database: Database;
  readonly now: () => Timestamp;
  readonly owner: (userId: number) => Actor;
  readonly probes: TodoProbes;
}

export interface TodoFlow {
  readonly todo: (context: CommandContext) => Promise<void>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
  /** The open items now, for the digest; checked outside any transaction. */
  readonly digestLine: () => Promise<string>;
  /** Every item for /day: what is looked up outside may be five minutes old. */
  readonly lines: () => Promise<TodoLine[]>;
}

export function createTodoFlow(deps: TodoFlowDeps): TodoFlow {
  const pending = new Map<string, { key: string; done: boolean; expiresAtMs: number }>();
  const nowMs = (): number => timestampMs(deps.now());

  const recent = recentTodoProbes(deps.probes, nowMs);

  async function lines(probes: TodoProbes = deps.probes): Promise<TodoLine[]> {
    const [checks, marks] = await Promise.all([
      runTodoChecks({ database: deps.database, probes }),
      deps.database.todo.marks(),
    ]);
    return todoLines(checks, marks);
  }

  return {
    async todo(context) {
      const view = todoView(await lines());
      await context.reply(view.text, view.keyboard);
    },

    async digestLine() {
      return todoDigestLine(await lines());
    },

    lines: () => lines(recent),

    async handleButton(context) {
      // The router passes the data after `td:`: d|u:<item key> asks, y|n:<nonce> answers.
      const [action = '', argument = ''] = context.data.split(':');
      if (action === 'd' || action === 'u') {
        const item = OWNER_TODO_ITEMS.find((candidate) => candidate.key === argument);
        if (item === undefined) {
          await context.answer('Этого дела больше нет в списке — откройте /todo заново');
          return;
        }
        if (item.check !== undefined) {
          await context.answer('Это дело бот проверяет сам');
          return;
        }
        const current = nowMs();
        for (const [nonce, entry] of pending)
          if (entry.expiresAtMs <= current) pending.delete(nonce);
        while (pending.size >= MAX_PENDING) {
          const oldest = pending.keys().next().value;
          if (oldest === undefined) break;
          pending.delete(oldest);
        }
        const nonce = randomBytes(8).toString('hex');
        const done = action === 'd';
        pending.set(nonce, { key: item.key, done, expiresAtMs: current + CONFIRMATION_TTL_MS });
        await context.reply(
          done
            ? `✅ Отметить сделанным: «${item.title}»? Подтверждение действует 10 минут.`
            : `↩️ Вернуть в открытые: «${item.title}»? Подтверждение действует 10 минут.`,
          [
            [
              callbackButton(done ? '✅ Сделано' : '↩️ Вернуть', `${TODO_PREFIX}:y:${nonce}`),
              callbackButton('Отмена', `${TODO_PREFIX}:n:${nonce}`),
            ],
          ],
        );
        return;
      }
      const confirmation = pending.get(argument);
      if (action === 'n') {
        pending.delete(argument);
        await context.edit('Отменено. Ничего не изменилось.');
        return;
      }
      if (action !== 'y' || confirmation === undefined || confirmation.expiresAtMs <= nowMs()) {
        await context.edit('⌛ Подтверждение устарело. Повторите /todo.');
        return;
      }
      const item = OWNER_TODO_ITEMS.find((candidate) => candidate.key === confirmation.key);
      await deps.database.command(
        {
          name: confirmation.done ? 'todo.done' : 'todo.reopen',
          idempotencyKey: `tg-callback-${context.callbackQueryId}`,
          correlationId: `tg-update-${String(context.updateId)}`,
        },
        async (scope) => {
          await scope.todo.mark(
            confirmation.key,
            confirmation.done,
            deps.owner(context.userId),
            deps.now(),
          );
          return { marked: true };
        },
      );
      pending.delete(argument);
      const name = item?.short ?? confirmation.key;
      await context.edit(
        confirmation.done
          ? `✅ Отмечено сделанным: ${name}. Список — /todo.`
          : `↩️ Снова открыто: ${name}. Список — /todo.`,
        [[nextThingButton()]],
      );
    },
  };
}
