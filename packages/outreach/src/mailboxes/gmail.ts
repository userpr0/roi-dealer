import { toTimestamp, type Timestamp } from '@roi-dealer/domain';
import type { GmailIds } from '@roi-dealer/database';
import { z } from 'zod';

/*
 * The official Gmail API of a connected mailbox (phase 44, step 2b-4; ADR-0031): signing in with
 * OAuth 2.0, reading and sending — nothing else: the application asks only for `gmail.readonly` and
 * `gmail.send`, so it can neither delete nor change a letter. An error carries codes only: never an
 * address, a word of a letter or a key, so it may be logged.
 */

export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
] as const;

const SIGN_IN_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com';
const API_URL = 'https://gmail.googleapis.com';
const TIMEOUT_MS = 30_000;
/** Google gives at most 500; a mailbox of letters gets far fewer in an hour. */
const PAGE_SIZE = 100;

export const GMAIL_ERROR_CODES = [
  /** The key does not work any more: the person took it back or changed the password. */
  'revoked',
  /** The short-lived access key has expired: a new one is needed. */
  'expired',
  /** Google refuses the application itself: its settings are wrong. */
  'settings',
  'rate_limited',
  'not_found',
  /** Google refused this very request: repeating it changes nothing. */
  'rejected',
  /** No answer, or an error of Google: nobody knows whether the request worked. */
  'unavailable',
] as const;
export type GmailErrorCode = (typeof GMAIL_ERROR_CODES)[number];

export class GmailError extends Error {
  constructor(
    readonly code: GmailErrorCode,
    readonly details: {
      readonly status?: number | undefined;
      /** Google's own code of the error, such as `domainPolicy`. */
      readonly reason?: string | undefined;
      readonly retryAfterMs?: number | undefined;
    } = {},
  ) {
    super(
      `gmail: ${code}${details.reason === undefined ? '' : ` (${details.reason})`}${details.status === undefined ? '' : ` ${String(details.status)}`}`,
    );
    this.name = 'GmailError';
  }
}

export interface GmailSettings {
  readonly clientId: string;
  readonly clientSecret: string;
  /** Google's addresses by default; tests point them to a local fake. */
  readonly signInUrl?: string | undefined;
  readonly tokenUrl?: string | undefined;
  readonly apiUrl?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

/** What Google gives for a one-time code. */
export interface GmailGrant {
  /** The lasting key of the mailbox; Google gives it only when it asks the person for consent. */
  readonly refreshToken?: string | undefined;
  readonly access: GmailAccess;
  /** The person may untick a right on Google's page. */
  readonly complete: boolean;
}

/** The short-lived key of the requests. */
export interface GmailAccess {
  readonly token: string;
  readonly expiresInMs: number;
}

export interface GmailPart {
  readonly mimeType: string;
  /** A file is never read. */
  readonly file: boolean;
  readonly headers: ReadonlyMap<string, string>;
  /** Base64url, as Google gives it. */
  readonly data?: string | undefined;
  readonly parts: readonly GmailPart[];
}

export interface GmailMessage extends GmailIds {
  readonly receivedAt: Timestamp;
  readonly labels: readonly string[];
  /** The message itself: its headers and, when it was read in full, its parts. */
  readonly payload: GmailPart;
}

export interface GmailClient {
  /** Google's page where a person lets the application work with this address. */
  signInUrl(options: {
    readonly redirectUri: string;
    readonly state: string;
    readonly address?: string | undefined;
  }): string;
  exchange(code: string, redirectUri: string): Promise<GmailGrant>;
  refresh(refreshToken: string): Promise<GmailAccess>;
  /** Takes the key back at Google. */
  revoke(refreshToken: string): Promise<void>;
  /** The address of the mailbox itself. */
  address(access: string): Promise<string>;
  /** The messages of a search, the newest first, spam included. */
  list(
    access: string,
    query: string,
    page?: string,
  ): Promise<{ readonly messages: readonly GmailIds[]; readonly next?: string | undefined }>;
  /** Only the named headers of a message: nothing of it is opened. */
  headers(access: string, messageId: string, names: readonly string[]): Promise<GmailMessage>;
  read(access: string, messageId: string): Promise<GmailMessage>;
  /** Sends a whole message; in a thread when it answers one. */
  send(access: string, raw: string, threadId?: string): Promise<GmailIds>;
}

const tokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().default(''),
});
const idsSchema = z.object({ id: z.string().min(1), threadId: z.string().min(1) });
const listSchema = z.object({
  messages: z.array(idsSchema).default([]),
  nextPageToken: z.string().min(1).optional(),
});

