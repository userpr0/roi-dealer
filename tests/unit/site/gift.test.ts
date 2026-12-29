import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  BUNDLE_DISCOUNT_PCT,
  PRICE_LOCK_MONTHS,
  REFUND_DAYS,
  SERVICES,
  YEARLY_MONTHS_PAID,
  service,
  type ServiceKey,
} from '@roi-dealer/domain';
import { describe, expect, it } from 'vitest';

/*
 * The gift of the first letter (D-105) is drawn in the chat from docs/sales/gift. The page with
 * the terms goes to a client, so its prices are the prices of the code (§2.13).
 */
const file = (path: string): string =>
  readFileSync(join(process.cwd(), 'docs', 'sales', path), 'utf8');

/** The words alone: the page keeps them in strings, the guide in a text block. */
const words = (path: string): string => file(path).replace(/[^\w$%.,:]+/g, ' ');

function monthly(key: ServiceKey): string {
  const found = service(key);
  if (found === undefined) throw new Error(`unknown service ${key}`);
  const amount = `$${String(found.minCents / 100)} a month`;
  return found.minCents === found.maxCents ? amount : `from ${amount}`;
}

describe('the gift of the first letter', () => {
  it('names only amounts of the price list', () => {
    const allowed = new Set(
      SERVICES.flatMap((item) => [item.minCents, item.maxCents]).map(
        (cents) => `$${String(cents / 100)}`,
      ),
    );
    for (const name of ['gift/gift.js', 'gift/sample.json']) {
      const amounts = [...file(name).matchAll(/\$\d+/g)].map((match) => match[0]);
      expect(amounts.length, name).toBeGreaterThan(0);
      for (const amount of amounts) expect(allowed.has(amount), `${name}: ${amount}`).toBe(true);
    }
  });

  it('states the plans and the terms of the code, on the page and in the guide', () => {
    expect(12 - YEARLY_MONTHS_PAID).toBe(2);
    for (const name of ['gift/gift.js', 'gift.md']) {
      const text = words(name).replace(/ , /g, ' ');
      for (const line of [
        `Start ${monthly('plan_start')}`,
        `Growth ${monthly('plan_growth')}`,
        `Pictures and videos ${monthly('creatives_monthly')}`,
        `The same price for ${String(PRICE_LOCK_MONTHS)} months.`,
        'two months are free',
        `Three or more services: ${String(BUNDLE_DISCOUNT_PCT)}% off.`,
        `within ${String(REFUND_DAYS)} days after delivery`,
      ]) {
        expect(text, name).toContain(line);
      }
    }
  });
});
