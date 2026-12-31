import { describe, expect, it } from 'vitest';
import { toTimestamp } from '@roi-dealer/domain';
import {
  addressesIn,
  createKeyBox,
  plainOptOut,
  rawMessage,
  readIncoming,
  type GmailMessage,
  type GmailPart,
} from '@roi-dealer/outreach';
import { readRaw } from '../../support/fake-gmail.js';

/*
 * The mail of a connected mailbox (ADR-0031), without the network: a letter as mail servers read
 * it, Google's key at rest, and what a message that came in is.
 */

const RAW = { from: { name: 'John Smith', address: 'john@aizonehq.com' }, to: 'info@roof.example' };

describe('a letter as mail servers read it', () => {
  it('is plain UTF-8 text with the address, the subject and nothing else', () => {
    const raw = rawMessage({ ...RAW, subject: 'Your site on phones', text: 'Hi there,\n\nBye' });
    const message = Buffer.from(raw, 'base64url').toString('latin1');
    expect(message).toBe(
      [
        'From: "John Smith" <john@aizonehq.com>',
        'To: <info@roof.example>',
        'Subject: Your site on phones',
        'MIME-Version: 1.0',
        'Content-Type: text/plain; charset=UTF-8',
        'Content-Transfer-Encoding: quoted-printable',
        '',
        'Hi there,',
        '',
        'Bye',
      ].join('\r\n'),
    );
  });

  it('keeps every word: long lines, a trailing space, an equals sign, other alphabets', () => {
    const text = [
      `One long line ${'that goes on and on '.repeat(30)}`,
      'a = b, 100% «кавычки» and a dash —',
      'ends with a space ',
      '\tstarts with a tab',
      '🎁'.repeat(40),
    ].join('\n');
    const subject = `Café “Sunny” — ${'длинная тема '.repeat(8)}`.trim();
    const raw = rawMessage({ ...RAW, subject, text });
    const message = Buffer.from(raw, 'base64url').toString('latin1');
    expect(message.split('\r\n').every((line) => line.length <= 76)).toBe(true);
    // eslint-disable-next-line no-control-regex -- the message must be ASCII
    expect(/^[\x00-\x7f]*$/.test(message)).toBe(true);
    expect(readRaw(raw)).toMatchObject({ text, headers: { Subject: subject } });
  });

  it('lets no value add a header', () => {
    const raw = rawMessage({
      from: { name: 'John "Boss" Smith\r\nBcc: all@list.example', address: 'john@aizonehq.com' },
      to: 'info@roof.example\r\nBcc: other@list.example',
      subject: 'Hello\nX-Spam: no',
      text: 'Hi',
    });
    const { headers } = readRaw(raw);
    expect(Object.keys(headers)).not.toContain('Bcc');
    expect(Object.keys(headers)).not.toContain('X-Spam');
    expect(headers['From']).toBe(
      '"John \\"Boss\\" Smith Bcc: all@list.example" <john@aizonehq.com>',
    );
  });

  it('answers a message in its thread', () => {
    const { headers } = readRaw(
      rawMessage({
        ...RAW,
        subject: 'Re: Your site',
        text: 'Hi',
        answers: { messageId: '<b@mail>', references: '<a@mail>' },
      }),
    );
    expect(headers).toMatchObject({ 'In-Reply-To': '<b@mail>', References: '<a@mail> <b@mail>' });
  });
});

describe('Google’s key of a mailbox at rest', () => {
  const box = createKeyBox('secret-of-the-application');

  it('opens only with the same secret and for the same mailbox', () => {
    const sealed = box.seal('mailbox-1', '1//lasting-key');
    expect(Buffer.from(sealed).toString('latin1')).not.toContain('lasting');
    expect(box.open('mailbox-1', sealed)).toBe('1//lasting-key');
    expect(box.open('mailbox-2', sealed)).toBeUndefined();
    expect(createKeyBox('another-secret').open('mailbox-1', sealed)).toBeUndefined();
  });

  it('never seals two keys alike and refuses a changed one', () => {
    const sealed = box.seal('mailbox-1', '1//lasting-key');
    expect(box.seal('mailbox-1', '1//lasting-key')).not.toEqual(sealed);
    const changed = Uint8Array.from(sealed);
    changed[changed.length - 1] = (changed.at(-1) ?? 0) ^ 1;
    expect(box.open('mailbox-1', changed)).toBeUndefined();
    expect(box.open('mailbox-1', new Uint8Array(10))).toBeUndefined();
  });
});

