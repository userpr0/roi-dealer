import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { NewsReason } from '@roi-dealer/database';
import {
  AUTOMATION_CONTROL_ID,
  pauseSystem,
  resumeSystem,
  SEND_FAILURES,
  SIGN_IN_FAILURES,
  type MailNews,
  type OutreachLetter,
  type OutreachLetterId,
} from '@roi-dealer/domain';
import { OWNER, SYSTEM } from '../../support/domain.js';
import { BOT_SELLER, labels, startMailBot, type MailBot } from '../../support/mail-bot.js';
import type { Connected, MailBench } from '../../support/mail-desk.js';

/*
 * The news of the mailboxes in the bot (phase 44, step 2b-4): every code the worker leaves has words
 * for its seller and a button for what to do, each one is told once, and none is lost on the way.
 */

let bot: MailBot;
let bench: MailBench;
let box: Connected;
let letter: OutreachLetter;
let answerId: OutreachLetterId;
let code: string;

beforeAll(async () => {
  bot = await startMailBot('2027-01-05T15:00:00.000Z');
  bench = bot.bench;
  box = await bench.connected();
  letter = await bench.written('some-news', box);
  bench.answer(box, 'some-news', 'Sure, send it over.');
  await bench.look();
  ({ code } = await bench.companyNow(letter));
  const reply = await bench.db.outreachReplies.openReply(
    letter.companyId,
    BOT_SELLER,
    bench.time(),
  );
  answerId = reply?.letterId ?? expect.unreachable();
  await bot.tell();
});

afterAll(async () => {
  await bot.close();
});

beforeEach(async () => {
  expect(await bench.db.mailboxes.unshownNews(50, SYSTEM)).toEqual([]);
});

const add = (kind: MailNews, reason?: NewsReason, letterId?: OutreachLetterId): Promise<void> =>
  bench.db.mailboxes.addNews(
    { kind, mailboxId: box.mailbox.id, letterId, reason },
    SYSTEM,
    bench.time(),
  );
/** The words and the buttons of one piece of news. */
async function told(kind: MailNews, reason?: NewsReason, letterId?: OutreachLetterId) {
  await add(kind, reason, letterId);
  const messages = await bot.tell();
  expect(messages).toHaveLength(1);
  const [message] = messages;
  expect(message?.text).not.toContain('причина неясна');
  // Codes only: neither a company's name nor its address.
  expect(message?.text).not.toMatch(/@some-news|Sunny Roofing/);
  return { text: message?.text ?? '', buttons: labels(message) };
}

describe('every piece of news has its words and its next step', () => {
  it('when a mailbox was not connected', async () => {
    const texts = new Set<string>();
    for (const reason of SIGN_IN_FAILURES) {
      const { text, buttons } = await told('not_connected', reason);
      expect(text).toMatch(/^⚠️ M-01 не подключён: /);
      expect(buttons).toEqual(['🔗 Ещё раз']);
      texts.add(text);
    }
    expect(texts.size).toBe(SIGN_IN_FAILURES.length);
  });

  it('when a letter or an answer did not leave', async () => {
    const texts = new Set<string>();
    for (const reason of SEND_FAILURES) {
      const chain = await told('not_sent', reason, letter.id);
      expect(chain.text).toContain(`⚠️ ${code}: письмо не ушло — `);
      expect(chain.text).toContain('Оно снова в черновиках.');
      expect(chain.buttons).toEqual(['✉️ Открыть письмо']);
      const answer = await told('not_sent', reason, answerId);
      expect(answer.text).toContain(code);
      expect(answer.buttons).toEqual(
        reason === 'returned' ? [`💬 ${code}`] : ['📄 Черновик ответа', `💬 ${code}`],
      );
      texts.add(chain.text).add(answer.text);
    }
    expect(texts.size).toBe(2 * SEND_FAILURES.length);
  });

  it('when a mailbox works, stops, or something else came into it', async () => {
    const cases: Record<
      Exclude<MailNews, 'sign_in' | 'not_connected' | 'not_sent' | 'answer_sent' | 'reply'>,
      { reasons?: readonly NewsReason[]; words: string; button?: string }
    > = {
      connected: { words: '✅ M-01 подключён.', button: '▶️ Следующее дело' },
      disconnected: {
        reasons: ['google', 'secret'],
        words: '🔌 M-01 отключился: ',
        button: '🔗 Подключить M-01',
      },
      auto_reply: {
        words: `🤖 ${code}: пришло письмо, похожее на автоответ.`,
        button: `💬 ${code}`,
      },
      stop: { words: `🚫 ${code} просит не писать. Адрес удалён` },
      client: { words: `📨 ${code} написала снова`, button: `💬 ${code}` },
      paused: { reasons: ['bounces'], words: 'M-01', button: '📫 Ящики' },
    };
    for (const [kind, { reasons = [undefined], words, button }] of Object.entries(cases)) {
      for (const reason of reasons) {
        const { text, buttons } = await told(kind as MailNews, reason, letter.id);
        expect(text).toContain(words);
        expect(buttons).toEqual(button === undefined ? [] : [button]);
      }
    }
  });
});

describe('each one is told once', () => {
  it('and waits for its turn when Telegram did not take it', async () => {
    await add('stop', undefined, letter.id);
    bot.failOnce();
    await expect(bot.tell()).rejects.toThrow('telegram is down');
    expect(await bench.db.mailboxes.unshownNews(50, SYSTEM)).toHaveLength(1);
    expect(await bot.tell()).toHaveLength(1);
    expect(await bot.tell()).toEqual([]);
  });

  it('and stands still with everything else under the kill switch', async () => {
    const { systemControls } = bench.db.repositories;
    const change = async (paused: boolean): Promise<void> => {
      const control = (await systemControls.getById(AUTOMATION_CONTROL_ID)) ?? expect.unreachable();
      const doing = { actor: OWNER, at: bench.time() };
      await systemControls.update(
        paused ? pauseSystem(control, 'a check', doing) : resumeSystem(control, doing),
        OWNER,
      );
    };
    await add('connected');
    await change(true);
    expect(await bot.tell()).toEqual([]);
    await change(false);
    expect(await bot.tell()).toHaveLength(1);
  });

  it('and is dropped when nobody needs it any more', async () => {
    // The link is gone, the answer is not awaited: only the marks are left.
    await add('sign_in');
    await bench.db.transaction((scope) =>
      scope.outreachVariants.stopAsking(answerId, BOT_SELLER, bench.time()),
    );
    expect(await bot.tell()).toEqual([]);
    expect(await bench.db.mailboxes.unshownNews(50, SYSTEM)).toEqual([]);
  });
});
