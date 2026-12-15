# Architecture Decision Records

ADR фиксирует значимое архитектурное решение: контекст, выбор, альтернативы, последствия и способ отката.

## Когда нужен ADR

- выбор или замена технологии, фреймворка, инфраструктурного сервиса;
- изменение канонического стека, конституции или границ между модулями;
- решение, которое дорого откатить (схема данных, формат событий, публичный контракт API);
- любое отклонение от спецификации Phase (§2.12 конституции).

## Процесс

1. Скопировать [`0000-template.md`](0000-template.md) в `NNNN-short-title.md` (следующий свободный номер).
2. Заполнить все разделы; `Status: Proposed`.
3. **Остановиться** и запросить approval владельца. Proposed ADR не даёт права менять архитектуру.
4. После решения владельца: `Status: Accepted` / `Rejected`, заполнить `Approved by` и дату.
5. Отменённое решение не удаляется: новый ADR со ссылкой, у старого — `Status: Superseded by NNNN`.

## Статусы

`Proposed` → `Accepted` | `Rejected` → (`Deprecated` | `Superseded by NNNN`)

## Реестр

| №                                                         | Название                                                                                | Статус   | Дата       |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------- | -------- | ---------- |
| [0001](0001-phase-00-engineering-baseline.md)             | Инженерный baseline PHASE 00                                                            | Accepted | 2026-09-24 |
| [0002](0002-miniapp-hosting-github-pages.md)              | Хостинг miniapp на GitHub Pages                                                         | Accepted | 2026-09-24 |
| [0003](0003-early-telegram-owner-bot.md)                  | Ранний Telegram-модуль — бот-пульт владельца                                            | Accepted | 2026-09-24 |
| [0004](0004-constitution-pattern-and-permitted-access.md) | Поправки к конституции: «паттерн, а не копия» и «только разрешённый доступ»             | Accepted | 2026-09-24 |
| [0005](0005-postgresql-driver-and-migrations.md)          | Драйвер PostgreSQL и миграции                                                           | Accepted | 2026-09-25 |
| [0006](0006-ai-providers-and-runtime.md)                  | AI-провайдеры (Anthropic, OpenAI, Google) и AI Runtime                                  | Accepted | 2026-10-18 |
| [0007](0007-experiment-funnel-in-postgresql.md)           | Воронка экспериментов — в собственной PostgreSQL                                        | Accepted | 2026-10-19 |
| [0008](0008-miniapp-data-through-api.md)                  | Данные Mini App — через `api` с проверкой подписи Telegram                              | Accepted | 2026-10-19 |
| [0009](0009-payments-merchant-of-record.md)               | Приём оплат — merchant of record Lemon Squeezy, ссылка на оплату и подписанный webhook  | Accepted | 2026-10-19 |
| [0010](0010-hosting-hetzner.md)                           | Хостинг — Hetzner основной, Railway резерв (D-029)                                      | Accepted | 2026-10-21 |
| [0011](0011-closed-loop-with-gen-content.md)              | Замкнутый цикл ROI Dealer ↔ Gen_Content                                                 | Accepted | 2026-11-03 |
| [0012](0012-metric-series-and-calendar.md)                | Ряды чисел спроса и календарь событий (05c)                                             | Accepted | 2026-11-03 |
| [0013](0013-learning-loop.md)                             | Обучающийся цикл: прогноз и факт, портфель, возврат отсечённого, своя аудитория, офферы | Accepted | 2026-11-04 |
| [0014](0014-model-changes-by-tests.md)                    | Смена моделей AI по тестам: паспорт, разведчик, претенденты, новые возможности          | Accepted | 2026-11-04 |
| [0015](0015-batch-ai-calls.md)                            | Пакетный режим AI для несрочных задач (поправка к ADR-0006)                             | Accepted | 2026-11-04 |
| [0016](0016-library-and-own-assets.md)                    | Библиотека «вертикаль → проект → тема» и свои объекты недвижимости (D-040)              | Accepted | 2026-11-16 |
| [0017](0017-needs-by-country-and-vertical.md)             | Потребности по странам и вертикалям: четыре вида, ищейки по темам, риск-фильтр          | Accepted | 2026-11-26 |
| [0018](0018-creative-library.md)                          | Библиотека креативов в Telegram (D-043)                                                 | Accepted | 2026-11-23 |
| [0019](0019-mobile-apps.md)                               | Линия мобильных приложений: сначала PWA, потом Google Play и App Store                  | Accepted | 2026-12-08 |
| [0020](0020-agency-clients.md)                            | Учёт клиентов агентства: клиенты, работы, контакты отдельно, CAN-SPAM                   | Accepted | 2026-12-08 |
| [0021](0021-storage-and-mirrors.md)                       | Хранилище: разметка гео / вертикаль / тема, зеркала в Telegram и Google Drive           | Accepted | 2026-12-12 |
| [0022](0022-team-in-bot.md)                               | Команда в боте: вход работников с ролями, чек-лист, оплата за принятую работу           | Accepted | 2026-12-12 |
| [0023](0023-modules-and-rollback.md)                      | Модули: реестр, выключатели, предохранители, версии и откат                             | Accepted | 2026-12-12 |
| [0024](0024-module-versions.md)                           | Версии модулей: обновление по одному и откат модуля                                     | Accepted | 2026-12-13 |
| [0025](0025-site-factory.md)                              | Фабрика сайтов для малого бизнеса: этапы, стек, хостинг и домен у клиента               | Accepted | 2026-12-15 |
| [0026](0026-music.md)                                     | Музыка: свои треки на площадках и музыка как услуга                                     | Proposed | 2026-12-15 |
| [0027](0027-lead-sites.md)                                | Свои сайты заявок и местные ищейки по США                                               | Proposed | 2026-12-15 |
| [0028](0028-business-outreach.md)                         | Письма компаниям: база из открытых данных, адреса и отправка                            | Accepted | 2026-12-15 |
| [0029](0029-money-machine-strategy.md)                    | Стратегия: машина предложений, операторы, доступы и надёжность                          | Accepted | 2026-12-15 |
