# Заявки и письма сервисам

> **Основание:** D-092 («Да гранты»; «подготовь… письма для всех сервисов, с которыми мы будем сотрудничать»), D-091, D-078, ADR-0031. Для владельца. Условия сверены по официальным страницам 2026-12-21. Тексты для сервисов — на английском: копируйте как есть, заменив `[в скобках]`.

## Шаг 0. Сначала сайт — без него заявки не подавать

Сейчас roidealer.com показывает «ROI DEALER — Global Arbitrage Hub»: рынок аккаунтов, трафика, аукцион, «Anonymous Stealth Chat», комиссии в USDT. Проверяющие Google, Microsoft, AWS и владельцы данных смотрят сайт компании. Они увидят другую компанию, и выглядит она рискованно: торговлю аккаунтами запрещают правила почти всех площадок. Заявка с таким сайтом — почти верный отказ, а платёжный аккаунт Google Cloud или AWS могут отправить на проверку.

Поэтому:

- **Все заявки — после сайта агентства** на английском: услуги, цены, политика конфиденциальности, контакт, почтовый адрес. Это пункт 15 [плана запуска](../LAUNCH_PLAN.md) «до первых писем». На каком домене — вопрос 1 опросника.
- **Домен писем на сайт не переадресовывать**, пока там хаб ([почта, шаг 5](letters-mail.md)).
- **Без сайта можно сразу:** ключ Census API (раздел 12).
- Если для агентства выберете другое имя и домен — заменю их во всех текстах ниже.

## Правила — 4 пункта

1. **Подаёте вы**, со своих аккаунтов. Пароли и ключи — никому, мне тоже.
2. **Только правда.** Если мы не подходим под условие — пишем как есть, решает сервис. Неправда в заявке — повод отказать или закрыть аккаунт.
3. **Один аккаунт компании в каждом сервисе.** Второй аккаунт ради второй бесплатной квоты нарушает условия (§2.21): закрывают все аккаунты сразу.
4. **Свой адрес для каждого сервиса** — на домене компании через Cloudflare Email Routing (D-091): `google@`, `microsoft@`, `aws@`, `data@` → всё приходит в ваш ящик. Видно, кто пишет; если адрес начал получать спам — выключаете одно правило. Шаги: Cloudflare → домен → **Email Routing** → добавить свой ящик как адрес назначения и подтвердить → **Routing rules** → **Create routing rule**: адрес → **Send to an email** → ваш ящик. Правило «catch-all» не включайте — на него идёт спам. Если на домене уже есть почта — сначала скажите мне.

## Что подать и когда

Кредиты экономят $50–150 в месяц — это меньше 5 % цели «$100 в день». Поэтому на заявки — не больше часа в неделю. Главное для цели — письма компаниям.

| #   | Сервис                      | Что даёт                                                                            | Когда                                |
| --- | --------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------ |
| 1   | Google for Startups Cloud   | До $2,000 на год на Gemini (уже наша модель); Workspace Business Plus на 12 месяцев | Первой — когда готов сайт            |
| 2   | Google Trends API (альфа)   | Спрос по темам и штатам для «Пульса» и ищеек                                        | Когда готов сайт                     |
| 3   | Хофстеде — письмо           | Разрешение на данные о культуре стран (D-078)                                       | Когда готов сайт                     |
| 4   | DataReportal — письмо       | Условия и цена данных о цифровых привычках стран (D-078); ответ — от 4 недель       | Когда готов сайт                     |
| 5   | Google Business Profile API | Работа с Google-профилями клиентов                                                  | С первым клиентом «Рост» (D-091)     |
| 6   | Google Ads API, Basic       | Объёмы поиска по словам и штатам                                                    | После проверки бренда проекта Google |
| 7   | Microsoft for Startups      | Кредиты Azure, включая Azure OpenAI                                                 | Когда ADR добавит провайдера         |
| 8   | AWS Activate Founders       | $1,000–5,000 кредитов AWS                                                           | Когда ADR добавит провайдера         |
| 9   | Pinterest — письмо          | Тренды запросов: красота, дом, еда                                                  | Когда вертикаль в работе             |
| 10  | Reddit — заявка             | Боли из обсуждений малого бизнеса                                                   | Ступень 2                            |

Microsoft и AWS — позже, потому что кредиты сгорают по сроку, а их модели — новые для нас провайдеры: сначала ADR и проверка на эталонах, потом заявка.

## Карточка компании — одна на все заявки

Заполните один раз и копируйте в формы.

