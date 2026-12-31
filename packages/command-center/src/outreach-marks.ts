import {
  EDIT_REASONS,
  type CompanyId,
  type CompanyStatus,
  type EditReason,
} from '@roi-dealer/domain';
import { callbackButton, type CallbackButton, type InlineKeyboard } from '@roi-dealer/telegram';

/*
 * What a seller marks on a company they wrote to, and the buttons of it: shared by the card of a
 * company (`outreach-outcomes.ts`), the draft of an answer (`outreach-replies.ts`), the queue of
 * letters and the reminders (`reply-reminders.ts`).
 */

/** Buttons: `oo:<action>:<company>:<version>`, `oo:<y|c>:<key>`. */
export const OUTREACH_OUTCOMES_PREFIX = 'oo';

/** What a seller marks, by the letter of its button. */
export const MARKS = {
  r: 'replied',
  a: 'answered',
  i: 'not_interested',
  s: 'stop',
  p: 'complaint',
  b: 'bounced',
} as const;
export type Mark = (typeof MARKS)[keyof typeof MARKS];

const MARK_BUTTONS: Readonly<Record<Mark, { readonly action: string; readonly label: string }>> = {
  replied: { action: 'r', label: '💬 Ответили' },
  answered: { action: 'a', label: '✅ Ответил клиенту' },
  not_interested: { action: 'i', label: '🙅 Не интересно' },
  stop: { action: 's', label: '🚫 Не пишите' },
  complaint: { action: 'p', label: '⚠️ Жалоба на спам' },
  bounced: { action: 'b', label: '↩️ Вернулось' },
};

/** The marks a company may get now; a client and a refusal get none. */
export const MARKS_OF: Readonly<Partial<Record<CompanyStatus, readonly Mark[]>>> = {
  contacted: ['replied', 'bounced', 'not_interested', 'stop', 'complaint'],
  replied: ['answered', 'not_interested', 'stop', 'complaint'],
  lost: ['replied', 'stop', 'complaint'],
};

/** A company as its card shows it: an older version of the card changes nothing. */
export interface MarkedCompany {
  readonly companyId: CompanyId;
  readonly version: number;
}

const targetOf = ({ companyId, version }: MarkedCompany): string =>
  `${String(companyId)}:${String(version)}`;

/** A mark's button; «Ответил клиенту» may carry the variant of the draft the person saw. */
export function markButton(mark: Mark, company: MarkedCompany, variant?: number): CallbackButton {
  const { action, label } = MARK_BUTTONS[mark];
  const shown = variant === undefined ? '' : `:${String(variant)}`;
  return callbackButton(
    label,
    `${OUTREACH_OUTCOMES_PREFIX}:${action}:${targetOf(company)}${shown}`,
  );
}

export const dealButton = (company: MarkedCompany): CallbackButton =>
  callbackButton('🤝 Договорились', `${OUTREACH_OUTCOMES_PREFIX}:d:${targetOf(company)}`);

/** Opens the company's card with everything it may get now. */
export const companyButton = (label: string, companyId: CompanyId): CallbackButton =>
  callbackButton(label, `${OUTREACH_OUTCOMES_PREFIX}:v:${String(companyId)}`);

/** «12 мин», «2 ч 10 мин», «3 дн.» */
export function waitText(minutes: number): string {
  if (minutes < 60) return `${String(minutes)} мин`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 48) return `${String(Math.floor(hours / 24))} дн.`;
  const rest = minutes % 60;
  return rest === 0 ? `${String(hours)} ч` : `${String(hours)} ч ${String(rest)} мин`;
}

/** A mailbox code paused because letters come back. */
export const bouncesPauseText = (code: string): string =>
  `⛔ ${code} на паузе: вернулось больше 2 % последних писем. Не отправляйте с него ничего и напишите Claude — разберём базу. Снимает паузу владелец: /mailbox resume ${code}.`;

/** How long a client waits, at a glance: `replyWait` of the domain sets the levels. */
export const WAIT_MARKS = { ok: '💬', nudge: '⏰', escalate: '🔴' } as const;

/** Why a person changed what an AI wrote: one button, a code, never text. */
export const EDIT_REASON_LABELS: Readonly<Record<EditReason, string>> = {
  facts: 'неверные факты',
  tone: 'не тот тон',
  language: 'язык, ошибки',
  generic: 'слишком общее',
  offer: 'предложение',
  length: 'длина',
  other: 'просто хочу иначе',
};

/** The reasons, two in a row, and «Отмена»: `data` makes the button of a reason. */
export function editReasonRows(
  data: (reason: EditReason) => string,
  cancel: string,
): InlineKeyboard {
  const buttons = EDIT_REASONS.map((reason) =>
    callbackButton(EDIT_REASON_LABELS[reason], data(reason)),
  );
  const rows: CallbackButton[][] = [];
  for (let index = 0; index < buttons.length; index += 2) {
    rows.push(buttons.slice(index, index + 2));
  }
  return [...rows, [callbackButton('Отмена', cancel)]];
}
