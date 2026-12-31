# Готовые ответы клиентам

> **Основание:** D-086 (черновик ответа в боте), D-073 и D-084 (цены и условия). Для владельца и всех, кто отвечает клиентам.
>
> Эти же строки бот показывает кнопкой «📚 Готовые строки» и вставляет в черновик ответа. Их пишет код, а не AI: цены — из прайса, условия — как на aizone.pro. Меняем вместе: `packages/outreach/src/replies.ts` и этот файл — тест следит, чтобы они совпадали.

## Коротко

| Шаг                                                                                                 | Сколько  |
| --------------------------------------------------------------------------------------------------- | -------- |
| Клиент ответил → в боте `/reply` → «💬 Ответили»                                                    | 1 минута |
| Скопировать текст клиента из Gmail и отправить боту — он готовит черновик                           | 1 минута |
| Прочитать черновик. Не нравится — «🤖 Спросить другую AI», есть вопрос без ответа — дописать самому | 2 минуты |
| Вставить в Gmail в ту же переписку, отправить → в боте «✅ Ответил клиенту»                         | 1 минута |

- **Ящик [подключён](../deploy/gmail-api.md) — первые и последний шаги делает бот:** сам приносит письмо клиента и черновик, вы нажимаете «Отправить клиенту».
- Лучше ответить за час: бот напомнит через 60 минут, а через 120 — владельцу.
- Текст клиента и черновики бот удаляет сразу после «Ответил клиенту», самое позднее — через сутки.
- «No», «stop», «unsubscribe» — не отвечаем, а отмечаем «🚫 Не пишите».

## Правила ответа

1. Сначала ответ на вопрос клиента, потом всё остальное.
2. В письме один вопрос — в конце.
3. Цена и срок — только из строк ниже. Нужной нет — спросите Claude, не придумывайте.
4. Не обещаем звонки, клиентов и место в Google.
5. Пишем спокойно: без «срочно», «только сегодня» и пугалок.

## Строки

В примерах — предложение «правки сайта» (`review`). Для нового сайта вместо `review` стоит `plan`, для онлайн-записи — `check`.

### 🎁 Пришлём разбор и картинки

Клиент сказал «да» или просит прислать.

> I will send the review and the five pictures within one business day. They are free: pay what you think they are worth, or nothing.

### 🔧 Первая работа

Спрашивает, с чего начать. Половине компаний код называет точную цену, другой половине — «сколько сочтёте честным» (тест D-084).

> To start: fixing up to 3 of the issues from the review, for $149. If you do not like the result, we refund you within 14 days.

> To start: fixing up to 3 of the issues from the review, and you pay what you think is fair, from $49. If you do not like the result, we refund you within 14 days.

### 📅 Помесячно

> The Start plan, from $49 a month, covers website care and your Google Business Profile. The Growth plan, $149 a month, adds an AI assistant on your site, help with reviews and a monthly report. The price is fixed for 12 months, and you can stop any month.

### 💵 Цены на работы

> Website fixes cost from $149, a one-page website from $199, a website of up to 5 pages from $499. The exact price depends on the size of the job, and you see it before you pay.

### 📆 Онлайн-запись

> Online booking setup is $249, one time: a booking app in your name, a "Book online" button on your website and your Google Business Profile connected. The app has its own monthly price. Google decides which businesses it shows, so I cannot promise a place.

### 💬 AI-помощник на сайте

> An AI assistant on your website answers common questions and takes bookings around the clock: $149 to set up, then from $49 a month.

### 🎬 Картинки и видео

> Pictures and short videos: 4 pictures and 2 videos up to 30 seconds for $149, one time, or 12 pictures and 8 videos for $299 a month. They are made with AI, and you see a sample first.

### ✂️ Дорого, скидка

> We can start smaller: choose the one thing that matters most and leave the rest for later. Three or more services together are 10% less, and a year of a monthly plan costs 10 months.

Скидку больше обычной даёт только /deal: её считает код.

### ⏱ Сроки

> Most fixes are done within a few business days. A new website usually takes one to two weeks after you approve the free preview.

Онлайн-запись: «The setup usually takes a few business days. The booking button on Google can take a few more days to appear.»

### 🧾 Как платить

> For a one-time job you pay 50% to start and the rest when the work is done. Monthly plans are paid a month ahead. I will email you a secure invoice link, and you see the exact price before you pay.

### ↩️ Возврат денег

> If you are not happy with a one-time job, tell us within 14 days after delivery and we will refund what you paid for it.

### ✍️ Договор

> There is no long-term contract. Before we start, I will email you a short order with the exact work, price and date. You can stop a monthly plan with one email.

### 📈 Обещаете результат?

> We do not promise a number of calls or a place on Google, because nobody can know that in advance. You get the changes we agree on, and you can check every one of them yourself.

### 🔑 Чей будет сайт

> Your domain and hosting stay in your name, and the website is yours once the work is paid for. You can take it anywhere.

### 🔐 Пароли и доступ

> Please never send passwords. You invite us to your website as a user, and you can remove us any time.

### 👋 Кто мы

> We are a small remote team that helps local service businesses with their websites. AI prepares drafts, a person reviews every change, and nothing goes live without your approval.

### 📍 Где вы находитесь

> We are a remote team without a local office: we work by email with local businesses across the US.

Спросили прямо, из какой вы страны, — ответьте честно, своими словами.

### 📇 Откуда мой адрес

> We found your business in public business listings and on your own website. If you would rather not hear from us, just say so and we will not write again.

### 🤖 Это пишет AI?

> Yes, we use AI to check websites and to draft texts, pictures and code, which keeps our prices low. A person reads every email and reviews the work before you see it.

### 🖼 Примеры работ

> We are a new company, so there are no client projects to show yet. That is why the review and the pictures are free: you see our work on your own business first.

Появится проект, который клиент разрешил показать, — напишите Claude, строку поменяем.

### 🧑‍💻 Уже есть мастер

> That is perfectly fine: the review is yours, and you can simply forward it to your web person.

### 📞 Просят позвонить

Звонков нет (D-072): всё по почте.

> We work by email, so you have every answer in writing and can reply when it suits you. Ask me anything here: I usually answer within one business day.

### 🕰 Не сейчас

> No problem, there is no rush. Reply to this email whenever the time is right.