| Поле                    | Ответ                                                                |
| ----------------------- | -------------------------------------------------------------------- |
| Company name            | ROI Dealer                                                           |
| Website                 | https://roidealer.com — когда там сайт агентства                     |
| Founder                 | [Ваше имя и фамилия латиницей], Founder                              |
| Business email          | Адрес сервиса на домене компании (правило 4)                         |
| Country of registration | [Страна регистрации вашего бизнеса]                                  |
| Founded                 | [Месяц и год]. Google берёт только основанных за последние 24 месяца |
| Funding                 | Self-funded — вариант ответа выберите в разделе 1                    |
| Team                    | [1] founder, [2] sales operators from [January 2027], AI agents      |
| Privacy policy          | [Адрес политики конфиденциальности на сайте]                         |

**Одной строкой (EN):**

```text
ROI Dealer uses AI to find fixable website problems of local US businesses and sells the fixes and website care as small packages and monthly plans.
```

**Описание (EN), около 120 слов:**

```text
ROI Dealer is an AI-first company that helps local US service businesses (home cleaning, HVAC, roofing and similar) fix their websites. Our system takes business listings from open data (Overture Maps), checks each public website with a polite robot that respects robots.txt, and records concrete problems: no HTTPS, not mobile-friendly, slow pages, no contact form, no online booking, broken links. AI agents draft a short personal letter about those findings; a model from another provider reviews every draft, and a person approves and sends each letter. We sell fixes ($149–399), new websites ($499–999) and monthly website and Google profile care ($49–299 per month). Every test, cost and result is recorded, and a human owner makes every decision.
```

**Стадия (EN)** — выберите верную строку про выручку:

```text
The system is live in production: company base, site robot, letter drafting with cross-model review, an owner command center in Telegram and a full event history in PostgreSQL. First letters go out in [month year].
Revenue: none yet. / Revenue: $[amount] since [month year].
```

## 1. Google for Startups Cloud Program — уровень Start

**Что даёт (официально):** до $2,000 кредитов Google Cloud на 1 год — «Program credits cover Google's state-of-the-art models like Gemini and Gemma»; $200 на обучение Google Skills; «Google Workspace Business Plus at no extra cost for 12 months for new signups».

**Условия:** технологический стартап; основан за последние 24 месяца; ещё не получал кредиты Google Cloud сверх пробных; понятный план; «plans to seek venture funding soon». Нужен номер платёжного аккаунта Google Cloud — 18 знаков. Кредиты идут только на собственные сервисы Google с оплатой по факту, сторонние модели — нет; передать или поделить кредиты нельзя.

**Риски — честно:**

- Google пишет: «We are unable to accept … dev shops, consultancies or agencies». Мы — AI-система, которая зарабатывает услугами. Пишем как есть; при отказе Google предлагает пробные $300 и AI Studio — бесплатный уровень Gemini у нас и так есть.
- Вопрос про венчурные деньги: по [стратегии](../STRATEGY.md) инвестиции — возможно, позже и по вашему решению. Выберите тот вариант ответа ниже, который правда.
- **Workspace.** Условие «не было платного Workspace 90 дней» касается только домена компании из заявки. Ящики для писем — отдельный Workspace на домене писем: их оплачивайте сразу, прогрев не ждёт. На домене компании платный Workspace не заводите до ответа Google.

**Шаги:**

1. console.cloud.google.com → **Billing** → **Create account** → запишите номер вида `XXXXXX-XXXXXX-XXXXXX`.
2. cloud.google.com/startup/apply → уровень **Start** → ответы ниже.
3. Одобрят — напишите мне: привяжем проект с ключом Gemini к аккаунту с кредитами и заведём Workspace на домене компании.

**Ответы для формы (EN):**

What does your company do — описание из карточки.

How will you use Google Cloud:

```text
Gemini is already one of the three model providers in our AI runtime. Every AI task has a golden set of 20+ test cases, and the runtime routes each task to the cheapest model that passes. With credits we would run more tasks on Gemini where it passes — website descriptions, letter drafting and cross-checks, market research summaries — and test Gemma for bulk classification. We would also move our company email to Google Workspace.
```

Funding — вариант А, только если правда:

```text
Self-funded today. We plan to raise a seed round in [quarter, year] to scale outreach and build our own product: an AI assistant that answers calls and books appointments for local businesses.
```

Funding — вариант Б:

```text
Self-funded. We grow on our own revenue and have no funding round scheduled; we may raise later.
```

