import { createHash } from 'node:crypto';
import type {
  AddressViewOutcome,
  Database,
  LetterAddress,
  LetterText,
  TransactionScope,
} from '@roi-dealer/database';
import {
  approvalRoom,
  approveLetter,
  LETTER_PACE_SECONDS,
  lettersDay,
  lettersOpenAt,
  returnLetter,
  sendingSlot,
  timestampMs,
  toTimestamp,
  type Actor,
  type CompanyId,
  type OutreachLetter,
  type OutreachLetterId,
  type OutreachMailbox,
  type OutreachMailboxId,
  type Timestamp,
} from '@roi-dealer/domain';
import { checkMailDomain, type Doing, type ResolveMx } from '@roi-dealer/outreach';
import { formatKyivDay, formatKyivTime, kyivDate } from './kyiv-time.js';
import {
  deskState,
  deskWorks,
  isConnected,
  mailboxRooms,
  placesLeft,
  type DeskState,
} from './mail-desk-state.js';

/*
 * A letter leaves by one button (phase 44, step 2b-4; ADR-0031, option B, D-090): whether the system
 * sends it from a connected mailbox or its seller does by hand, what stops it, when it leaves, the
 * approval and taking it back. Shared by the queue of letters (`outreach-queue.ts`) and the answers to
 * clients (`outreach-replies.ts`). Only a person's press lets a letter out, and it holds for exactly the
 * text they read: a text that changed since then has another mark.
 */

const TEXT_MARK_LENGTH = 8;

/** The mark of a text for its button: a few letters, the same only for the same words. */
export const textMark = ({ subject = '', body }: Pick<LetterText, 'subject' | 'body'>): string =>
  createHash('sha256')
    .update(JSON.stringify([subject, body]))
    .digest('hex')
    .slice(0, TEXT_MARK_LENGTH);

/** Why connected mailboxes stand still, in words. */
const stoppedText = ({ stopped }: DeskState): string =>
  stopped ?? '⏸ У службы worker нет настроек Gmail: письма сейчас не уходят сами.';

/** How a letter to a new company leaves. */
export type LetterRoute =
  /** The system sends it from this mailbox; `ahead` letters leave before it. */
  | { readonly kind: 'desk'; readonly mailbox: OutreachMailbox; readonly ahead: number }
  /** Its mailbox has no place now: the letter waits in the queue. */
  | { readonly kind: 'wait'; readonly note: string }
  /** The seller sends it from Gmail; `note` — why the system does not. */
  | { readonly kind: 'hand'; readonly note?: string | undefined };

/**
 * Which way a letter goes now. A first letter leaves from the connected mailbox with the most room;
 * the later ones answer it, so they leave only from the mailbox it left from.
 */
export async function letterRoute(
  database: Database,
  letter: OutreachLetter,
  actor: Actor,
  at: Timestamp,
): Promise<LetterRoute> {
  const today = lettersDay(at);
  const later = (letter.step ?? 1) > 1;
  const first = later
    ? (await database.repositories.outreachLetters.listByCompany(letter.companyId)).find(
        (item) => item.step === 1 && item.sentAt !== undefined,
      )?.mailboxId
    : undefined;
  const all = await mailboxRooms(database, letter.seller, today, actor);
  const rooms = first === undefined ? all : all.filter(({ mailbox }) => mailbox.id === first);
  const connected = rooms.filter(({ mailbox }) => isConnected(mailbox));
  if (connected.length === 0) {
    const [own] = rooms;
    // The other mailboxes are connected: the person sees why this letter is still theirs to send.
    return later && own !== undefined && all.some(({ mailbox }) => isConnected(mailbox))
      ? {
          kind: 'hand',
          note: `✋ Первое письмо ушло с ${own.mailbox.code}, а он не подключён: ответьте в той же переписке сами.`,
        }
      : { kind: 'hand' };
  }
  const desk = await deskState(database);
  if (!deskWorks(desk)) {
    return {
      kind: 'hand',
      note: `${stoppedText(desk)} Пока письма можно отправлять руками.`,
    };
  }
  const working = connected.filter(({ mailbox }) => mailbox.status === 'active');
  let best: { mailbox: OutreachMailbox; room: number; ahead: number } | undefined;
  for (const { load, mailbox } of working) {
    const room = approvalRoom(load, at);
    if (room > (best?.room ?? 0)) best = { mailbox, room, ahead: load.approved };
  }
  if (best !== undefined) return { kind: 'desk', mailbox: best.mailbox, ahead: best.ahead };
  const byHand = rooms.some(
    (room) =>
      !isConnected(room.mailbox) && room.mailbox.status === 'active' && placesLeft(room) > 0,
  );
  if (byHand) return { kind: 'hand' };
  const codes = (working.length === 0 ? connected : working).map(({ mailbox }) => mailbox.code);
  return {
    kind: 'wait',
    note:
      working.length === 0
        ? `⏸ ${codes.join(', ')} на паузе: письмо подождёт в очереди. Снять паузу — /mailbox.`
        : `⛔ ${fullText(codes.join(', '), at)} Письмо подождёт в очереди.`,
  };
}

