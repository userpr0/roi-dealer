import { Resolver } from 'node:dns/promises';

/*
 * Whether the domain of an address takes mail at all (phase 44 part 2b, D-086): checked before a
 * seller sees the address, so letters to dead domains do not come back and hurt the mailbox. Only
 * the DNS records of the domain are read — no letter, no connection to the mail server.
 */

export type MailDomainCheck = 'ok' | 'no_mail_server' | 'unknown';

export interface MxRecord {
  readonly exchange: string;
  readonly priority: number;
}

/** The DNS lookup; tests pass a fake. */
export type ResolveMx = (domain: string) => Promise<readonly MxRecord[]>;

const DNS_TIMEOUT_MS = 3_000;

/** The real lookup through the system's DNS, three seconds per try, two tries. */
export function systemResolveMx(): ResolveMx {
  const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 2 });
  return (domain) => resolver.resolveMx(domain);
}

/** Answers that mean the domain does not exist or has no mail records. */
const NO_MAIL_CODES = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN']);

/**
 * `ok` when the domain names a mail server; `no_mail_server` when it does not exist, has no mail
 * records or says it takes no mail (a null MX, RFC 7505); `unknown` when DNS did not answer — the
 * address is then shown, so a slow DNS never blocks a seller.
 */
export async function checkMailDomain(
  email: string,
  resolveMx: ResolveMx,
): Promise<MailDomainCheck> {
  const at = email.lastIndexOf('@');
  const domain =
    at < 0
      ? ''
      : email
          .slice(at + 1)
          .trim()
          .toLowerCase();
  if (domain === '' || !domain.includes('.')) return 'no_mail_server';
  try {
    const records = await resolveMx(domain);
    const servers = records.filter((record) => record.exchange !== '' && record.exchange !== '.');
    return servers.length > 0 ? 'ok' : 'no_mail_server';
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' && NO_MAIL_CODES.has(code) ? 'no_mail_server' : 'unknown';
  }
}
