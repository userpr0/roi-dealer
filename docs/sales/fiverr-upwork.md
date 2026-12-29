# Fiverr и Upwork: профиль и услуги

> **Upwork — в работе с 2 января 2027 (D-100):** порядок, выбор заказов и деньги — в [инструкции](upwork.md); тексты профиля и услуг берём отсюда. **Fiverr — отложен (D-067):** его тексты сохранены на будущее.

> **Основание:** D-044 (линия 1 — услуги), D-064 (сайты), D-066 (новые услуги). Правила сайтов — [ADR-0025](../ADR/0025-site-factory.md), контакты клиентов — [ADR-0020](../ADR/0020-agency-clients.md).
> Тексты для площадок — на английском (покупатели в США). Квадратные скобки `[...]` заполняете вы. Ничего не выдумываем: ни опыта, ни отзывов, ни клиентов.

## Как пользоваться

1. Создайте аккаунты Fiverr и Upwork на себя. Один аккаунт на площадку — это правило площадок.
2. **Fiverr даёт новому продавцу только 4 услуги.** В лимит входят черновики и приостановленные услуги (справка Fiverr, 2026). Поэтому на Fiverr — 4 услуги ниже. На уровне 1 лимит — 10: тогда добавим услуги из каталога Upwork.
3. **На Upwork — один профиль.** Отдельные профили (Specialized Profiles) Upwork отменил 28 мая 2026. Остальные услуги выставляем в каталоге проектов (Project Catalog) и предлагаем в откликах на заказы. Отклики тратят Connects — они платные, держим расход в лимитах D-007.
4. Цены в USD — стартовые: поднимаем после первых 3–5 отзывов.
5. В галерею услуги ставим наши демо-работы с подписью «Demo / concept». Пока их нет — одну обложку с перечнем того, что входит в пакет.
6. Пришёл заказ — внесите его в систему:
   - `/client` — клиент с каналом `fiverr` или `upwork`;
   - `/work C-0001 <цена> <пакет>` — сам заказ;
   - `/income` — оплата, когда площадка выплатит деньги.

   Площадки берут комиссию (Fiverr — 20 %), поэтому в `/income` записываем сумму, которая реально пришла.

## Общие правила площадок и наши

- Переписка и оплата — только внутри площадки. Почту, телефон и мессенджеры до заказа не даём и не просим.
- Доступ к аккаунтам клиента — только приглашением: менеджер, участник, соавтор. Пароли не просим и не принимаем.
- Не обещаем места в Google, рост продаж, «защиту от исков», «вирусность» и сроки, которые не можем выполнить.
- Не пишем выдуманные отзывы и рейтинги — ни себе, ни клиентам (правило FTC).
- Не копируем чужие сайты и ролики. В портфолио — только наши демо-работы.
- Честно пишем, что работу ускоряет AI, а каждый результат проверяет человек.

## Правила по услугам

| Услуга                       | Главные правила                                                                                                                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Доступность сайтов (ADA)     | Не обещаем «соответствие ADA» и «защиту от исков»: в 2025 году accessiBe заплатила FTC $1 млн за такие обещания. Не продаём виджеты-«накладки» — исправляем сам код. Мы не юристы: если клиенту пришло письмо от юриста, сначала его юрист |
| Google-профиль и местное SEO | Без фальшивых и оплаченных отзывов. Просим отзыв у всех клиентов, а не только у довольных. Название — настоящее, без ключевых слов. Фото — только настоящие фото бизнеса                                                                   |
| Нарезка длинных видео        | Исходник присылает клиент — с YouTube и других площадок не скачиваем. Не вырываем слова из смысла. Музыка — только с лицензией                                                                                                             |
| Соцсети                      | Без покупки подписчиков, лайков и комментариев, без ботов. Реклама — в рекламном кабинете клиента и на его деньги                                                                                                                          |
| AI-помощник (сайт, Telegram) | Сразу говорит, что он AI. Не даёт медицинских, юридических и финансовых советов. Передаёт разговор человеку. Допродажа — честно: без заранее отмеченных товаров и ложной срочности. Данные остаются в сервисах клиента                     |
| AI-автоматизации             | Работают на аккаунтах клиента, ключи остаются в его сервисах. Письма клиентам и действия с деньгами — только с подтверждением человека                                                                                                     |
| Продвижение товаров          | По правилам Amazon: без «бестселлер», чужих брендов и недоказанных обещаний здоровья. На картинке — настоящий товар                                                                                                                        |
| Продукты для блогеров        | Автор — блогер. Без выдуманных результатов, дипломов и обещаний дохода. Тест идей — в каналах блогера и с его согласия; почту его аудитории мы не собираем. Для Amazon KDP автор сообщает Amazon об AI-тексте                              |
| Проверка спроса              | Только открытые и официальные источники. Не гарантируем успех. Рекламный бюджет теста клиент платит площадке сам, со своего кабинета                                                                                                       |
| Проверка AI для компаний     | Данные клиента — по договору о неразглашении, удаляем после проекта. Ключи не принимаем в чат                                                                                                                                              |