interface RawPart {
  readonly mimeType?: string | undefined;
  readonly filename?: string | undefined;
  readonly headers?: readonly { readonly name: string; readonly value: string }[] | undefined;
  readonly body?: { readonly data?: string | undefined } | undefined;
  readonly parts?: readonly RawPart[] | undefined;
}
const partSchema: z.ZodType<RawPart> = z.lazy(() =>
  z.object({
    mimeType: z.string().optional(),
    filename: z.string().optional(),
    headers: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
    body: z.object({ data: z.string().optional() }).optional(),
    parts: z.array(partSchema).optional(),
  }),
);
const messageSchema = idsSchema.extend({
  internalDate: z.string().regex(/^\d{1,16}$/),
  labelIds: z.array(z.string()).default([]),
  payload: partSchema.default({}),
});

function toPart(raw: RawPart): GmailPart {
  const headers = new Map<string, string>();
  for (const { name, value } of raw.headers ?? []) {
    const key = name.toLowerCase();
    // The first of a repeated header is the one the last server wrote.
    if (!headers.has(key)) headers.set(key, value);
  }
  return {
    mimeType: (raw.mimeType ?? '').toLowerCase(),
    file: (raw.filename ?? '') !== '',
    headers,
    ...(raw.body?.data === undefined ? {} : { data: raw.body.data }),
    parts: (raw.parts ?? []).map(toPart),
  };
}

function toMessage(body: unknown): GmailMessage {
  const raw = messageSchema.parse(body);
  return {
    messageId: raw.id,
    threadId: raw.threadId,
    receivedAt: toTimestamp(new Date(Number(raw.internalDate))),
    labels: raw.labelIds,
    payload: toPart(raw.payload),
  };
}

const RATE_LIMITS = new Set([
  'rateLimitExceeded',
  'userRateLimitExceeded',
  'dailyLimitExceeded',
  'quotaExceeded',
]);
/** The application, not the mailbox: its keys, the consent page, the Gmail API not switched on. */
const SETTINGS = new Set([
  'invalid_client',
  'deleted_client',
  'unauthorized_client',
  'disabled_client',
  'redirect_uri_mismatch',
  'org_internal',
  'admin_policy_enforced',
  'accessNotConfigured',
]);

/** Google's code of an error, from either form of its answers; anything else is dropped. */
function reasonOf(body: unknown): string | undefined {
  const parsed = z
    .union([
      z.object({ error: z.string() }).transform((value) => value.error),
      z
        .object({ error: z.object({ errors: z.array(z.object({ reason: z.string() })).min(1) }) })
        .transform((value) => value.error.errors[0]?.reason),
    ])
    .safeParse(body);
  const reason = parsed.success ? parsed.data : undefined;
  return reason !== undefined && /^[A-Za-z_]{1,40}$/.test(reason) ? reason : undefined;
}

function errorCode(status: number, reason: string | undefined): GmailErrorCode {
  if (reason !== undefined && SETTINGS.has(reason)) return 'settings';
  if (reason === 'invalid_grant') return 'revoked';
  if (status === 429 || (reason !== undefined && RATE_LIMITS.has(reason))) return 'rate_limited';
  if (status === 401) return 'expired';
  if (status === 404) return 'not_found';
  return status >= 500 ? 'unavailable' : 'rejected';
}

