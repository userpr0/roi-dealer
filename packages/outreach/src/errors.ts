/*
 * Errors of the outreach engine (phase 44). The code and the details are logged; the details hold
 * only statuses, counts and error names — never a site, a name or an email.
 */

export const OUTREACH_ERROR_CODES = ['fetch_failed', 'bad_response'] as const;
export type OutreachErrorCode = (typeof OUTREACH_ERROR_CODES)[number];

export class OutreachError extends Error {
  constructor(
    readonly code: OutreachErrorCode,
    message: string,
    readonly details: Readonly<Record<string, string | number>> = {},
  ) {
    super(message);
    this.name = 'OutreachError';
  }
}
