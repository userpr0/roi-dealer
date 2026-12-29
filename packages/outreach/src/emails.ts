import type { PageSignals } from './page.js';

/*
 * The business address for a letter (ADR-0028 §3, D-068): only one the company published itself —
 * a `mailto:` link or a visible address on its home or contact page, or the email field of the open
 * data. Never an address hidden from robots, and none at all from a site that asks not to receive
 * offers. `do_not_contact` is checked by the caller before an address is stored.
 */

/** The most addresses kept for one company. */
export const MAX_BUSINESS_ADDRESSES = 3;

/** The longest address a mail server takes (RFC 5321). */
const MAX_ADDRESS = 254;
const VALID = /^[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,24}$/;
/** Addresses nobody reads, and placeholders. */
const SKIPPED_LOCAL = /^(?:no-?reply|do-?not-?reply|mailer-daemon|postmaster|abuse|webmaster)$/;
const SKIPPED_DOMAIN =
  /(?:^|\.)(?:example\.(?:com|org|net)|domain\.com|email\.com|yourdomain\.com|sentry\.io|wixpress\.com|sentry-next\.wixpress\.com)$/;
/** File names that look like addresses, such as `logo@2x.png`. */
const FILE_ENDING = /\.(?:png|jpe?g|gif|webp|svg|css|js|ico|bmp|tiff?)$/;

export function normalizeEmail(raw: string): string | undefined {
  const email = raw
    .trim()
    .toLowerCase()
    .replace(/^mailto:/, '');
  if (email.length > MAX_ADDRESS || !VALID.test(email) || FILE_ENDING.test(email)) return undefined;
  const [local, domain] = email.split('@');
  if (local === undefined || domain === undefined) return undefined;
  if (SKIPPED_LOCAL.test(local) || SKIPPED_DOMAIN.test(domain)) return undefined;
  return email;
}

function hostOf(site: string | undefined): string | undefined {
  if (site === undefined) return undefined;
  try {
    return new URL(site).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return undefined;
  }
}

export interface BusinessAddressInput {
  /** The pages the robot read: home and contact. */
  readonly pages: readonly PageSignals[];
  /** Emails from the open data record. */
  readonly openData: readonly string[];
  /** The company's site, to put addresses on its own domain first. */
  readonly site?: string | undefined;
}

export function businessAddresses(input: BusinessAddressInput): string[] {
  if (input.pages.some((page) => page.noSolicitation)) return [];
  const found = new Set<string>();
  for (const raw of [...input.pages.flatMap((page) => page.emails), ...input.openData]) {
    const email = normalizeEmail(raw);
    if (email !== undefined) found.add(email);
  }
  const host = hostOf(input.site);
  const ownDomainFirst = [...found].sort((a, b) => {
    const aOwn = host !== undefined && a.endsWith(`@${host}`) ? 0 : 1;
    const bOwn = host !== undefined && b.endsWith(`@${host}`) ? 0 : 1;
    return aOwn - bOwn;
  });
  return ownDomainFirst.slice(0, MAX_BUSINESS_ADDRESSES);
}