## Fiverr

### Профиль

- **Описание** (до 600 знаков):

  > I help small businesses in the US look good and work well online: fast websites, real accessibility (ADA / WCAG) fixes, a complete Google Business Profile and local SEO. I also turn long videos and podcasts into short clips. AI helps me work faster; I check every result myself. No fake reviews, no invented numbers — and you own everything I build.

- **Навыки:** Website Development, Web Accessibility, WCAG, Local SEO, Google Business Profile, Video Editing.
- **Языки:** English — [ваш уровень], Russian — Native, Ukrainian — Native.

### Порядок услуг

| #   | Услуга                         | Почему на Fiverr                                                    |
| --- | ------------------------------ | ------------------------------------------------------------------- |
| 1   | Сайт для малого бизнеса        | Уже готова; основа для остальных                                    |
| 2   | Доступность сайтов (ADA, WCAG) | Спрос в США высокий, честных продавцов мало, работу видно в отчёте  |
| 3   | Google-профиль и местное SEO   | Нужна каждому местному бизнесу; ведёт к поддержке по подписке       |
| 4   | Нарезка длинных видео          | Много заказов и быстрые сдачи — так быстрее всего набираются отзывы |

Хотите вместо нарезки другую услугу — например, AI-помощника для магазина, — меняем одну строку: текст есть в каталоге Upwork ниже.

### Услуга 1 — сайт для малого бизнеса

- **Название:** I will build a fast modern landing page or website for your small business
- **Категория:** Programming & Tech → Website Development → Business Websites.

| Пакет      | Basic — Landing Page                                    | Standard — Business Website                                                        | Premium — Website + Launch                                                                                                 |
| ---------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Цена       | $199                                                    | $499                                                                               | $999                                                                                                                       |
| Что входит | 1 page, up to 6 sections, contact form, mobile-friendly | Up to 5 pages, all texts written, contact form, map, speed and accessibility check | Up to 5 pages, booking or calendar button, news page, domain connected, privacy-friendly analytics, 30 days of small edits |
| Срок       | 2 days                                                  | 5 days                                                                             | 7 days                                                                                                                     |
| Правки     | 2                                                       | 3                                                                                  | 3                                                                                                                          |

**Дополнения:** extra page — $59; delivery 1 day faster — $50; AI chat assistant on your site, set up on your own account — $149. Поддержка после сдачи — $29 в месяц, отдельным предложением.

**Описание** (до 1 200 знаков):

> Need a website that brings calls and bookings instead of just "being online"? I build fast, mobile-first websites for small businesses.
>
> What you get:
> • A clear page structure: what you do, who it is for, prices, answers to common questions, and one main button — call, book or buy.
> • Texts written for your customers, in plain English. No fake reviews, no invented numbers.
> • Speed and accessibility checked before delivery (Lighthouse score 90+ is the target).
> • You own it: hosted on your own free Cloudflare account, the domain in your name. No monthly hosting fee to me.
>
> How it works:
>
> 1. You answer a short questionnaire (5 minutes).
> 2. I send the first version, you request changes.
> 3. I put the site live on your domain and send you a short guide.
>
> I use AI to draft texts and images faster; I review and edit every page myself. Message me before ordering if you are not sure which package fits.

**Вопросы покупателю после заказа:**

1. Business name and what you do, in 2–3 sentences.
2. City or area you serve, and who your customers are.
3. The main action on the site: call, book, buy, or send a request.
4. Pages you need (for Standard and Premium).
5. Your logo and photos, if any. If none, I use licensed stock or AI images with rights.
6. 1–3 websites you like, and what you like about them.
7. Do you already have a domain? If yes, which registrar?

**Частые вопросы:**

- _Who owns the website?_ — You. It runs on your own free Cloudflare account and the domain is registered in your name.
- _How much does hosting cost?_ — $0 on Cloudflare's free plan. A .com domain costs about $10–12 a year, paid by you directly to the registrar.
- _Do you use AI?_ — Yes, to draft texts and images faster. A person reviews and edits every page, and nothing is invented: no fake reviews, ratings or numbers.
- _Can I edit the site myself?_ — Small edits are covered by the support plan. If you want to edit everything yourself, I can build it on Framer or WordPress for an extra fee.
- _Will it work on phones?_ — Yes. Every site is built mobile-first and checked on phone screens.