Roadmap:

```text
Q1 2027: first letters and the first 10–30 paying clients. Q2: 100–150 monthly plans, a second niche, more sales operators. Q3: a US company, card payments and a self-serve checkout page. Q4: our own product — an AI assistant that answers calls and books appointments for local businesses.
```

## 2. Microsoft for Startups

**Что даёт (официально):** кредиты для разработки сразу после одобрения; «unlock up to $5,000 in Startup credits through business verification»; до $150,000 со временем при постоянной работе в Azure. Кредиты идут на Azure OpenAI, Foundry Tools, Azure Machine Learning, хостинг и другое. Предложение кредитов выдаётся человеку и привязано к его аккаунту Microsoft; домен компании Microsoft советует добавить в Entra.

**Когда:** после ADR о провайдере Azure OpenAI. Наша модель — один из трёх провайдеров; новый провайдер — только через ADR и эталоны.

**Шаги:** microsoft.com/startups → **Get started** → вход своим аккаунтом Microsoft → ответы ниже → проверка бизнеса (документы о регистрации).

**Ответы для формы (EN):** описание из карточки, и:

```text
Why Azure: we run a multi-provider AI runtime with evaluations, and every outbound letter is cross-checked by a model from another provider. We would evaluate Azure OpenAI and Foundry models against our golden sets and use the credits for the tasks where they pass.
```

## 3. AWS Activate Founders

**Что даёт (официально):** для своих денег без инвесторов — «Up to $5,000 USD in Activate Credits», начало — $1,000, часть участников получает до $5,000. Условия: до раунда B, основан за последние 10 лет, аккаунт AWS на платном плане, кредиты Activate раньше не получал. Ответ — 5–10 рабочих дней. Кредиты не идут на AWS Marketplace, обучение, регистрацию доменов и ещё несколько сервисов.

**Когда:** после ADR о провайдере Amazon Bedrock. Перед тратой — проверить в консоли, что кредиты покрывают выбранные модели.

**Шаги:** регистрация AWS Builder ID с рабочей почтой → aws.amazon.com/startups → **Activate Founders** → рассказ о компании → привязать аккаунт AWS → отправить.

**Ответы для формы (EN):** описание из карточки, и:

```text
How we will use AWS: we would evaluate Amazon Bedrock models against our golden sets for letter drafting and review, and use the credits for the tasks where they pass.
```

## 4. Google Business Profile API

**Условия (официально):** проект Google Cloud и организация; управлять Google-профилем, который подтверждён и работает больше 60 дней, — свой или клиента; у бизнеса из профиля есть сайт; заявка — с почты, которая указана владельцем или менеджером этого профиля. Одобрение видно в квотах: 0 запросов в минуту — нет, 300 — да.

**Когда:** с первым клиентом подписки «Рост» (D-091): клиент добавляет вашу рабочую почту менеджером своего профиля.

**Шаги:**

1. Клиент: Google-профиль → **Менеджеры** → добавить вашу рабочую почту.
2. Google Cloud → проект компании → **Project info** → номер проекта (Project number).
3. support.google.com/business/contact/api_default → **Application for Basic API Access** → ответы ниже, с той же почты.
4. Через несколько дней проверьте квоты Business Profile APIs в консоли.

**Описание использования (EN):**

```text
ROI Dealer helps local US businesses keep their online presence accurate. Our clients add us as managers of their Business Profiles. We will use the Business Profile APIs to:
1) read profile information and completeness for a monthly report to the business owner;
2) read reviews and post replies that the business owner has approved;
3) publish posts and update hours or services when the owner asks;
4) read performance metrics (calls, direction requests, website clicks) for the owner's report.
We never create profiles for businesses that did not ask us, never post or reply without the owner's approval, and never collect data about reviewers. Expected scale: [1–10] locations in the first 6 months.
```

## 5. Google Trends API — альфа-тест

**Условия (официально):** заявка на альфа-тест; Google выбирает тех, кто «know what they want to do, that can start doing it soon, and that are willing to provide feedback». Нужны аккаунт Gmail и проект Google Cloud; квота даётся на проект. Альфа — «for use in test environments only, and it might occasionally break»: для нас это дополнительный сигнал спроса, не основа. В систему — только после одобрения и вердикта в каталоге источников.

**Форма:** developers.google.com/search/apis/trends → **Apply for the alpha**. Ответы по полям:

| Поле                            | Ответ                                            |
| ------------------------------- | ------------------------------------------------ |
| First name, Last name           | [Имя], [Фамилия] латиницей                       |
| Organization email              | Адрес `google@` на домене компании               |
| Gmail account                   | [Ваш Gmail]                                      |
| Google Cloud Console Project ID | [ID проекта компании]                            |
| Organization URL                | https://roidealer.com — когда там сайт агентства |
| Organization type               | Private company                                  |
| Commercial or non-commercial    | Commercial                                       |
| Description                     | Текст ниже                                       |
| When would you start            | [Дата: через неделю после одобрения]             |
| Feedback                        | I can provide feedback via email.                |

**Description (EN):**

```text
We decide which local-service niches in the US to test (for example house cleaning, HVAC repair, roof repair, landscaping). Weekly, we would pull search interest for 50–200 service topics by US state and metro area, in weekly and monthly intervals, to: 1) see seasonal demand before we start a test in a niche; 2) compare niches on one consistent scale — the main reason we need the API rather than the website; 3) extend each series with only the latest period instead of re-pulling history. We store only the date, region and value with the source; no personal data. Our collector already stores time series from other official sources, so we can start within a week of approval. Expected volume: a few hundred requests per week from one Cloud project. We can report on data consistency for small local-service terms and on sub-region coverage.
```

## 6. Google Ads API — уровень Basic (объёмы поиска)

**Условия (официально):** с 9 сентября 2026 года токенов разработчика нет — уровень доступа выдаётся проекту Google Cloud. Уровень Explorer дают автоматически, но он закрывает планирование ключевых слов (KeywordPlanIdeaService). Нужен Basic — до 15,000 операций в день; перед заявкой — проверка бренда проекта (Google Auth Platform → **Branding**: название, логотип, сайт, политика конфиденциальности). Рассмотрение — около 10 рабочих дней.

**Шаги:** включить Google Ads API в проекте → **Branding** → пройти проверку бренда → **Google Ads API Overview** → **Upgrade access level** → Explorer → затем Basic с ответом ниже. Нужен аккаунт Google Ads компании.

**Описание инструмента (EN):**

```text
Internal tool of ROI Dealer. It uses KeywordPlanIdeaService to get average monthly searches and competition for local-service keywords (for example "roof repair", "house cleaning") by US state, to choose which niches our team researches next. Read-only planning: we do not create or manage campaigns and do not access other advertisers' accounts. One Google Ads account owned by ROI Dealer. Expected volume: under 500 operations per day.
```

## 7. Хофстеде — письмо

**Условия (официально):** «Researchers can use them without asking for permission. Those who are considering commercial use should contact us.» Наше использование — коммерческое.

**Куда:** geerthofstede.com/contact/

```text
Subject: Commercial use of the 6-D country scores

Hello,

I run ROI Dealer, a small company that helps local businesses with their websites. We would like to use the six-dimension country scores from your Dimension Data Matrix (version 2015 12 08) inside our internal system.

How we would use them:
- as country-level inputs that adjust the tone and formality of our business letters for each country;
- internal use only: we would not publish, resell or redistribute the scores or the data files;
- we would cite the source in the way you require.

Could you tell us whether a commercial license is possible for this use, and on what terms and price?

Kind regards,
[Your full name]
Founder, ROI Dealer
https://roidealer.com
```

## 8. DataReportal (Kepios) — письмо

**Условия (официально):** весь контент защищён авторским правом; за обработку запросов на использование в платных продуктах берут плату; просят имя и почту для счёта; срок — «a minimum of four weeks».

**Куда:** reports@kepios.com

```text
Subject: Reuse request — country-level figures in an internal paid service

Hello Kepios team,

I run ROI Dealer, a small company that helps local businesses with their websites. We would like to use a few country-level figures from your Digital reports — internet adoption, social media use and online payment use — as inputs in our internal country profiles, which help us decide in which markets to offer our services. Our clients pay for our services, so this may count as use in a paid product.

What we would do:
- store only a handful of headline numbers per country, with the report name and year as the source;
- not republish your reports, charts or analysis, and not show the figures to the public;
- cite DataReportal in the way you recommend.

Could you tell us whether this use is possible, what the processing fee is, and what else you need from us? Invoice details: [Your full name], [email].

Kind regards,
[Your full name]
Founder, ROI Dealer
https://roidealer.com
```

## 9. Pinterest — письмо (позже)

**Условия (по каталогу источников):** хранить данные API — только с письменного согласия Pinterest; функции аналитики и сравнения — только с письменного разрешения, «email is sufficient». Нужны бизнес-аккаунт, приложение разработчика и политика конфиденциальности. Куда писать — уточню в правилах Pinterest, когда дойдём.

