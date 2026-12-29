import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  BUNDLE_DISCOUNT_PCT,
  BUNDLE_MIN_SERVICES,
  PREPAYMENT_PCT,
  REFUND_DAYS,
  SERVICES,
  YEARLY_MONTHS_PAID,
  service,
} from '@roi-dealer/domain';
import { describe, expect, it } from 'vitest';

/*
 * The public site for US clients (D-094, D-096): static pages in sites/aizone. The prices on it are
 * the prices of the code, so a letter, an invoice and the site never disagree (§2.13).
 */
const ROOT = join(process.cwd(), 'sites', 'aizone');
const pages = readdirSync(ROOT).filter((name) => name.endsWith('.html'));
/** A page with its whitespace collapsed: the formatter may wrap tags and text anywhere. */
const html = (name: string): string => readFileSync(join(ROOT, name), 'utf8').replace(/\s+/g, ' ');

function dollars(cents: number): string {
  return `$${String(cents / 100)}`;
}

/** How the site writes the price of a service: the start of its test range. */
function priceText(key: string): string {
  const found = service(key);
  if (found === undefined) throw new Error(`unknown service ${key}`);
  if (found.maxCents === 0) return 'Free';
  const amount = dollars(found.minCents);
  const from = found.minCents === found.maxCents ? amount : `from ${amount}`;
  return found.period === 'monthly' ? `${from}/month` : from;
}

describe('the aizone.pro site', () => {
  it('has every page in US English with a title, a description and a viewport', () => {
    expect(pages).toEqual(
      expect.arrayContaining([
        'index.html',
        'pricing.html',
        'booking.html',
        'about.html',
        'contact.html',
        'privacy.html',
        'terms.html',
        '404.html',
      ]),
    );
    for (const name of pages) {
      const text = html(name);
      expect(text, name).toContain('<html lang="en-US">');
      expect(text, name).toMatch(/<title>[^<]{10,70}<\/title>/);
      expect(text, name).toMatch(/<meta name="description" content="[^"]{40,170}"/);
      expect(text, name).toContain('name="viewport"');
    }
  });

  it('loads nothing from other sites and runs no scripts', () => {
    for (const name of pages) {
      const text = html(name);
      expect(text, name).not.toMatch(/<script(?![^>]*application\/ld\+json)/);
      expect(text, name).not.toMatch(/\b(?:src|href)="(?:https?:)?\/\/(?!aizone\.pro\/)/);
      expect(text, name).not.toMatch(/<form\b/);
    }
  });

  it('links only to pages and files that exist', () => {
    for (const name of pages) {
      for (const match of html(name).matchAll(/href="(\/[^"#?]*)/g)) {
        const path = match[1] ?? '/';
        const file = path === '/' ? 'index.html' : path.slice(1);
        const exists = existsSync(join(ROOT, file)) || existsSync(join(ROOT, `${file}.html`));
        expect(exists, `${name} → ${path}`).toBe(true);
      }
    }
  });

  it('shows the prices of the code', () => {
    const shown = new Set<string>();
    for (const name of pages) {
      for (const match of html(name).matchAll(/data-service="([a-z_]+)"\s*>([^<]+)</g)) {
        const [, key = '', text = ''] = match;
        expect(text.trim(), `${name}: ${key}`).toBe(priceText(key));
        shown.add(key);
      }
    }
    expect([...shown].sort()).toEqual(
      [
        'ada_fixes',
        'ada_review',
        'ai_helper',
        'ai_helper_setup',
        'creatives',
        'fixes',
        'google_booking',
        'landing',
        'plan_growth',
        'plan_start',
        'site',
        'site_review',
      ].sort(),
    );
  });

  it('names no amount that is not in the price list, and states the payment rules of the code', () => {
    const allowed = new Set(
      SERVICES.flatMap((item) => [item.minCents, item.maxCents]).map(dollars),
    );
    for (const name of pages) {
      for (const match of html(name).matchAll(/\$\d[\d,]*/g)) {
        expect(allowed.has(match[0].replace(',', '')), `${name}: ${match[0]}`).toBe(true);
      }
    }
    const pricing = html('pricing.html');
    expect(pricing).toContain(`${String(REFUND_DAYS)}-day money-back guarantee`);
    expect(pricing).toContain(`${String(PREPAYMENT_PCT)}% to start`);
    expect(pricing).toContain(`get ${String(12 - YEARLY_MONTHS_PAID)} months free`);
    expect(pricing).toContain(
      `Combine ${String(BUNDLE_MIN_SERVICES)} or more services and get ${String(BUNDLE_DISCOUNT_PCT)}% off`,
    );
  });

  it('lists every public page in the sitemap', () => {
    const sitemap = readFileSync(join(ROOT, 'sitemap.xml'), 'utf8');
    const listed = [...sitemap.matchAll(/<loc>https:\/\/aizone\.pro\/([^<]*)<\/loc>/g)].map(
      (match) => `${match[1] === '' ? 'index' : (match[1] ?? '')}.html`,
    );
    expect(listed.sort()).toEqual(pages.filter((name) => name !== '404.html').sort());
  });

  it('promises nothing about Google on the booking page (D-100)', () => {
    const booking = html('booking.html');
    expect(booking).toContain('we cannot promise a place in the results or a number of bookings');
    expect(booking).toContain('We are not affiliated with Google');
    expect(booking).toContain('If we earn a referral fee from an app, we tell you before you');
    expect(html('pricing.html')).toContain('href="/booking"');
    expect(html('index.html')).toContain('href="/booking"');
  });

  it('keeps the introductory test price off the site (D-084: half the letters test it)', () => {
    for (const name of pages) {
      expect(html(name), name).not.toMatch(/pay what you (?:think is fair|want)/i);
    }
  });
});
