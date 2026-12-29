import {
  companyCodeSchema,
  formatUsd,
  GIFT_MIN_PAYMENT_CENTS,
  giftPaymentAllowed,
  introPriceAllowed,
  INTRO_FIXED_CENTS,
  INTRO_MAX_CENTS,
  INTRO_MIN_CENTS,
  MAX_PERSONAL_DISCOUNT_PCT,
  MAX_TOTAL_DISCOUNT_PCT,
  PREPAYMENT_PCT,
  priceBundle,
  SERVICES,
  usd,
  type BundleItem,
  type IntroOffer,
  type OfferKind,
  type Service,
  type ServiceKey,
} from '@roi-dealer/domain';
import { shorten } from './texts.js';

/*
 * What a deal costs (phase 44 part 2b, step 2b-3b; D-082, D-084, D-105): a thank-you for the gift
 * of the letter, the first small job at its introductory price, or a set of services at the prices
 * and discounts of `@roi-dealer/domain`. The seller names services and prices in words; code checks
 * them against the price list and adds them up — never AI, never a price out of the list.
 */

/** How a seller names a service in /deal, and its line in the client's work. */
const SERVICE_NAMES: Readonly<
  Record<ServiceKey, { readonly word: string; readonly label: string }>
> = {
  site_review: { word: 'разбор', label: 'Разбор сайта' },
  fixes: { word: 'исправления', label: 'Исправления по разбору' },
  landing: { word: 'лендинг', label: 'Одностраничный сайт' },
  site: { word: 'сайт', label: 'Сайт до 5 страниц' },
  creatives: { word: 'креативы', label: '4 фото и 2 видео' },
  creatives_monthly: { word: 'креативы-месяц', label: '12 фото и 8 видео' },
  google_booking: { word: 'запись', label: 'Онлайн-запись на сайте и в Google' },
  ai_helper_setup: { word: 'помощник', label: 'Запуск AI-помощника' },
  ai_helper: { word: 'помощник-месяц', label: 'AI-помощник на сайте' },
  ada_review: { word: 'ada-разбор', label: 'Проверка доступности' },
  ada_fixes: { word: 'ada', label: 'Исправления доступности' },
  plan_start: { word: 'старт', label: 'Подписка «Старт»' },
  plan_growth: { word: 'рост', label: 'Подписка «Рост»' },
  plan_employee: { word: 'сотрудник', label: 'Подписка «Сотрудник»' },
  support: { word: 'поддержка', label: 'Поддержка сайта' },
  seo: { word: 'seo', label: 'SEO' },
  social: { word: 'соцсети', label: 'Ведение соцсетей' },
  identity: { word: 'логотип', label: 'Логотип и стиль' },
  funnel_setup: { word: 'воронка', label: 'Запуск воронки продаж' },
  funnel: { word: 'воронка-месяц', label: 'Ведение воронки продаж' },
};

/** The first small job of each kind of offer (`INTRO_SCOPES`), as the client's work is named. */
const FIRST_WORK: Readonly<Record<OfferKind, string>> = {
  new_site: 'Первая работа: одностраничный сайт',
  fixes: 'Первая работа: до 3 исправлений на сайте',
  growth: 'Первая работа: AI-помощник на сайте',
  booking: 'Первая работа: онлайн-запись на сайте и в Google',
};

/** The gift the client paid for at will (D-105): the work is already with them. */
const GIFT_WORK = 'Разбор сайта и 5 картинок, оплата по желанию';

/** Prices offered as buttons when the client pays what they think is fair. */
const FAIR_PRICES_CENTS: readonly number[] = [INTRO_MIN_CENTS, 7_900, 9_900, INTRO_FIXED_CENTS];

export type DealTerms =
  | { readonly kind: 'gift'; readonly priceCents: number }
  | { readonly kind: 'first'; readonly priceCents: number }
  | {
      readonly kind: 'bundle';
      readonly items: readonly BundleItem[];
      readonly personalDiscountPct: number;
    };

/** One line of the client's work: what we do and what it costs. */
export interface DealWork {
  readonly package: string;
  readonly priceCents: number;
}

export interface DealQuote {
  /** One work for the one-time orders and one for the monthly ones. */
  readonly works: readonly DealWork[];
  /** What the seller reads before confirming. */
  readonly lines: readonly string[];
  /** The discount is above a seller's limit: only the owner may confirm it (D-072). */
  readonly needsOwner: boolean;
}

const dollars = (cents: number): string => formatUsd(usd(cents));
/** $149 without cents, $74.50 with them. */
const price = (cents: number): string =>
  cents % 100 === 0 ? `$${String(cents / 100)}` : dollars(cents);

const SERVICE_LIST: readonly (Service & { readonly key: ServiceKey })[] = SERVICES;

