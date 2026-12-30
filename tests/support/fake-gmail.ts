import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { GmailSettings } from '@roi-dealer/outreach';

/*
 * A minimal Google for the tests of mailboxes (ADR-0031): the sign-in page, the token endpoint and
 * the Gmail API with the methods the system uses, answering as the official documentation says. A
 * mailbox holds messages in threads; the clock belongs to the test.
 */

/** A message as a test writes it: only what matters there. */
export interface FakeMail {
  readonly from: string;
  readonly to?: string;
  readonly subject?: string;
  readonly text?: string;
  readonly html?: string;
  /** Extra headers, such as `Auto-Submitted`. */
  readonly headers?: Readonly<Record<string, string>>;
  /** The report of a mail server: the text of its `message/delivery-status` part. */
  readonly report?: string;
  /** The thread it belongs to; by default it starts one. */
  readonly threadId?: string;
  /** When it came; the clock's time by default. */
  readonly at?: number;
  readonly labels?: readonly string[];
}

export interface FakeMessage {
  readonly id: string;
  readonly threadId: string;
  readonly at: number;
  readonly labels: readonly string[];
  readonly headers: Readonly<Record<string, string>>;
  readonly text?: string | undefined;
  readonly html?: string | undefined;
  readonly report?: string | undefined;
}

type Endpoint = 'token' | 'revoke' | 'profile' | 'list' | 'get' | 'send';

export interface FakeFailure {
  readonly status: number;
  /** Google's code of the error. */
  readonly reason?: string;
  readonly retryAfter?: number;
  /** The work was done, only its answer is lost. */
  readonly afterWork?: boolean;
  /** How many requests fail; one by default. */
  readonly times?: number;
}

export interface FakeRequest {
  readonly endpoint: Endpoint;
  /** Whose mailbox. */
  readonly address?: string | undefined;
  /** The search of a list, or the id and the format of a message. */
  readonly what?: string | undefined;
}

export interface FakeGmail {
  /** What `createGmailClient` takes to talk to this Google. */
  readonly settings: GmailSettings;
  readonly requests: readonly FakeRequest[];
  /**
   * A person opens the sign-in page and allows the application: the address Google sends them back
   * to. `refuse` presses «Отмена»; `without` unticks a right.
   */
  consent(
    link: string,
    as: string,
    options?: { readonly refuse?: boolean; readonly without?: 'read' | 'send' },
  ): URL;
  /** A message arrives in a mailbox; ids as Google's. */
  deliver(address: string, mail: FakeMail): FakeMessage;
  /** The person writes a message in Gmail itself. */
  sendByHand(address: string, mail: Omit<FakeMail, 'from'>): FakeMessage;
  /** All messages of a mailbox, the oldest first. */
  mailbox(address: string): readonly FakeMessage[];
  /** The messages the system or the person sent. */
  sent(address: string): readonly FakeMessage[];
  /** The person deletes a message. */
  remove(address: string, messageId: string): void;
  /** The person takes the access back, or changes the password. */
  takeBack(address: string): void;
  /** Whether any key of the mailbox still works. */
  alive(address: string): boolean;
  /** The next requests to an endpoint fail. */
  fail(endpoint: Endpoint, failure: FakeFailure): void;
  close(): Promise<void>;
}

const READ = 'https://www.googleapis.com/auth/gmail.readonly';
const SEND = 'https://www.googleapis.com/auth/gmail.send';
const ACCESS_SECONDS = 3_599;
const PAGE = 100;

const CLIENT_ID = 'fixture-client.apps.googleusercontent.com';
const CLIENT_SECRET = 'fixture-client-secret-of-the-application';

interface Grant {
  readonly address: string;
  readonly scopes: readonly string[];
  readonly redirectUri: string;
}

/** Text of a quoted-printable body. */
function fromQuotedPrintable(body: string): string {
  const joined = body.replace(/=\r\n/g, '');
  const bytes: number[] = [];
  for (let index = 0; index < joined.length; index += 1) {
    if (joined[index] === '=') {
      bytes.push(Number.parseInt(joined.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      bytes.push(joined.charCodeAt(index));
    }
  }
  return Buffer.from(bytes).toString('utf8').replace(/\r\n/g, '\n');
}

/** The value of a header with its encoded words read. */
const fromEncodedWords = (value: string): string =>
  value
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]*)\?=/g, (_whole, word: string) =>
      Buffer.from(word, 'base64').toString('latin1'),
    )
    .replace(/[\x80-\xff]+/g, (bytes) => Buffer.from(bytes, 'latin1').toString('utf8'));

