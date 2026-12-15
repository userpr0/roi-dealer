/*
 * The contact fields of an open-data record, made fit for `company_contacts` (phase 44): a phone as
 * `+<digits>`, a site as an http(s) address of the company's own domain, plain one-line texts.
 * A page on a social network or a directory is not the company's site: such a company has no site
 * of its own, which is itself the first offer (`no_site`).
 */

/** Hosts of social networks, directories and link pages — never a company's own site. */
export const NOT_OWN_SITE_HOSTS: readonly string[] = [
  'facebook.com',
  'fb.com',
  'instagram.com',
  'twitter.com',
  'x.com',
  'linkedin.com',
  'youtube.com',
  'tiktok.com',
  'pinterest.com',
  'nextdoor.com',
  'yelp.com',
  'google.com',
  'goo.gl',
  'g.page',
  'business.site',
  'linktr.ee',
  'angi.com',
  'homeadvisor.com',
  'thumbtack.com',
  'bbb.org',
  'houzz.com',
  'porch.com',
  'yellowpages.com',
];

const MAX_SITE_LENGTH = 300;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]+/g;
const MAX_TEXT_LENGTH = { business: 200, address: 300 } as const;

/** A US number as `+1XXXXXXXXXX`; a number written with `+` keeps its digits (10–15). */
export function normalizePhone(raw: string): string | undefined {
  const digits = raw.replace(/\D/g, '');
  if (raw.trim().startsWith('+')) return /^\d{10,15}$/.test(digits) ? `+${digits}` : undefined;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return undefined;
}

function ownSiteHost(host: string): boolean {
  const bare = host.toLowerCase().replace(/^www\./, '');
  return !NOT_OWN_SITE_HOSTS.some((other) => bare === other || bare.endsWith(`.${other}`));
}

/** An http(s) address of the company's own site, without credentials or fragment. */
export function normalizeSite(raw: string): string | undefined {
  const value = raw.trim();
  if (value === '') return undefined;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `http://${value}`);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username !== '' || url.password !== '' || url.port !== '') return undefined;
  if (!url.hostname.includes('.') || !ownSiteHost(url.hostname)) return undefined;
  url.hash = '';
  const site = url.toString();
  return site.length <= MAX_SITE_LENGTH ? site : undefined;
}

/** The first of the record's sites that is the company's own. */
export function ownSite(sites: readonly string[]): string | undefined {
  for (const raw of sites) {
    const site = normalizeSite(raw);
    if (site !== undefined) return site;
  }
  return undefined;
}

/** One line, no control characters, cut to the column's length. */
export function contactText(
  raw: string | undefined,
  kind: keyof typeof MAX_TEXT_LENGTH,
): string | undefined {
  if (raw === undefined) return undefined;
  const text = raw.replace(CONTROL_CHARACTERS, ' ').replace(/\s+/g, ' ').trim();
  if (text === '') return undefined;
  return text.length <= MAX_TEXT_LENGTH[kind] ? text : text.slice(0, MAX_TEXT_LENGTH[kind]).trim();
}
