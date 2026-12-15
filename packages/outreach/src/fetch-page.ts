import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib';
import type { Readable } from 'node:stream';

/*
 * How the site robot reads a page (phase 44 part 1): one GET with its name in the User-Agent, a
 * time limit for the whole answer, at most `maxBytes` of the body and a few redirects. The sites
 * come from open data, so the robot never connects to a private, loopback or link-local address —
 * the check runs on every resolved address at connect time, so a name cannot be re-pointed in
 * between (requests into our own network are refused). Texts of pages are never logged.
 */

export interface FetchPageOptions {
  readonly userAgent: string;
  readonly timeoutMs: number;
  /** The robot stops reading a body after this many bytes and works with what it has. */
  readonly maxBytes: number;
  readonly maxRedirects?: number | undefined;
  /** Asked before a redirect target is requested; false stops there (robots.txt). */
  readonly allow?: ((url: URL) => Promise<boolean>) | undefined;
  readonly signal?: AbortSignal | undefined;
}

export type PageFetchOutcome =
  | {
      readonly kind: 'answer';
      /** The address that answered, after redirects. */
      readonly url: URL;
      readonly status: number;
      /** Milliseconds until the first response of the first request. */
      readonly firstResponseMs: number;
      /** The body as text when the answer is HTML or plain text. */
      readonly text?: string | undefined;
      /** The body was longer than `maxBytes`: `text` is its beginning. */
      readonly truncated: boolean;
    }
  | {
      readonly kind: 'blocked';
      /** A redirect led where robots.txt does not let the robot go. */
      readonly url: URL;
      readonly firstResponseMs: number;
    }
  | {
      readonly kind: 'failed';
      /** `refused` — a private address; `timeout`; `network` — DNS, TLS, connection; `redirects`. */
      readonly reason: 'refused' | 'timeout' | 'network' | 'redirects' | 'bad_url';
      readonly firstResponseMs?: number | undefined;
    };

export type PageFetcher = (url: string, options: FetchPageOptions) => Promise<PageFetchOutcome>;