/** How an answer to a client leaves: by itself from the mailbox of the conversation, or by hand. */
export type AnswerRoute =
  | { readonly kind: 'desk'; readonly mailbox: OutreachMailbox }
  | { readonly kind: 'hand'; readonly note?: string | undefined };

/** An answer leaves from the mailbox that wrote to the company, at any hour, even from a paused one. */
export async function answerRoute(
  database: Database,
  mailboxId: OutreachMailboxId,
): Promise<AnswerRoute> {
  const mailbox = await database.repositories.outreachMailboxes.getById(mailboxId);
  if (mailbox === undefined || !isConnected(mailbox)) return { kind: 'hand' };
  const desk = await deskState(database);
  return deskWorks(desk)
    ? { kind: 'desk', mailbox }
    : { kind: 'hand', note: `${stoppedText(desk)} Пока отвечайте из Gmail.` };
}

/** The answer of a company that a person approved and that has not left yet. */
export async function leavingAnswer(
  { repositories }: Pick<Database, 'repositories'>,
  companyId: CompanyId,
): Promise<OutreachLetter | undefined> {
  const letters = await repositories.outreachLetters.listByCompany(companyId);
  return letters.find((letter) => letter.kind === 'answer' && letter.status === 'approved');
}

/** «M-01: лимит писем на сегодня занят.» */
export function fullText(code: string, at: Timestamp): string {
  const { day } = sendingSlot(at);
  const when = day === lettersDay(at) ? 'сегодня' : formatKyivDay(timestampMs(lettersOpenAt(day)));
  return `${code}: лимит писем на ${when} занят.`;
}

/** When a letter approved now leaves, for its seller; `ahead` letters go before it. */
export function leavesText(at: Timestamp, ahead: number): string {
  const waitMs = ahead * LETTER_PACE_SECONDS * 1_000;
  const now = sendingSlot(at);
  // The last letters of an evening may not fit before the companies close.
  const { day, open } = now.open
    ? sendingSlot(toTimestamp(new Date(timestampMs(at) + waitMs)))
    : now;
  if (open) {
    const minutes = Math.ceil(waitMs / 60_000);
    return minutes < 2
      ? 'уйдёт сейчас'
      : `уйдёт примерно через ${String(minutes)} мин: письма идут по одному`;
  }
  const from = timestampMs(lettersOpenAt(day));
  const when = kyivDate(from) === kyivDate(timestampMs(at)) ? 'сегодня' : formatKyivDay(from);
  return `уйдёт ${when} с ${formatKyivTime(from)} по Киеву, когда у компаний рабочий день`;
}

export interface AddressProblem {
  readonly outcome: Extract<AddressViewOutcome, 'no_address' | 'do_not_contact' | 'no_mail_server'>;
  readonly text: string;
  /** The same in the toast of a button. */
  readonly short: string;
}

