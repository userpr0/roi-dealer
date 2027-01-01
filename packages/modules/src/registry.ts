/*
 * The registry of modules (phase 41, ADR-0023): every part of the system that runs on its own —
 * services, agents, sources, Pulse collectors and loops — with its passport. A new module is a
 * passport here in the same pull request; the CI test refuses a scheduled agent, source or
 * collector without one. Agents, sources, Pulse collectors and robots have switches; loops and
 * services do not yet.
 */

export const MODULE_KINDS = ['service', 'agent', 'source', 'pulse', 'robot', 'loop'] as const;
export type ModuleKind = (typeof MODULE_KINDS)[number];

export interface ModulePassport {
  /** `<kind>:<name>`, e.g. `agent:researcher`. */
  readonly key: string;
  /** In the owner's language. */
  readonly name: string;
  readonly kind: ModuleKind;
  /** Raised by the pull request that changes the module. */
  readonly version: number;
  /** Whether the owner (or its fuse) can switch it off without stopping the others. */
  readonly switchable: boolean;
  /** Whether a run may cost money (AI calls). */
  readonly spends: boolean;
  /** What it works with: tables, sources, AI tasks — for people, not for code. */
  readonly uses: readonly string[];
  /** Modules it needs to do anything. */
  readonly dependsOn: readonly string[];
}

export const MODULE_KEY_PATTERN = /^[a-z]+:[a-z0-9]+(-[a-z0-9]+)*$/;

export const agentModuleKey = (agentKey: string): string => `agent:${agentKey}`;
export const sourceModuleKey = (catalogKey: string): string => `source:${catalogKey}`;
export const pulseModuleKey = (catalogKey: string): string => `pulse:${catalogKey}`;
export const robotModuleKey = (name: string): string => `robot:${name}`;

/** Kinds whose modules may have a switch. */
const SWITCHABLE_KINDS: readonly ModuleKind[] = ['agent', 'source', 'pulse', 'robot'];

const service = (key: string, name: string, uses: readonly string[]): ModulePassport => ({
  key: `service:${key}`,
  name,
  kind: 'service',
  version: 1,
  switchable: false,
  spends: false,
  uses,
  dependsOn: [],
});

const agent = (
  key: string,
  name: string,
  uses: readonly string[],
  dependsOn: readonly string[] = [],
): ModulePassport => ({
  key: agentModuleKey(key),
  name,
  kind: 'agent',
  version: 1,
  switchable: true,
  spends: true,
  uses,
  dependsOn: ['service:worker', ...dependsOn],
});

const source = (key: string, name: string): ModulePassport => ({
  key: sourceModuleKey(key),
  name,
  kind: 'source',
  version: 1,
  switchable: true,
  // Names in the texts are removed by the AI pass of the evidence engine.
  spends: true,
  uses: ['evidence', 'source_snapshots', 'redact-names'],
  dependsOn: ['service:worker'],
});

const pulse = (key: string, name: string): ModulePassport => ({
  key: pulseModuleKey(key),
  name,
  kind: 'pulse',
  version: 1,
  switchable: true,
  spends: false,
  uses: ['metric_points', 'calendar_events'],
  dependsOn: ['service:worker'],
});

const loop = (
  key: string,
  name: string,
  uses: readonly string[],
  dependsOn: readonly string[],
  spends = false,
): ModulePassport => ({
  key: `loop:${key}`,
  name,
  kind: 'loop',
  version: 1,
  switchable: false,
  spends,
  uses,
  dependsOn,
});

