import {
  OUTDATED_YEARS,
  SLOW_FIRST_RESPONSE_MS,
  type SiteFinding,
  type SiteFindingCode,
} from '@roi-dealer/domain';
import type { PageSignals } from './page.js';

/*
 * The findings of one site check (phase 44 part 1, D-070): every finding is a reason for an offer.
 * Computed in code from what the robot read — the home page and, when there is one, the contact
 * page — never by AI.
 */

export interface ContactPageResult {
  /** The HTTP status of the contact page the home page links to. */
  readonly status: number;
  readonly signals?: PageSignals | undefined;
}

export interface SiteCheckResult {
  /** Whether the company has a site in the open data. */
  readonly hasSite: boolean;
  /** The home page answered with a page. */
  readonly reachable: boolean;
  /** The home page was read over https. */
  readonly https: boolean;
  /** Milliseconds until the home page's first answer. */
  readonly firstResponseMs?: number | undefined;
  readonly home?: PageSignals | undefined;
  readonly contactPage?: ContactPageResult | undefined;
  /** The year of the check, for `outdated`. */
  readonly year: number;
}

export function siteFindings(result: SiteCheckResult): SiteFinding[] {
  if (!result.hasSite) return [{ code: 'no_site' }];
  if (!result.reachable || result.home === undefined) {
    return result.https
      ? [{ code: 'unreachable' }]
      : [{ code: 'unreachable' }, { code: 'no_https' }];
  }
  const home = result.home;
  const contact = result.contactPage?.signals;
  const pages = contact === undefined ? [home] : [home, contact];
  const findings: SiteFinding[] = [];
  const add = (code: SiteFindingCode, count?: number): void => {
    findings.push(count === undefined ? { code } : { code, count });
  };

  if (!result.https) add('no_https');
  if (!home.viewport) add('not_mobile');
  if (result.firstResponseMs !== undefined && result.firstResponseMs > SLOW_FIRST_RESPONSE_MS) {
    add('slow');
  }
  const withoutAlt = pages.reduce((sum, page) => sum + page.imagesWithoutAlt, 0);
  if (withoutAlt > 0) add('missing_alt', withoutAlt);
  if (!home.lang) add('no_lang');
  const unlabeled = pages.reduce((sum, page) => sum + page.unlabeledFields, 0);
  if (unlabeled > 0) add('unlabeled_inputs', unlabeled);
  if (!pages.some((page) => page.booking)) add('no_booking');
  const year = pages.reduce<number | undefined>(
    (latest, page) =>
      page.copyrightYear === undefined
        ? latest
        : latest === undefined
          ? page.copyrightYear
          : Math.max(latest, page.copyrightYear),
    undefined,
  );
  if (year !== undefined && result.year - year > OUTDATED_YEARS) add('outdated');
  if (!pages.some((page) => page.contactForm)) add('no_contact_form');
  if (pages.some((page) => page.phoneInText) && !pages.some((page) => page.telLinks > 0)) {
    add('no_click_to_call');
  }
  if (!home.title || !home.description) add('no_meta');
  if (result.contactPage !== undefined && result.contactPage.status >= 400) add('broken_links', 1);
  if (pages.some((page) => page.oldTech)) add('old_tech');
  return findings;
}