/** A raw message as the API takes it. */
export function readRaw(raw: string): { headers: Record<string, string>; text: string } {
  const message = Buffer.from(raw, 'base64url').toString('latin1');
  const end = message.indexOf('\r\n\r\n');
  const headers: Record<string, string> = {};
  for (const line of message
    .slice(0, end)
    .replace(/\r\n[ \t]+/g, ' ')
    .split('\r\n')) {
    const colon = line.indexOf(':');
    headers[line.slice(0, colon)] = fromEncodedWords(line.slice(colon + 1).trim());
  }
  return { headers, text: fromQuotedPrintable(message.slice(end + 4)) };
}

const addressOf = (header: string | undefined): string =>
  (/<([^<>]+)>/.exec(header ?? '')?.[1] ?? header ?? '').trim().toLowerCase();

const withoutRe = (subject: string | undefined): string =>
  (subject ?? '').replace(/^(?:re:\s*)+/i, '').trim();

const encoded = (text: string): string => Buffer.from(text).toString('base64url');

/** The message as `messages.get` answers it. */
function toResource(message: FakeMessage, format: string, names: readonly string[]): unknown {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  const headers = Object.entries(message.headers)
    .filter(([name]) => format === 'full' || wanted.has(name.toLowerCase()))
    .map(([name, value]) => ({ name, value }));
  const part = (mimeType: string, text: string): unknown => ({
    mimeType,
    filename: '',
    headers: [{ name: 'Content-Type', value: `${mimeType}; charset="UTF-8"` }],
    body: { size: text.length, data: encoded(text) },
  });
  const words = [
    ...(message.text === undefined ? [] : [part('text/plain', message.text)]),
    ...(message.html === undefined ? [] : [part('text/html', message.html)]),
    ...(message.report === undefined ? [] : [part('message/delivery-status', message.report)]),
  ];
  return {
    id: message.id,
    threadId: message.threadId,
    labelIds: message.labels,
    internalDate: String(message.at),
    payload: {
      mimeType: message.report === undefined ? 'multipart/alternative' : 'multipart/report',
      filename: '',
      headers,
      body: { size: 0 },
      ...(format === 'full' ? { parts: words } : {}),
    },
  };
}

/** The operators of a search the system uses. */
function matches(message: FakeMessage, query: string): boolean {
  return query
    .split(' ')
    .filter((word) => word !== '')
    .every((word) => {
      const [, not, operator, value] = /^(-?)([a-z]+):(.+)$/.exec(word) ?? [];
      if (operator === undefined || value === undefined) {
        throw new Error(`the fake Gmail does not know «${word}»`);
      }
      const holds =
        operator === 'after'
          ? message.at > Number(value) * 1_000
          : operator === 'in'
            ? message.labels.includes(value === 'drafts' ? 'DRAFT' : value.toUpperCase())
            : operator === 'to'
              ? addressOf(message.headers['To']) === value.toLowerCase()
              : false;
      return not === '-' ? !holds : holds;
    });
}

