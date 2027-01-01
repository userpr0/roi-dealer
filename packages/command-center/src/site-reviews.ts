import { modelName } from '@roi-dealer/ai-runtime';
import type {
  Conversation,
  Database,
  SiteReviewAnswer,
  SiteReviews,
  SiteReviewVariant,
} from '@roi-dealer/database';
import {
  ASKS_PER_LETTER,
  assertAutomationRunning,
  companyIdSchema,
  DomainError,
  timestampMs,
  toTimestamp,
  type Actor,
  type CompanyId,
  type ServiceKey,
  type Timestamp,
} from '@roi-dealer/domain';
import { moduleStateOf } from '@roi-dealer/modules';
import type { Logger } from '@roi-dealer/observability';
import {
  composeReview,
  reviewAdditions,
  reviewChanges,
  servicePrice,
  SITE_CHECK_MODULE_KEY,
  SITE_ROBOT,
  type ReviewChange,
} from '@roi-dealer/outreach';
import {
  callbackButton,
  type CallbackButton,
  type CallbackContext,
  type InlineKeyboard,
} from '@roi-dealer/telegram';
import { createBotLoop } from './bot-loop.js';
import { FINDING_LABELS } from './companies.js';
import { createConfirmations } from './confirmations.js';
import { loadAutomationControl } from './kill-switch.js';
import { agentStopped, authorsLine, type ChatMessage } from './letter-variants.js';
import { companyButton } from './outreach-marks.js';
import { shorten } from './texts.js';

/*
 * The review of a client's site in the bot (phase 44, step 3a; D-105, D-109): «🎁 Подготовить
 * разбор» on the card of a company that answered. The worker's agent reads the site and writes the
 * review; the seller gets one Russian card to check in two minutes, «📄 Текст для клиента» gives
 * the English text alone for copying, «Спросить другую AI» brings another variant. Nothing goes to
 * the client without the seller.
 */

/** Buttons: `sr:n:<company>`, `sr:<v|t>:<review>`, `sr:<y|c>:<key>`. */
export const SITE_REVIEWS_PREFIX = 'sr';

/** The worker's agent (`SITE_REVIEWER` of `@roi-dealer/agents`): its access and its switch. */
const SITE_REVIEWER: Actor = { type: 'agent', id: 'site-reviewer' };
/** Delivers reviews as the system; the card itself is read as the person who asked. */
const REVIEW_ANSWERS: Actor = { type: 'system', id: 'site-review-answers' };
const ANSWERS_INTERVAL_MS = 5_000;
const ANSWERS_BATCH = 10;

const EXPIRED = '⌛ Кнопка устарела. Откройте компанию через /reply.';
const COMES = '🎁 Разбор уже готовится — пришлю сюда через минуту-две.';
const GONE = '🎁 Разбора уже нет: контакты компании удалены.';
const ASKS_SPENT = `Другие AI уже ответили ${String(ASKS_PER_LETTER)} раза. Дело не в модели: возьмите текст и поправьте сами.`;
const NOT_ALLOWED =
  '⏳ Ждёт вашего «да» в /decisions: «Разбор сайтов клиентов» и «Робот проверки сайтов». Разбор придёт после него.';

/** The company talks with us: a review makes sense and its contacts are kept. */
const TALKS: ReadonlySet<Conversation['status']> = new Set(['contacted', 'replied', 'won']);

/** What we sell, in the seller's language. */
const SERVICE_NAMES: Readonly<Partial<Record<ServiceKey, string>>> = {
  landing: 'сайт на одну страницу',
  site: 'новый сайт',
  fixes: 'правки сайта',
  ada_fixes: 'правки доступности',
  google_booking: 'онлайн-запись',
  ai_helper: 'AI-помощник на сайте',
  creatives: 'фото и ролики',
};

const button = (label: string, ...parts: readonly string[]): CallbackButton =>
  callbackButton(label, [SITE_REVIEWS_PREFIX, ...parts].join(':'));

const priced = (key: ServiceKey): string => `${SERVICE_NAMES[key] ?? key}, ${servicePrice(key)}`;

/** One thing to change, as the seller checks it. */
function changeLine({ support, service }: ReviewChange, index: number): string {
  const number = String(index + 1);
  if ('finding' in support) {
    const { code, count } = support.finding;
    const times = count === undefined ? '' : ` (${String(count)})`;
    return `${number}. Робот: ${FINDING_LABELS[code]}${times} → ${priced(service)}`;
  }
  return `${number}. AI: ${support.ru}\n   На сайте: «${shorten(support.quote, 120)}» → ${priced(service)}`;
}