function range(item: Service): string {
  return item.minCents === item.maxCents
    ? price(item.minCents)
    : `${price(item.minCents)}–${String(item.maxCents / 100)}`;
}

/** The prices a client may agree to for the first job of the letter. */
export function firstPrices(offer: IntroOffer): readonly number[] {
  return offer.variant === 'fixed' ? [offer.priceCents] : FAIR_PRICES_CENTS;
}

/** How a set of services is written in /deal, with the price list. */
export function bundleHelp(code: string): string {
  const list = (period: Service['period']): string =>
    SERVICE_LIST.filter((item) => item.period === period && item.maxCents > 0)
      .map((item) => `${SERVICE_NAMES[item.key].word} ${range(item)}`)
      .join(', ');
  return [
    `Набор услуг: /deal ${code} сайт 499, запись, скидка 5`,
    `Разовые: ${list('one_time')}.`,
    `В месяц: ${list('monthly')}.`,
    `Скидку за первый заказ и за набор от 3 услуг считает код. Ваша личная — до ${String(MAX_PERSONAL_DISCOUNT_PCT)} %.`,
  ].join('\n');
}

/** How /deal is written. */
export function dealUsage(code = 'P-000123'): string {
  return [
    `🙏 Заплатили за разбор и картинки: /deal ${code} подарок 40`,
    `🤝 Первая работа: /deal ${code} первая 99`,
    bundleHelp(code),
  ].join('\n');
}

const AMOUNT = /^\$?(\d{1,6}(?:\.\d{1,2})?)\$?$/;

function cents(text: string): number | undefined {
  const match = AMOUNT.exec(text);
  return match?.[1] === undefined ? undefined : Math.round(Number(match[1]) * 100);
}

function serviceByWord(word: string): (Service & { readonly key: ServiceKey }) | undefined {
  return SERVICE_LIST.find((item) => item.key === word || SERVICE_NAMES[item.key].word === word);
}

export type ParsedDeal =
  { readonly code: string; readonly terms?: DealTerms | undefined } | { readonly error: string };

/** Reads /deal: the company, then a thank-you for the gift, the first job or a set of services. */
export function parseDeal(text: string): ParsedDeal {
  const trimmed = text.trim();
  const gap = trimmed.search(/\s/);
  const code = (gap < 0 ? trimmed : trimmed.slice(0, gap)).toUpperCase();
  if (!companyCodeSchema.safeParse(code).success) return { error: dealUsage() };
  const rest = gap < 0 ? '' : trimmed.slice(gap).trim().toLowerCase();
  if (rest === '') return { code };

  const parts = rest
    .split(/[,;\n]+/)
    .map((part) => part.trim())
    .filter((part) => part !== '');
  const first = /^(?:первая|first)(?:\s+(\S+))?$/.exec(parts[0] ?? '');
  if (first !== null) {
    if (parts.length > 1) return { error: 'Первая работа — отдельной сделкой, без других услуг.' };
    if (first[1] === undefined) return { code };
    const priceCents = cents(first[1]);
    if (priceCents === undefined) return { error: `Не понял цену «${shorten(first[1], 20)}».` };
    return { code, terms: { kind: 'first', priceCents } };
  }

  const gift = /^(?:подарок|gift)(?:\s+(\S+))?$/.exec(parts[0] ?? '');
  if (gift !== null) {
    if (parts.length > 1) return { error: 'Оплата за подарок — отдельно, без других услуг.' };
    if (gift[1] === undefined) return { error: `Сколько заплатили? /deal ${code} подарок 40` };
    const priceCents = cents(gift[1]);
    if (priceCents === undefined) return { error: `Не понял сумму «${shorten(gift[1], 20)}».` };
    return { code, terms: { kind: 'gift', priceCents } };
  }

  const items: BundleItem[] = [];
  let personalDiscountPct = 0;
  for (const part of parts) {
    const discount = /^скидка\s+(\d{1,3})\s*%?$/.exec(part);
    if (discount?.[1] !== undefined) {
      personalDiscountPct = Number(discount[1]);
      if (personalDiscountPct > 100) return { error: 'Скидка — от 0 до 100 %.' };
      continue;
    }
    const [word = '', amount, ...more] = part.split(/\s+/);
    const found = serviceByWord(word);
    if (found === undefined || more.length > 0) {
      return { error: `Не понял «${shorten(part, 40)}».\n\n${dealUsage(code)}` };
    }
    if (items.some((item) => item.service === found.key)) {
      return { error: `Услуга «${SERVICE_NAMES[found.key].word}» названа дважды.` };
    }
    const priceCents =
      amount === undefined
        ? found.minCents === found.maxCents
          ? found.minCents
          : undefined
        : cents(amount);
    if (
      priceCents === undefined ||
      priceCents < found.minCents ||
      priceCents > found.maxCents ||
      found.maxCents === 0
    ) {
      return {
        error:
          found.maxCents === 0
            ? 'Разбор сайта бесплатный — в сделку его не пишем.'
            : `${SERVICE_NAMES[found.key].word}: цена по прайсу ${range(found)}. Напишите её после названия.`,
      };
    }
    items.push({ service: found.key, priceCents });
  }
  if (items.length === 0) return { error: `Назовите услуги.\n\n${dealUsage(code)}` };
  return { code, terms: { kind: 'bundle', items, personalDiscountPct } };
}