export function createGmailClient(settings: GmailSettings): GmailClient {
  const signInUrl = settings.signInUrl ?? SIGN_IN_URL;
  const tokenUrl = settings.tokenUrl ?? TOKEN_URL;
  const messagesUrl = `${settings.apiUrl ?? API_URL}/gmail/v1/users/me`;

  async function request(url: string, init: RequestInit = {}): Promise<unknown> {
    let response: Response;
    let body: unknown;
    try {
      response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(settings.timeoutMs ?? TIMEOUT_MS),
      });
      const text = await response.text();
      body = text === '' ? {} : JSON.parse(text);
    } catch {
      // The cause may hold the address of the request, and a key is a part of it.
      throw new GmailError('unavailable');
    }
    if (response.ok) return body;
    const reason = reasonOf(body);
    const wait = Number(response.headers.get('retry-after'));
    throw new GmailError(errorCode(response.status, reason), {
      status: response.status,
      reason,
      ...(Number.isFinite(wait) && wait > 0 ? { retryAfterMs: wait * 1_000 } : {}),
    });
  }

  /** An answer in another form is an error of Google, not of the letter. */
  async function parsed<T>(answer: Promise<unknown>, read: (body: unknown) => T): Promise<T> {
    const body = await answer;
    try {
      return read(body);
    } catch {
      throw new GmailError('unavailable', { reason: 'unknown_answer' });
    }
  }

  const post = (path: string, fields: Readonly<Record<string, string>>): Promise<unknown> =>
    request(`${tokenUrl}${path}`, { method: 'POST', body: new URLSearchParams(fields) });
  const get = (access: string, path: string, query?: URLSearchParams): Promise<unknown> =>
    request(`${messagesUrl}${path}${query === undefined ? '' : `?${query.toString()}`}`, {
      headers: { authorization: `Bearer ${access}` },
    });
  const application = { client_id: settings.clientId, client_secret: settings.clientSecret };

  return {
    signInUrl: ({ redirectUri, state, address }) =>
      `${signInUrl}?${new URLSearchParams({
        client_id: settings.clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope: GMAIL_SCOPES.join(' '),
        // A lasting key, given only together with a fresh consent.
        access_type: 'offline',
        prompt: 'consent',
        state,
        ...(address === undefined ? {} : { login_hint: address }),
      }).toString()}`,

    exchange: (code, redirectUri) =>
      parsed(
        post('/token', {
          ...application,
          code,
          grant_type: 'authorization_code',
          redirect_uri: redirectUri,
        }),
        (body) => {
          const grant = tokenSchema.parse(body);
          const scopes = new Set(grant.scope.split(' '));
          return {
            ...(grant.refresh_token === undefined ? {} : { refreshToken: grant.refresh_token }),
            access: { token: grant.access_token, expiresInMs: grant.expires_in * 1_000 },
            complete: GMAIL_SCOPES.every((scope) => scopes.has(scope)),
          };
        },
      ),

    refresh: (refreshToken) =>
      parsed(
        post('/token', {
          ...application,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }),
        (body) => {
          const grant = tokenSchema.parse(body);
          return { token: grant.access_token, expiresInMs: grant.expires_in * 1_000 };
        },
      ),

    revoke: async (refreshToken) => {
      await post('/revoke', { token: refreshToken });
    },

    address: (access) =>
      parsed(get(access, '/profile'), (body) =>
        z.object({ emailAddress: z.email() }).parse(body).emailAddress.toLowerCase(),
      ),

    list: (access, query, page) =>
      parsed(
        get(
          access,
          '/messages',
          new URLSearchParams({
            q: query,
            maxResults: String(PAGE_SIZE),
            // An answer of a client may be taken for spam.
            includeSpamTrash: 'true',
            ...(page === undefined ? {} : { pageToken: page }),
          }),
        ),
        (body) => {
          const { messages, nextPageToken } = listSchema.parse(body);
          return {
            messages: messages.map(({ id, threadId }) => ({ messageId: id, threadId })),
            ...(nextPageToken === undefined ? {} : { next: nextPageToken }),
          };
        },
      ),

    headers: (access, messageId, names) => {
      const query = new URLSearchParams({ format: 'metadata' });
      for (const name of names) query.append('metadataHeaders', name);
      return parsed(get(access, `/messages/${encodeURIComponent(messageId)}`, query), toMessage);
    },

    read: (access, messageId) =>
      parsed(
        get(
          access,
          `/messages/${encodeURIComponent(messageId)}`,
          new URLSearchParams({ format: 'full' }),
        ),
        toMessage,
      ),

    send: (access, raw, threadId) =>
      parsed(
        request(`${messagesUrl}/messages/send`, {
          method: 'POST',
          headers: { authorization: `Bearer ${access}`, 'content-type': 'application/json' },
          body: JSON.stringify({ raw, ...(threadId === undefined ? {} : { threadId }) }),
        }),
        (body) => {
          const { id, threadId: thread } = idsSchema.parse(body);
          return { messageId: id, threadId: thread };
        },
      ),
  };
}