/** Why nothing may go to a company's address, checked before anybody opens it or writes to it. */
export async function addressProblem(
  address: LetterAddress | undefined,
  resolveMx: ResolveMx,
): Promise<AddressProblem | undefined> {
  if (address?.email === undefined) {
    return {
      outcome: 'no_address',
      text: 'У компании нет делового адреса. Уберите письмо кнопкой «Не писать».',
      short: 'Нет адреса',
    };
  }
  if (address.refused) {
    return {
      outcome: 'do_not_contact',
      text: 'Адрес в списке «не писать»: эта почта просила нам не писать. Уберите письмо кнопкой «Не писать».',
      short: 'Не писать',
    };
  }
  if ((await checkMailDomain(address.email, resolveMx)) === 'no_mail_server') {
    return {
      outcome: 'no_mail_server',
      text: 'У домена этого адреса нет почтового сервера — письмо вернётся и навредит ящику. Уберите письмо кнопкой «Не писать».',
      short: 'Нет почтового сервера',
    };
  }
  return undefined;
}

/** What a person approved: this text of this letter, from this mailbox. */
export interface Approval {
  readonly letterId: OutreachLetterId;
  readonly version: number;
  readonly mailboxId: OutreachMailboxId;
  /** `textMark` of the text they read. */
  readonly mark: string;
}

/** The result of a press, in words; `done` when the letter changed. */
export interface Pressed {
  readonly done: boolean;
  readonly text: string;
}

const notDone = (text: string): Pressed => ({ done: false, text });

/**
 * «Отправить»: the letter waits for the worker, which sends exactly the text the person read. Runs
 * inside a command, whose result is kept: codes only.
 */
export async function approve(
  scope: TransactionScope,
  item: Approval,
  { actor, at }: Doing,
): Promise<Pressed> {
  const { companies, outreachLetters, outreachMailboxes } = scope.repositories;
  const letter = await outreachLetters.getById(item.letterId);
  const mailbox = await outreachMailboxes.getById(item.mailboxId);
  if (letter === undefined || mailbox === undefined) return notDone('Письма уже нет.');
  if (letter.status !== 'draft' || letter.version !== item.version) {
    return notDone('Письмо с тех пор изменилось. Откройте его снова.');
  }
  const text = await scope.outreach.letterText(letter.id, actor);
  if (text === undefined || textMark(text) !== item.mark) {
    return notDone('Текст письма с тех пор сменился. Прочитайте новый.');
  }
  const { code } = mailbox;
  if (!isConnected(mailbox)) return notDone(`${code} уже не подключён: /mailbox.`);
  const load = await scope.outreach.mailboxDay(mailbox.id, lettersDay(at), actor);
  if (letter.kind === 'chain') {
    if (mailbox.status !== 'active') return notDone(`⏸ ${code} на паузе: /mailbox.`);
    if (approvalRoom(load, at) === 0) return notDone(`⛔ ${fullText(code, at)}`);
  }
  await outreachLetters.update(approveLetter(letter, mailbox, { actor, at }), actor);
  const company = (await companies.getById(letter.companyId))?.code ?? '';
  return {
    done: true,
    text:
      letter.kind === 'chain'
        ? `✅ ${company}: ${leavesText(at, load.approved)}, с ${code}.`
        : `📤 ${company}: ответ уходит с ${code}. Напишу, когда уйдёт.`,
  };
}

/** «Вернуть»: an approved letter is a draft again, unless it is already on its way. */
export async function takeBack(
  scope: TransactionScope,
  letterId: OutreachLetterId,
  { actor, at }: Doing,
): Promise<Pressed> {
  const { outreachLetters } = scope.repositories;
  // Asked first: it holds the letter, so the worker cannot give it to Google meanwhile.
  const leaving = await scope.mailboxes.inFlight(letterId);
  const letter = await outreachLetters.getById(letterId);
  if (letter?.status === 'draft') return notDone('Письмо уже вернулось в черновики.');
  if (letter?.status !== 'approved') return notDone('Вернуть нельзя: письмо уже ушло.');
  if (leaving) return notDone('Вернуть нельзя: письмо уходит прямо сейчас.');
  await outreachLetters.update(returnLetter(letter, { actor, at }), actor);
  return { done: true, text: '↩️ Вернул: письмо не уйдёт, пока вы снова не нажмёте «Отправить».' };
}
