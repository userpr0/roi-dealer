import { z } from 'zod';
import {
  catalogKeySchema,
  countryCodeSchema,
  httpUrlSchema,
  languageTagSchema,
  SOURCE_KINDS,
  TRUST_LEVELS,
  type Actor,
  type NewPrincipal,
  type NewSource,
} from '@roi-dealer/domain';
import { EvidenceEngineError } from './errors.js';

/*
 * Source catalog (PHASE 05, D-014 п.5): a source is connected only after its terms were checked
 * and recorded here. The catalog lives in code, so every change is a pull request the owner
 * merges. Owner-facing texts are in Russian, like the rest of the documentation.
 */

export const ACCESS_METHODS = ['official_api', 'rss', 'export', 'manual'] as const;
export const AUTHENTICATION_KINDS = ['none', 'api_key', 'oauth', 'agreement'] as const;
export const PERSONAL_DATA_RISKS = ['low', 'medium', 'high'] as const;

/**
 * `allowed` — may be connected; `needs_agreement` — the platform requires a contract;
 * `needs_review` — terms are not confirmed yet; `rejected` — not connected.
 */
export const CATALOG_VERDICTS = ['allowed', 'needs_agreement', 'needs_review', 'rejected'] as const;
export type CatalogVerdict = (typeof CATALOG_VERDICTS)[number];

const isoDateSchema = z.iso.date();
const noteSchema = z.string().trim().min(1).max(500);

export const catalogEntrySchema = z.strictObject({
  key: catalogKeySchema,
  /** Display name; also the name of the access request and the source. */
  name: z.string().trim().min(1).max(100),
  siteUrl: httpUrlSchema,
  sourceKind: z.enum(SOURCE_KINDS),
  access: z.strictObject({
    method: z.enum(ACCESS_METHODS),
    endpoint: httpUrlSchema,
    authentication: z.enum(AUTHENTICATION_KINDS),
    /** Search by words, for the research agent (PHASE 10); absent when the source has none. */
    searchEndpoint: httpUrlSchema.optional(),
  }),
  terms: z.strictObject({
    urls: z.array(httpUrlSchema).min(1),
    summary: noteSchema,
    /** Conditions we follow when the source is used. */
    conditions: z.array(noteSchema),
  }),
  cost: noteSchema,
  limits: z.strictObject({
    /** What the provider states. */
    provider: noteSchema,
    /**
     * Our own politeness limits: at most one load per interval, at most N items per load (above
     * 100 only for a bulk file of open data, like Overture — phase 44).
     */
    minIntervalMinutes: z.int().min(5).max(1_440),
    maxItemsPerRun: z.int().min(1).max(500),
    /** At most N new items per search (PHASE 10); required with `access.searchEndpoint`. */
    maxItemsPerSearch: z.int().min(1).max(30).optional(),
  }),
  dataFields: z.strictObject({
    provided: z.array(noteSchema).min(1),
    stored: z.array(noteSchema),
  }),
  personalData: z.strictObject({ risk: z.enum(PERSONAL_DATA_RISKS), notes: noteSchema }),
  markets: z.array(countryCodeSchema).min(1),
  languages: z.array(languageTagSchema).min(1),
  /** Market of the evidence items, when the audience is one market; absent for global sources. */
  evidenceMarket: countryCodeSchema.optional(),
  defaultTrust: z.enum(TRUST_LEVELS),
  review: z.strictObject({
    verdict: z.enum(CATALOG_VERDICTS),
    checkedBy: noteSchema,
    checkedOn: isoDateSchema,
    notes: noteSchema,
  }),
});
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;

/**
 * Checked in October 2026 (D-019, D-026); see docs/phases/05_evidence_engine.md and the source
 * scout's reports in docs/sources/. Every checked source stays here, whatever its verdict, so
 * the scout does not check it twice.
 */