const prepayment = (totalCents: number): string =>
  `предоплата ${String(PREPAYMENT_PCT)} % — ${price(Math.round((totalCents * PREPAYMENT_PCT) / 100))}`;

function worksLine(items: readonly BundleItem[]): string {
  return shorten(items.map((item) => SERVICE_NAMES[item.service].label).join(' + '), 120);
}

/** The price of a deal from the code's list, or why it cannot be so. */
export function quoteDeal(
  terms: DealTerms,
  offer: IntroOffer,
  kind: OfferKind,
): { readonly quote: DealQuote } | { readonly error: string } {
  if (terms.kind === 'gift') {
    if (!giftPaymentAllowed(terms.priceCents)) {
      return {
        error: `Оплата по желанию — от ${price(GIFT_MIN_PAYMENT_CENTS)} до ${price(INTRO_MAX_CENTS)}: меньше Payoneer не принимает, тогда просто поблагодарите.`,
      };
    }
    return {
      quote: {
        works: [{ package: GIFT_WORK, priceCents: terms.priceCents }],
        lines: [`${GIFT_WORK} — ${price(terms.priceCents)}, сразу вся сумма: работа уже у клиента`],
        needsOwner: false,
      },
    };
  }
  if (terms.kind === 'first') {
    if (!introPriceAllowed(offer, terms.priceCents)) {
      return {
        error:
          offer.variant === 'fixed'
            ? `Этой компании называем ровно ${price(offer.priceCents)} за первую работу — это тест двух цен. Другая сумма — набором услуг.`
            : `Первая работа — от ${price(offer.priceCents)} до ${price(INTRO_MAX_CENTS)}: клиент сам назвал сумму.`,
      };
    }
    const name = FIRST_WORK[kind];
    return {
      quote: {
        works: [{ package: name, priceCents: terms.priceCents }],
        lines: [`${name} — ${price(terms.priceCents)}, ${prepayment(terms.priceCents)}`],
        needsOwner: false,
      },
    };
  }
  // A company becomes a client here for the first time: this is always its first order.
  const total = priceBundle(terms.items, {
    firstOrder: true,
    personalDiscountPct: terms.personalDiscountPct,
  });
  const period = (item: BundleItem): Service['period'] | undefined =>
    SERVICE_LIST.find((found) => found.key === item.service)?.period;
  const oneTime = terms.items.filter((item) => period(item) === 'one_time');
  const monthly = terms.items.filter((item) => period(item) === 'monthly');
  const works: DealWork[] = [];
  if (total.oneTimeTotalCents > 0) {
    works.push({ package: worksLine(oneTime), priceCents: total.oneTimeTotalCents });
  }
  if (total.monthlyTotalCents > 0) {
    works.push({
      package: shorten(`В месяц: ${worksLine(monthly)}`, 120),
      priceCents: total.monthlyTotalCents,
    });
  }
  if (works.length === 0) return { error: 'После скидки сделка бесплатная — так записать нельзя.' };
  return {
    quote: {
      works,
      lines: [
        ...terms.items.map(
          (item) =>
            `• ${SERVICE_NAMES[item.service].label} — ${price(item.priceCents)}${period(item) === 'monthly' ? ' в месяц' : ''}`,
        ),
        `Скидка ${String(total.discountPct)} %: первый заказ${terms.items.length >= 3 ? ', набор' : ''}${terms.personalDiscountPct > 0 ? `, личная ${String(terms.personalDiscountPct)} %` : ''}`,
        ...(total.oneTimeTotalCents > 0
          ? [
              `Разовая работа: ${price(total.oneTimeTotalCents)}, ${prepayment(total.oneTimeTotalCents)}`,
            ]
          : []),
        ...(total.monthlyTotalCents > 0
          ? [`Подписка: ${price(total.monthlyTotalCents)} в месяц`]
          : []),
        ...(total.needsOwner
          ? [
              `⚠️ Скидка выше предела продавца (личная до ${String(MAX_PERSONAL_DISCOUNT_PCT)} %, вместе до ${String(MAX_TOTAL_DISCOUNT_PCT)} %).`,
            ]
          : []),
      ],
      needsOwner: total.needsOwner,
    },
  };
}
