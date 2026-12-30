import { describe, expect, it } from 'vitest';
import { answersLines, outreachText } from '@roi-dealer/command-center';
import {
  OUTREACH_CUTS,
  type AnswerKind,
  type Database,
  type MailboxDay,
  type OutreachCut,
  type OutreachCutRow,
  type OutreachNumbers,
} from '@roi-dealer/database';
import {
  COMPANY_STATUSES,
  OUTREACH_AREAS,
  OUTREACH_NICHES,
  toTimestamp,
  type OutreachMailbox,
} from '@roi-dealer/domain';
import { MEMBER, OWNER } from '../../support/domain.js';

const NOW = Date.parse('2027-12-20T15:00:00.000Z');
/** Telegram refuses a longer message, and the owner would get no numbers at all. */
const MESSAGE_LIMIT = 4_096;
const MANY = 999_999;

const numbers: OutreachNumbers = {
  sent: [MANY, MANY, MANY],
  answers: MANY,
  returned: MANY,
  replied: MANY,
  interested: MANY,
  deals: MANY,
  complaints: MANY,
};

/** More groups in every cut than the message has room for. */
const KEYS: Readonly<Record<OutreachCut, readonly string[]>> = {
  niche: [
    ...OUTREACH_NICHES.map((niche) => niche.key),
    'a-new-niche-1',
    'a-new-niche-2',
    'n3',
    'n4',
  ],
  area: [...OUTREACH_AREAS.map((area) => area.key), 'a-new-area-1', 'a-new-area-2'],
  template: Array.from({ length: 12 }, (_, index) => `write-outreach@${String(index + 100)}`),
  mailbox: Array.from({ length: 40 }, (_, index) => `M-${String(index + 10_000)}`),
  seller: ['owner:owner', ...Array.from({ length: 40 }, (_, index) => `member:m-${String(index)}`)],
};

const cuts: OutreachCutRow[] = OUTREACH_CUTS.flatMap((cut) =>
  KEYS[cut].map((key) => ({
    cut,
    key,
    written: MANY,
    replied: 123_456,
    interested: MANY,
    deals: MANY,
  })),
);

function mailbox(index: number): OutreachMailbox {
  return {
    id: `mailbox-${String(index)}`,
    code: `M-${String(index + 10_000)}`,
    seller: MEMBER,
    status: index % 2 === 0 ? 'active' : 'paused',
    ...(index % 2 === 0 ? {} : { pauseReason: 'bounces' }),
  } as unknown as OutreachMailbox;
}

const ANSWERS: readonly AnswerKind[] = [
  'question',
  'interested',
  'later',
  'other',
  'not_interested',
  'stop',
  'complaint',
  'auto_reply',
];

/** A system far bigger than ours: 40 mailboxes, 100 companies waiting, every alarm on. */
const database = {
  repositories: {
    outreachMailboxes: {
      listAll: () => Promise.resolve(Array.from({ length: 40 }, (_, index) => mailbox(index))),
    },
  },
  companies: {
    counts: () =>
      Promise.resolve(
        COMPANY_STATUSES.map((status) => ({
          niche: 'roofing',
          area: 'tampa-fl',
          status,
          count: MANY,
        })),
      ),
  },
  outreach: {
    mailboxDay: (): Promise<MailboxDay> =>
      Promise.resolve({ firstSentOn: '2027-01-05' as never, sentToday: 30, approved: 0 }),
    replyStats: () =>
      Promise.resolve(
        KEYS.niche.slice(0, 3).flatMap((niche) =>
          KEYS.template.slice(0, 2).map((template) => ({
            niche,
            template,
            finished: MANY,
            replied: 1,
          })),
        ),
      ),
  },
  outreachResults: {
    numbers: () => Promise.resolve(numbers),
    answerKinds: () => Promise.resolve(ANSWERS.map((kind) => ({ kind, companies: MANY }))),
    conversations: () =>
      Promise.resolve(
        Array.from({ length: 100 }, (_, index) => ({
          companyCode: `B-${String(index + 10_000)}`,
          answeredAt: toTimestamp(new Date(NOW - 40 * 86_400_000)),
        })),
      ),
    cuts: () => Promise.resolve(cuts),
    bookingReasons: () =>
      Promise.resolve({
        booking: { finished: 80_000, replied: 3_000 },
        usual: { finished: 80_000, replied: 3_000 },
      }),
    introResults: () =>
      Promise.resolve([
        { variant: 'fixed', written: MANY, deals: MANY, moneyCents: 99_999_999 },
        { variant: 'pay_what_you_want', written: MANY, deals: MANY, moneyCents: 99_999_999 },
      ]),
  },
  workStats: {
    waits: () =>
      Promise.resolve(
        Array.from({ length: 3 }, () => ({ day: '2027-12-20', minutes: MANY, open: false })),
      ),
  },
} as unknown as Database;

describe('the letters in numbers (phase 44, step 2b-3b)', () => {
  it('fits one message of Telegram however large the letters grow', async () => {
    const text = await outreachText(database, OWNER, NOW);
    expect(text.length).toBeLessThanOrEqual(MESSAGE_LIMIT);
    // Every part is still there: numbers, waiting, mailboxes, five cuts, two tests, alarms.
    for (const part of [
      'За 7 дней',
      'что отвечают: спрашивают 999999 · ',
      '⏱ за час ответили 0 из 3, обычно через ',
      'За всё время',
      'Ждут ответа 100',
      '📫 Ящики:',
      'и ещё 32',
      'Ниши:',
      'Районы:',
      'Версии письма:',
      'Продавцы:',
      '🔔 Мало ответов',
      'Повод письма',
      'Первая работа — две цены',
    ]) {
      expect(text).toContain(part);
    }
  });

  it('says what companies answer and how fast we do, and nothing while nobody wrote', () => {
    expect(answersLines([], { total: 0, inTime: 0 })).toEqual([]);
    expect(
      answersLines(
        [
          { kind: 'question', companies: 5 },
          { kind: 'not_interested', companies: 2 },
          { kind: 'auto_reply', companies: 1 },
        ],
        { total: 7, inTime: 5, medianMinutes: 38 },
      ),
    ).toEqual([
      '  что отвечают: спрашивают 5 · отказ 2 · автоответ 1',
      '  ⏱ за час ответили 5 из 7, обычно через 38 мин',
    ]);
    // Clients wait and nobody has answered yet: no usual time to name.
    expect(answersLines([], { total: 1, inTime: 0 })).toEqual(['  ⏱ за час ответили 0 из 1']);
  });
});
