/*
 * A letter as mail servers read it (RFC 5322, 2045–2047): plain UTF-8 text, no pictures, no tracking,
 * nothing a person would not send from Gmail by hand. Gmail adds the date and the Message-ID.
 */

export interface OutgoingMessage {
  readonly from: { readonly name: string; readonly address: string };
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  /** The Message-ID this one answers, and the ones before it. */
  readonly answers?:
    { readonly messageId: string; readonly references?: string | undefined } | undefined;
}

const PRINTABLE = /^[\x20-\x7e]*$/;
/** RFC 2047: a line with an encoded word is at most 76 characters long, with the header's name. */
const ENCODED_WORD_BYTES = 39;
/** RFC 2045: a line of quoted-printable is at most 76 characters long. */
const LINE_CHARACTERS = 75;

/** A header holds one line: a value with a line break could add headers of its own. */
function oneLine(value: string): string {
  // eslint-disable-next-line no-control-regex -- control characters are what it removes
  return value.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
}

/** Text of a header: as it is in ASCII, otherwise in encoded words. */
function headerText(value: string): string {
  const text = oneLine(value);
  if (PRINTABLE.test(text)) return text;
  const words: string[] = [];
  let word = '';
  for (const character of text) {
    if (Buffer.byteLength(word + character) > ENCODED_WORD_BYTES) {
      words.push(word);
      word = '';
    }
    word += character;
  }
  words.push(word);
  return words.map((part) => `=?UTF-8?B?${Buffer.from(part).toString('base64')}?=`).join('\r\n ');
}

function person({ name, address }: OutgoingMessage['from']): string {
  const words = oneLine(name);
  if (words === '') return `<${oneLine(address)}>`;
  const written = PRINTABLE.test(words)
    ? `"${words.replace(/["\\]/g, '\\$&')}"`
    : headerText(words);
  return `${written} <${oneLine(address)}>`;
}

/** Quoted-printable: long lines stay whole for the reader, whatever server they pass. */
function quotedPrintable(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      const pieces: string[] = [];
      const bytes = Buffer.from(line);
      for (const [index, byte] of bytes.entries()) {
        const last = index === bytes.length - 1;
        const plain =
          byte !== 0x3d &&
          ((byte > 0x20 && byte < 0x7f) || ((byte === 0x20 || byte === 0x09) && !last));
        pieces.push(
          plain
            ? String.fromCharCode(byte)
            : `=${byte.toString(16).toUpperCase().padStart(2, '0')}`,
        );
      }
      const lines: string[] = [];
      let current = '';
      for (const piece of pieces) {
        if (current.length + piece.length > LINE_CHARACTERS) {
          lines.push(`${current}=`);
          current = '';
        }
        current += piece;
      }
      return [...lines, current].join('\r\n');
    })
    .join('\r\n');
}

/** The whole message in base64url, as the Gmail API takes it. */
export function rawMessage(message: OutgoingMessage): string {
  const { answers } = message;
  const references = [answers?.references, answers?.messageId]
    .filter((value) => value !== undefined)
    .map(oneLine)
    .join(' ');
  const lines = [
    `From: ${person(message.from)}`,
    `To: <${oneLine(message.to)}>`,
    `Subject: ${headerText(message.subject)}`,
    ...(answers === undefined
      ? []
      : [
          `In-Reply-To: ${oneLine(answers.messageId)}`,
          // A long thread: every id on a line of its own keeps the lines short.
          `References: ${references.split(/\s+/).join('\r\n ')}`,
        ]),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: quoted-printable',
    '',
    quotedPrintable(message.text),
  ];
  return Buffer.from(lines.join('\r\n')).toString('base64url');
}