export const SOURCE_CATALOG: readonly CatalogEntry[] = [
  {
    key: 'hacker-news',
    name: 'Hacker News',
    siteUrl: 'https://news.ycombinator.com',
    sourceKind: 'forum',
    access: {
      method: 'official_api',
      endpoint: 'https://hacker-news.firebaseio.com/v0',
      authentication: 'none',
      searchEndpoint: 'https://hn.algolia.com/api/v1',
    },
    terms: {
      urls: [
        'https://github.com/HackerNews/API',
        'https://www.ycombinator.com/legal/',
        'https://hn.algolia.com/api',
      ],
      summary:
        'Официальный публичный read-only API Y Combinator. Отдельных условий для данных API нет; берём минимум.',
      conditions: [
        'Только посты Ask HN: заголовок и текст, цитата до 1 000 символов',
        'Без ников, профилей и контактов авторов',
        'Ничего не публикуем: цитаты — только доказательства внутри системы (§2.20)',
        'Ссылка на оригинал сохраняется для проверки',
        'Поиск Ask HN по словам боли (агент исследований, PHASE 10) — HN Search API (Algolia), на который ведёт поиск сайта HN: до 10 постов на запрос, до 3 запросов за 6 часов',
        'Ищейки вертикалей (06b, D-052) — тот же API, для горячих тем — поиск по дате (search_by_date) за 30 дней: до 10 постов на запрос, до 6 запросов за запуск агента (до 24 в сутки)',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'Лимит не заявлен',
      minIntervalMinutes: 60,
      maxItemsPerRun: 30,
      maxItemsPerSearch: 10,
    },
    dataFields: {
      provided: ['id', 'type', 'by', 'time', 'title', 'text (HTML)', 'url', 'score', 'kids'],
      stored: ['id', 'time', 'title + text (очищенные)', 'ссылка на пост'],
    },
    personalData: {
      risk: 'medium',
      notes:
        'Поле by (ник) не сохраняется; контакты и ссылки на профили в тексте вычищаются. Остаточный риск — имена в тексте (PHASE 09).',
    },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (D-019)',
      checkedOn: '2026-10-18',
      notes:
        'Документация API: бесплатно, без авторизации, лимит не заявлен. Аудитория глобальная англоязычная, ядро — США; рынок у Evidence не присваивается. Поиск (2026-10-19): отдельных условий у HN Search API не опубликовано; лимит 10 000 запросов в час с IP — по сторонним источникам.',
    },
  },
  {
    key: 'reddit',
    name: 'Reddit',
    siteUrl: 'https://www.reddit.com',
    sourceKind: 'forum',
    access: {
      method: 'official_api',
      endpoint: 'https://oauth.reddit.com',
      authentication: 'agreement',
    },
    terms: {
      urls: ['https://redditinc.com/policies/data-api-terms'],
      summary:
        'Data API Terms: коммерческое использование — только по отдельному договору с Reddit; с ноября 2025 доступ выдаётся по одобрению.',
      conditions: ['Не подключать без договора с Reddit; скрейпинг запрещён User Agreement'],
    },
    cost: 'По договору; публичного прайса нет',
    limits: {
      provider: '100 запросов в минуту на OAuth-клиент',
      minIntervalMinutes: 60,
      maxItemsPerRun: 30,
    },
    dataFields: { provided: ['посты', 'комментарии', 'сабреддиты'], stored: [] },
    personalData: { risk: 'high', notes: 'Ники, ссылки на профили, личные истории.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (D-019)',
      checkedOn: '2026-10-18',
      notes:
        'Проверено по описаниям условий; официальный текст получить не удалось — сверить при обращении к Reddit.',
    },
  },
  {
    key: 'cfpb-complaints',
    name: 'CFPB Consumer Complaints',
    siteUrl: 'https://www.consumerfinance.gov/data-research/consumer-complaints/',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://www.consumerfinance.gov/data-research/consumer-complaints/search/api/v1/',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.consumerfinance.gov/complaint/data-use/'],
      summary:
        'Государственная база жалоб США. 14.08.2026 CFPB объявил, что прекращает публиковать тексты жалоб.',
      conditions: ['Не подключать: тексты, ради которых нужен источник, снимаются с публикации'],
    },
    cost: 'Бесплатно',
    limits: { provider: 'Не заявлены', minIntervalMinutes: 1_440, maxItemsPerRun: 100 },
    dataFields: {
      provided: ['продукт', 'проблема', 'штат', 'текст жалобы (по согласию)'],
      stored: [],
    },
    personalData: { risk: 'low', notes: 'CFPB вычищает персональные данные из текстов.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (D-019)',
      checkedOn: '2026-10-18',
      notes:
        'Структурные данные (продукт, проблема, штат) остаются — вернуться к ним для агрегатов, если понадобятся.',
    },
  },
  {
    key: 'stack-exchange',
    name: 'Stack Exchange',
    siteUrl: 'https://stackexchange.com',
    sourceKind: 'forum',
    access: {
      method: 'official_api',
      endpoint: 'https://api.stackexchange.com/2.3',
      authentication: 'api_key',
    },
    terms: {
      urls: [
        'https://stackoverflow.com/legal/api-terms-of-use',
        'https://stackoverflow.com/legal/acceptable-use-policy',
        'https://stackoverflow.com/legal/terms-of-service/public',
      ],
      summary:
        'API бесплатно, с указанием источника. Acceptable Use Policy запрещает автоматический сбор для AI-систем без письменного согласия, а боли в ROI Dealer извлекают AI-агенты.',
      conditions: [
        'Не подключать без письменного согласия Stack Exchange (Stack Data Licensing)',
        'При подключении — указывать Stack Exchange источником, не больше 30 запросов в секунду с IP',
      ],
    },
    cost: 'API бесплатно; лицензия данных — по договору',
    limits: {
      provider:
        'До 10 000 запросов в сутки на ключ; больше 30 запросов в секунду с IP — бан; одинаковый запрос — не чаще раза в минуту',
      minIntervalMinutes: 60,
      maxItemsPerRun: 30,
    },
    dataFields: { provided: ['вопросы', 'ответы', 'теги', 'ники авторов'], stored: [] },
    personalData: { risk: 'medium', notes: 'Ники и ссылки на профили.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'AUP, Content Scraping/Bot Policy: сбор запрещён «for the purpose of… Developing, building, training, testing, indexing, benchmarking, or improving any generative AI… tool, model, or platform»; исключение — «express prior written consent… as part of a commercial license agreement». API Terms требуют только атрибуцию. Боли извлекает AI — нужен договор.',
    },
  },
  {
    key: 'bluesky',
    name: 'Bluesky',
    siteUrl: 'https://bsky.app',
    sourceKind: 'social',
    access: {
      method: 'official_api',
      endpoint: 'https://public.api.bsky.app/xrpc',
      authentication: 'api_key',
    },
    terms: {
      urls: [
        'https://docs.bsky.app/docs/developer-guidelines',
        'https://bsky.social/about/support/tos',
        'https://docs.bsky.app/docs/bluesky-api',
      ],
      summary:
        'Открытый протокол AT. Условия и Developer Guidelines не запрещают читать публичные посты для анализа; поиск постов — после входа с паролем приложения (app password).',
      conditions: [
        "Только чтение: никаких автоматических лайков, подписок, ответов и сообщений (Developer Guidelines: Don't spam)",
        'До подключения — способ удалить сохранённый фрагмент по просьбе автора',
        'Публичный контакт с почтой — PUBLIC_CONTACT_EMAIL',
        'Без хендлов, DID и ссылок на профили; текст — после очистки персональных данных',
      ],
    },
    cost: 'Бесплатно; нужен аккаунт Bluesky и пароль приложения',
    limits: {
      provider: 'Лимиты по IP и аккаунту; поиск без входа закрыт (403)',
      minIntervalMinutes: 60,
      maxItemsPerRun: 30,
    },
    dataFields: {
      provided: ['посты', 'хендлы', 'DID'],
      stored: ['текст поста (очищенный)', 'время', 'ссылка на пост'],
    },
    personalData: {
      risk: 'high',
      notes: 'Хендлы и DID — идентификаторы людей: не сохраняются; имена в тексте вычищаются.',
    },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'low',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Developer Guidelines: «All services must have a method for deleting content a user has requested to be deleted»; «Developers must maintain updated contact information… including an email address». Запретов на чтение публичных постов в Terms of Service и Guidelines нет. Bluesky API: «bots and command-line tools can stick with passwords».',
    },
  },
  {
    key: 'product-hunt',
    name: 'Product Hunt',
    siteUrl: 'https://www.producthunt.com',
    sourceKind: 'marketplace',
    access: {
      method: 'official_api',
      endpoint: 'https://api.producthunt.com/v2/api/graphql',
      authentication: 'oauth',
    },
    terms: {
      urls: ['https://api.producthunt.com/v2/docs'],
      summary: 'GraphQL API Product Hunt: по умолчанию только некоммерческое использование.',
      conditions: ['Не подключать без разрешения Product Hunt (hello@producthunt.com)'],
    },
    cost: 'Бесплатно для некоммерческого использования; для бизнеса — по договорённости',
    limits: { provider: 'Квота сложности запросов', minIntervalMinutes: 1_440, maxItemsPerRun: 30 },
    dataFields: { provided: ['продукты', 'описания', 'голоса', 'комментарии'], stored: [] },
    personalData: { risk: 'medium', notes: 'Имена и профили создателей.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Документация API: «The Product Hunt API must not be used for commercial purposes. If you would like to use it for your business, please contact us at hello@producthunt.com». Страница producthunt.com/terms закрыта для автоматических запросов (403).',
    },
  },
  {
    key: 'github',
    name: 'GitHub Issues',
    siteUrl: 'https://github.com',
    sourceKind: 'forum',
    access: {
      method: 'official_api',
      endpoint: 'https://api.github.com',
      authentication: 'api_key',
    },
    terms: {
      urls: [
        'https://docs.github.com/en/site-policy/acceptable-use-policies/github-acceptable-use-policies',
        'https://docs.github.com/en/site-policy/github-terms/github-terms-of-service',
      ],
      summary:
        'Acceptable Use Policies §7: информацию сервиса — через API или иначе — можно использовать только исследователям (публикации в открытом доступе) и архивистам.',
      conditions: [
        'Не подключать: коммерческий поиск болей не входит в разрешённые цели §7; §6 запрещает использовать сервис без письменного разрешения GitHub',
      ],
    },
    cost: 'Бесплатно (лимиты API)',
    limits: {
      provider: '5 000 запросов в час с токеном',
      minIntervalMinutes: 60,
      maxItemsPerRun: 30,
    },
    dataFields: { provided: ['issues', 'discussions', 'комментарии', 'логины'], stored: [] },
    personalData: { risk: 'medium', notes: 'Логины и ссылки на профили авторов.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (13c, D-023)',
      checkedOn: '2026-10-20',
      notes:
        'Проверено по официальному тексту (репозиторий github/site-policy). Вернуться только с письменным разрешением GitHub.',
    },
  },
  {
    key: 'google-trends',
    name: 'Google Trends',
    siteUrl: 'https://trends.google.com',
    sourceKind: 'search_trends',
    access: {
      method: 'official_api',
      endpoint: 'https://developers.google.com/search/apis/trends',
      authentication: 'agreement',
    },
    terms: {
      urls: ['https://developers.google.com/search/apis/trends'],
      summary:
        'Официальный API — альфа-тест по заявке; неофициальные библиотеки и сервисы выгрузки — скрейпинг.',
      conditions: [
        'Не подключать до одобрения заявки Google; неофициальные библиотеки и сервисы выгрузки не использовать',
      ],
    },
    cost: 'Не опубликована',
    limits: { provider: 'По условиям доступа', minIntervalMinutes: 1_440, maxItemsPerRun: 10 },
    dataFields: { provided: ['индекс интереса к запросу по времени и регионам'], stored: [] },
    personalData: { risk: 'low', notes: 'Агрегаты без персональных данных.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        "Официальная страница: «We're now accepting applications for alpha testers»; «As we can't open the API for everyone yet, we're prioritizing…». Владелец подал заявку 2026-10-20. После одобрения — прочитать условия доступа, затем ключ — в Variables сервиса worker.",
    },
  },
  {
    key: 'npm-downloads',
    name: 'npm: загрузки пакетов',
    siteUrl: 'https://www.npmjs.com',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.npmjs.org/downloads',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://docs.npmjs.com/policies/open-source-terms',
        'https://github.com/npm/registry/blob/master/docs/download-counts.md',
      ],
      summary:
        'Публичный API числа загрузок пакетов npm по дням. Open Source Terms разрешают публично документированные API и использование в деловых целях.',
      conditions: [
        'Только публичный API, не сайт: автоматический доступ к сайту запрещён (Acceptable Use п. 9)',
        'Данные о безопасности пакетов не используем (Conditions п. 4)',
        'Сигнал спроса только для тем разработчиков; коннектор — после решения о хранении рядов (05b)',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider:
        'Пакетный запрос — до 128 пакетов и 365 дней; остальные — до 18 месяцев данных. Лимит частоты не заявлен',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['package', 'start', 'end', 'downloads (сумма или по дням)'],
      stored: ['пакет, период, число загрузок'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты по пакетам; людей в данных нет.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Прочитано в официальном репозитории npm/documentation (ред. 10.03.2022): «You may search for, download… via application programming interfaces that npm publicly documents» и «You are free to use npm Open Source for commercial projects… and for other business purposes». API загрузок описан npm в npm/registry. В загрузках есть CI и зеркала — только относительный сигнал.',
    },
  },
  {
    key: 'wikimedia-pageviews',
    name: 'Википедия: просмотры статей',
    siteUrl: 'https://wikimedia.org',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://wikimedia.org/api/rest_v1/metrics/pageviews',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://doc.wikimedia.org/generated-data-platform/aqs/analytics-api/documentation/access-policy.html',
        'https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use',
      ],
      summary:
        'Analytics API: просмотры статей Википедии по дням, без ключа — интерес к теме. Данные под CC0.',
      conditions: [
        'User-Agent с названием, версией и контактом (PUBLIC_CONTACT_EMAIL)',
        'Запросы последовательно: следующий — после ответа на предыдущий',
        'Коннектор — после решения о хранении рядов спроса (05b)',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'Зависят от клиента; без User-Agent — блокировка без предупреждения',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['статья', 'дата', 'число просмотров', 'тип доступа и агента'],
      stored: ['статья, дата, число просмотров'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты по статьям; людей в данных нет.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        "Access policy: «By using the API, you agree to Wikimedia's terms of use»; «Data provided by the API is available under the CC0 1.0 license»; «wait for each request to finish before sending another request». CC0 не ограничивает коммерческое использование.",
    },
  },
  {
    key: 'pypi-downloads',
    name: 'PyPI: загрузки пакетов',
    siteUrl: 'https://pypi.org',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://bigquery.googleapis.com/bigquery/v2',
      authentication: 'oauth',
    },
    terms: {
      urls: [
        'https://policies.python.org/pypi.org/Terms-of-Service/',
        'https://github.com/pypi/warehouse/blob/main/docs/user/api/bigquery.md',
      ],
      summary:
        'Официальный счётчик загрузок PyPI — публичный набор BigQuery bigquery-public-data.pypi под CC BY 4.0. pypistats.org — сторонний сервис, не используем.',
      conditions: [
        'Только через BigQuery своего проекта Google Cloud, в пределах бесплатного уровня',
        'Указывать PyPI источником (CC BY 4.0)',
        'Коннектор — после решения о хранении рядов спроса (05b)',
      ],
    },
    cost: 'Бесплатный уровень BigQuery — до 1 ТБ запросов в месяц; нужен проект Google Cloud',
    limits: {
      provider: 'Квота BigQuery проекта',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['пакет', 'дата', 'число загрузок', 'страна', 'установщик'],
      stored: ['пакет, дата, число загрузок'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты по пакетам; людей в данных нет.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Документация набора (pypi/warehouse): «The tables and its pertaining data are licensed under the Creative Commons License» (CC BY 4.0). PyPI Terms of Service, API Terms: запрещены злоупотребление частотой и выгрузка «for spamming purposes». docs.pypi.org закрыт сетью среды — прочитан исходник документации на GitHub.',
    },
  },
  {
    key: 'google-ads-keyword-planner',
    name: 'Google Ads: Keyword Planner',
    siteUrl: 'https://ads.google.com',
    sourceKind: 'search_trends',
    access: {
      method: 'official_api',
      endpoint: 'https://googleads.googleapis.com',
      authentication: 'oauth',
    },
    terms: {
      urls: [
        'https://developers.google.com/google-ads/api/terms',
        'https://developers.google.com/google-ads/api/docs/access-levels',
      ],
      summary:
        'Google Ads API (KeywordPlanIdeaService): объём поиска в месяц по словам и странам. С 09.09.2026 токенов разработчика нет — уровень доступа выдаётся проекту Google Cloud.',
      conditions: [
        'Нужен доступ Basic с разрешённым использованием «keyword research» — заявка, рассмотрение около 10 рабочих дней',
        'Не превышать квоты и не скрывать активность (Usage and Quotas)',
      ],
    },
    cost: 'API бесплатно; аккаунт Google Ads, проект Google Cloud, OAuth',
    limits: {
      provider: 'Basic — 15 000 операций в сутки; Explorer — 2 880, но без Keyword Planning',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['ключевое слово', 'объём поиска в месяц', 'конкуренция', 'диапазон ставок'],
      stored: [],
    },
    personalData: { risk: 'low', notes: 'Агрегаты по запросам; людей в данных нет.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'high',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Access levels: «Developer tokens were sunset on September 9, 2026, and API access levels are now managed per Google Cloud project». Explorer выдаётся автоматически, но «restricts access to the following features… Planning: KeywordPlanIdeaService» — нужен Basic по заявке, то есть одобрение Google.',
    },
  },
  {
    key: 'us-census',
    name: 'US Census: County Business Patterns',
    siteUrl: 'https://www.census.gov',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.census.gov/data',
      authentication: 'api_key',
    },
    terms: {
      urls: [
        'https://census.gov/data/developers/terms-of-service.html',
        'https://www.census.gov/data/developers/guidance/api-user-guide.API_Key.html',
      ],
      summary:
        'Census Data API: число компаний, работников и фонд оплаты по отраслям NAICS и регионам США — размер рынка.',
      conditions: [
        'Показывать: «This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.»',
        'Не изменять данные, оставляя Census источником',
        'Коннектор — после решения о хранении рядов (05b)',
      ],
    },
    cost: 'Бесплатно, ключ по e-mail',
    limits: {
      provider: 'Не заявлены; Census вправе ограничить',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['отрасль NAICS', 'регион', 'число компаний', 'работники', 'фонд оплаты'],
      stored: ['отрасль, регион, год, показатели'],
    },
    personalData: {
      risk: 'low',
      notes: 'Агрегаты; закон США запрещает публиковать данные, по которым узнаётся респондент.',
    },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Terms of Service: «You may use the Census Bureau API to develop a service or service to search, display, analyze, retrieve, view and otherwise "get" information from Census Bureau data». Нужна оговорка о неодобрении Census. Ключ бесплатный: api.census.gov/data/key_signup.html.',
    },
  },
  {
    key: 'us-bls',
    name: 'US BLS: занятость и зарплаты',
    siteUrl: 'https://www.bls.gov',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.bls.gov/publicAPI/v2',
      authentication: 'api_key',
    },
    terms: {
      urls: [
        'https://www.bls.gov/developers/termsOfService.htm',
        'https://www.bls.gov/developers/api_faqs.htm',
      ],
      summary:
        'BLS Public Data API: занятость и зарплаты по профессиям и отраслям США — размер рынка по людям.',
      conditions: [
        'Указывать дату получения данных',
        'Писать: «BLS.gov cannot vouch for the data or analyses derived from these data after the data have been retrieved from BLS.gov.»',
        'Без логотипа BLS',
      ],
    },
    cost: 'Бесплатно, ключ по e-mail; продлевать раз в год',
    limits: {
      provider:
        'С ключом: 500 запросов в сутки, 50 рядов в запросе, 20 лет; 50 запросов за 10 секунд',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: { provided: ['ряд', 'период', 'значение'], stored: ['ряд, период, значение'] },
    personalData: { risk: 'low', notes: 'Агрегаты; людей в данных нет.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Terms of Service: «Data accessed through BLS.gov do not, and should not, include controls over its end use». Условия — дата получения и оговорка о достоверности. Ключ v2 бесплатный: data.bls.gov/registrationEngine/.',
    },
  },
  {
    key: 'uk-ons',
    name: 'UK ONS: статистика',
    siteUrl: 'https://www.ons.gov.uk',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.beta.ons.gov.uk/v1',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://developer.ons.gov.uk/',
        'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/',
      ],
      summary:
        'ONS API (бета): наборы статистики Великобритании — компании и занятость по отраслям. Open Government Licence v3.0.',
      conditions: [
        'Указывать: «Contains public sector information licensed under the Open Government Licence v3.0.»',
        'API в бете: возможны несовместимые изменения',
        'Коннектор — после решения о хранении рядов (05b)',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: { provider: 'Не заявлены', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: {
      provided: ['набор данных', 'измерения', 'значения'],
      stored: ['набор данных, измерения, значения'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты; людей в данных нет.' },
    markets: ['GB'],
    languages: ['en'],
    evidenceMarket: 'GB',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'developer.ons.gov.uk: «The API is open and unrestricted - no API keys are required»; «All content is available under the Open Government Licence v3.0». OGL: можно «exploit the Information commercially and non-commercially… including it in your own product or application» с указанием источника.',
    },
  },
  {
    key: 'uk-companies-house',
    name: 'UK Companies House',
    siteUrl: 'https://find-and-update.company-information.service.gov.uk',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.company-information.service.gov.uk',
      authentication: 'api_key',
    },
    terms: {
      urls: [
        'https://developer.company-information.service.gov.uk/developer-guidelines',
        'https://developer-specs.company-information.service.gov.uk/guides/rateLimiting',
        'https://www.gov.uk/guidance/companies-house-data-products',
        'https://www.gov.uk/government/publications/companies-house-accreditation-to-information-fair-traders-scheme/public-task-copyright-and-crown-copyright',
      ],
      summary:
        'Public Data API реестра компаний Великобритании: поиск по коду отрасли SIC — число компаний для размера рынка.',
      conditions: [
        'Ряды размера рынка ждут решения о хранении в фазе 05b: пока только каталог',
        'Не запрашивать должностных лиц; хранить только счётчики по SIC',
        'Указывать Companies House как источник цифр',
      ],
    },
    cost: 'Бесплатно, ключ после регистрации',
    limits: {
      provider: '600 запросов за 5 минут на приложение; за обход — бан без предупреждения',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['компании', 'коды SIC', 'статус', 'адрес', 'должностные лица'],
      stored: [],
    },
    personalData: {
      risk: 'medium',
      notes: 'Имена должностных лиц и адреса; названия ИП бывают именами людей.',
    },
    markets: ['GB'],
    languages: ['en'],
    evidenceMarket: 'GB',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-08',
      notes:
        '8.12: gov.uk «Companies House data products» (обновлено 3.12.2026): «We impose no rules or requirements on how the information on the public register is used… You are responsible for complying with any applicable data protection, copyright and other legislation». «Our public task, copyright and Crown copyright»: «We place no restriction on how the information is used after purchase». Должностные лица — персональные данные: не запрашиваем.',
    },
  },
  {
    key: 'statistics-canada',
    name: 'Statistics Canada',
    siteUrl: 'https://www.statcan.gc.ca',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://www150.statcan.gc.ca/t1/wds/rest',
      authentication: 'none',
    },
    terms: {
      urls: ['https://statcan.gc.ca/reference/licence'],
      summary:
        'Web Data Service: таблицы Statistics Canada — компании и занятость по отраслям Канады. Statistics Canada Open Licence.',
      conditions: [
        'Указывать «Source: Statistics Canada, название, дата»',
        'Не связывать данные с другими базами, чтобы узнать конкретного человека или компанию',
        'Коннектор — после решения о хранении рядов (05b)',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: { provider: 'Не заявлены', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: {
      provided: ['таблица', 'измерения', 'значения'],
      stored: ['таблица, измерения, значения'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты; людей в данных нет.' },
    markets: ['CA'],
    languages: ['en'],
    evidenceMarket: 'CA',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Statistics Canada Open Licence: «grants you a worldwide, royalty-free, non-exclusive licence to: use, reproduce, publish, freely distribute, or sell the Information». Условия — точность, указание источника, без намёка на одобрение Statistics Canada.',
    },
  },
  {
    key: 'abs-australia',
    name: 'Australian Bureau of Statistics',
    siteUrl: 'https://www.abs.gov.au',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.data.abs.gov.au',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://www.abs.gov.au/about/data-services/application-programming-interfaces-apis/data-api-user-guide',
        'https://www.abs.gov.au/website-privacy-copyright-and-disclaimer',
      ],
      summary: 'ABS Data API: статистика Австралии — компании и занятость по отраслям. CC BY 4.0.',
      conditions: [
        'Указывать ABS источником (CC BY 4.0)',
        'Коннектор — после решения о хранении рядов (05b)',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: { provider: 'Не заявлены', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: {
      provided: ['набор данных', 'измерения', 'значения'],
      stored: ['набор данных, измерения, значения'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты; людей в данных нет.' },
    markets: ['AU'],
    languages: ['en'],
    evidenceMarket: 'AU',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Copyright: «All material presented on this website is provided under a Creative Commons Attribution 4.0 International licence» (кроме герба, логотипа, микроданных и материалов третьих лиц). Data API user guide: «The Data API is freely accessible without the need for an API key».',
    },
  },
  {
    key: 'gdelt',
    name: 'GDELT: новости',
    siteUrl: 'https://www.gdeltproject.org',
    sourceKind: 'news',
    access: {
      method: 'official_api',
      endpoint: 'https://api.gdeltproject.org/api/v2/doc/doc',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.gdeltproject.org/about.html'],
      summary: 'GDELT DOC API: новости мира по запросу — контекст рынка.',
      conditions: [
        'Указывать GDELT Project со ссылкой на gdeltproject.org',
        'Заголовки — после очистки персональных данных',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: { provider: 'Не заявлены', minIntervalMinutes: 360, maxItemsPerRun: 30 },
    dataFields: {
      provided: ['заголовок', 'ссылка', 'домен', 'дата', 'язык', 'страна источника'],
      stored: ['заголовок (очищенный)', 'домен', 'дата', 'ссылка'],
    },
    personalData: {
      risk: 'low',
      notes: 'В заголовках бывают имена людей — вычищаются до записи, как у Evidence.',
    },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'About, Terms of Use: «all datasets released by the GDELT Project are available for unlimited and unrestricted use for any academic, commercial, or governmental use of any kind without fee»; «any use or redistribution of the data must include a citation to the GDELT Project and a link to this website».',
    },
  },
  {
    key: 'federal-register',
    name: 'Federal Register',
    siteUrl: 'https://www.federalregister.gov',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://www.federalregister.gov/api/v1',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.federalregister.gov/reader-aids/developer-resources/rest-api'],
      summary:
        'Federal Register API: новые правила и уведомления федеральных агентств США — регуляторный контекст.',
      conditions: [
        'Только API: страницы сайта закрыты для программ',
        'User-Agent с названием и контактом',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'Выдача — первые 2 000 результатов запроса',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 30,
    },
    dataFields: {
      provided: ['заголовок', 'агентство', 'тип документа', 'дата', 'аннотация', 'ссылка'],
      stored: ['заголовок', 'агентство', 'тип документа', 'дата', 'ссылка'],
    },
    personalData: { risk: 'low', notes: 'Официальные документы; имена должностных лиц не берём.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Сайт отвечает программам: «programmatic access to these sites is limited to access to our extensive developer APIs». API работает без ключа (проверено 2026-10-20). Документы Federal Register — официальные публикации правительства США.',
    },
  },
  {
    key: 'sec-edgar',
    name: 'SEC EDGAR',
    siteUrl: 'https://www.sec.gov',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://data.sec.gov',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://www.sec.gov/search-filings/edgar-search-assistance/accessing-edgar-data',
        'https://www.sec.gov/privacy',
      ],
      summary:
        'EDGAR API: отчётность публичных компаний США (выручка, сегменты) — контекст и размер рынка.',
      conditions: [
        'User-Agent: название и контактная почта (PUBLIC_CONTACT_EMAIL)',
        'Не больше 10 запросов в секунду, только нужные документы',
        'Указывать SEC источником',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: '10 запросов в секунду; без заявленного User-Agent — блокировка',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 30,
    },
    dataFields: {
      provided: ['компания', 'форма отчёта', 'дата', 'показатели XBRL'],
      stored: ['компания', 'форма отчёта', 'дата', 'показатели'],
    },
    personalData: { risk: 'low', notes: 'Отчёты компаний; имена руководителей не берём.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        "Accessing EDGAR Data: «Anyone can access and download this information for free»; «Current max request rate: 10 requests/second»; «Please declare your user agent». Privacy: «Information presented on sec.gov is considered public information and may be copied or further distributed… without the SEC's permission».",
    },
  },
  {
    key: 'youtube',
    name: 'YouTube: комментарии и статистика чужих видео',
    siteUrl: 'https://www.youtube.com',
    sourceKind: 'social',
    access: {
      method: 'official_api',
      endpoint: 'https://www.googleapis.com/youtube/v3',
      authentication: 'api_key',
    },
    terms: {
      urls: [
        'https://developers.google.com/youtube/terms/api-services-terms-of-service',
        'https://developers.google.com/youtube/terms/developer-policies',
      ],
      summary:
        'YouTube Data API: комментарии и статистика чужих видео (просмотры, лайки) — для болей и радара трендов. Developer Policies запрещают агрегировать данные API и строить из них производные метрики.',
      conditions: [
        'Не подключать: боли из комментариев и тренды по просмотрам чужих видео — агрегация и производные метрики',
        'Можно отдельно: статистика своих каналов владельца — данные одного владельца',
      ],
    },
    cost: 'Бесплатно в пределах дневной квоты проекта Google Cloud',
    limits: {
      provider: 'Дневная квота единиц на проект',
      minIntervalMinutes: 360,
      maxItemsPerRun: 30,
    },
    dataFields: {
      provided: ['видео', 'просмотры и лайки', 'комментарии', 'имена каналов авторов'],
      stored: [],
    },
    personalData: { risk: 'high', notes: 'Имена и каналы авторов комментариев.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'low',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-23',
      notes:
        'Перепроверено 23.11 для радара трендов: «Do not aggregate API Data except … channels that are under the same content owner»; «must not … access or use API Data to create new or derived data or metrics»; данные без авторизации — не дольше 30 дней. Доп. метрики — только аудированным разработчикам по заявке (с 01.06.2026). Свои каналы владельца — можно.',
    },
  },
  {
    key: 'dev-to',
    name: 'DEV Community',
    siteUrl: 'https://dev.to',
    sourceKind: 'forum',
    access: {
      method: 'official_api',
      endpoint: 'https://dev.to/api',
      authentication: 'none',
    },
    terms: {
      urls: ['https://dev.to/terms'],
      summary:
        'Forem API: статьи и комментарии DEV Community. Условия сайта разрешают только личный некоммерческий просмотр.',
      conditions: ['Не подключать без письменного разрешения DEV'],
    },
    cost: 'Бесплатно; чтение без ключа',
    limits: { provider: 'Не заявлены', minIntervalMinutes: 60, maxItemsPerRun: 30 },
    dataFields: { provided: ['статьи', 'комментарии', 'теги', 'имена авторов'], stored: [] },
    personalData: { risk: 'medium', notes: 'Имена и профили авторов.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Terms, Use License: только «for personal, non-commercial transitory viewing only»; нельзя «use the materials for any commercial purpose». Отдельных условий для API (Forem) нет.',
    },
  },
  {
    key: 'mastodon-social',
    name: 'Mastodon (mastodon.social)',
    siteUrl: 'https://mastodon.social',
    sourceKind: 'social',
    access: {
      method: 'official_api',
      endpoint: 'https://mastodon.social/api/v1',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://mastodon.social/terms',
        'https://mastodon.social/api/v1/instance/terms_of_service',
        'https://blog.joinmastodon.org/2026/07/announcing-new-terms-of-service-for-our-servers/',
      ],
      summary:
        'Флагманский сервер Mastodon. Условия с 31.08.2026 — только для зарегистрированных пользователей; правила использования обещаны в декабре 2026.',
      conditions: [
        'Не подключать до публикации правил использования (декабрь 2026)',
        'robots.txt запрещает использовать сайт для обучения LLM: никогда не обучать модели на этих данных',
      ],
    },
    cost: 'Бесплатно',
    limits: { provider: 'Не заявлены', minIntervalMinutes: 60, maxItemsPerRun: 30 },
    dataFields: { provided: ['посты', 'хэштеги', 'имена и аккаунты авторов'], stored: [] },
    personalData: { risk: 'high', notes: 'Имена и аккаунты авторов.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'low',
    review: {
      verdict: 'needs_review',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-28',
      notes:
        'Условия сервера прочитаны через API: действующие — с 31.08.2026, новые — с 22.01.2027. Блог 22.12: «These terms apply strictly to users registered on mastodon.social and mastodon.online». Лицензия на посты — только Mastodon, «solely to operate and maintain the Service»; правил для программ, читающих публичные посты, нет и в новой версии. Перепроверка, когда выйдут правила для разработчиков.',
    },
  },
  {
    key: 'app-store-reviews',
    name: 'App Store: отзывы',
    siteUrl: 'https://apps.apple.com',
    sourceKind: 'review_site',
    access: {
      method: 'rss',
      endpoint: 'https://itunes.apple.com',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.apple.com/legal/internet-services/itunes/'],
      summary:
        'Лента отзывов о приложениях App Store. Условия Apple Media Services запрещают автоматический анализ контента.',
      conditions: ['Не подключать'],
    },
    cost: 'Бесплатно',
    limits: { provider: 'Не заявлены', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: { provided: ['оценка', 'заголовок', 'текст отзыва', 'имя автора'], stored: [] },
    personalData: { risk: 'medium', notes: 'Имена авторов отзывов.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Apple Media Services Terms: «You may not use any software, device, automated process… to scrape, copy, or perform measurement, analysis, or monitoring of, any portion of the Content or Services»; Services — «only for personal, noncommercial purposes». App Store Connect API даёт отзывы только о своих приложениях.',
    },
  },
  {
    key: 'world-bank',
    name: 'World Bank: показатели',
    siteUrl: 'https://data.worldbank.org',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.worldbank.org/v2',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://datacatalog.worldbank.org/public-licenses',
        'https://www.worldbank.org/en/about/legal/terms-and-conditions',
      ],
      summary:
        'Indicators API: экономические показатели по странам. Наборы по умолчанию под CC BY 4.0; у части — свои лицензии.',
      conditions: [
        'Указывать World Bank источником; лицензию проверять по каждому набору',
        'Роль слабая: показатели по странам целиком, размер ниши из них не посчитать',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: { provider: 'Не заявлены', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: {
      provided: ['страна', 'показатель', 'год', 'значение'],
      stored: ['страна, показатель, год, значение'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты по странам; людей в данных нет.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Data Catalog, Public licenses: «licenses datasets under the Creative Commons Attribution 4.0 International license (CC-BY 4.0)»; CC BY 4.0 «allows users to copy, modify and distribute data in any format for any purpose, including commercial use». Наборы с другой лицензией помечены отдельно.',
    },
  },
  {
    key: 'eurostat',
    name: 'Eurostat',
    siteUrl: 'https://ec.europa.eu/eurostat',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://ec.europa.eu/eurostat/api/dissemination',
      authentication: 'none',
    },
    terms: {
      urls: ['https://ec.europa.eu/eurostat/help/copyright-notice'],
      summary:
        'Статистика ЕС: компании и занятость по отраслям. Коммерческое использование разрешено с указанием источника.',
      conditions: [
        'Указывать Eurostat источником и отмечать изменения',
        'Коммерчески не использовать данные не Eurostat — например, по США, Японии, Китаю',
        'Рынки ЕС вне D-008: подключать при расширении рынков',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: { provider: 'Не заявлены', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: {
      provided: ['набор данных', 'измерения', 'значения'],
      stored: ['набор данных, измерения, значения'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты; людей в данных нет.' },
    markets: ['DE', 'FR', 'IT', 'ES', 'NL', 'IE', 'SE', 'PL'],
    languages: ['en'],
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Copyright notice: «Reuse of statistical data, metadata, publications, and other dissemination tools published on this website for commercial or non-commercial purposes is authorised provided the source is acknowledged». Исключения — данные из других источников, например по США.',
    },
  },
  {
    key: 'arxiv',
    name: 'arXiv: метаданные статей',
    siteUrl: 'https://arxiv.org',
    sourceKind: 'other',
    access: {
      method: 'official_api',
      endpoint: 'https://export.arxiv.org/api/query',
      authentication: 'none',
    },
    terms: {
      urls: ['https://info.arxiv.org/help/api/tou.html'],
      summary:
        'API arXiv: метаданные научных препринтов — контекст: новые технологии по теме. Метаданные под CC0.',
      conditions: [
        'Только метаданные: полные тексты — с разрешения правообладателя',
        'Соблюдать лимиты частоты из условий API',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'Лимиты частоты — в разделе Rate limits условий API',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 30,
    },
    dataFields: {
      provided: ['заголовок', 'аннотация', 'авторы', 'категория', 'дата'],
      stored: ['заголовок', 'аннотация', 'категория', 'дата', 'ссылка'],
    },
    personalData: { risk: 'low', notes: 'Имена авторов не сохраняются.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Terms of Use for arXiv APIs: «You are free to use descriptive metadata about arXiv e-prints under the terms of the Creative Commons Universal (CC0 1.0) Public Domain Declaration»; «The redistribution of e-prints requires permission from the copyright holder». Роль слабая — контекст.',
    },
  },
  {
    key: 'openalex',
    name: 'OpenAlex: исследования',
    siteUrl: 'https://openalex.org',
    sourceKind: 'other',
    access: {
      method: 'official_api',
      endpoint: 'https://api.openalex.org',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://help.openalex.org/access/pricing/'],
      summary:
        'Индекс научных работ: темы, организации, рост числа публикаций — контекст. Данные под CC0.',
      conditions: ['Только бесплатный дневной бюджет API ($1 в день)'],
    },
    cost: 'Бесплатно до $1 использования API в день; ключ бесплатный',
    limits: {
      provider: '$1 использования в день на бесплатном ключе',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['работы', 'темы', 'организации', 'авторы', 'цитирования'],
      stored: ['тема, год, число работ'],
    },
    personalData: { risk: 'low', notes: 'Имена авторов не сохраняются.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Pricing: «the data is a public good, released under a CC0 public-domain license with no "personal use only" carve-out and no permission to ask»; «every account gets $1 of API usage per day for free». Роль слабая — контекст.',
    },
  },
  {
    key: 'crossref',
    name: 'Crossref: метаданные публикаций',
    siteUrl: 'https://www.crossref.org',
    sourceKind: 'other',
    access: {
      method: 'official_api',
      endpoint: 'https://api.crossref.org',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.crossref.org/documentation/retrieve-metadata/rest-api/'],
      summary: 'REST API Crossref: метаданные научных публикаций — контекст.',
      conditions: [
        'Передавать mailto в запросе (polite pool)',
        'Аннотации могут быть под авторским правом — не сохранять',
      ],
    },
    cost: 'Бесплатно, без регистрации',
    limits: {
      provider: 'Не заявлены; polite pool с mailto',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['работы', 'журналы', 'издатели', 'аннотации'],
      stored: ['тема, год, число работ'],
    },
    personalData: { risk: 'low', notes: 'Имена авторов не сохраняются.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'REST API: «No sign-up is required to use the REST API, and almost none of the metadata is subject to copyright, and you may use it for any purpose. Some abstracts contained in the metadata may be subject to copyright». Роль слабая — контекст.',
    },
  },
  {
    key: 'x-api',
    name: 'X (Twitter)',
    siteUrl: 'https://x.com',
    sourceKind: 'social',
    access: {
      method: 'official_api',
      endpoint: 'https://api.x.com/2',
      authentication: 'api_key',
    },
    terms: {
      urls: [
        'https://developer.x.com/en/developer-terms/agreement-and-policy',
        'https://docs.x.com/x-api/introduction',
      ],
      summary:
        'X API v2: посты по запросу — боли. Оплата за использование: кредиты покупаются заранее.',
      conditions: [
        'Каждая покупка кредитов — трата, одобряемая владельцем (D-007, порог $20)',
        'Удалять пост в течение 24 часов после его удаления на X',
      ],
    },
    cost: 'Оплата за использование, кредиты заранее',
    limits: { provider: 'По купленным кредитам', minIntervalMinutes: 360, maxItemsPerRun: 30 },
    dataFields: { provided: ['посты', 'имена и аккаунты авторов', 'метрики'], stored: [] },
    personalData: { risk: 'high', notes: 'Имена, аккаунты и идентификаторы людей.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'low',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Developer Policy: планы Free, Basic, Pro «are designed for hobbyists, commercial prototyping, early-stage X product integrations»; хранимый контент — удалять «within 24 hours after receiving a request». Документация: «The X API uses pay-per-usage pricing». Нужна оплата — решение владельца.',
    },
  },
  {
    key: 'quora',
    name: 'Quora',
    siteUrl: 'https://www.quora.com',
    sourceKind: 'forum',
    access: {
      method: 'manual',
      endpoint: 'https://www.quora.com',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.quora.com/about/tos'],
      summary: 'Вопросы и ответы — боли. Официального API для чтения не найдено.',
      conditions: ['Не подключать: без API остаётся только скрейпинг'],
    },
    cost: 'Не применимо',
    limits: { provider: 'Не заявлены', minIntervalMinutes: 1_440, maxItemsPerRun: 30 },
    dataFields: { provided: ['вопросы', 'ответы', 'имена авторов'], stored: [] },
    personalData: { risk: 'high', notes: 'Имена и профили авторов.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'low',
    review: {
      verdict: 'needs_review',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-28',
      notes: 'Страницы условий quora.com отвечают 403 программам (28.12, восьмой раз подряд).',
    },
  },
  {
    key: 'indie-hackers',
    name: 'Indie Hackers',
    siteUrl: 'https://www.indiehackers.com',
    sourceKind: 'forum',
    access: {
      method: 'manual',
      endpoint: 'https://www.indiehackers.com',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.indiehackers.com/terms'],
      summary: 'Форум основателей — боли и выручка малых продуктов. Официального API не найдено.',
      conditions: ['Не подключать: без API остаётся только скрейпинг'],
    },
    cost: 'Не применимо',
    limits: { provider: 'Не заявлены', minIntervalMinutes: 1_440, maxItemsPerRun: 30 },
    dataFields: { provided: ['посты', 'комментарии', 'имена авторов'], stored: [] },
    personalData: { risk: 'medium', notes: 'Имена и профили авторов.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'needs_review',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-28',
      notes:
        'Страницы условий indiehackers.com отвечают 403 программам (28.12, восьмой раз подряд).',
    },
  },
  {
    key: 'g2',
    name: 'G2: отзывы о софте',
    siteUrl: 'https://www.g2.com',
    sourceKind: 'review_site',
    access: {
      method: 'manual',
      endpoint: 'https://www.g2.com',
      authentication: 'agreement',
    },
    terms: {
      urls: ['https://legal.g2.com/terms-of-use'],
      summary: 'Отзывы о B2B-софте — боли бизнеса. Сбор данных — только с письменного согласия G2.',
      conditions: ['Не подключать без договора с G2'],
    },
    cost: 'По договору',
    limits: { provider: 'По договору', minIntervalMinutes: 1_440, maxItemsPerRun: 30 },
    dataFields: { provided: ['отзывы', 'оценки', 'имена и должности авторов'], stored: [] },
    personalData: { risk: 'high', notes: 'Имена, должности и компании авторов отзывов.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Terms of Use §9: без «express prior written consent» нельзя «access, collect, copy, scrape, harvest, cache, index, store, archive, or otherwise extract any content or data from the Site, including user reviews». Только по договору с G2.',
    },
  },
  {
    key: 'capterra',
    name: 'Capterra: отзывы о софте',
    siteUrl: 'https://www.capterra.com',
    sourceKind: 'review_site',
    access: {
      method: 'manual',
      endpoint: 'https://www.capterra.com',
      authentication: 'agreement',
    },
    terms: {
      urls: ['https://www.capterra.com/legal/terms-of-use/'],
      summary:
        'Отзывы о софте для малого бизнеса — боли. Сбор данных — только с письменного согласия.',
      conditions: ['Не подключать без договора с Capterra (Gartner Digital Markets)'],
    },
    cost: 'По договору',
    limits: { provider: 'По договору', minIntervalMinutes: 1_440, maxItemsPerRun: 30 },
    dataFields: { provided: ['отзывы', 'оценки', 'имена и должности авторов'], stored: [] },
    personalData: { risk: 'high', notes: 'Имена, должности и компании авторов отзывов.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Terms of Use §10: без «express prior written consent» нельзя «access, collect, copy, scrape, harvest, cache, index, store, archive, or otherwise extract any content or data from the Service, including user reviews». Только по договору.',
    },
  },
  {
    key: 'trustpilot',
    name: 'Trustpilot: отзывы',
    siteUrl: 'https://www.trustpilot.com',
    sourceKind: 'review_site',
    access: {
      method: 'official_api',
      endpoint: 'https://api.trustpilot.com/v1',
      authentication: 'agreement',
    },
    terms: {
      urls: [
        'https://legal.trustpilot.com/for-reviewers/end-user-terms-and-conditions',
        'https://developers.trustpilot.com/',
      ],
      summary:
        'Отзывы о компаниях — боли клиентов. Сбор контента — только с разрешения Trustpilot.',
      conditions: ['Не подключать без разрешения Trustpilot'],
    },
    cost: 'По договору',
    limits: { provider: 'По договору', minIntervalMinutes: 1_440, maxItemsPerRun: 30 },
    dataFields: { provided: ['отзывы', 'оценки', 'имена авторов'], stored: [] },
    personalData: { risk: 'medium', notes: 'Имена авторов отзывов.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Terms: «You must not access, search or collect content from our platform by any means (automated or otherwise) except as provided on our platform or specifically approved by us»; text mining и scraping — только «with our express permission». Только с разрешения Trustpilot.',
    },
  },
  {
    key: 'google-play-reviews',
    name: 'Google Play: отзывы',
    siteUrl: 'https://play.google.com',
    sourceKind: 'review_site',
    access: {
      method: 'official_api',
      endpoint: 'https://androidpublisher.googleapis.com',
      authentication: 'oauth',
    },
    terms: {
      urls: ['https://developers.google.com/android-publisher/reply-to-reviews'],
      summary:
        'Официальный API отдаёт отзывы только о своих приложениях; отзывы о чужих — только скрейпингом.',
      conditions: ['Не подключать'],
    },
    cost: 'Бесплатно',
    limits: {
      provider: 'Квоты Google Play Developer API',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: { provided: ['отзывы о своих приложениях', 'оценки', 'имена авторов'], stored: [] },
    personalData: { risk: 'medium', notes: 'Имена авторов отзывов.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Reply to Reviews API: «allows developers to view and reply to user feedback for their production apps» — только свои приложения. Отзывы о чужих приложениях официально не отдаются; сторонние библиотеки — скрейпинг.',
    },
  },
  {
    key: 'lemmy-world',
    name: 'Lemmy (lemmy.world)',
    siteUrl: 'https://lemmy.world',
    sourceKind: 'forum',
    access: {
      method: 'official_api',
      endpoint: 'https://lemmy.world/api/v3',
      authentication: 'none',
    },
    terms: {
      urls: ['https://legal.lemmy.world/tos/'],
      summary:
        'Крупнейший сервер Lemmy: сообщества по темам, похоже на Reddit — боли. Условия распространяются на API и не запрещают чтение.',
      conditions: [
        'Только чтение публичных постов: без ботов, голосов и сообщений',
        'Без ников и ссылок на профили; текст — после очистки персональных данных',
        'Только посты, созданные на lemmy.world: копии с других серверов Lemmy — под их собственными условиями',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'Явных лимитов нет; robots.txt — Crawl-delay: 60, API не закрыт',
      minIntervalMinutes: 60,
      maxItemsPerRun: 30,
    },
    dataFields: {
      provided: ['посты', 'комментарии', 'сообщества', 'ники авторов'],
      stored: ['заголовок + текст (очищенные)', 'время', 'ссылка на пост'],
    },
    personalData: {
      risk: 'medium',
      notes: 'Ники не сохраняются; контакты и имена в тексте вычищаются.',
    },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'low',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        "Terms of Service: «applies to your access to and active use of https://lemmy.world, it's API's»; «Users are allowed to use any provided method to interact with Lemmy.World, as long as it is in good faith». Правила для ботов касаются публикаций. Запрета на чтение и анализ нет.",
    },
  },
  {
    key: 'threads',
    name: 'Threads (Meta)',
    siteUrl: 'https://www.threads.com',
    sourceKind: 'social',
    access: {
      method: 'official_api',
      endpoint: 'https://graph.threads.net',
      authentication: 'oauth',
    },
    terms: {
      urls: [
        'https://developers.facebook.com/docs/threads/keyword-search',
        'https://developers.facebook.com/terms/',
      ],
      summary:
        'Threads API: поиск публичных постов по словам — боли. Нужна проверка приложения Meta (разрешение threads_keyword_search) и Meta Platform Terms.',
      conditions: [
        'Приложение Meta с одобренным разрешением threads_keyword_search',
        'Meta Platform Terms: без слежки за людьми и без передачи данных третьим лицам',
      ],
    },
    cost: 'Бесплатно; нужна проверка приложения Meta',
    limits: {
      provider: '2 200 запросов за скользящие 24 часа на пользователя',
      minIntervalMinutes: 360,
      maxItemsPerRun: 30,
    },
    dataFields: { provided: ['посты', 'имена и аккаунты авторов'], stored: [] },
    personalData: { risk: 'high', notes: 'Имена и аккаунты авторов.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'low',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-03',
      notes:
        'Keyword search: «If your app has not been approved for the threads_keyword_search permission, the search will be performed only on posts owned by the authenticated user. After approval, public posts will be searchable». Лимит: «a maximum of 2,200 queries within a rolling 24-hour period».',
    },
  },
  {
    key: 'tumblr',
    name: 'Tumblr',
    siteUrl: 'https://www.tumblr.com',
    sourceKind: 'social',
    access: {
      method: 'official_api',
      endpoint: 'https://api.tumblr.com/v2',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://www.tumblr.com/docs/api_agreement'],
      summary: 'Tumblr API: посты по тегам. Хранить контент можно не дольше трёх дней.',
      conditions: ['Не подключать: доказательства в ROI Dealer хранятся бессрочно'],
    },
    cost: 'Бесплатно с ключом',
    limits: { provider: 'Лимиты API Tumblr', minIntervalMinutes: 360, maxItemsPerRun: 30 },
    dataFields: { provided: ['посты', 'теги', 'имена блогов'], stored: [] },
    personalData: { risk: 'high', notes: 'Имена блогов и личные истории.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'low',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'API Agreement: «Under no circumstances will you or your Licensee Applications store or cache Content for longer than three (3) days». Evidence в ROI Dealer — постоянная запись с историей, условие несовместимо.',
    },
  },
  {
    key: 'fred',
    name: 'FRED (ФРС Сент-Луиса)',
    siteUrl: 'https://fred.stlouisfed.org',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.stlouisfed.org/fred',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://fred.stlouisfed.org/docs/api/terms_of_use.html'],
      summary:
        'FRED API: экономические ряды США — цены, занятость, продажи — контекст рынка. Ряды госагентств США — свободно; ряды третьих лиц — только с их разрешения.',
      conditions: [
        'Ключ API после регистрации владельца — переменная FRED_API_KEY',
        'Только ряды госагентств США (BLS, BEA, Census и др.); ряды третьих лиц — с разрешения их владельцев',
        'Пометка в системе: «This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.»',
        'Ряды размера рынка ждут решения о хранении (05b)',
      ],
    },
    cost: 'Бесплатно, ключ после регистрации',
    limits: {
      provider: 'Лимиты в условиях не указаны',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['ряд', 'дата', 'значение', 'владелец ряда'],
      stored: ['ряд, дата, значение'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты; людей в данных нет.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-14',
      notes:
        'FRED API Terms of Use: «Before using data series owned by third parties for anything other than your own personal use, you must contact the data owner to obtain permission»; обязательна пометка «This product uses the FRED® API but is not endorsed or certified by the Federal Reserve Bank of St. Louis.» Запрета на коммерческое использование нет; берём только ряды госагентств США.',
    },
  },
  {
    key: 'us-bea',
    name: 'US BEA: экономика по отраслям',
    siteUrl: 'https://www.bea.gov',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://apps.bea.gov/api/data',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://apps.bea.gov/API/_pdf/bea_api_tos.pdf'],
      summary: 'BEA API: ВВП и расходы по отраслям и штатам США — размер рынка.',
      conditions: [
        'Показывать: «This product uses the Bureau of Economic Analysis (BEA) Data API but is not endorsed or certified by BEA.»',
        'Не изменять данные, оставляя BEA источником',
        'Коннектор — после решения о хранении рядов (05b)',
      ],
    },
    cost: 'Бесплатно, ключ по e-mail',
    limits: {
      provider: 'Не заявлены; BEA вправе ограничить',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['таблица', 'отрасль', 'регион', 'год', 'значение'],
      stored: ['таблица, отрасль, регион, год, значение'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты; людей в данных нет.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Terms of Service: «You may use the BEA API to develop a service or service to search, display, analyze, retrieve, view and otherwise "get" information from BEA data». Нужна оговорка о неодобрении BEA. Ключ бесплатный: apps.bea.gov/API/signup/.',
    },
  },
  {
    key: 'uk-nomis',
    name: 'UK Nomis: рынок труда',
    siteUrl: 'https://www.nomisweb.co.uk',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://www.nomisweb.co.uk/api/v01',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://www.nomisweb.co.uk/api/v01/help',
        'https://www.nomisweb.co.uk/home/copyright.asp',
        'https://www.nomisweb.co.uk/home/terms.asp',
      ],
      summary:
        'Nomis API (ONS): занятость и компании по отраслям и районам Великобритании. Open Government Licence.',
      conditions: [
        'Указывать источник: «Source: Office for National Statistics (Nomis)»',
        'Материалы третьих лиц на сайте лицензией не покрыты',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'Число одновременных запросов ограничено; до 25 000 ячеек в выгрузке',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: { provided: ['набор данных', 'район', 'отрасль', 'значение'], stored: [] },
    personalData: { risk: 'low', notes: 'Агрегаты; людей в данных нет.' },
    markets: ['GB'],
    languages: ['en'],
    evidenceMarket: 'GB',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-03',
      notes:
        'Страница Copyright: «anyone wishing to use or re-use ONS material, whether commercially or privately, may do so freely without a specific application for a licence, subject to the conditions of the OGL». Справка API: «You have a 25000 cell limit».',
    },
  },
  {
    key: 'regulations-gov',
    name: 'Regulations.gov',
    siteUrl: 'https://www.regulations.gov',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.regulations.gov/v4',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://open.gsa.gov/api/regulationsgov/'],
      summary:
        'Regulations.gov API: проекты правил США и публичные комментарии к ним — регуляторный контекст и жалобы компаний.',
      conditions: [
        'Только чтение (GET); Comment API для отправки комментариев не используем',
        'Комментарии — только после очистки персональных данных: в них имена',
      ],
    },
    cost: 'Бесплатно, ключ api.data.gov',
    limits: {
      provider: 'Лимиты ключа api.data.gov',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 30,
    },
    dataFields: {
      provided: ['документы', 'досье', 'комментарии', 'имена комментаторов'],
      stored: ['текст комментария (очищенный)', 'дата', 'ссылка'],
    },
    personalData: {
      risk: 'medium',
      notes: 'Имена комментаторов не сохраняются; имена и контакты в тексте вычищаются.',
    },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Terms of Participation касаются только отправки комментариев через Comment API. Для чтения ограничений нет: «Regulations.gov offers a GET API for documents, comments, dockets»; «The APIs allow for users to find creative ways to present regulatory data». Ключ бесплатный: api.data.gov.',
    },
  },
  {
    key: 'guardian',
    name: 'The Guardian: Open Platform',
    siteUrl: 'https://www.theguardian.com',
    sourceKind: 'news',
    access: {
      method: 'official_api',
      endpoint: 'https://content.guardianapis.com',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://www.theguardian.com/open-platform/terms-and-conditions'],
      summary: 'Статьи Guardian. Условия запрещают обработку AI и хранение дольше 24 часов.',
      conditions: ['Не подключать'],
    },
    cost: 'Бесплатный ключ для некоммерческого использования',
    limits: { provider: 'Лимиты ключа', minIntervalMinutes: 1_440, maxItemsPerRun: 30 },
    dataFields: { provided: ['статьи', 'заголовки', 'разделы', 'авторы'], stored: [] },
    personalData: { risk: 'low', notes: 'Имена авторов и героев статей.' },
    markets: ['GB', 'US', 'AU'],
    languages: ['en'],
    defaultTrust: 'high',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Open Platform Terms: нельзя использовать контент «with any machine learning and/or artificial intelligence technologies to generate any data or content»; «you must not keep any OP Content for longer than 24 hours». Разбор в ROI Dealer — AI, доказательства хранятся бессрочно.',
    },
  },
  {
    key: 'newsapi',
    name: 'NewsAPI',
    siteUrl: 'https://newsapi.org',
    sourceKind: 'news',
    access: {
      method: 'official_api',
      endpoint: 'https://newsapi.org/v2',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://newsapi.org/terms', 'https://newsapi.org/pricing'],
      summary:
        'Агрегатор новостей. Бесплатный план — только для разработки; для работы — подписка от $449 в месяц.',
      conditions: ['Не подключать: подписка дороже лимитов D-007'],
    },
    cost: 'Подписка от $449 в месяц',
    limits: { provider: 'По подписке', minIntervalMinutes: 360, maxItemsPerRun: 30 },
    dataFields: { provided: ['заголовок', 'описание', 'источник', 'ссылка', 'дата'], stored: [] },
    personalData: { risk: 'low', notes: 'В заголовках бывают имена людей.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-10-20',
      notes:
        'Terms: Developer plan «may be used for development and testing in a development environment only, and cannot be used in a staging or production environment». Pricing: подписки $449 и $1749 в месяц — выше лимитов D-007. Для контекста есть бесплатный GDELT.',
    },
  },
  {
    key: 'microsoft-ads-keywords',
    name: 'Microsoft Advertising: объёмы поиска',
    siteUrl: 'https://ads.microsoft.com',
    sourceKind: 'search_trends',
    access: {
      method: 'official_api',
      endpoint: 'https://adinsight.api.bingads.microsoft.com',
      authentication: 'oauth',
    },
    terms: {
      urls: ['https://learn.microsoft.com/en-us/advertising/guides/get-started'],
      summary:
        'Ad Insight API: оценки объёма поиска Bing по словам — спрос. Нужны аккаунт Microsoft Advertising и developer token.',
      conditions: [
        'Аккаунт Microsoft Advertising (соглашение рекламодателя) и developer token из Developer Portal',
        'Вход владельца через OAuth; ключ не передаётся в чат',
      ],
    },
    cost: 'API бесплатно; нужен аккаунт рекламодателя',
    limits: { provider: 'Не проверено', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: { provided: ['ключевое слово', 'объём поиска', 'конкуренция'], stored: [] },
    personalData: { risk: 'low', notes: 'Агрегаты по запросам; людей в данных нет.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'high',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-03',
      notes:
        'Get started: «To use Bing Ads APIs, you must have a developer token and valid user credentials. If you do not yet have a Microsoft Advertising account, you can sign up via the Microsoft Advertising web application». Отдельной страницы условий API нет (404) — действуют условия аккаунта рекламодателя.',
    },
  },
  {
    key: 'google-ads-transparency',
    name: 'Google Ads Transparency Center',
    siteUrl: 'https://adstransparency.google.com',
    sourceKind: 'other',
    access: {
      method: 'export',
      endpoint:
        'https://console.cloud.google.com/marketplace/product/bigquery-public-data/google-ads-transparency-center',
      authentication: 'oauth',
    },
    terms: {
      urls: [
        'https://support.google.com/adspolicy/answer/13733850',
        'https://adstransparency.google.com/faq',
        'https://cloud.google.com/bigquery/public-data',
      ],
      summary:
        'Объявления рекламодателей Google: кто и что рекламирует на рынке. Через API — только реклама в ЕЭЗ; для рынков D-008 остаётся лишь сайт.',
      conditions: [
        'Не подключать: для рынков D-008 данных через API нет, а сайт — не API',
        'Владелец смотрит рекламу конкурентов на сайте вручную и пишет заметку своими словами',
      ],
    },
    cost: 'BigQuery: «The first 1 TB per month is free»; нужен проект Google Cloud',
    limits: { provider: 'Не проверено', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: {
      provided: ['рекламодатель', 'текст и формат объявления', 'страны и даты показа'],
      stored: [],
    },
    personalData: {
      risk: 'medium',
      notes: 'Рекламодатели — компании, но бывают и частные лица (имя в верификации).',
    },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-08',
      notes:
        '8.12: справка Google «Ads transparency»: «Google provides API access to data about ads served in the EEA in the Ads Transparency Center»; «Google may provide regulators and self-regulatory organizations with API access … about ads served outside of the EEA». Для US, GB, CA, AU доступа через API нет; другой путь — скрейпинг сайта с капчей (§2.21). Ручной просмотр сайта владельцем — не источник системы.',
    },
  },
  {
    key: 'uk-bank-holidays',
    name: 'UK: государственные праздники',
    siteUrl: 'https://www.gov.uk/bank-holidays',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://www.gov.uk/bank-holidays.json',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.gov.uk/bank-holidays', 'https://www.gov.uk/help/terms-conditions'],
      summary:
        'gov.uk: государственные праздники Англии и Уэльса, Шотландии и Северной Ирландии в JSON — для календаря «Пульса».',
      conditions: [
        'Open Government Licence v3.0: указывать источник',
        'Запрашивать редко: даты меняются раз в год',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'Явных лимитов нет; статический JSON',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 100,
    },
    dataFields: {
      provided: ['регион', 'дата', 'название праздника'],
      stored: ['регион, дата, название'],
    },
    personalData: { risk: 'low', notes: 'Календарные даты; людей в данных нет.' },
    markets: ['GB'],
    languages: ['en'],
    evidenceMarket: 'GB',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-03',
      notes:
        'Страница gov.uk/bank-holidays: «All content is available under the Open Government Licence v3.0, except where otherwise stated». OGL разрешает коммерческое использование с указанием источника. Данные отдаёт /bank-holidays.json.',
    },
  },
  {
    key: 'us-federal-holidays',
    name: 'US: федеральные праздники',
    siteUrl: 'https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/',
    sourceKind: 'dataset',
    access: {
      method: 'manual',
      endpoint: 'https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.opm.gov/policy-data-oversight/pay-leave/federal-holidays/'],
      summary:
        'OPM: список федеральных праздников США по годам — для календаря «Пульса». Произведение правительства США, общественное достояние.',
      conditions: [
        'Произведение правительства США: 17 U.S.C. §105, без ограничений',
        'API нет: даты вносятся по странице OPM раз в год',
      ],
    },
    cost: 'Бесплатно',
    limits: {
      provider: 'API нет; страница с расписанием по годам',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 20,
    },
    dataFields: { provided: ['год', 'дата', 'название праздника'], stored: ['дата, название'] },
    personalData: { risk: 'low', notes: 'Календарные даты; людей в данных нет.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-03',
      notes:
        'Страница OPM «Federal Holidays» перечисляет расписания 2026 и 2027. Произведение федерального правительства США — общественное достояние (17 U.S.C. §105). Машинного API нет: вносим даты по странице раз в год.',
    },
  },
  {
    key: 'au-public-holidays',
    name: 'Australia: государственные праздники',
    siteUrl: 'https://data.gov.au/data/dataset/australian-holidays-machine-readable-dataset',
    sourceKind: 'dataset',
    access: {
      method: 'export',
      endpoint: 'https://data.gov.au/data/api/3/action/package_show',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://data.gov.au/data/dataset/australian-holidays-machine-readable-dataset',
        'https://creativecommons.org/licenses/by/3.0/au/',
      ],
      summary:
        'data.gov.au (Department of the Prime Minister and Cabinet): государственные праздники Австралии по штатам в CSV — для календаря «Пульса».',
      conditions: [
        'Creative Commons Attribution 3.0 Australia: указывать источник',
        'Брать годовой CSV: данные меняются раз в год',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'Явных лимитов нет; годовые CSV через CKAN',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 100,
    },
    dataFields: {
      provided: ['штат', 'дата', 'название праздника'],
      stored: ['штат, дата, название'],
    },
    personalData: { risk: 'low', notes: 'Календарные даты; людей в данных нет.' },
    markets: ['AU'],
    languages: ['en'],
    evidenceMarket: 'AU',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-03',
      notes:
        'CKAN package_show: «license_title: Creative Commons Attribution 3.0 Australia», организация — Department of the Prime Minister and Cabinet. Годовые CSV с праздниками по штатам.',
    },
  },
  {
    key: 'ca-public-holidays',
    name: 'Canada: государственные праздники',
    siteUrl: 'https://www.canada.ca/en/revenue-agency/services/tax/public-holidays.html',
    sourceKind: 'dataset',
    access: {
      method: 'manual',
      endpoint: 'https://www.canada.ca/en/revenue-agency/services/tax/public-holidays.html',
      authentication: 'agreement',
    },
    terms: {
      urls: [
        'https://www.canada.ca/en/revenue-agency/services/tax/public-holidays.html',
        'https://www.canada.ca/en/transparency/terms.html',
      ],
      summary:
        'canada.ca: государственные праздники Канады — для календаря «Пульса». Коммерческое использование материалов сайта — только с письменного разрешения.',
      conditions: [
        'Коммерческое воспроизведение — только с письменного разрешения администратора авторских прав',
        'Альтернатива — наборы под Open Government Licence – Canada на open.canada.ca (не проверено)',
      ],
    },
    cost: 'Бесплатно',
    limits: {
      provider: 'Страница со списком праздников на год',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 20,
    },
    dataFields: { provided: ['дата', 'название праздника'], stored: [] },
    personalData: { risk: 'low', notes: 'Календарные даты; людей в данных нет.' },
    markets: ['CA'],
    languages: ['en'],
    evidenceMarket: 'CA',
    defaultTrust: 'high',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-14',
      notes:
        'canada.ca «Terms and conditions» (2025-09-05): «you may reproduce the materials in whole or in part for non-commercial purposes»; для коммерческих целей воспроизводить нельзя «without prior written permission from the copyright administrator». Страница праздников (2026-01-06) лицензию не называет.',
    },
  },
  {
    key: 'oecd',
    name: 'OECD: статистика',
    siteUrl: 'https://www.oecd.org',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://sdmx.oecd.org/public/rest',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.oecd.org/en/about/terms-conditions.html'],
      summary: 'OECD Data API: экономика и занятость по странам — контекст.',
      conditions: ['Подключать только после чтения условий'],
    },
    cost: 'Бесплатно, без ключа',
    limits: { provider: 'Не проверено', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: { provided: ['страна', 'показатель', 'период', 'значение'], stored: [] },
    personalData: { risk: 'low', notes: 'Агрегаты по странам; людей в данных нет.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'high',
    review: {
      verdict: 'needs_review',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-28',
      notes: 'Страницы условий oecd.org отвечают 403 программам (28.12, восьмой раз подряд).',
    },
  },
  {
    key: 'openfda',
    name: 'openFDA',
    siteUrl: 'https://open.fda.gov',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.fda.gov',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://open.fda.gov/terms/',
        'https://open.fda.gov/license/',
        'https://open.fda.gov/apis/authentication/',
      ],
      summary:
        'openFDA (FDA США): отзывы продуктов (recalls), сообщения о проблемах с лекарствами, едой, косметикой и медицинскими изделиями — контекст для ниш здоровья и потребительских товаров.',
      conditions: [
        'Только контекст: никаких медицинских обещаний в продуктах и страницах',
        'Не утверждать, что FDA одобряет нас или наши продукты',
        'Хранить счётчики и короткие выдержки без имён, контактов и номеров',
      ],
    },
    cost: 'Бесплатно; ключ необязателен (больше лимит с бесплатным ключом)',
    limits: {
      provider:
        'Без ключа: 240 запросов в минуту и 1 000 в день с одного IP; с ключом — 120 000 в день',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: [
        'отзывы продуктов',
        'сообщения о нежелательных событиях',
        'категории продуктов',
        'даты',
      ],
      stored: ['категория', 'причина отзыва или проблемы (очищенная выдержка)', 'дата', 'ссылка'],
    },
    personalData: {
      risk: 'medium',
      notes:
        'Сообщения о нежелательных событиях содержат возраст, пол и симптомы; сохраняются только категория, причина и дата, текст проходит очистку.',
    },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-09',
      notes:
        'Terms of Service: «the content, data, documentation, code, and related materials on openFDA is public domain and made available with a Creative Commons CC0 1.0 Universal dedication… You can copy, modify, distribute, and perform the work, even for commercial purposes, all without asking permission». Лимиты — со страницы Authentication.',
    },
  },
  {
    key: 'nhtsa-complaints',
    name: 'NHTSA Complaints',
    siteUrl: 'https://www.nhtsa.gov',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.nhtsa.gov/complaints',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://www.nhtsa.gov/nhtsa-datasets-and-apis',
        'https://www.nhtsa.gov/about-nhtsa/website-policies',
        'https://catalog.data.gov/dataset/nhtsas-office-of-defects-investigation-odi-complaints-nhtsa-api',
        'https://catalog.data.gov/harvest_record/1e41a901-14fc-4dc3-88bb-13bd81ab19ee/raw',
      ],
      summary:
        'Жалобы владельцев автомобилей в NHTSA (США): текст проблемы, компонент, марка и год — боли автомобильной ниши.',
      conditions: [
        'Коннектор — когда в плане появится автомобильная ниша (§2.15): API отдаёт жалобы по марке, модели и году',
        'Не хранить VIN, имена и контакты; текст жалобы — только после очистки',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'Лимиты не опубликованы в прочитанных текстах; nhtsa.gov закрыт для программ',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 30,
    },
    dataFields: {
      provided: ['текст жалобы', 'компонент', 'марка, модель, год', 'даты', 'часть VIN'],
      stored: [],
    },
    personalData: {
      risk: 'medium',
      notes:
        'NHTSA сама закрывает VIN и даты в тексте как [XXX]; в ответе API есть часть VIN — не хранится. Имена и контакты в тексте вычищаются.',
    },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-08',
      notes:
        "8.12: data.gov, запись DOT-81 «NHTSA's Office of Defects Investigation (ODI) - Complaints» — метаданные министерства транспорта США, издатель NHTSA: «license: http://www.usa.gov/publicdomain/label/1.0/», «accessLevel: public»; у записи «Complaints - NHTSA API» — «rights: public». Данные — общественное достояние США. Страницы nhtsa.gov отвечают 403 программам; лимиты API не прочитаны — свои лимиты вежливые.",
    },
  },
  {
    key: 'uk-petitions',
    name: 'UK Parliament Petitions',
    siteUrl: 'https://petition.parliament.uk',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://petition.parliament.uk/petitions.json',
      authentication: 'none',
    },
    terms: {
      urls: ['https://petition.parliament.uk/help', 'https://petition.parliament.uk/privacy'],
      summary:
        'Петиции парламенту Великобритании: что люди просят изменить и сколько подписей набрано — боли и спрос на рынке GB.',
      conditions: [
        'Указывать источник: «Contains public sector information licensed under the Open Government Licence v3.0»',
        'Не хранить имя автора петиции (creator_name)',
        'Брать только официальные JSON-страницы сайта, без перебора подписей',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'Лимиты не опубликованы; страница — 50 петиций',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: [
        'текст петиции',
        'обоснование',
        'число подписей',
        'даты',
        'ответ правительства',
        'имя автора',
      ],
      stored: ['текст петиции (очищенный)', 'число подписей', 'дата', 'ссылка'],
    },
    personalData: {
      risk: 'medium',
      notes: 'Имя автора петиции не сохраняется; имена в тексте вычищаются redactPersonalData.',
    },
    markets: ['GB'],
    languages: ['en'],
    evidenceMarket: 'GB',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-16',
      notes:
        'Подвал сайта: «All content is available under the Open Government Licence v3.0, except where otherwise stated». На странице каждой петиции — ссылка «Get petition data in JSON format»; список — petitions.json. OGL v3.0 разрешает коммерческое использование с указанием источника.',
    },
  },
  {
    key: 'dom-ria-prices',
    name: 'DIM.RIA: средние цены недвижимости',
    siteUrl: 'https://dom.ria.com',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://developers.ria.com/dom/average_price',
      authentication: 'api_key',
    },
    terms: {
      urls: [
        'https://docs-developers.ria.com/en/dim_ria/average_price_dim',
        'https://docs-developers.ria.com/en/dim_ria/how_to_work_with_api',
        'https://www.ria.com/uk/offert/',
      ],
      summary:
        'Средняя цена недвижимости DIM.RIA по области, городу, району, типу, площади и комнатам — для честной цены своих объектов (D-040).',
      conditions: [
        'Ссылка на DIM.RIA с гиперссылкой — на публичной странице, открытой для индексации (страница объекта или «Источники данных»)',
        'Только средние цены и справочники: без объявлений, телефонов и данных людей (оферта RIA.com, п. 1.21.1)',
        'Цены приходят в гривнах — владельцу показывать в $ по курсу НБУ на дату',
      ],
    },
    cost: 'Фримиум: бесплатный пакет с лимитом запросов, сверх — платные пакеты; ключ после регистрации на developers.ria.com',
    limits: {
      provider: 'Лимит запросов пакета; платный пакет — 30 дней или до исчерпания лимита',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 20,
    },
    dataFields: {
      provided: ['число объявлений', 'средняя цена', 'распределение цен', 'параметры выборки'],
      stored: ['средняя цена', 'число объявлений', 'параметры выборки', 'период'],
    },
    personalData: {
      risk: 'low',
      notes: 'Только сводные цены и счётчики; объявления и контакты не запрашиваются.',
    },
    markets: ['UA'],
    languages: ['uk'],
    evidenceMarket: 'UA',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-23',
      notes:
        "Документация: «Єдиною обов'язковою вимогою для використання сервісів є наяність посилання на використовуваний сервіс проекту … з гіперпосиланням на сторінку проекту … не закритої для індексації пошуковими системами»; метод средней цены прямо разрешает «розміщувати отриману інформацію на вашому сайті». Оферта (п. 1.21.1) запрещает автоматический сбор телефонов — мы их не берём.",
    },
  },
  {
    key: 'telegram-channels',
    name: 'Telegram: публичные каналы',
    siteUrl: 'https://telegram.org',
    sourceKind: 'social',
    access: {
      method: 'official_api',
      endpoint: 'https://core.telegram.org/api',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://core.telegram.org/api/terms', 'https://telegram.org/tos/content-licensing'],
      summary:
        'Посты публичных каналов — боли и спрос, важно для Украины. Условия запрещают использовать данные платформы для работы AI.',
      conditions: [
        'Не подключать: разбор чужих постов AI запрещён',
        'Посты из Telegram, пересланные в бот, AI не разбирает: согласия авторов нет',
      ],
    },
    cost: 'Бесплатно; api_id после регистрации приложения',
    limits: {
      provider: 'Не изучались: источник запрещён условиями',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 1,
    },
    dataFields: { provided: ['посты каналов', 'названия каналов', 'просмотры'], stored: [] },
    personalData: {
      risk: 'medium',
      notes: 'Авторы постов и имена в тексте; согласия авторов на анализ нет.',
    },
    markets: ['UA'],
    languages: ['uk', 'ru'],
    defaultTrust: 'low',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-23',
      notes:
        'Terms of Service for Content Licensing: «Access to user-generated content for any purpose other than ordinary, legitimate, and intended use of the Telegram platform as its user is prohibited»; «prohibits the scraping, indexing, harvesting, aggregation or use of data obtained from its platform to … engage in the … deployment of artificial intelligence». Исключение — явное согласие каждого автора.',
    },
  },
  {
    key: 'ticketmaster-discovery',
    name: 'Ticketmaster: события',
    siteUrl: 'https://developer.ticketmaster.com',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://app.ticketmaster.com/discovery/v2',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://developer.ticketmaster.com/support/terms-of-use/'],
      summary:
        'Discovery API: концерты, спорт, шоу по городам — спрос на впечатления. Доход от использования API — только по партнёрским условиям.',
      conditions: ['Не подключать без письменного разрешения Ticketmaster на фоновую аналитику'],
    },
    cost: 'Бесплатно с ключом',
    limits: {
      provider: 'Ticketmaster вправе ограничить или закрыть фоновые массовые вызовы',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 20,
    },
    dataFields: { provided: ['события', 'площадки', 'даты', 'цены билетов'], stored: [] },
    personalData: { risk: 'low', notes: 'Данные о событиях; людей нет.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-23',
      notes:
        'Terms of Use: нельзя «derive revenues from the use or provision of the Ticketmaster API, whether for direct commercial or monetary gain or otherwise, except as set forth below» — дальше только партнёрские условия; «we reserve the right to rate limit or block applications that make a large number of calls to the API that are not primarily in response to direct user actions». Для фоновой аналитики нужно письменное разрешение.',
    },
  },
  {
    key: 'meta-ad-library',
    name: 'Meta: библиотека рекламы (Ad Library API)',
    siteUrl: 'https://www.facebook.com/ads/library',
    sourceKind: 'other',
    access: {
      method: 'official_api',
      endpoint: 'https://graph.facebook.com/v27.0/ads_archive',
      authentication: 'oauth',
    },
    terms: {
      urls: [
        'https://developers.facebook.com/docs/marketing-api/reference/ads_archive/',
        'https://developers.facebook.com/terms/',
      ],
      summary:
        'Реклама конкурентов в Facebook и Instagram. API отдаёт коммерческую рекламу только из ЕС; для США и других рынков D-008 — лишь политическую.',
      conditions: [
        'Не подключать: для рынков D-008 коммерческой рекламы через API нет, а сайт библиотеки — не API',
        'Владелец смотрит рекламу конкурентов на сайте библиотеки вручную и пишет заметку своими словами',
      ],
    },
    cost: 'Бесплатно; доступ — после подтверждения личности в Meta',
    limits: {
      provider: 'Лимиты Graph API; не изучались — источник не подходит',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 1,
    },
    dataFields: {
      provided: [
        'тексты и креативы объявлений',
        'страницы рекламодателей',
        'даты показа',
        'страны',
      ],
      stored: [],
    },
    personalData: {
      risk: 'medium',
      notes: 'Страницы рекламодателей бывают личными; в объявлениях встречаются люди.',
    },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-30',
      notes:
        'Справочник ads_archive: «Ads that did not reach any location in the EU will only return if they are about social issues, elections or politics». Коммерческая реклама США, GB, CA, AU через API недоступна; другой путь — только скрейпинг сайта (§2.21). Ручной просмотр сайта владельцем — не источник системы.',
    },
  },
  {
    key: 'tiktok-commercial-content',
    name: 'TikTok: Commercial Content API (реклама)',
    siteUrl: 'https://developers.tiktok.com/products/commercial-content-api',
    sourceKind: 'other',
    access: {
      method: 'official_api',
      endpoint: 'https://open.tiktokapis.com',
      authentication: 'agreement',
    },
    terms: {
      urls: [
        'https://developers.tiktok.com/products/commercial-content-api',
        'https://www.tiktok.com/legal/page/global/tik-tok-developer-terms-of-service/en',
      ],
      summary:
        'Библиотека рекламы TikTok по заявке; сейчас только реклама из стран ЕС. Цель использования ограничена надзором и исследованием рисков рекламы.',
      conditions: [
        'Не подключать: условия разрешают данные только для надзора и исследований, не для коммерческого анализа',
        'Тренды и топ-рекламу владелец смотрит в TikTok Creative Center вручную',
      ],
    },
    cost: 'Бесплатно, доступ по заявке',
    limits: {
      provider: 'Не изучались: цель использования не подходит',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 1,
    },
    dataFields: { provided: ['объявления', 'рекламодатели', 'таргетинг', 'охват'], stored: [] },
    personalData: { risk: 'medium', notes: 'Рекламодатели бывают людьми; в роликах — люди.' },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-30',
      notes:
        'Developer Terms: «CCL Purposes: means to facilitate supervision and research into emerging risks brought about by the distribution of advertising and/or commercial content online». Страница API: «in this phase we are ONLY including data from EU countries». Наш коммерческий анализ рынков D-008 под эти цели не подходит.',
    },
  },
  {
    key: 'instagram-hashtag-search',
    name: 'Instagram: поиск по хэштегам (Graph API)',
    siteUrl: 'https://www.instagram.com',
    sourceKind: 'social',
    access: {
      method: 'official_api',
      endpoint: 'https://graph.facebook.com/v27.0/ig_hashtag_search',
      authentication: 'oauth',
    },
    terms: {
      urls: [
        'https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-hashtag-search/',
        'https://developers.facebook.com/terms/',
      ],
      summary:
        'Публичные посты по хэштегу: что сейчас популярно в нише. Нужен бизнес-аккаунт и проверка приложения Meta на «Instagram Public Content Access».',
      conditions: [
        'Подключать только после одобрения App Review с честно описанной целью',
        'Не больше 30 хэштегов за 7 дней; хранить только числа и параметры приёма, не посты',
      ],
    },
    cost: 'Бесплатно; проверка приложения Meta',
    limits: {
      provider: 'Не больше 30 уникальных хэштегов за 7 дней на аккаунт',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 30,
    },
    dataFields: {
      provided: ['посты по хэштегу', 'подписи', 'число лайков и комментариев', 'ссылки'],
      stored: [],
    },
    personalData: {
      risk: 'high',
      notes: 'Подписи и ролики — чужой контент с людьми; профили авторов не хранить никогда.',
    },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-11-30',
      notes:
        'Справочник IG Hashtag Search: «Features: Instagram Public Content Access»; «You can query a maximum of 30 unique hashtags within a 7 day period». Platform Terms 3.a: запрещено «Processing Platform Data for purposes other than the applicable permitted purposes set forth in Meta’s Developer Docs». Нужно одобрение App Review.',
    },
  },
  {
    key: 'pinterest-trends',
    name: 'Pinterest: тренды запросов (Trends API)',
    siteUrl: 'https://trends.pinterest.com',
    sourceKind: 'search_trends',
    access: {
      method: 'official_api',
      endpoint: 'https://api.pinterest.com/v5/trends/keywords',
      authentication: 'oauth',
    },
    terms: {
      urls: [
        'https://developers.pinterest.com/docs/api/v5/trending_keywords-list/',
        'https://developers.pinterest.com/terms/',
        'https://policy.pinterest.com/en/developer-guidelines',
      ],
      summary:
        'Растущие, месячные, годовые и сезонные запросы аудитории Pinterest по странам (US, CA, GB+IE, AU+NZ) и интересам — красота, дом, еда, мода: сигнал спроса для вертикалей.',
      conditions: [
        'Подключать только после письменного согласия Pinterest на хранение (письма достаточно)',
        'Нужны бизнес-аккаунт, приложение разработчика и ссылка на политику конфиденциальности',
        'Хранить только слова запросов и числа роста — не пины и не аккаунты',
      ],
    },
    cost: 'Бесплатно; приложение разработчика Pinterest',
    limits: {
      provider: 'Категория лимитов trends_read; размер в прочитанных текстах не указан',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: [
        'слова запросов',
        'рост за неделю, месяц и год',
        'тип тренда',
        'доли по полу и возрасту',
      ],
      stored: [],
    },
    personalData: {
      risk: 'low',
      notes: 'Агрегаты по запросам; людей и аккаунтов в ответе нет.',
    },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'high',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-08',
      notes:
        'Developer and API Terms (ред. август 2026), п. 4: «you may not store any information accessed through the Materials without Pinterest’s express prior written consent». Developer Guidelines: «Instead, call the API each time you need to access information»; «platform insights, benchmarking, or competitor research features» — только «with explicit written authorization from Pinterest (email is sufficient)».',
    },
  },
  {
    key: 'etsy-open-api',
    name: 'Etsy Open API v3',
    siteUrl: 'https://www.etsy.com',
    sourceKind: 'marketplace',
    access: {
      method: 'official_api',
      endpoint: 'https://openapi.etsy.com/v3',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://developers.etsy.com/documentation/', 'https://www.etsy.com/legal/api'],
      summary:
        'Товары и магазины Etsy: что продаётся в нишах подарков, декора и рукоделия — спрос для товарной вертикали.',
      conditions: [
        'Не подключать: новый ключ дают только продавцу для своего магазина, Commercial Access — только старым Personal Apps',
        'Скрейпинг сайта запрещён условиями Etsy',
      ],
    },
    cost: 'Бесплатно; нужен свой магазин Etsy',
    limits: {
      provider: 'Лимиты не изучались — источник не подходит',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 1,
    },
    dataFields: {
      provided: ['объявления и цены', 'магазины', 'отзывы', 'избранное'],
      stored: [],
    },
    personalData: {
      risk: 'medium',
      notes: 'Магазины часто ведут частные лица; в отзывах — имена покупателей.',
    },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-08',
      notes:
        'Документация Open API v3: «New apps are created as Seller Apps»; «Seller App Access is for your own shop use only»; «Commercial Access can only be requested by developers who already have an approved Personal App. Creating new Personal Apps is no longer available»; «Screen-scraping is not allowed». Изучать чужие товары через API нам нельзя. Полные условия etsy.com/legal/api — 403 программам.',
    },
  },
  {
    key: 'us-nws-weather',
    name: 'US: погода и предупреждения (NWS)',
    siteUrl: 'https://www.weather.gov',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.weather.gov',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://www.weather.gov/documentation/services-web-api',
        'https://www.weather.gov/disclaimer',
      ],
      summary:
        'API Национальной метеослужбы США: предупреждения и прогнозы по районам — сезонные поводы горячих тем (жара, бури, холод) для вертикалей дом, здоровье и товары (D-052).',
      conditions: [
        'User-Agent с названием и контактом (PUBLIC_CONTACT_EMAIL)',
        'При недоступности — повтор не чаще раза в минуту',
        'Не выдавать данные NWS за свои; название и эмблема NWS — товарные знаки',
        'Храним только агрегаты: тип предупреждения, штат, даты',
        'Коннектор — с частью 3 фазы 06b',
      ],
    },
    cost: 'Бесплатно, без ключа (позже NWS введёт ключ API)',
    limits: {
      provider: 'Лимит не публикуется; при превышении — ошибка и повтор примерно через 5 секунд',
      minIntervalMinutes: 360,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: [
        'предупреждения: тип, район, начало, конец',
        'прогнозы по сетке',
        'наблюдения станций за 7 дней',
      ],
      stored: ['тип предупреждения, штат, даты'],
    },
    personalData: { risk: 'low', notes: 'Погода и районы; людей в данных нет.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-14',
      notes:
        'Документация API (обновлена 24.03.2026): «All of the information presented via the API is intended to be open data, free to use for any purpose»; «A User Agent is required to identify your application». Disclaimer NWS: материалы «are in the public domain, unless specifically noted otherwise, and may be used without charge for any lawful purpose so long as you do not: 1) claim it is your own».',
    },
  },
  {
    key: 'us-census-bfs',
    name: 'US Census: заявки на новый бизнес (BFS)',
    siteUrl: 'https://www.census.gov/econ/bfs/index.html',
    sourceKind: 'dataset',
    access: {
      method: 'export',
      endpoint: 'https://www.census.gov/econ/bfs/data.html',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://www.census.gov/econ/bfs/index.html',
        'https://www.census.gov/econ/bfs/data.html',
        'https://www.census.gov/data/developers/about/terms-of-service.html',
      ],
      summary:
        'Business Formation Statistics: заявки на открытие бизнеса в США по месяцам и штатам — рост рынка вертикали малого бизнеса (D-044). API нет, только файлы.',
      conditions: [
        'Произведение правительства США: 17 U.S.C. §105',
        'Только файлы с census.gov, раз в месяц: данные выходят через 11–12 дней после месяца',
        'Изменённые данные не выдавать за данные Census',
        'Ряды размера рынка ждут решения о хранении (05b)',
      ],
    },
    cost: 'Бесплатно',
    limits: { provider: 'Файлы раз в месяц', minIntervalMinutes: 1_440, maxItemsPerRun: 60 },
    dataFields: {
      provided: ['месяц', 'штат', 'число заявок', 'виды заявок'],
      stored: ['месяц, штат, число заявок'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты по штатам; ни людей, ни компаний.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-14',
      notes:
        'census.gov/econ/bfs: «BFS provide timely and high frequency information on new business applications and formations in the United States»; «Monthly BFS data are released approximately 11-12 days after the end of the observed month»; с 29.08.2024 недельные оценки не публикуются. В списке API Census набора BFS нет — только файлы. Данные Census — произведение правительства США (17 U.S.C. §105).',
    },
  },
  {
    key: 'google-trends-trending',
    name: 'Google Trends: в тренде сейчас (RSS)',
    siteUrl: 'https://trends.google.com/trending',
    sourceKind: 'search_trends',
    access: {
      method: 'rss',
      endpoint: 'https://trends.google.com/trending/rss',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://support.google.com/trends/answer/4365538',
        'https://policies.google.com/terms',
        'https://trends.google.com/robots.txt',
      ],
      summary:
        'Лента «в тренде сейчас»: растущие поисковые запросы по странам с примерным числом поисков — горячие темы недели для ищеек (D-052). Не путать с Trends API (отдельная запись, нужен доступ).',
      conditions: [
        'Подпись «Data source: Google Trends (https://www.google.com/trends)»',
        'Перед каждым запуском — robots.txt trends.google.com: путь /trending/rss не закрыт',
        'Не чаще раза в час на страну',
        'Храним только запрос, примерное число поисков, страну и время; новости из ленты (заголовки, картинки) — чужой контент, не храним',
        'Запросы с именами людей не храним',
        'Данные Trends не смешивать с данными Google Ads',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'Лимит не указан; лента обновляется в течение дня',
      minIntervalMinutes: 60,
      maxItemsPerRun: 20,
    },
    dataFields: {
      provided: [
        'запрос',
        'примерное число поисков',
        'время',
        'картинка и её источник',
        'новости: заголовок, ссылка, источник',
      ],
      stored: ['запрос без имён людей, примерное число поисков, страна, время'],
    },
    personalData: {
      risk: 'medium',
      notes:
        'В запросах бывают имена людей (новости, знаменитости) — такие строки отбрасываются до записи.',
    },
    markets: ['US', 'GB', 'CA', 'AU'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-14',
      notes:
        'Справка Trends: «You can use any information from Google Trends, subject to the Google Terms of Service»; «If you reuse Trends data, attribute the information to Google with a citation». Условия Google (с 30.07.2026) запрещают «using automated means to access content from any of our services in violation of the machine-readable instructions on our web pages (for example, robots.txt files…)». robots.txt закрывает только «/explore?» и «/trends/explore?»; лента /trending/rss открыта.',
    },
  },
  {
    key: 'overture-places',
    name: 'Overture Maps: компании для писем',
    siteUrl: 'https://overturemaps.org',
    sourceKind: 'dataset',
    access: {
      method: 'export',
      endpoint: 'https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://docs.overturemaps.org/guides/places/',
        'https://docs.overturemaps.org/attribution/',
        'https://cdla.dev/permissive-2-0/',
      ],
      summary:
        'Открытая база мест Overture: компании США по виду деятельности и району — название, сайт, телефон, адрес, иногда почта. Основа базы писем (фаза 44, ADR-0028).',
      conditions: [
        'Только записи с лицензиями CDLA Permissive 2.0, Apache 2.0 и CC0 1.0; запись с другой лицензией пропускаем',
        'Только США: ниши и районы из кода; закрытые места пропускаем',
        'Базу не публикуем; выборку в открытом виде — с подписью «Overture Maps Foundation, overturemaps.org» и уведомлениями источников (NOTICE Foursquare)',
        'Контакты — только в company_contacts, удаляются по-настоящему (D-063); «не пишите» — сразу в do_not_contact',
      ],
    },
    cost: 'Бесплатно, без ключа: открытые файлы на S3',
    limits: {
      provider: 'Публичное хранилище без ключа; новый выпуск раз в месяц',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 500,
    },
    dataFields: {
      provided: [
        'название',
        'вид деятельности',
        'адрес и координаты',
        'сайты, телефоны, почта (редко)',
        'источник и лицензия записи',
      ],
      stored: [
        'код, ниша, район, номер записи — companies',
        'название, сайт, телефон, адрес, деловая почта — только company_contacts',
      ],
    },
    personalData: {
      risk: 'medium',
      notes:
        'Компании, не люди; но у мелкого бизнеса название и почта бывают именем владельца — поэтому только company_contacts: без событий и логов, удаление по-настоящему.',
    },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'medium',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (фаза 44, D-068)',
      checkedOn: '2026-12-15',
      notes:
        'Гид Places: «The theme is published under the CDLA Permissive 2.0 and Apache 2.0 licenses. It contains no OpenStreetMap data and carries none of the share-alike obligations of the Open Database License (ODbL)»; источники: AllThePlaces — CC0-1.0, Foursquare — Apache-2.0, остальные — CDLA-Permissive-2.0; данные «freely available on both Amazon S3 and Microsoft Azure Blob Storage».',
    },
  },

  {
    key: 'us-census-acs',
    name: 'US Census: American Community Survey (ACS)',
    siteUrl: 'https://www.census.gov/programs-surveys/acs',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.census.gov/data',
      authentication: 'api_key',
    },
    terms: {
      urls: [
        'https://www.census.gov/data/developers/about/terms-of-service.html',
        'https://www.census.gov/data/developers/guidance/api-user-guide.API_Key.html',
      ],
      summary:
        'Портрет городов и штатов США (D-078): возраст, доход, языки дома, жильё — агрегаты ACS по штатам, округам и городам через Census Data API.',
      conditions: [
        'Показывать: «This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.»',
        'Не изменять данные, оставляя Census источником; не пытаться узнать людей, семьи или компании',
        'Храним только агрегаты по штату, округу или городу',
        'Коннектор — после решения о хранении рядов (05b)',
      ],
    },
    cost: 'Бесплатно; ключ Census — тот же, что для County Business Patterns',
    limits: {
      provider: 'Не заявлены; Census вправе ограничить (раздел «Right to Limit»)',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: [
        'возраст и доход домохозяйств',
        'языки, на которых говорят дома',
        'жильё: тип, год постройки, топливо отопления',
        'по штатам, округам и городам',
      ],
      stored: ['показатель, регион, год — агрегаты'],
    },
    personalData: {
      risk: 'low',
      notes:
        'Агрегаты; закон США (13 U.S.C. §§ 8, 9) запрещает публиковать данные, по которым узнаётся респондент, условия — узнавать людей.',
    },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-21',
      notes:
        'Заявка владельца 16.12. Terms of Service: «You may use the Census Bureau API to develop a service or service to search, display, analyze, retrieve, view and otherwise "get" information from Census Bureau data»; «users will not use these data… to identify any individual person, household, business or other entity»; обязательна оговорка о неодобрении Census.',
    },
  },
  {
    key: 'un-wpp',
    name: 'ООН: World Population Prospects',
    siteUrl: 'https://population.un.org/wpp/',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://population.un.org/dataportalapi/api/v1',
      authentication: 'api_key',
    },
    terms: {
      urls: [
        'https://population.un.org/dataportalapi/swagger/DataPortalOpenAPISpecificationv1.0/swagger.json',
        'https://population.un.org/dataportal/',
        'https://creativecommons.org/licenses/by/3.0/igo/',
      ],
      summary:
        'Население стран по возрасту и полу, рождаемость и прогнозы ООН — портрет стран (D-078).',
      conditions: [
        'Подпись: «© <год> United Nations, DESA, Population Division. Licensed under Creative Commons license CC BY 3.0 IGO.»',
        'Данные API — по токену с кнопки «Generate token» на странице API',
        'Отмечать, что мы изменили или пересчитали',
        'Храним только агрегаты по стране и году',
      ],
    },
    cost: 'Бесплатно; токен API — по запросу на странице API',
    limits: { provider: 'Не заявлены', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: {
      provided: [
        'население по возрасту и полу',
        'рождаемость и продолжительность жизни',
        'оценки и прогнозы по годам',
      ],
      stored: ['показатель, страна, год — агрегаты'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты по странам; людей в данных нет.' },
    markets: ['US', 'GB', 'CA', 'AU', 'IE', 'NZ'],
    languages: ['en'],
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-21',
      notes:
        'Заявка владельца 16.12. Спецификация API ООН: «license: Creative Commons license CC BY 3.0 IGO»; «our data endpoints require an authorization token for access». Подпись выгрузок портала: «Licensed under Creative Commons license CC BY 3.0 IGO». CC BY разрешает коммерческое использование с указанием источника.',
    },
  },
  {
    key: 'pew-religion',
    name: 'Pew Research Center: религия по странам',
    siteUrl: 'https://www.pewresearch.org/religion/',
    sourceKind: 'dataset',
    access: {
      method: 'export',
      endpoint: 'https://www.pewresearch.org/religion/',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.pewresearch.org/about/terms-and-conditions/'],
      summary:
        'Доли религиозных групп по странам из отчётов и наборов данных Pew — портрет стран для календаря и тона (D-078).',
      conditions: [
        'Указывать Pew Research Center источником в их формате цитаты',
        'Не создавать впечатления, что Pew одобряет нас, наш продукт или взгляд',
        'Из наборов данных — только выдержки; не пытаться узнать респондентов',
        'Храним только доли по стране',
      ],
    },
    cost: 'Бесплатно',
    limits: {
      provider: 'API нет: отчёты и файлы данных',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['доли религиозных групп по странам', 'таблицы отчётов', 'наборы данных опросов'],
      stored: ['группа, страна, год, доля'],
    },
    personalData: {
      risk: 'low',
      notes: 'Агрегаты; ответы опросов анонимны, условия запрещают узнавать респондентов.',
    },
    markets: ['US', 'GB', 'CA', 'AU', 'IE', 'NZ'],
    languages: ['en'],
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-21',
      notes:
        'Заявка владельца 16.12. Условия Pew: «you may access, print, copy, reproduce, cite… sell, modify, create derivatives of, or otherwise exploit the Content, provided that all copies display all copyright… notices», без намёка на одобрение Center; наборы данных — «royalty-free license… provided that… limited to excerpts».',
    },
  },
  {
    key: 'hofstede-dimensions',
    name: 'Хофстеде: культурные измерения стран',
    siteUrl: 'https://geerthofstede.com',
    sourceKind: 'dataset',
    access: {
      method: 'export',
      endpoint: 'https://geerthofstede.com/research-and-vsm/dimension-data-matrix/',
      authentication: 'agreement',
    },
    terms: {
      urls: ['https://geerthofstede.com/research-and-vsm/dimension-data-matrix/'],
      summary:
        'Шесть культурных измерений по странам — дистанция власти, индивидуализм и другие — для стиля общения и тона писем (D-078).',
      conditions: [
        'Коммерческое использование — только по договорённости с авторами',
        'До договорённости не подключать',
      ],
    },
    cost: 'По запросу',
    limits: { provider: 'API нет: файлы данных', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: { provided: ['шесть индексов по странам, 0–100'], stored: [] },
    personalData: { risk: 'low', notes: 'Индексы по странам; людей в данных нет.' },
    markets: ['US', 'GB', 'CA', 'AU', 'IE', 'NZ'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-21',
      notes:
        'Заявка владельца 16.12. Страница данных: «Researchers can use them without asking for permission. Those who are considering commercial use should contact us.» Наше использование коммерческое.',
    },
  },
  {
    key: 'world-values-survey',
    name: 'World Values Survey',
    siteUrl: 'https://www.worldvaluessurvey.org',
    sourceKind: 'dataset',
    access: {
      method: 'export',
      endpoint: 'https://www.worldvaluessurvey.org/WVSContents.jsp',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.worldvaluessurvey.org/WVSContents.jsp?CMSID=intconduse'],
      summary: 'Ценности жителей стран по волнам опроса — портрет стран (D-078).',
      conditions: ['Только некоммерческое использование — нам не подходит'],
    },
    cost: 'Бесплатно для некоммерческого использования',
    limits: { provider: 'API нет: файлы данных', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: { provided: ['ответы опросов по странам', 'индексы ценностей'], stored: [] },
    personalData: { risk: 'low', notes: 'Анонимные ответы опросов.' },
    markets: ['US', 'GB', 'CA', 'AU', 'IE', 'NZ'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-21',
      notes:
        'Заявка владельца 16.12. Conditions of Use: «The data are available without restrictions, provided that 1. They are used for non-profit purposes 2. Data files are not redistributed 3. Correct citations are provided». Наше использование коммерческое.',
    },
  },
  {
    key: 'datareportal',
    name: 'DataReportal (Kepios): цифровые привычки',
    siteUrl: 'https://datareportal.com',
    sourceKind: 'website',
    access: {
      method: 'manual',
      endpoint: 'https://datareportal.com/reports',
      authentication: 'agreement',
    },
    terms: {
      urls: ['https://datareportal.com/citation', 'https://datareportal.com/legal'],
      summary:
        'Отчёты о пользовании интернетом, соцсетями и онлайн-оплатами по странам — портрет стран (D-078).',
      conditions: [
        'В платных продуктах и услугах — только по договорённости и за плату Kepios',
        'До договорённости не подключать; открытая замена — показатели интернета Всемирного банка',
      ],
    },
    cost: 'Плата за использование в платных продуктах — по запросу',
    limits: { provider: 'API нет: отчёты на сайте', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: {
      provided: ['доли пользователей интернета, соцсетей и онлайн-оплат по странам'],
      stored: [],
    },
    personalData: { risk: 'low', notes: 'Агрегаты по странам.' },
    markets: ['US', 'GB', 'CA', 'AU', 'IE', 'NZ'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-21',
      notes:
        'Заявка владельца 16.12. «All of the content featured on DataReportal.com is the intellectual property of Kepios… protected by copyright»; перепубликация — целыми страницами и бесплатно для читателей; «we charge a fee to process requests to reuse our materials in publications where readers must pay».',
    },
  },
  {
    key: 'us-census-resconst',
    name: 'US Census: новое жильё (разрешения и стройка)',
    siteUrl: 'https://www.census.gov/construction/nrc/index.html',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.census.gov/data/timeseries/eits/resconst',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://www.census.gov/data/developers/about/terms-of-service.html'],
      summary:
        'Разрешения на строительство, начатые и законченные дома по регионам США помесячно — рост рынка вертикали «дом» и писем уборки, кровли и HVAC.',
      conditions: [
        'Показывать: «This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.»',
        'Храним только ряды по региону и месяцу',
        'Коннектор — после решения о хранении рядов (05b)',
      ],
    },
    cost: 'Бесплатно; ключ Census — общий',
    limits: {
      provider: 'Не заявлены; Census вправе ограничить (раздел «Right to Limit»)',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['разрешения', 'начатое строительство', 'законченные дома', 'по США и регионам'],
      stored: ['показатель, регион, месяц'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты по регионам; людей в данных нет.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-21',
      notes:
        'Срез недели: дом, США. Набор есть в Census Data API (timeseries/eits/resconst: разрешения, начатые и законченные дома). Terms of Service: «You may use the Census Bureau API to develop a service… to search, display, analyze, retrieve, view and otherwise "get" information»; обязательна оговорка о неодобрении Census.',
    },
  },
  {
    key: 'noaa-storm-events',
    name: 'NOAA: штормы по округам США',
    siteUrl: 'https://www.ncei.noaa.gov/stormevents/',
    sourceKind: 'dataset',
    access: {
      method: 'export',
      endpoint: 'https://www.ncei.noaa.gov/pub/data/swdi/stormevents/csvfiles/',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://www.ncei.noaa.gov/access/metadata/landing-page/bin/iso?id=gov.noaa.ncdc:C00510',
      ],
      summary:
        'Град, ветер, ураганы и смерчи по округам США с датами и силой — повод для писем кровельщикам и HVAC и горячих тем вертикали «дом».',
      conditions: [
        'Указывать набор источником',
        'Храним только тип события, штат, округ, дату и силу; описаний событий не берём — в них бывают люди',
        'NWS не гарантирует точность: событие — повод проверить спрос, не факт для письма',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'Файлы CSV по годам; лимиты не заявлены',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 500,
    },
    dataFields: {
      provided: [
        'тип события, штат и округ, даты',
        'сила: размер града, скорость ветра',
        'оценка ущерба',
        'описание события',
      ],
      stored: ['тип события, штат, округ, дата, сила'],
    },
    personalData: {
      risk: 'medium',
      notes:
        'В описаниях событий бывают пострадавшие; описания не берём, храним только коды и числа.',
    },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-21',
      notes:
        'Срез недели: дом, США. Описание набора NCEI: «Storm Data is provided by the National Weather Service (NWS) and contain statistics on personal injuries and damage estimates»; Use Constraints: «Cite dataset when used as a source»; иных ограничений нет. Данные NWS — открытые данные правительства США.',
    },
  },
  {
    key: 'openfema',
    name: 'FEMA: стихийные бедствия (OpenFEMA)',
    siteUrl: 'https://www.fema.gov/about/openfema',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://www.fema.gov/api/open/v2',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.fema.gov/about/openfema/terms-conditions'],
      summary:
        'Объявленные бедствия по штатам и округам США — ураганы, бури, наводнения — повод для писем кровельщикам и HVAC.',
      conditions: ['Не подключать до чтения официальных условий'],
    },
    cost: 'Бесплатно (по выдаче поиска — без регистрации)',
    limits: { provider: 'Не прочитаны', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: {
      provided: ['номер и тип бедствия', 'штат и округ', 'даты', 'программы помощи'],
      stored: [],
    },
    personalData: { risk: 'low', notes: 'Бедствия по округам; людей в сводке нет.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'needs_review',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-28',
      notes:
        'Страница условий fema.gov отвечает 403 программам — защита сайта (Akamai), 21.12 и 28.12; API отвечает, метаданные набора: accessLevel «public», лицензия не указана. По выдаче поиска: данные API без ограничений конечного использования, без логотипов FEMA и DHS, с цитатой, без регистрации. Прочитать условия в браузере.',
    },
  },
  {
    key: 'cdc-places',
    name: 'CDC PLACES: привычки здоровья по округам',
    siteUrl: 'https://www.cdc.gov/places/',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://data.cdc.gov/resource/i46a-9kgh.json',
      authentication: 'none',
    },
    terms: {
      urls: ['https://data.cdc.gov/api/views/i46a-9kgh.json'],
      summary:
        'Доля взрослых с коротким сном, без физической активности, с ожирением, курящих — по округам США: рынок вертикали «привычки здоровья» и факты для роликов.',
      conditions: [
        'Указывать источник: CDC, Division of Population Health',
        'Это модельные оценки, не измерения: в роликах называть их оценками CDC',
        'Храним только показатель, округ и год выпуска',
        'Коннектор — после решения о хранении рядов (05b)',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'В метаданных набора не указаны',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 100,
    },
    dataFields: {
      provided: [
        'показатели здоровья и привычек',
        'округ и штат',
        'население',
        'доверительные интервалы',
      ],
      stored: ['показатель, округ, год выпуска'],
    },
    personalData: { risk: 'low', notes: 'Модельные оценки по округам; людей в данных нет.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-28',
      notes:
        'Срез недели: красота и привычки здоровья, США. Метаданные набора PLACES: County Data, 2025 release (i46a-9kgh) на data.cdc.gov: license «Public Domain», Public Access Level «public», attribution «Centers for Disease Control and Prevention… Division of Population Health». Страницы cdc.gov отвечают 403 программам — защита сайта (Akamai).',
    },
  },
  {
    key: 'usda-fooddata-central',
    name: 'USDA FoodData Central: состав продуктов',
    siteUrl: 'https://fdc.nal.usda.gov/',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.nal.usda.gov/fdc/v1/',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://fdc.nal.usda.gov/api-guide'],
      summary:
        'Калории, белки, жиры и другие нутриенты продуктов и блюд — факты для роликов о кулинарии и питании (темы 2 и 5 аватаров).',
      conditions: [
        'Указывать источник: USDA FoodData Central',
        'Ключ data.gov — только в переменных сервера',
        'Храним только продукт, нутриент, количество и единицу',
      ],
    },
    cost: 'Бесплатно; ключ data.gov по e-mail',
    limits: {
      provider: '1 000 запросов в час с IP; превышение блокирует ключ на час',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 100,
    },
    dataFields: {
      provided: [
        'продукты и блюда',
        'нутриенты на 100 г и на порцию',
        'состав брендовых продуктов',
      ],
      stored: ['продукт, нутриент, количество, единица'],
    },
    personalData: { risk: 'low', notes: 'Состав продуктов; людей в данных нет.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-28',
      notes:
        'Срез недели: красота и привычки здоровья, США. API Guide: «USDA FoodData Central data are in the public domain and they are not copyrighted. They are published under CC0 1.0 Universal»; «No permission is needed for their use, but we request that users list FoodData Central as the source». Нужен ключ data.gov; лимит 1 000 запросов в час.',
    },
  },
  {
    key: 'medlineplus-health-topics',
    name: 'MedlinePlus (NIH): темы здоровья',
    siteUrl: 'https://medlineplus.gov/',
    sourceKind: 'website',
    access: {
      method: 'official_api',
      endpoint: 'https://wsearch.nlm.nih.gov/ws/query',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://medlineplus.gov/about/using/usingcontent/',
        'https://medlineplus.gov/about/developers/webservices/',
      ],
      summary:
        'Описания тем здоровья от Национальной медицинской библиотеки США — источник фактов для роликов о здоровье и привычках (тема 1 аватаров: «источники — CDC, NIH»).',
      conditions: [
        'Только описания тем здоровья (public domain); энциклопедию A.D.A.M., описания лекарств ASHP и картинки не берём — они под авторским правом',
        'Не больше 85 запросов в минуту; ответы держать в кэше 12–24 часа; передавать параметр tool, как просит NLM',
        'Указывать, что сведения — с MedlinePlus.gov; без логотипа MedlinePlus и без намёка на его одобрение',
        'Короткие выдержки со ссылкой на тему',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: '85 запросов в минуту с IP; данные обновляются раз в день со вторника по субботу',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['название темы', 'описание темы', 'ссылки на материалы', 'группы тем'],
      stored: ['название темы, короткая выдержка описания, ссылка'],
    },
    personalData: { risk: 'low', notes: 'Справочные тексты; людей в данных нет.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-28',
      notes:
        'Срез недели: привычки здоровья, США. «Using content»: «Works produced by the federal government are not copyrighted under U.S. law. You may reproduce, redistribute, and link freely to non-copyrighted content»; в public domain — «Summaries on health topic pages». Под авторским правом — A.D.A.M., ASHP, картинки. Web service: «no more than 85 requests per minute per IP address».',
    },
  },
  {
    key: 'open-beauty-facts',
    name: 'Open Beauty Facts: косметика и составы',
    siteUrl: 'https://world.openbeautyfacts.org/',
    sourceKind: 'dataset',
    access: {
      method: 'export',
      endpoint: 'https://world.openbeautyfacts.org/data',
      authentication: 'none',
    },
    terms: {
      urls: [
        'https://world.openbeautyfacts.org/data',
        'https://world.openbeautyfacts.org/terms-of-use',
      ],
      summary:
        'Открытая база косметики: составы, категории, бренды, страны продаж — разбор составов (тема 4 аватаров) и рынок вертикали «красота».',
      conditions: [
        'Указывать: «Contains data from Open Beauty Facts, available under the Open Database License»',
        'Для анализа — ночные выгрузки (CSV или Parquet), а не перебор API',
        'Опубликованная переработанная база — тоже под ODbL',
        'Фото товаров не берём; ники авторов правок не храним',
      ],
    },
    cost: 'Бесплатно, без ключа',
    limits: {
      provider: 'Выгрузки обновляются раз в сутки; API — строго по документации',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 500,
    },
    dataFields: {
      provided: [
        'товар, бренд, категория',
        'состав (INCI)',
        'страны продаж',
        'фото',
        'ники авторов правок',
      ],
      stored: ['категория, бренд, ингредиенты, страна'],
    },
    personalData: {
      risk: 'low',
      notes: 'В выгрузке есть ники авторов правок — их не храним. Остальное — данные о товарах.',
    },
    markets: ['US', 'GB', 'CA', 'AU', 'IE', 'NZ'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-28',
      notes:
        'Срез недели: красота, США. Data: «The Open Beauty Facts database is available under the Open Database License (ODbL)»; «Use bulk exports for offline, analytical, or caching needs». Terms of use (общие с Open Food Facts): лицензии «authorize the use and reproduction of the content for all purposes, including commercial use», с указанием источника и share-alike.',
    },
  },
  {
    key: 'us-census-nonemployer',
    name: 'US Census: бизнес без наёмных работников (NES)',
    siteUrl: 'https://www.census.gov/programs-surveys/nonemployer-statistics.html',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.census.gov/data/2022/nonemp',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://www.census.gov/data/developers/about/terms-of-service.html'],
      summary:
        'Сколько в США бизнесов без сотрудников и какая у них выручка — по отраслям и округам: салоны красоты, ногтевые студии, барберы, уборка. Рынок вертикали «красота» и писем.',
      conditions: [
        'Показывать: «This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.»',
        'Не узнавать по данным людей и компании',
        'Храним только отрасль, округ, год, число бизнесов и выручку',
        'Коннектор — после решения о хранении рядов (05b)',
      ],
    },
    cost: 'Бесплатно; ключ Census — общий',
    limits: {
      provider:
        'Не заявлены; Census вправе ограничить (раздел «Right to Limit»). Без ключа API отвечает «Missing Key»',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 100,
    },
    dataFields: {
      provided: [
        'число бизнесов без сотрудников',
        'выручка',
        'по отраслям NAICS',
        'по США, штатам и округам',
      ],
      stored: ['отрасль, округ, год, число бизнесов, выручка'],
    },
    personalData: {
      risk: 'low',
      notes: 'Агрегаты по отраслям и округам; людей и компаний в данных нет.',
    },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-28',
      notes:
        'Срез недели: красота, США. Многие мастера работают без сотрудников и не видны в County Business Patterns. Набор 2022/nonemp в Census Data API, лицензия набора CC0. Terms of Service: «You may use the Census Bureau API to develop a service… to search, display, analyze, retrieve, view and otherwise "get" information»; оговорка о неодобрении обязательна. Без ключа API отвечает «Missing Key».',
    },
  },
  {
    key: 'us-census-retail-trade',
    name: 'US Census: розничные продажи по месяцам (MRTS)',
    siteUrl: 'https://www.census.gov/retail/index.html',
    sourceKind: 'dataset',
    access: {
      method: 'official_api',
      endpoint: 'https://api.census.gov/data/timeseries/eits/mrts',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://www.census.gov/data/developers/about/terms-of-service.html'],
      summary:
        'Продажи розницы США по месяцам и видам торговли (коды NAICS) — фон спроса вертикалей «красота» и «привычки здоровья».',
      conditions: [
        'Показывать: «This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau.»',
        'Храним только вид торговли, месяц и сумму в USD',
        'Коннектор — после решения о хранении рядов (05b)',
      ],
    },
    cost: 'Бесплатно; ключ Census — общий',
    limits: {
      provider: 'Не заявлены; Census вправе ограничить (раздел «Right to Limit»)',
      minIntervalMinutes: 1_440,
      maxItemsPerRun: 50,
    },
    dataFields: {
      provided: ['продажи по видам торговли', 'запасы', 'с поправкой на сезон и без'],
      stored: ['вид торговли, месяц, сумма в USD'],
    },
    personalData: { risk: 'low', notes: 'Агрегаты по категориям; людей в данных нет.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'high',
    review: {
      verdict: 'allowed',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-28',
      notes:
        'Срез недели: красота и привычки здоровья, США. Набор timeseries/eits/mrts (Monthly Retail Trade and Food Services) в Census Data API, лицензия набора CC0; список видов торговли без ключа не открывается — сверить при подключении. Terms of Service: «You may use the Census Bureau API to develop a service… to search, display, analyze, retrieve, view and otherwise "get" information»; оговорка о неодобрении обязательна.',
    },
  },
  {
    key: 'yelp-fusion',
    name: 'Yelp Fusion API: отзывы о местных бизнесах',
    siteUrl: 'https://www.yelp.com/developers',
    sourceKind: 'review_site',
    access: {
      method: 'official_api',
      endpoint: 'https://api.yelp.com/v3',
      authentication: 'api_key',
    },
    terms: {
      urls: ['https://terms.yelp.com/developers/api_terms/'],
      summary:
        'Отзывы о салонах красоты, барберах, спа и других местных бизнесах — боли клиентов вертикали «красота».',
      conditions: [
        'Без письменного согласия Yelp не подключать: коммерческое использование и анализ — только с ним',
        'Хранить данные Yelp дольше 24 часов нельзя',
        'Базу компаний и контакты из Yelp не берём (ADR-0028)',
      ],
    },
    cost: 'Платная подписка с тарифами по числу запросов (раздел 8 условий)',
    limits: { provider: 'По тарифу подписки', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: {
      provided: [
        'компании: название, адрес, категории, рейтинг',
        'выдержки отзывов',
        'имена и фото авторов',
      ],
      stored: [],
    },
    personalData: { risk: 'medium', notes: 'Авторы отзывов — люди с именами и фото; не собираем.' },
    markets: ['US'],
    languages: ['en'],
    evidenceMarket: 'US',
    defaultTrust: 'medium',
    review: {
      verdict: 'needs_agreement',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-28',
      notes:
        'Срез недели: красота, США. API Terms (версия 22.09.2026): API — чтобы показывать Yelp Content на своём сайте; нельзя «use Yelp Content for any commercial purpose without the express written consent of Yelp»; анализ — «for non-commercial uses only»; хранить дольше 24 часов нельзя; обучать и дорабатывать AI на данных — только с письменного согласия. Договор не просим: для болей хватает открытых источников.',
    },
  },
  {
    key: 'tiktok-creative-center',
    name: 'TikTok Creative Center: тренды',
    siteUrl: 'https://ads.tiktok.com/business/creativecenter/',
    sourceKind: 'search_trends',
    access: {
      method: 'manual',
      endpoint: 'https://ads.tiktok.com/business/creativecenter/',
      authentication: 'none',
    },
    terms: {
      urls: ['https://www.tiktok.com/legal/page/us/terms-of-service/en'],
      summary:
        'Тренды TikTok: хэштеги, звуки, авторы и популярная реклама — стиль роликов вертикалей «красота» и «привычки здоровья».',
      conditions: [
        'Программой не собирать: только с письменного разрешения TikTok',
        'Человек может смотреть тренды на сайте и записывать выводы своими словами (§2.20)',
      ],
    },
    cost: 'Бесплатно на сайте; официального API нет',
    limits: { provider: 'API нет: только сайт', minIntervalMinutes: 1_440, maxItemsPerRun: 50 },
    dataFields: {
      provided: ['хэштеги и звуки в тренде', 'авторы', 'популярная реклама'],
      stored: [],
    },
    personalData: { risk: 'medium', notes: 'Авторы — люди с никами; не собираем.' },
    markets: ['US', 'GB', 'CA', 'AU', 'IE', 'NZ'],
    languages: ['en'],
    defaultTrust: 'medium',
    review: {
      verdict: 'rejected',
      checkedBy: 'Claude (source scout, D-026)',
      checkedOn: '2026-12-28',
      notes:
        'Срез недели: красота, США. Тренды — только на сайте, открытого API для них не нашли; программой их можно взять только со страниц, а Terms of Service (США) запрещают «scrape, crawl, export or otherwise extract any data or content in any form, for any purpose, from the Platform using any automated system or software… except as approved in writing». Условия TikTok For Business открываются только после входа.',
    },
  },
];
export function findCatalogEntry(
  key: string,
  catalog: readonly CatalogEntry[] = SOURCE_CATALOG,
): CatalogEntry | undefined {
  return catalog.find((entry) => entry.key === key);
}

/**
 * The entry a connector may work with. Throws `not_cataloged` without an entry and
 * `not_allowed` unless its verdict is `allowed` (§2.21).
 */
export function connectableEntry(
  key: string,
  catalog: readonly CatalogEntry[] = SOURCE_CATALOG,
): CatalogEntry {
  const entry = findCatalogEntry(key, catalog);
  if (entry === undefined) {
    throw new EvidenceEngineError('not_cataloged', `Source ${key} is not in the catalog`, {
      catalog_key: key,
    });
  }
  if (entry.review.verdict !== 'allowed') {
    throw new EvidenceEngineError('not_allowed', `Source ${key} is not allowed`, {
      catalog_key: key,
      verdict: entry.review.verdict,
    });
  }
  return entry;
}

/** The identity a source writes as; the owner grants it in /decisions (PHASE 04). */
export function integrationActor(entry: Pick<CatalogEntry, 'key'>): Actor {
  return { type: 'integration', id: `source:${entry.key}` };
}

/** The access request shown to the owner: what is collected and on what terms. */
export function accessRequestFor(entry: CatalogEntry): NewPrincipal {
  const purpose = [
    `Сбор данных: ${entry.terms.summary}`,
    `Условия: ${entry.terms.conditions.join('; ')}.`,
    `${entry.cost}.`,
  ].join(' ');
  return {
    actor: integrationActor(entry),
    displayName: entry.name,
    purpose: purpose.length <= 500 ? purpose : `${purpose.slice(0, 499).trimEnd()}…`,
  };
}

/** The source record of a catalog entry. */
export function sourceFor(entry: CatalogEntry): NewSource {
  return {
    kind: entry.sourceKind,
    name: entry.name,
    url: entry.siteUrl,
    markets: [...entry.markets],
    languages: [...entry.languages],
    trust: entry.defaultTrust,
    catalogKey: entry.key,
  };
}
