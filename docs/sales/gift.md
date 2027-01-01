# Подарок: разбор сайта и пять картинок

> **Основание:** D-105 — «чтоб в письме уже было предложение о сайте и его изменениям + 5 картинок… бизнес предложение с долгосрочными и выгодными условиями для обеих сторон… первый разбор и медиа будут бесплатные (укажем оплата по желанию)». Для владельца и Claude.
>
> **Когда нужен:** компания ответила «yes» на письмо. Тексты для клиента — на английском, копируйте как есть, заменив `[в скобках]`.

## Коротко

| Шаг                                                                                  | Кто    | Сколько     |
| ------------------------------------------------------------------------------------ | ------ | ----------- |
| Пришло «yes» → в боте `/reply` → «Ответили»                                          | Вы     | 1 минута    |
| Сразу ответить клиенту: строку даёт бот                                              | Вы     | 1 минута    |
| В боте — «🎁 Подготовить разбор»: через пару минут придёт разбор и текст для клиента | Вы     | 2 минуты    |
| Прислать Claude строку «подарок для P-…, сайт …» из бота                             | Вы     | 1 минута    |
| 5 картинок, лист условий, готовое письмо                                             | Claude | 15–30 минут |
| Посмотреть всё по [списку](#проверка-перед-отправкой), отправить в той же переписке  | Вы     | 5 минут     |
| Клиент решил заплатить → `/deal P-… подарок 40`                                      | Вы     | 1 минута    |

Срок для клиента — **один рабочий день**. Лучше в тот же вечер: пока человек помнит письмо.

Разбор с 1 января готовит бот, вы проверяете; картинки по кнопке — к 22 января ([фаза 44, часть 3](../phases/44_outreach.md)).

## Письмо с подарком

Отвечаем в той же переписке, тему не меняем. Пять картинок и разбор — вложениями.

```text
Hi [name or company] team,

Thank you for writing back. Here is what I promised:

1. A short review of your website: [three] things to change first, and how.
2. Five pictures: your home page with a new look on a computer and on a phone, and three posts for social media.

If you fix only one thing, make it this one: [main problem in one sentence].

It is all yours to use, and it is free. If you would like to pay for it, tell me any amount from $20 and I will send an invoice. If not, that is perfectly fine.

[Price line for the first job — the bot shows it on the company's card.] I also attached one page about how we work month by month.

Which of these changes would help you most right now?

[Your signature]
```

- В письме — один вопрос, в конце.
- $20 — наименьший счёт, который можно оплатить картой или с банковского счёта через Payoneer. Проверьте в своём кабинете, когда выставите себе пробный счёт.
- Строка с ценой: половине компаний — точная цена $149, другой половине — «сколько сочтёте честным, от $49» (тест D-084). Бот показывает нужную.

## Разбор сайта

Одна страница PDF. Правила: только то, что видно на сайте; никаких чисел «вы теряете 40 % клиентов»; никакого страха.

```text
Website review for [Company]
Prepared by [Your name], AI Zone — [date]

We opened your website on a phone and on a computer, the way a customer does.

WHAT WORKS
• [One or two real strengths]

WHAT TO CHANGE FIRST
1. [What we saw]
   Why it matters: [one plain sentence]
   What to do: [the fix]
   If we do it: [service from the price list, price]
2. …
3. …

WHAT YOU COULD ADD
• [Online booking / AI assistant / a page for each service — price]

SEE IT YOURSELF
[How to check the main problem in one minute]

This review was prepared with AI and checked by a person. Prices are in US dollars.
```

Цены — только из [прайса](https://aizone.pro/pricing.html):

| Что нашли                                                                           | Работа                | Цена             |
| ----------------------------------------------------------------------------------- | --------------------- | ---------------- |
| Нет HTTPS, неудобно с телефона, медленно, нет формы или кнопки звонка, битые ссылки | Website fixes         | from $149        |
| Нет сайта или он не открывается                                                     | One-page website      | from $199        |
| Сайт устарел целиком                                                                | Website up to 5 pages | from $499        |
| Нет онлайн-записи                                                                   | Online booking setup  | $249             |
| Картинки без подписей, поля без названий                                            | Accessibility fixes   | from $199        |
| Клиентам отвечают не сразу                                                          | AI assistant          | from $49 в месяц |

## Как работаем дальше — лист условий

Прикладывается к письму вторым PDF. Условия выгодны обоим: клиенту — постоянная цена и свобода уйти, нам — месяц оплачен вперёд.

```text
How we can work together

MONTHLY PLANS
Start — from $49 a month
  Website care: updates, fixes and checks. Your Google Business Profile kept up to date.
Growth — $149 a month
  Everything in Start, an AI assistant on your site, help with reviews, a monthly report.
Pictures and videos — $299 a month
  12 pictures and 8 short videos for your website and social media. You see a sample first.

WHAT YOU CAN COUNT ON
• The same price for 12 months.
• No long contract: stop any month with one email.
• Everything we make for you is yours: the website, the texts, the pictures.
• A reply within one business hour from 8 am to 2 pm Eastern Time.
• Pay for a year at once and two months are free. Three or more services: 10% off.
• Not happy with a project? Tell us within 14 days after delivery and we will refund you.

WHAT WE ASK FROM YOU
• Monthly plans are paid in advance. Projects: half to start, half when the work is done.
• One person who can answer our questions.
• If you like the result, we may ask to show it on our website. Only with your written OK.

Pictures and videos are made with AI. You may use them anywhere you like; pictures made with AI
may not be protected by copyright. If a social network asks whether a picture was made with AI,
choose yes. Please do not use them as photos of your real work or in your Google profile: Google
wants real photos there.
```

- **Google-профиль:** туда — только настоящие фото. [Правило Google](https://support.google.com/business/answer/6123536): снимок показывает реальность, без заметной обработки и AI.
- **Права на AI-картинки:** Бюро авторского права США [разобрало этот вопрос](https://www.copyright.gov/ai/) — полностью сделанное AI обычно не защищается. Поэтому обещаем «пользуйтесь где угодно», а не «эксклюзивные права».
- **Отзыв** можно попросить, но не купить и не обменять на скидку.

## Пять картинок

| #   | Картинка                                 | Размер      | Из чего                                             |
| --- | ---------------------------------------- | ----------- | --------------------------------------------------- |
| 1   | Главная страница в новом виде, компьютер | 1600 × 1000 | Слова и услуги с их сайта, их цвета                 |
| 2   | Телефон: «сейчас» и «может быть»         | 1600 × 1000 | Слева — снимок их сайта сегодня, справа — новый вид |
| 3   | Пост: полезный совет                     | 1080 × 1350 | Совет их нише, с источником, если в нём есть факт   |
| 4   | Пост: одна услуга                        | 1080 × 1350 | Услуга и что в неё входит — только с их сайта       |
| 5   | Пост: сезон                              | 1080 × 1350 | Повод ближайших недель                              |

**Правила:**

- Название — обычным текстом. Логотип клиента не рисуем и не меняем.
- Слова на картинке ставит код, а не AI: без ошибок в буквах.
- Нет: выдуманных отзывов и оценок, «до и после», наград, цен клиента, людей, похожих на настоящих сотрудников.
- На картинках 1 и 2 — мелкая подпись «Concept»: это вид, а не готовый сайт.
- Никуда не выкладываем: картинки видит только клиент.

**Темы постов по нишам:**

| Ниша                     | Совет                                                                                                                                 | Сезон: январь — февраль                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Уборка домов             | 5 spots guests notice first                                                                                                           | New year, clean start                         |
| Кровля                   | 4 things to look at after a storm — from the ground                                                                                   | Leaks show up in the cold: check your attic   |
| Отопление и кондиционеры | Check your air filter once a month ([совет ENERGY STAR](https://www.energystar.gov/saveathome/heating-cooling/maintenance-checklist)) | Get your AC checked before the first hot week |

**Чем делаем:** шаблоны — в папке [`gift/`](gift/README.md): пять картинок, разбор и лист условий Claude собирает в чате одной командой. Рисунки в них — свои, их можно отдавать клиенту. Чтобы вместо рисунков были фото, нужна модель Google Nano Banana: ключ Gemini через защищённую форму или картинки в вашем приложении Gemini по моим заданиям. Что удобнее — скажите до 4 января.

## Проверка перед отправкой

1. Название компании и город написаны верно.
2. Всё, что названо проблемой, видно на их сайте сегодня.
3. Нет чисел, которых мы не видели сами.
4. Услуги на картинках есть на их сайте.
5. На картинках нет ошибок в словах, лишних пальцев, странных предметов.
6. Нет людей, похожих на настоящих, отзывов, наград, «до и после».
7. Цены совпадают с прайсом.
8. Строка «prepared with AI and checked by a person» на месте.
9. В письме один вопрос и подпись.
10. Вложения открываются, вместе — до 10 МБ.

## Сколько это стоит и даёт

- **Наша цена подарка:** около $0,6–0,8 на AI, 5 минут ваших и 15–30 минут Claude. На 8–12 ответов в месяц — $5–10.
- **Почему не всем сразу в первом письме:** 410 компаний января — это около $290 на AI и 2 000 картинок, которые человек должен посмотреть.
- **Проверка вашей идеи — с конца января:** половина компаний получит письмо сразу с одной картинкой, своей главной страницей в новом виде. Её делает шаблон, почти бесплатно. После 150 компаний в каждой половине остаётся то, на что отвечают чаще. Данные рынка спорят: [у Reply.io](https://reply.io/emojis-attachments-impact-cold-email/) письма с файлами получали 4 ответа на 100 против 3, [у Hunter](https://hunter.io/the-state-of-cold-email) разницы нет, а [Instantly](https://instantly.ai/blog/attachments-in-cold-emails/) не советует файлы вовсе.
- **«Бесплатно» — до 1 июля 2027 года.** [Правило FTC](https://www.law.cornell.edu/cfr/text/16/251.1): бесплатное предложение — не дольше 6 месяцев из 12. Дальше ставим цену.