**Теги:** landing page, small business website, business website, website design, web development.

### Услуга 2 — доступность сайтов (ADA, WCAG)

- **Название:** I will audit and fix your website accessibility for ADA and WCAG 2.2
- **Категория:** Programming & Tech → раздел обслуживания сайтов; при создании найдите подкатегорию по слову «Accessibility».

| Пакет      | Basic — Audit                                                                                                                                                   | Standard — Audit + Fixes                                                           | Premium — Full Site                                                                                     |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Цена       | $149                                                                                                                                                            | $399                                                                               | $899                                                                                                    |
| Что входит | Up to 5 pages: automated scan plus manual checks (keyboard, screen reader basics, contrast, forms, headings, image text); report with priorities and how to fix | Audit of up to 5 pages, fixes in your site, re-test, draft accessibility statement | Audit and fixes of up to 15 pages, re-test, accessibility statement, 30 days of re-checks after changes |
| Срок       | 3 days                                                                                                                                                          | 6 days                                                                             | 10 days                                                                                                 |
| Правки     | 1                                                                                                                                                               | 2                                                                                  | 2                                                                                                       |

**Описание:**

> About 1 in 4 adults in the US lives with a disability. If your website doesn't work with a keyboard or a screen reader, they can't book, buy or contact you.
>
> I check your site against WCAG 2.2 level AA and fix what I find.
>
> What you get:
> • An automated scan plus manual checks: keyboard navigation, screen reader basics, color contrast, forms, headings, image descriptions.
> • A clear report: what is wrong, who it affects and how to fix it, in priority order.
> • Fixes in your site's real code or theme — not an overlay widget.
> • A re-test after the fixes and a draft accessibility statement.
>
> An honest note: nobody can promise that a business will never receive a legal claim. I make your site genuinely more accessible and document the work. If you have already received a legal letter, please talk to a lawyer first.
>
> Platforms: WordPress, Shopify, Webflow, custom HTML. On Wix and Squarespace some fixes are limited by the platform — I'll tell you before you order.

**Вопросы покупателю после заказа:**

1. Your website address and the pages that matter most: home, booking, checkout, contact.
2. Your platform: WordPress, Shopify, Webflow, Wix, Squarespace or custom.
3. For fixes: invite me as a collaborator or a user with editing rights. Please never send your main password.
4. Have you received an accessibility complaint or a legal letter? If yes, tell me — and please involve a lawyer.

**Частые вопросы:**

- _Will my site be "ADA compliant" or lawsuit-proof?_ — No honest provider can guarantee that. I fix real barriers against WCAG 2.2 AA and give you a report of what was checked and fixed.
- _Do you use accessibility overlays or widgets?_ — No. An overlay doesn't change the underlying code; I fix the site itself.
- _Which standard do you use?_ — WCAG 2.2 level AA. It covers WCAG 2.1 AA — the level named in the 2024 US Department of Justice rule for state and local government websites.
- _How do you test?_ — Automated tools (axe, Lighthouse) plus manual checks with a keyboard and a screen reader, because tools catch only part of the problems.

**Теги:** web accessibility, ada compliance, wcag, accessibility audit, website accessibility.

### Услуга 3 — Google-профиль и местное SEO

- **Название:** I will optimize your Google Business Profile and local SEO for your area
- **Категория:** Digital Marketing → Local SEO.

| Пакет      | Basic — Profile Tune-Up                                                                                                                   | Standard — Profile + Website                                                                                                                                                        | Premium — Profile, Website + Listings                                                                                                                                 |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Цена       | $99                                                                                                                                       | $249                                                                                                                                                                                | $449                                                                                                                                                                  |
| Что входит | Audit and fixes in your Google Business Profile: categories, services, service area, hours, description, booking link, photo plan; 1 post | Everything in Basic, plus local SEO on your website: page titles, a location page, LocalBusiness schema, the same name, address and phone everywhere; 4 posts; a review request kit | Everything in Standard, plus listings on up to 10 key directories (Bing Places, Apple Business Connect, Yelp and others), a competitor snapshot, a 30-day action plan |
| Срок       | 3 days                                                                                                                                    | 5 days                                                                                                                                                                              | 7 days                                                                                                                                                                |
| Правки     | 1                                                                                                                                         | 2                                                                                                                                                                                   | 2                                                                                                                                                                     |