// What came in.

const part = (mimeType: string, text: string, extra: Partial<GmailPart> = {}): GmailPart => ({
  mimeType,
  file: false,
  headers: new Map([['content-type', `${mimeType}; charset="UTF-8"`]]),
  data: Buffer.from(text).toString('base64url'),
  parts: [],
  ...extra,
});

interface Incoming {
  readonly headers?: Readonly<Record<string, string>>;
  readonly mimeType?: string;
  readonly parts?: readonly GmailPart[];
  readonly text?: string;
}

const message = ({ headers = {}, mimeType, parts, text = '' }: Incoming): GmailMessage => ({
  messageId: 'm1',
  threadId: 't1',
  receivedAt: toTimestamp(new Date('2027-01-06T15:00:00.000Z')),
  labels: ['INBOX'],
  payload: {
    mimeType: mimeType ?? 'multipart/alternative',
    file: false,
    headers: new Map(
      Object.entries({
        from: 'Bob <bob@roof.example>',
        subject: 'Re: Your site on phones',
        ...headers,
      }),
    ),
    parts: parts ?? [part('text/plain', text)],
  },
});

const QUOTE =
  '\n\nOn Tue, Jan 5, 2027 at 10:00 AM John Smith <john@aizonehq.com> wrote:\n> Hi there,\n> Your site…';

const report = (action: string, status: string): GmailPart =>
  part(
    'message/delivery-status',
    `Reporting-MTA: dns; googlemail.com\n\nFinal-Recipient: rfc822; Info@Roof.example\nAction: ${action}\nStatus: ${status}\n`,
  );