const reviewLabel = ({ author }: SiteReviewVariant): string =>
  author === undefined ? 'без AI' : modelName(author.model);

/** Who wrote this review and what it replaced (D-109). */
function writtenBy({ written }: SiteReviews, shown: SiteReviewVariant): string {
  if (shown.author === undefined) {
    return '🤖 Без AI: только то, что нашёл робот. AI сейчас не ответила или читать нечего.';
  }
  const authored = written.filter((variant) => variant.author !== undefined);
  return authorsLine({ written: authored, current: shown.number }) ?? '';
}

export interface SiteReviewsDeps {
  readonly database: Database;
  readonly now: () => Timestamp;
  /** The seller who pressed: the owner now; team members with phase 40. */
  readonly seller: (telegramUserId: number) => Actor;
}

export interface SiteReviewsFlow {
  /** «Подготовить разбор», or the review that is ready. */
  readonly button: (companyId: CompanyId, seller: Actor) => Promise<CallbackButton>;
  /** What a press brought, for the person who asked. */
  readonly answerMessage: (answer: SiteReviewAnswer) => Promise<ChatMessage>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
}

export function createSiteReviewsFlow(deps: SiteReviewsDeps): SiteReviewsFlow {
  const { database } = deps;
  const questions = createConfirmations<CompanyId>(() => timestampMs(deps.now()));

  async function conversationOf(
    companyId: CompanyId,
    seller: Actor,
  ): Promise<Conversation | undefined> {
    const [found] = await database.outreachResults.conversations(
      { by: 'company', companyId },
      1,
      seller,
    );
    return found;
  }

  /** Why no review would come now, before anybody waits for it. */
  async function stopped(): Promise<string | undefined> {
    const agent = await agentStopped(database, SITE_REVIEWER.id);
    if (agent !== undefined) return agent;
    if (moduleStateOf(await database.modules.control(SITE_CHECK_MODULE_KEY)) === 'on') {
      return undefined;
    }
    return '⏸ Робот проверки сайтов выключен, читать сайт некому. Включить — /modules.';
  }

  async function allowed(): Promise<boolean> {
    for (const actor of [SITE_REVIEWER, SITE_ROBOT]) {
      const principal = await database.repositories.principals.getByActor(actor);
      if (principal?.status !== 'active') return false;
    }
    return true;
  }

  /** The review for the seller: what to check, who wrote it, where the client's text is. */
  async function card(reviewId: number, seller: Actor): Promise<ChatMessage> {
    const stored = await database.siteReviews.text(reviewId, seller);
    const item = stored === undefined ? undefined : await conversationOf(stored.companyId, seller);
    if (stored === undefined || item === undefined) return { text: GONE, keyboard: [] };
    const { companyId, companyCode, business } = item;
    const reviews = await database.siteReviews.of(companyId, seller);
    const shown = reviews.written.find((variant) => variant.id === reviewId);
    if (shown === undefined) return { text: GONE, keyboard: [] };
    const site = (await database.companies.contact(companyId, seller))?.site;
    const { review } = stored;
    const changes = reviewChanges(review);
    const additions = reviewAdditions(review);
    const others = reviews.written.filter((variant) => variant.id !== reviewId);
    const id = String(reviewId);
    return {
      text: [
        `🎁 Разбор для ${companyCode}${business === undefined ? '' : ` · ${shorten(business, 60)}`}`,
        writtenBy(reviews, shown),
        site === undefined ? 'Сайта в базе нет.' : `Откройте и сверьте за две минуты: ${site}`,
        ...(review.strengths.length === 0 ? [] : ['', '👍 Хорошо:']),
        ...review.strengths.map(
          ({ ru, quote }) => `• ${ru}\n   На сайте: «${shorten(quote, 120)}»`,
        ),
        ...(changes.length === 0 ? [] : ['', '🔧 Поменять:']),
        ...changes.map(changeLine),
        ...(additions.length === 0 ? [] : ['', '➕ Предложить:']),
        ...additions.map(
          ({ service, ru }) => `• ${priced(service)}${ru === undefined ? '' : `\n   ${ru}`}`,
        ),
        '',
        'Пункт неверен? Сотрите его в тексте перед отправкой или спросите другую AI.',
      ].join('\n'),
      keyboard: [
        [button('📄 Текст для клиента', 't', id)],
        ...(reviews.waiting || reviews.asks >= ASKS_PER_LETTER
          ? []
          : [[button('🤖 Спросить другую AI', 'n', String(companyId))]]),
        ...others.map((variant) => [
          button(`↩️ Прежний: ${reviewLabel(variant)}`, 'v', String(variant.id)),
        ]),
        [companyButton(`💬 ${companyCode}`, companyId)],
      ],
    };
  }

  async function showText(
    context: CallbackContext,
    reviewId: number,
    seller: Actor,
  ): Promise<void> {
    const stored = await database.siteReviews.text(reviewId, seller);
    const item = stored === undefined ? undefined : await conversationOf(stored.companyId, seller);
    if (stored === undefined || item === undefined) {
      await context.answer('Разбора уже нет');
      return;
    }
    const sender = await database.outreach.sender(seller, seller);
    await context.reply(
      composeReview(stored.review, {
        business: shorten(item.business ?? 'your business', 80),
        sender,
        readAt: stored.recordedAt,
      }),
    );
    await context.reply(
      '👆 Скопируйте и вставьте ответом в той же переписке. Отправляете вы: бот сам разбор не шлёт.',
      [[companyButton(`💬 ${item.companyCode}`, item.companyId)]],
    );
    await context.answer('Текст для клиента');
  }

  /** «Подготовить разбор» or «Спросить другую AI»: what will happen, before it does. */
  async function askReview(
    context: CallbackContext,
    item: Conversation,
    seller: Actor,
  ): Promise<void> {
    const reviews = await database.siteReviews.of(item.companyId, seller);
    const stop = await stopped();
    const no = reviews.waiting
      ? COMES
      : reviews.asks >= ASKS_PER_LETTER
        ? ASKS_SPENT
        : !TALKS.has(item.status)
          ? 'Разбор — для компаний, которые с нами переписываются.'
          : stop;
    if (no !== undefined) {
      await context.reply(no);
      await context.answer('Сейчас нельзя');
      return;
    }
    const last = reviews.written.at(-1);
    const key = questions.remember(item.companyId, seller);
    const yes = last === undefined ? '🎁 Да, подготовить' : '🤖 Да, спросить';
    await context.reply(
      [
        last === undefined
          ? `🎁 Подготовить разбор сайта для ${item.companyCode}?`
          : `🤖 Спросить другую AI о сайте ${item.companyCode}? Сейчас разбор: ${reviewLabel(last)}. Он останется.`,
        'Робот прочитает сайт заново, AI допишет, вторая AI проверит. 1–3 минуты, не дороже $0.08.',
        ...(last === undefined
          ? []
          : [`Попыток осталось: ${String(ASKS_PER_LETTER - reviews.asks)}.`]),
      ].join('\n'),
      [[button(yes, 'y', key), button('Отмена', 'c', key)]],
    );
    await context.answer('Подтвердите');
  }

  /** The confirmed press in one idempotent command; returns what to tell the seller. */
  async function runAsk(
    context: CallbackContext,
    companyId: CompanyId,
    seller: Actor,
  ): Promise<string> {
    const { result } = await database.command(
      {
        name: 'outreach.site_review',
        idempotencyKey: `tg-callback-${context.callbackQueryId}`,
        correlationId: `tg-update-${String(context.updateId)}`,
      },
      async ({ siteReviews }): Promise<'asked' | 'waits' | 'spent' | 'gone'> => {
        const { asks, waiting } = await siteReviews.of(companyId, seller);
        if (waiting) return 'waits';
        if (asks >= ASKS_PER_LETTER) return 'spent';
        return (await siteReviews.ask(companyId, seller, deps.now())) ? 'asked' : 'gone';
      },
    );
    if (result === 'waits') return COMES;
    if (result === 'spent') return ASKS_SPENT;
    if (result === 'gone') return GONE;
    return (await allowed())
      ? '🎁 Готовлю разбор. Карточка придёт сюда через 1–3 минуты.'
      : NOT_ALLOWED;
  }

  /** Why a press brought no review, and what the seller can do. */
  function failureText({ companyCode, failure }: SiteReviewAnswer, reviews: SiteReviews): string {
    const kept = reviews.written.length > 0 ? ' Прежний разбор остался.' : '';
    switch (failure) {
      case 'blocked':
        return `🎁 ${companyCode}: сайт просит роботов его не читать, и мы не читаем. Откройте сайт сами или напишите Claude: «разбор для ${companyCode}».`;
      case 'unreachable':
        return `🎁 ${companyCode}: сайт сейчас не открылся, хотя раньше работал. Проверьте его сами и попробуйте через час.${kept}`;
      case 'rejected':
        return `🤖 ${companyCode}: проверка не приняла разбор этой модели. Можно спросить следующую.${kept}`;
      case 'budget':
        return `🤖 ${companyCode}: лимит AI на сегодня исчерпан. Попытка не потрачена — спросите завтра.${kept}`;
      case 'no_model':
        return `🤖 ${companyCode}: других моделей, которые сдали экзамен на разбор, сейчас нет (/models).${kept}`;
      case 'closed':
      case 'failed':
      case undefined:
        return `🤖 ${companyCode}: разбор не получился. Попытка не потрачена — спросите ещё раз через несколько минут.${kept}`;
    }
  }

  return {
    async button(companyId, seller) {
      const { written } = await database.siteReviews.of(companyId, seller);
      const last = written.at(-1);
      return last === undefined
        ? button('🎁 Подготовить разбор', 'n', String(companyId))
        : button('🎁 Разбор готов — открыть', 'v', String(last.id));
    },

    async answerMessage(answer) {
      const { id, askedBy, companyId, companyCode, failure } = answer;
      if (failure === undefined) return card(id, askedBy);
      const reviews = await database.siteReviews.of(companyId, askedBy);
      const last = reviews.written.at(-1);
      return {
        text: failureText(answer, reviews),
        keyboard: [
          ...(last === undefined ? [] : [[button('🎁 Открыть разбор', 'v', String(last.id))]]),
          [companyButton(`💬 ${companyCode}`, companyId)],
        ] satisfies InlineKeyboard,
      };
    },

    async handleButton(context) {
      const seller = deps.seller(context.userId);
      const [action = '', value = ''] = context.data.split(':');
      if (action === 'y' || action === 'c') {
        const companyId = questions.take(value, seller);
        if (action === 'c') await context.edit('Отменено. Ничего не изменено.');
        else if (companyId === undefined) await context.edit(EXPIRED);
        else await context.edit(await runAsk(context, companyId, seller));
        return;
      }
      if (action === 'v' || action === 't') {
        const reviewId = /^\d{1,15}$/.test(value) ? Number(value) : undefined;
        if (reviewId === undefined) {
          await context.answer('Неизвестная кнопка.');
        } else if (action === 't') {
          await showText(context, reviewId, seller);
        } else {
          const view = await card(reviewId, seller);
          await context.reply(view.text, view.keyboard);
          await context.answer('Разбор');
        }
        return;
      }
      const companyId = companyIdSchema.safeParse(value);
      const item =
        action === 'n' && companyId.success
          ? await conversationOf(companyId.data, seller)
          : undefined;
      if (item === undefined) {
        await context.answer('Компания не найдена');
        return;
      }
      await askReview(context, item, seller);
    },
  };
}