**Дополнения:** 8 social media posts — $99. После сдачи — уход за профилем $149 в месяц (посты, фото, черновики ответов на отзывы, отчёт), отдельным предложением.

**Описание:**

> When people search "near me", your Google Business Profile is often the first thing they see — before your website.
>
> What I do:
> • Fix the basics Google uses to understand your business: categories, services, service area, hours, description, booking link.
> • Make your name, address and phone match everywhere: profile, website and key directories.
> • Add local SEO to your website: page titles, a location page, LocalBusiness schema.
> • Prepare a simple review request kit — a QR code and short messages for all your customers.
>
> What I never do: fake reviews, paid reviews, asking only happy customers, adding keywords to your business name, or posting photos that are not of your business. These break Google's rules and can get a profile suspended.
>
> Nobody can promise a #1 position. I make your profile complete, accurate and active — the things you control.

**Вопросы покупателю после заказа:**

1. Business name exactly as on your signage and documents.
2. Address or service area, phone, website, hours.
3. Invite me as a manager of your Google Business Profile. Never send your password.
4. Your main services and the areas you want customers from.
5. Real photos of your business, team and work, if you have them.

Приглашение менеджера Google присылает на почту. Почту даём в чате Fiverr только для этого доступа и прямо так и пишем; всё общение остаётся на Fiverr. Перед первым заказом проверьте действующие правила Fiverr о контактах.

**Частые вопросы:**

- _Will I rank #1?_ — No honest seller can promise rankings. I fix what Google uses and keep your profile active.
- _Can you write reviews for us?_ — No. Fake and paid reviews break Google's rules and the FTC rule on fake reviews. I help you ask every real customer.
- _Why not add keywords to my business name?_ — Google requires your real-world name; keyword stuffing can get the profile suspended.

**Теги:** google business profile, local seo, google maps, google my business, local business.

### Услуга 4 — нарезка длинных видео

- **Название:** I will turn your podcast or long video into short clips with captions
- **Категория:** Video & Animation → Video Editing.

| Пакет      | Basic — 5 Clips                                                                       | Standard — 10 Clips                                                                     | Premium — 20 Clips + Posts                                                                                         |
| ---------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Цена       | $99                                                                                   | $199                                                                                    | $349                                                                                                               |
| Что входит | 5 vertical clips up to 60 s from a video up to 45 min; animated captions; a hook line | 10 clips from a video up to 90 min; captions; zooms and cuts for pace; a cover for each | 20 clips from a video up to 2 hours; captions; covers; a post text for each clip; one 3–5 min horizontal highlight |
| Срок       | 3 days                                                                                | 4 days                                                                                  | 6 days                                                                                                             |
| Правки     | 1                                                                                     | 2                                                                                       | 3                                                                                                                  |

**Описание:**

> Your best moments are buried in a long episode. I find them and turn them into clips people watch to the end.
>
> How I choose moments: a strong opening line, a surprising fact, a story with emotion, a clear tip, a bold or funny line. Every clip starts with its strongest second.
>
> What you get:
> • Vertical 9:16 clips for TikTok, Reels and Shorts.
> • Accurate animated captions, checked by a person.
> • Clean cuts and a faster pace without changing what you meant — no misleading out-of-context edits.
> • Files named and ready to post.
>
> Please send the original file (Google Drive, Dropbox or a direct upload). I don't download videos from YouTube or other platforms.
>
> AI helps me transcribe and shortlist moments; I pick and edit every clip myself.

**Вопросы покупателю после заказа:**

1. A link to the original video file (Drive, Dropbox), or upload it here.
2. Platforms: TikTok, Instagram Reels, YouTube Shorts, LinkedIn.
3. Brand fonts, colors and logo (optional).
4. Moments or topics to avoid.
5. A call to action for the end of the clips (optional).

**Частые вопросы:**

- _Can you add trending music?_ — Trending sounds are licensed only inside each app, so add them when you post. I can add royalty-free music with a license, or none.
- _Do you post the clips?_ — Posting is a separate monthly service. I deliver ready files.
- _Who chooses the moments?_ — I do, from a full transcript and a full watch-through. Mark your must-have moments in the brief.

**Теги:** podcast clips, short form video, reels editing, youtube shorts, tiktok video.

## Upwork

