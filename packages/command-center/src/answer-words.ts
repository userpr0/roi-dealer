import type { OutreachSenderProfile } from '@roi-dealer/domain';

/*
 * The seller's own words to a client (phase 44, step 2b-4): a plain message in the chat becomes the
 * text of the answer. The bot adds the signature itself, so a pasted one goes away. Nothing here
 * judges the words: the person answers for them and reads the whole letter once more before it leaves.
 */

/** A longer answer is a file, not a letter; the store keeps 5 000 characters. */
export const MAX_OWN_ANSWER = 3_000;
const CYRILLIC = /\p{Script=Cyrillic}/u;
const LATIN = /\p{Script=Latin}/u;

/** The words without the signature the bot puts below them. */
function withoutSignature(text: string, sender: OutreachSenderProfile | undefined): string {
  const lines = text.replace(/\r\n?/g, '\n').trim().split('\n');
  if (sender === undefined) return lines.join('\n').trim();
  const signed = new Set(
    [sender.name, `${sender.role}, ${sender.company}`, sender.site, sender.postalAddress].map(
      (line) => line?.trim().toLowerCase(),
    ),
  );
  while (lines.length > 1) {
    const last = lines.at(-1)?.trim().toLowerCase() ?? '';
    if (last !== '' && !signed.has(last)) break;
    lines.pop();
  }
  return lines.join('\n').trim();
}

/** The text of an answer in the seller's words, or what to fix. */
export function ownAnswer(
  text: string,
  sender: OutreachSenderProfile | undefined,
): { readonly body: string } | { readonly issue: string } {
  const body = withoutSignature(text, sender);
  if (!LATIN.test(body))
    return { issue: 'Клиент читает по-английски: пришлите ответ на английском.' };
  if (CYRILLIC.test(body)) {
    return { issue: 'В ответе есть русские буквы. Уберите их и пришлите ответ целиком ещё раз.' };
  }
  if (body.length > MAX_OWN_ANSWER) {
    return {
      issue: `Ответ слишком длинный: ${String(body.length)} знаков, можно до ${String(MAX_OWN_ANSWER)}. Сократите и пришлите ещё раз.`,
    };
  }
  return { body };
}