export interface SiteReviewAnswersOptions {
  readonly database: Database;
  readonly logger: Logger;
  readonly answerMessage: SiteReviewsFlow['answerMessage'];
  /** Sends to the person who asked — the owner until phase 40; must throw when it fails. */
  readonly deliver: (text: string, keyboard?: InlineKeyboard) => Promise<void>;
  readonly intervalMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface SiteReviewAnswers {
  start(): void;
  /** Sends every finished answer not shown yet; returns how many were sent. */
  runOnce(): Promise<number>;
  stop(): Promise<void>;
}

/**
 * Brings the finished reviews: each once, inside an idempotent command that keeps only the time of
 * sending. The kill switch stops it like every automation.
 */
export function createSiteReviewAnswers(options: SiteReviewAnswersOptions): SiteReviewAnswers {
  const { database, logger } = options;
  const now = options.now ?? Date.now;

  async function send(answer: SiteReviewAnswer): Promise<boolean> {
    const message = await options.answerMessage(answer);
    const key = `site-review-answer-${String(answer.id)}`;
    const { outcome } = await database.command(
      { name: 'outreach.site_review_answer', idempotencyKey: key, correlationId: key },
      async (scope) => {
        const sentAt = toTimestamp(new Date(now()));
        await options.deliver(message.text, message.keyboard);
        await scope.siteReviews.markShown(answer.id, REVIEW_ANSWERS, sentAt);
        return { sentAt };
      },
    );
    return outcome === 'executed';
  }

  async function runOnce(): Promise<number> {
    try {
      assertAutomationRunning(await loadAutomationControl(database.repositories));
    } catch (error) {
      if (error instanceof DomainError && error.code === 'automation_paused') return 0;
      throw error;
    }
    let sent = 0;
    for (const answer of await database.siteReviews.unshown(ANSWERS_BATCH, REVIEW_ANSWERS)) {
      if (await send(answer)) sent += 1;
    }
    if (sent > 0) logger.info('site reviews shown', { sent });
    return sent;
  }

  const loop = createBotLoop({
    logger,
    intervalMs: options.intervalMs ?? ANSWERS_INTERVAL_MS,
    run: runOnce,
    failure: 'site reviews not shown',
  });
  return { ...loop, runOnce };
}