```text
Subject: Written authorization request — storing Trends API results for internal research

Hello Pinterest Developer team,

I run ROI Dealer, a small company that helps local businesses. We would like to use the Trends API (trending keywords) for the US, CA, GB+IE and AU+NZ in the beauty, home and food interests, to see seasonal demand before we start small tests.

Your Developer Guidelines require written authorization for insights and benchmarking features, and your terms require consent to store information. We ask permission to store only keyword text and growth numbers — no Pins, no accounts, no images — for up to 12 months. Our app ID: [app ID]. Expected volume: [N] requests per week.

Kind regards,
[Your full name]
Founder, ROI Dealer
https://roidealer.com
```

## 10. Reddit — заявка (ступень 2)

**Условия (по каталогу источников):** коммерческое использование Data API — только по отдельному договору с Reddit, доступ — по одобрению. Риск персональных данных высокий; официальный текст условий сверим при обращении.

```text
Subject: Commercial Data API access request

Hello,

ROI Dealer is a small company that helps local US businesses. We would like commercial access to the Data API to search public posts by keywords in about 20 small-business and trade subreddits, to find recurring problems of small businesses. At most [N] requests per day.

What we would store: only short excerpts (up to 1,000 characters) with the post link, without usernames, profile links or user IDs; raw responses are deleted after processing. We do not train models on Reddit data. We are ready to sign a commercial agreement and pay for usage.

Kind regards,
[Your full name]
Founder, ROI Dealer
https://roidealer.com
```

## 11. Остальные источники с вердиктом «нужно разрешение» — пока не пишем

| Источник                     | Почему не сейчас                                            |
| ---------------------------- | ----------------------------------------------------------- |
| X (Twitter)                  | Платно: кредиты заранее                                     |
| NewsAPI                      | Платно: от $449 в месяц                                     |
| Threads, Instagram           | Проверка приложения Meta: нужен работающий продукт и видео  |
| G2, Capterra, Trustpilot     | Отзывы дают только по договору — небольшой компании вряд ли |
| Stack Exchange, Product Hunt | Не наши ниши сейчас                                         |
| Ticketmaster                 | События для «Пульса» — польза небольшая                     |
| canada.ca, праздники Канады  | Канада — не первый рынок; есть открытая замена              |
| Microsoft Advertising        | Нужен рекламный аккаунт; сначала Google Ads (раздел 6)      |

Когда понадобится — общий шаблон (EN):

```text
Subject: Permission request — [what data] for internal research

Hello [Company] team,

I run ROI Dealer, a small company that helps local US businesses. We would like to use [what data] through [the official API or feature] to [purpose]. Your terms say this requires your written permission.

What we would store: only [numbers or short excerpts], no personal data; no republishing; the source is always cited. Volume: [N] requests per [day or week].

Could you let us know whether this is possible and on what terms?

Kind regards,
[Your full name]
Founder, ROI Dealer
https://roidealer.com
```

## 12. Сервисы без заявок — только регистрация

| Сервис                         | Что сделать                                                | Где шаги                                           |
| ------------------------------ | ---------------------------------------------------------- | -------------------------------------------------- |
| Census API                     | Ключ по почте: api.census.gov/data/key_signup.html         | Можно сразу; ключ — в переменные сервера, не в чат |
| Cloudflare и 2 домена писем    | Регистрация и покупка                                      | [Почта для писем](letters-mail.md), шаг 1          |
| Google Workspace — ящики писем | Регистрация на домене писем, можно платить сразу           | [Почта для писем](letters-mail.md), шаг 2          |
| Google Postmaster Tools        | Добавить домен писем                                       | [Почта для писем](letters-mail.md), шаг 4          |
| Gmail API — ящики в системе    | Внутреннее приложение, проверка Google не нужна (ADR-0031) | Шаг 2b-4 — покажу в январе                         |
| PageSpeed Insights             | Ключ в проекте Google Cloud компании                       | D-091 — когда дойдём до кода                       |
| Search Console                 | Клиент добавляет нашу почту пользователем своего сайта     | D-091                                              |
| Payoneer                       | Счета клиентам                                             | D-074                                              |
| Overture Maps                  | Открытые данные, уже работают                              | —                                                  |
| Groq, OpenRouter и другие AI   | Сначала условия и ADR — только для задач без личных данных | Следующий шаг                                      |