export const MODULES: readonly ModulePassport[] = [
  service('bot', 'Бот-пульт владельца', ['команды', 'кнопки', 'уведомления']),
  service('worker', 'Рабочие циклы', ['агенты', 'источники', '«Пульс»', 'сторож трат']),
  service('api', 'Страницы, Mini App и приём оплат', [
    'страницы тестов',
    'заявки',
    'webhook оплат',
  ]),
  agent('pain-analyst', 'Аналитик болей', [
    'evidence',
    'signals',
    'pains',
    'extract-signal',
    'match-pain',
  ]),
  agent('opportunity-analyst', 'Аналитик возможностей', [
    'pains',
    'opportunities',
    'frame-opportunity',
  ]),
  agent(
    'researcher',
    'Агент исследований и ищейки',
    ['pains', 'seek_topics', 'vertical_topics', 'research-query'],
    ['source:hacker-news'],
  ),
  agent('market-analyst', 'Контекст рынка', ['opportunities', 'evidence', 'market-context']),
  agent('judges', 'Судьи', ['opportunities', 'opportunity_judgements', 'judge-opportunity']),
  agent('hypothesis-designer', 'Гипотезы', ['opportunities', 'hypotheses', 'design-hypotheses']),
  agent('landing-writer', 'Страницы тестов', ['experiments', 'media_assets', 'write-landing']),
  agent('librarian', 'Библиотекарь', ['library_nodes', 'file-library']),
  {
    ...agent(
      'outreach-writer',
      'Черновики писем компаниям',
      [
        'companies',
        'company_contacts',
        'outreach_letters',
        'outreach_letter_texts',
        'outreach_variants',
        'write-outreach',
        'review-outreach',
      ],
      ['robot:site-check'],
    ),
    // 2: answers «Спросить другую AI» with another model (D-109).
    version: 2,
  },
  agent('reply-writer', 'Черновики ответов клиентам', [
    'outreach_letters',
    'outreach_client_texts',
    'outreach_letter_texts',
    'outreach_variants',
    'draft-reply',
    'review-reply',
  ]),
  agent(
    'site-reviewer',
    'Разбор сайтов клиентов',
    ['site_reviews', 'site_review_texts', 'company_checks', 'review-site', 'check-review'],
    ['robot:site-check'],
  ),
  source('hacker-news', 'Hacker News'),
  source('lemmy-world', 'Lemmy'),
  pulse('uk-bank-holidays', 'Праздники UK'),
  pulse('us-federal-holidays', 'Праздники US'),
  pulse('wikimedia-pageviews', 'Просмотры Википедии'),
  {
    key: sourceModuleKey('overture-places'),
    name: 'Overture: компании для писем',
    kind: 'source',
    version: 1,
    switchable: true,
    spends: false,
    uses: ['companies', 'company_contacts'],
    dependsOn: ['service:worker'],
  },
  {
    key: robotModuleKey('site-check'),
    name: 'Робот проверки сайтов компаний',
    kind: 'robot',
    // 2: describes the site it has just read with AI (phase 44 part 2b, D-077).
    version: 2,
    switchable: true,
    spends: true,
    uses: ['companies', 'company_checks', 'company_contacts', 'сайты компаний', 'describe-site'],
    dependsOn: ['service:worker'],
  },
  {
    key: robotModuleKey('mailbox'),
    name: 'Ящики писем: отправка одобренного и чтение ответов',
    kind: 'robot',
    version: 1,
    switchable: true,
    spends: false,
    uses: ['outreach_mailboxes', 'outreach_letters', 'mailbox_messages', 'Gmail API'],
    dependsOn: ['service:worker', 'service:api'],
  },
  loop(
    'ai-maintenance',
    'Обслуживание AI: эталоны и проверка моделей',
    ['ai_evals', 'ai_models'],
    ['service:worker'],
    true,
  ),
  loop('spend-guard', 'Сторож трат', ['cost_entries', 'ai_calls'], ['service:worker']),
  loop(
    'lead-retention',
    'Сроки хранения контактов',
    ['lead_contacts', 'client_contacts', 'company_contacts'],
    ['service:worker'],
  ),
  loop('digest', 'Дайджест и недельный разбор', ['все отчёты'], ['service:bot']),
  loop(
    'decision-cards',
    'Карточки решений',
    ['opportunities', 'approval_requests'],
    ['service:bot'],
  ),
  loop('letter-answers', 'Ответы «Спросить другую AI»', ['outreach_variants'], ['service:bot']),
  loop('mailbox-news', 'Новости почты писем', ['mailbox_news'], ['service:bot']),
  loop('watchdog', 'Сторож служб', ['service_heartbeats', 'service_incidents'], ['service:bot']),
];

export function moduleOf(key: string): ModulePassport | undefined {
  return MODULES.find((module) => module.key === key);
}

/** What is wrong with a registry: repeated or malformed keys, wrong kinds, unknown dependencies. */
export function validateModules(modules: readonly ModulePassport[] = MODULES): string[] {
  const problems: string[] = [];
  const keys = new Set<string>();
  for (const module of modules) {
    if (keys.has(module.key)) problems.push(`module ${module.key} is repeated`);
    keys.add(module.key);
    if (!MODULE_KEY_PATTERN.test(module.key)) problems.push(`module ${module.key} has a bad key`);
    if (!module.key.startsWith(`${module.kind}:`)) {
      problems.push(`module ${module.key} is not of kind ${module.kind}`);
    }
    if (!Number.isInteger(module.version) || module.version < 1) {
      problems.push(`module ${module.key} has a bad version`);
    }
    if (module.switchable && !SWITCHABLE_KINDS.includes(module.kind)) {
      problems.push(`module ${module.key} cannot have a switch yet`);
    }
  }
  for (const module of modules) {
    for (const dependency of module.dependsOn) {
      if (!keys.has(dependency)) problems.push(`module ${module.key} needs unknown ${dependency}`);
    }
  }
  return problems;
}