describe('what a message that came in is', () => {
  it('reads the addresses of a header, whatever the names say', () => {
    expect(addressesIn('"a@b.example" <Bob@Roof.example>, <c@d.example>')).toEqual([
      'bob@roof.example',
      'c@d.example',
    ]);
    expect(addressesIn('bob@roof.example')).toEqual(['bob@roof.example']);
    expect(addressesIn(undefined)).toEqual([]);
    expect(addressesIn('nobody')).toEqual([]);
  });

  it('knows a letter that came back from one that is only late', () => {
    const notice = (action: string, status: string) =>
      readIncoming(
        message({
          headers: { from: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>' },
          mimeType: 'multipart/report',
          parts: [part('text/plain', 'Address not found'), report(action, status)],
        }),
      );
    expect(notice('failed', '5.1.1')).toEqual({ kind: 'bounce', recipient: 'info@roof.example' });
    expect(notice('delayed', '4.4.1')).toEqual({ kind: 'delay', recipient: 'info@roof.example' });
    const bySubject = (subject: string) =>
      readIncoming(
        message({
          headers: {
            from: 'postmaster@roof.example',
            subject,
            'x-failed-recipients': 'info@roof.example',
          },
          text: 'See the subject',
        }),
      );
    expect(bySubject('Undeliverable: Your site on phones').kind).toBe('bounce');
    expect(bySubject('Delivery Status Notification (Failure)').kind).toBe('bounce');
    expect(bySubject('Delivery Status Notification (Delay)').kind).toBe('delay');
    expect(bySubject('Warning: message still undelivered after 4 hours').kind).toBe('delay');
  });

  it.each([
    ['a vacation answer of Gmail', { 'auto-submitted': 'auto-replied' }, 'I am away.', true],
    ['a vacation answer of Outlook', { subject: 'Automatic reply: Your site' }, 'Away.', true],
    ['an autoresponder', { 'x-autoreply': 'yes' }, 'Thank you for your message.', true],
    ['a newsletter', { 'list-unsubscribe': '<https://x.example/u>' }, 'Sale!', true],
    ['a ticket of a help desk', { 'auto-submitted': 'auto-generated' }, 'Yes, please.', false],
    ['words of a robot', {}, 'This is an automated message. We got your email.', false],
  ])('recognises %s', (_name, headers, text, sure) => {
    expect(readIncoming(message({ headers: headers, text }))).toEqual({
      kind: 'auto_reply',
      sure,
    });
  });

  it('keeps the words of a person without the quoted letter, contacts and a signature of a phone', () => {
    expect(
      readIncoming(
        message({
          text: `Sure, send it over.\nCall me: (813) 555-0142\n\nSent from my iPhone${QUOTE}`,
        }),
      ),
    ).toEqual({ kind: 'reply', text: 'Sure, send it over.\nCall me: [phone]' });
  });

  it('reads an answer that has only HTML, without its quote', () => {
    const html =
      '<div dir="ltr">How much is it?<br>Thanks<div>Bob</div></div><br><div class="gmail_quote"><div class="gmail_attr">On Tue, Jan 5, 2027 at 10:00 AM John Smith wrote:<br></div><blockquote>Hi there,</blockquote></div>';
    expect(readIncoming(message({ parts: [part('text/html', html)] }))).toEqual({
      kind: 'reply',
      text: 'How much is it?\nThanks\nBob',
    });
  });

  it('takes a letter without words for an answer a person must open', () => {
    const picture = part('image/png', 'not a text', { file: true });
    expect(readIncoming(message({ parts: [part('text/plain', ' '), picture] }))).toEqual({
      kind: 'reply',
      text: '',
    });
  });

  it('never opens a text file or a letter inside the letter', () => {
    const file = part('text/plain', 'the file', { file: true });
    const inside = part('message/rfc822', '', { parts: [part('text/plain', 'stop')] });
    expect(readIncoming(message({ parts: [file, inside] }))).toEqual({ kind: 'reply', text: '' });
  });

  it.each([
    ['no', 'no'],
    ['No thanks', 'no'],
    ['No, thank you!', 'no'],
    ['Stop', 'stop'],
    ['STOP.', 'stop'],
    ['Please remove me from your list', 'stop'],
    ['Hi John,\n\nUnsubscribe please\n\nBob Brown\nSunny Roofing', 'stop'],
    ["Don't email me again", 'stop'],
    ['do not contact us anymore', 'stop'],
    ['take me off this list', 'stop'],
    ['No, but what does it cost?', undefined],
    ['No\n\nHow much is the other one?', undefined],
    ['Stop by our office on Monday', undefined],
    ['Not interested at the moment', undefined],
    ['Nope, my nephew does it', undefined],
    ['Yes', undefined],
    ['', undefined],
  ])('reads «%s» as %s', (text, said) => {
    expect(plainOptOut(text)).toBe(said);
  });

  it('closes the address by the whole answer only, quoted letter aside', () => {
    expect(readIncoming(message({ text: `unsubscribe${QUOTE}` }))).toEqual({
      kind: 'stop',
      said: 'stop',
      text: 'unsubscribe',
    });
    // Mail programs send «unsubscribe» with an empty letter.
    expect(readIncoming(message({ headers: { subject: 'unsubscribe' }, text: '' }))).toMatchObject({
      kind: 'stop',
      said: 'stop',
    });
  });

  it('reads any text in linear time', () => {
    const hostile = [
      '<'.repeat(200_000),
      '<div><blockquote>'.repeat(12_000),
      `${' '.repeat(100_000)}x`,
      'on '.repeat(60_000),
      '>'.repeat(200_000),
      `${'please '.repeat(20_000)}stop`,
    ];
    const started = performance.now();
    for (const text of hostile) {
      readIncoming(message({ text }));
      readIncoming(message({ parts: [part('text/html', text)] }));
      readIncoming(message({ headers: { from: text, subject: text, 'content-type': text } }));
    }
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});