- **Заголовок профиля:** Small Business Websites, ADA Accessibility & AI Automation
- **Ставка:** $30 в час для старта; поднимаем после 3–5 отзывов.
- **О себе:**

  > I help small businesses in the US get more from their website and local search.
  >
  > • Websites and landing pages — fast, clear, built around one goal: calls, bookings or sales.
  > • Accessibility (ADA / WCAG 2.2) — audits and real fixes in your code, not overlays.
  > • Google Business Profile and local SEO — complete, accurate and active.
  > • AI chat assistants and automations — set up on your own accounts, so you own them.
  > • Demand checks before you launch something new.
  >
  > AI helps me work faster; I review every result myself. No fake reviews, no invented numbers. Tell me what you need and I'll reply with a short plan and a fixed price.

### Каталог проектов

Названия проектов — на английском, как на площадке. Первые четыре — те же, что на Fiverr.

| Проект                                                | Цены                                                                                        | Срок      | Что входит                                                                                                                                    |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Fast website or landing page for your small business  | $199 / $499 / $999                                                                          | 2–7 days  | Как услуга 1 на Fiverr                                                                                                                        |
| Website accessibility audit and fixes (ADA, WCAG 2.2) | $149 / $399 / $899                                                                          | 3–10 days | Как услуга 2                                                                                                                                  |
| Google Business Profile and local SEO                 | $99 / $249 / $449; уход $149 в месяц                                                        | 3–7 days  | Как услуга 3                                                                                                                                  |
| Short clips from your podcast or long video           | $99 / $199 / $349                                                                           | 3–6 days  | Как услуга 4                                                                                                                                  |
| Demand check before you launch                        | $199 отчёт; $699 отчёт + страница + тест на 7 дней                                          | 4–12 days | Боли и спрос по открытым источникам, конкуренты, цены, план; во втором пакете — страница и тест, рекламный бюджет клиент платит площадке сам  |
| AI automation for your business (Zapier, Make, n8n)   | $299 одна цепочка; $799 до трёх цепочек с шагом AI; поддержка $79 в месяц                   | 3–10 days | Заявка → таблица → ответ → напоминание → счёт на аккаунтах клиента                                                                            |
| AI chat assistant for your website, Telegram or store | $399 настройка; поддержка $79 в месяц                                                       | 5–7 days  | Ответы на вопросы, статус заказа, сопутствующие товары; в сервисе на аккаунте клиента; сразу говорит, что он AI, и передаёт разговор человеку |
| Product promotion for online stores                   | $49 карточка товара; $149 ролик + 5 постеров; $249 всё вместе                               | 2–5 days  | Название, описание и ключевые слова; ролик 15–30 с; постеры для Instagram и постов в Google-профиле                                           |
| Social media content for local businesses             | $349 в месяц                                                                                | помесячно | 12 постов и 4 коротких ролика на 2 площадки, план и публикация через партнёрский доступ                                                       |
| Digital product for creators and coaches              | $149 чек-лист для подписчиков; $599 гайд или книга; $1 299 тест трёх идей + лучшая под ключ | 3–21 days | Из видео и интервью автора; тест идей — опрос и лист ожидания в каналах автора; макет, обложка, текст страницы продаж                         |
| AI feature testing for product teams                  | $800 набор из 50 проверок с ловушками и отчёт; $2 000 сравнение моделей и цены ответа       | 7–14 days | Наш опыт эталонов, ловушек и сравнения моделей (фазы 09 и 09b)                                                                                |
| Website fixes and mini-apps                           | от $99                                                                                      | 1–7 days  | Скорость, формы, мобильная версия; калькулятор цены, квиз, запись                                                                             |

### Шаблон отклика на заказ

Отклик — 4–6 строк и только по делу. Обязательно вставьте одну деталь из описания заказа: это главное отличие от сотни шаблонных откликов.

> Hi [имя заказчика],
>
> I read that you need [их задача своими словами]. For a [вид бизнеса] I'd do [план в одной строке — например: a one-page site with a booking button at the top, services with prices, and a contact form].
>
> Timeline: [2–5] days. You keep full ownership: everything runs on your own accounts.
>
> One question: [один конкретный вопрос по их заказу]?
>
> [Ваше имя]

## Музыка

Услугу «музыка: заставки, концовки, звуковые логотипы» выставляем только после [ADR-0026](../ADR/0026-music.md): нужен инструмент, чьи условия прямо разрешают коммерческое использование и передачу результата клиенту.

## Что дальше

- Когда появится репозиторий `roi-sites`: 3 демо-сайта (уборка домов, бухгалтерия малого бизнеса, салон красоты) и демо-работы для галерей — отчёт о доступности демо-сайта, демо-профиль Google и нарезка из нашего собственного видео.
- Каждый заказ — запись в системе и кейс для портфолио. Отзыв просим только у настоящих клиентов.