const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  BLOCKED.addSubnet(network, prefix, 'ipv4');
}
for (const [network, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  BLOCKED.addSubnet(network, prefix, 'ipv6');
}

/** Whether an address is private, loopback, link-local or otherwise not a public site. */
export function isPrivateAddress(address: string): boolean {
  const bare = address.replace(/^\[|\]$/g, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare)?.[1];
  if (mapped !== undefined) return BLOCKED.check(mapped, 'ipv4');
  const family = isIP(bare);
  if (family === 4) return BLOCKED.check(bare, 'ipv4');
  if (family === 6) return BLOCKED.check(bare, 'ipv6');
  return false;
}

class RefusedAddressError extends Error {
  readonly code = 'EREFUSEDADDRESS';
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/** `dns.lookup` that refuses names resolving to a private address. */
function publicLookup(
  hostname: string,
  options: { readonly all?: boolean; readonly family?: number },
  callback: LookupCallback,
): void {
  dnsLookup(hostname, { family: options.family ?? 0, all: true }, (error, addresses) => {
    if (error !== null) {
      callback(error, '');
      return;
    }
    if (addresses.length === 0 || addresses.some((item) => isPrivateAddress(item.address))) {
      callback(new RefusedAddressError('A private address is refused'), '');
      return;
    }
    const first = addresses[0];
    if (options.all === true || first === undefined) callback(null, addresses);
    else callback(null, first.address, first.family);
  });
}

function decoded(response: IncomingMessage): Readable {
  switch (String(response.headers['content-encoding'] ?? '').toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return response.pipe(createGunzip());
    case 'deflate':
      return response.pipe(createInflate());
    case 'br':
      return response.pipe(createBrotliDecompress());
    default:
      return response;
  }
}

function charsetOf(contentType: string): string {
  const charset = /charset=["']?([\w-]+)/i.exec(contentType)?.[1]?.toLowerCase();
  if (charset === undefined) return 'utf-8';
  try {
    new TextDecoder(charset);
    return charset;
  } catch {
    return 'utf-8';
  }
}

interface SingleAnswer {
  readonly status: number;
  readonly location?: string | undefined;
  readonly firstResponseMs: number;
  readonly text?: string | undefined;
  readonly truncated: boolean;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function requestOnce(
  url: URL,
  options: FetchPageOptions & { readonly publicOnly: boolean },
): Promise<SingleAnswer> {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      method: 'GET',
      headers: {
        'user-agent': options.userAgent,
        accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1',
        'accept-encoding': 'gzip, deflate, br',
      },
      ...(options.publicOnly ? { lookup: publicLookup as never } : {}),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
    });
    const timer = setTimeout(() => {
      request.destroy(
        Object.assign(new Error('The site did not answer in time'), { code: 'ETIMEDOUT' }),
      );
    }, options.timeoutMs);
    const finish = (answer: SingleAnswer): void => {
      clearTimeout(timer);
      resolve(answer);
    };
    const fail = (error: Error): void => {
      clearTimeout(timer);
      reject(error);
    };
    request.on('error', fail);
    request.on('response', (response) => {
      // Destroying the request after an answer may still error the response: never unhandled.
      response.on('error', fail);
      const firstResponseMs = Math.round(performance.now() - started);
      const status = response.statusCode ?? 0;
      if (REDIRECTS.has(status)) {
        response.resume();
        finish({ status, location: response.headers.location, firstResponseMs, truncated: false });
        request.destroy();
        return;
      }
      const contentType = String(response.headers['content-type'] ?? '').toLowerCase();
      if (!/^(?:text\/html|application\/xhtml\+xml|text\/plain)\b/.test(contentType)) {
        response.resume();
        finish({ status, firstResponseMs, truncated: false });
        request.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let truncated = false;
      const body = decoded(response);
      const done = (): void => {
        const text = new TextDecoder(charsetOf(contentType)).decode(Buffer.concat(chunks));
        finish({ status, firstResponseMs, text, truncated });
      };
      body.on('data', (chunk: Buffer) => {
        if (truncated) return;
        const room = options.maxBytes - size;
        if (chunk.length > room) {
          chunks.push(chunk.subarray(0, room));
          size += room;
          truncated = true;
          done();
          request.destroy();
          return;
        }
        chunks.push(chunk);
        size += chunk.length;
      });
      body.on('end', () => {
        if (!truncated) done();
      });
      if (body !== response) body.on('error', fail);
    });
    request.end();
  });
}

function failureReason(error: unknown): 'refused' | 'timeout' | 'network' {
  if (error instanceof RefusedAddressError) return 'refused';
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'ETIMEDOUT' || code === 'ABORT_ERR' ? 'timeout' : 'network';
}

/**
 * Builds the robot's fetcher. `publicOnly` is always on in the worker; tests of a local site turn
 * it off.
 */
export function createPageFetcher(config: { readonly publicOnly: boolean }): PageFetcher {
  return async (raw, options) => {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return { kind: 'failed', reason: 'bad_url' };
    }
    let firstResponseMs: number | undefined;
    const maxRedirects = options.maxRedirects ?? 5;
    for (let hop = 0; ; hop += 1) {
      if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        return { kind: 'failed', reason: 'bad_url', firstResponseMs };
      }
      if (url.username !== '' || url.password !== '') {
        return { kind: 'failed', reason: 'bad_url', firstResponseMs };
      }
      if (config.publicOnly && isPrivateAddress(url.hostname)) {
        return { kind: 'failed', reason: 'refused', firstResponseMs };
      }
      let answer: SingleAnswer;
      try {
        answer = await requestOnce(url, { ...options, publicOnly: config.publicOnly });
      } catch (error) {
        return { kind: 'failed', reason: failureReason(error), firstResponseMs };
      }
      firstResponseMs ??= answer.firstResponseMs;
      if (answer.location === undefined) {
        return {
          kind: 'answer',
          url,
          status: answer.status,
          firstResponseMs,
          text: answer.text,
          truncated: answer.truncated,
        };
      }
      if (hop >= maxRedirects) return { kind: 'failed', reason: 'redirects', firstResponseMs };
      let next: URL;
      try {
        next = new URL(answer.location, url);
      } catch {
        return { kind: 'failed', reason: 'bad_url', firstResponseMs };
      }
      next.hash = '';
      if (options.allow !== undefined && !(await options.allow(next))) {
        return { kind: 'blocked', url: next, firstResponseMs };
      }
      url = next;
    }
  };
}