export async function startFakeGmail(now: () => number): Promise<FakeGmail> {
  const requests: FakeRequest[] = [];
  const mailboxes = new Map<string, FakeMessage[]>();
  const codes = new Map<string, Grant>();
  const refreshTokens = new Map<string, Grant>();
  const accessTokens = new Map<string, Grant & { readonly until: number }>();
  const failures = new Map<Endpoint, FakeFailure[]>();
  let counter = 0;

  const mailboxOf = (address: string): FakeMessage[] => {
    const key = address.toLowerCase();
    const found = mailboxes.get(key) ?? [];
    mailboxes.set(key, found);
    return found;
  };
  const nextId = (): string => {
    counter += 1;
    return (0x18c0000000000000n + BigInt(counter)).toString(16);
  };
  const put = (
    address: string,
    message: Omit<FakeMessage, 'id' | 'threadId'>,
    threadId?: string,
  ): FakeMessage => {
    const id = nextId();
    const stored = { ...message, id, threadId: threadId ?? id };
    mailboxOf(address).push(stored);
    return stored;
  };
  const messageId = (): string => `<${randomBytes(12).toString('hex')}@mail.gmail.com>`;

  const answer = (res: ServerResponse, status: number, value: unknown, retryAfter?: number) => {
    res.writeHead(status, {
      'content-type': 'application/json; charset=UTF-8',
      ...(retryAfter === undefined ? {} : { 'retry-after': String(retryAfter) }),
    });
    res.end(JSON.stringify(value));
  };
  const refuse = (res: ServerResponse, status: number, reason: string, retryAfter?: number) => {
    answer(
      res,
      status,
      { error: { code: status, message: reason, errors: [{ domain: 'global', reason }] } },
      retryAfter,
    );
  };
  /** The token endpoint has its own form of errors. */
  const refuseToken = (res: ServerResponse, error: string) => {
    answer(res, error === 'invalid_client' ? 401 : 400, {
      error,
      error_description: 'Bad Request',
    });
  };

  function takeFailure(endpoint: Endpoint): FakeFailure | undefined {
    const waiting = failures.get(endpoint) ?? [];
    const [first] = waiting;
    if (first === undefined) return undefined;
    const left = (first.times ?? 1) - 1;
    if (left > 0) waiting[0] = { ...first, times: left };
    else waiting.shift();
    return first;
  }

  function token(res: ServerResponse, fields: URLSearchParams): void {
    const secret = fields.get('client_secret');
    if (fields.get('client_id') !== CLIENT_ID || secret !== CLIENT_SECRET) {
      refuseToken(res, 'invalid_client');
      return;
    }
    const give = (grant: Grant, refreshToken?: string): void => {
      const access = `ya29.${randomBytes(16).toString('hex')}`;
      accessTokens.set(access, { ...grant, until: now() + ACCESS_SECONDS * 1_000 });
      answer(res, 200, {
        access_token: access,
        expires_in: ACCESS_SECONDS,
        scope: grant.scopes.join(' '),
        token_type: 'Bearer',
        ...(refreshToken === undefined ? {} : { refresh_token: refreshToken }),
      });
    };
    if (fields.get('grant_type') === 'authorization_code') {
      const code = fields.get('code') ?? '';
      const grant = codes.get(code);
      codes.delete(code);
      if (grant === undefined || grant.redirectUri !== fields.get('redirect_uri')) {
        refuseToken(res, 'invalid_grant');
        return;
      }
      const refreshToken = `1//${randomBytes(24).toString('hex')}`;
      refreshTokens.set(refreshToken, grant);
      give(grant, refreshToken);
      return;
    }
    const grant = refreshTokens.get(fields.get('refresh_token') ?? '');
    if (grant === undefined) refuseToken(res, 'invalid_grant');
    else give(grant);
  }

  const takeBack = (address: string): void => {
    for (const tokens of [refreshTokens, accessTokens]) {
      for (const [key, grant] of tokens) {
        if (grant.address === address.toLowerCase()) tokens.delete(key);
      }
    }
  };

  function send(address: string, body: { raw?: string; threadId?: string }): FakeMessage {
    const { headers, text } = readRaw(body.raw ?? '');
    const thread = mailboxOf(address).filter((item) => item.threadId === body.threadId);
    // Google puts a message into a thread only when its subject and its references say the same.
    const answers = (headers['References'] ?? '').split(' ');
    const joins = thread.some(
      (item) =>
        answers.includes(item.headers['Message-ID'] ?? '') &&
        withoutRe(item.headers['Subject']) === withoutRe(headers['Subject']),
    );
    return put(
      address,
      {
        at: now(),
        labels: ['SENT'],
        headers: { ...headers, 'Message-ID': messageId() },
        text,
      },
      joins ? body.threadId : undefined,
    );
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '', 'http://fake');
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    const path = url.pathname.replace('/gmail/v1/users/me', '');
    const endpoint: Endpoint | undefined =
      path === '/token' || path === '/revoke' || path === '/profile'
        ? (path.slice(1) as Endpoint)
        : path === '/messages/send'
          ? 'send'
          : path === '/messages'
            ? 'list'
            : path.startsWith('/messages/')
              ? 'get'
              : undefined;
    if (endpoint === undefined) {
      refuse(res, 404, 'notFound');
      return;
    }
    const grant = accessTokens.get((req.headers.authorization ?? '').replace('Bearer ', ''));
    const { searchParams } = url;
    const id = decodeURIComponent(path.replace('/messages/', ''));
    const format = searchParams.get('format') ?? 'full';
    requests.push({
      endpoint,
      address: grant?.address,
      what:
        endpoint === 'list'
          ? (searchParams.get('q') ?? '')
          : endpoint === 'get'
            ? `${format} ${id}`
            : undefined,
    });
    const failure = takeFailure(endpoint);
    if (failure !== undefined && failure.afterWork !== true) {
      if (endpoint === 'token') refuseToken(res, failure.reason ?? 'internal_failure');
      else refuse(res, failure.status, failure.reason ?? 'backendError', failure.retryAfter);
      return;
    }
    if (endpoint === 'token') {
      token(res, new URLSearchParams(body));
      return;
    }
    if (endpoint === 'revoke') {
      const revoked = refreshTokens.get(new URLSearchParams(body).get('token') ?? '');
      if (revoked === undefined) {
        refuseToken(res, 'invalid_token');
        return;
      }
      takeBack(revoked.address);
      answer(res, 200, {});
      return;
    }
    if (grant === undefined || grant.until <= now()) {
      refuse(res, 401, 'authError');
      return;
    }
    if (!grant.scopes.includes(endpoint === 'send' ? SEND : READ)) {
      refuse(res, 403, 'insufficientPermissions');
      return;
    }
    const mailbox = mailboxOf(grant.address);
    if (endpoint === 'profile') {
      answer(res, 200, { emailAddress: grant.address, messagesTotal: mailbox.length });
      return;
    }
    if (endpoint === 'list') {
      const found = mailbox
        .filter((message) => matches(message, searchParams.get('q') ?? ''))
        .sort((left, right) => right.at - left.at || (left.id < right.id ? 1 : -1));
      const start = Number(searchParams.get('pageToken') ?? 0);
      const size = Math.min(PAGE, Number(searchParams.get('maxResults') ?? PAGE));
      const page = found.slice(start, start + size);
      answer(res, 200, {
        ...(page.length === 0
          ? {}
          : { messages: page.map((item) => ({ id: item.id, threadId: item.threadId })) }),
        ...(start + size < found.length ? { nextPageToken: String(start + size) } : {}),
        resultSizeEstimate: found.length,
      });
      return;
    }
    if (endpoint === 'get') {
      const message = mailbox.find((item) => item.id === id);
      if (message === undefined) refuse(res, 404, 'notFound');
      else {
        answer(res, 200, toResource(message, format, searchParams.getAll('metadataHeaders')));
      }
      return;
    }
    const given = JSON.parse(body) as { raw?: string; threadId?: string };
    if (
      given.threadId !== undefined &&
      !mailbox.some((message) => message.threadId === given.threadId)
    ) {
      refuse(res, 404, 'notFound');
      return;
    }
    const message = send(grant.address, given);
    if (failure !== undefined) {
      refuse(res, failure.status, failure.reason ?? 'backendError');
      return;
    }
    answer(res, 200, { id: message.id, threadId: message.threadId, labelIds: message.labels });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error: unknown) => {
      refuse(res, 500, String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${String(port)}`;

  const deliver = (address: string, mail: FakeMail, labels: readonly string[]): FakeMessage =>
    put(
      address,
      {
        at: mail.at ?? now(),
        labels: mail.labels ?? labels,
        headers: {
          From: mail.from,
          To: mail.to ?? address,
          Subject: mail.subject ?? '',
          'Message-ID': messageId(),
          ...mail.headers,
        },
        text: mail.text,
        html: mail.html,
        report: mail.report,
      },
      mail.threadId,
    );

  return {
    settings: {
      clientId: CLIENT_ID,
      clientSecret: CLIENT_SECRET,
      // Google's own page: a test never opens it, `consent` plays the person there.
      signInUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: base,
      apiUrl: base,
      timeoutMs: 5_000,
    },
    requests,
    consent(link, as, options = {}) {
      const asked = new URL(link).searchParams;
      const back = new URL(asked.get('redirect_uri') ?? '');
      back.searchParams.set('state', asked.get('state') ?? '');
      if (asked.get('client_id') !== CLIENT_ID) throw new Error('an unknown application');
      if (asked.get('access_type') !== 'offline' || asked.get('prompt') !== 'consent') {
        throw new Error('Google would give no lasting key');
      }
      if (options.refuse === true) {
        back.searchParams.set('error', 'access_denied');
        return back;
      }
      const without = options.without === 'read' ? READ : options.without === 'send' ? SEND : '';
      const code = `4/${createHash('sha256').update(link).digest('base64url')}`;
      codes.set(code, {
        address: as.toLowerCase(),
        scopes: (asked.get('scope') ?? '').split(' ').filter((scope) => scope !== without),
        redirectUri: asked.get('redirect_uri') ?? '',
      });
      back.searchParams.set('code', code);
      back.searchParams.set('scope', asked.get('scope') ?? '');
      return back;
    },
    deliver: (address, mail) => deliver(address, mail, ['INBOX', 'UNREAD']),
    sendByHand: (address, mail) => deliver(address, { ...mail, from: address }, ['SENT']),
    mailbox: (address) => mailboxOf(address),
    sent: (address) => mailboxOf(address).filter((message) => message.labels.includes('SENT')),
    remove(address, id) {
      const mailbox = mailboxOf(address);
      mailbox.splice(
        mailbox.findIndex((message) => message.id === id),
        1,
      );
    },
    takeBack,
    alive: (address) =>
      [...refreshTokens.values()].some((grant) => grant.address === address.toLowerCase()),
    fail(endpoint, failure) {
      failures.set(endpoint, [...(failures.get(endpoint) ?? []), failure]);
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
