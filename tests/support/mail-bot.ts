import {
  createCommandCenter,
  createMailboxNews,
  createOutreachOutcomesFlow,
  createSiteReviewsFlow,
  createOutreachRepliesFlow,
  ownerActor,
  type ChatMessage,
  type CommandCenter,
} from '@roi-dealer/command-center';
import type { InlineKeyboard } from '@roi-dealer/telegram';
import { startMailBench, type MailBench } from './mail-desk.js';
import { createCapturingLogger } from './logger.js';
import { ownerRouter, ROUTER_OWNER_ID } from './owner-router.js';

/*
 * The bot beside the mail desk of the worker (phase 44, step 2b-4): the owner's chat through the real
 * router, and the loop that tells the news of the mailboxes, run by hand.
 */

/** The seller of the letters: the owner, by their Telegram account. */
export const BOT_SELLER = ownerActor(ROUTER_OWNER_ID);

export type BotChat = ReturnType<typeof ownerRouter>;

export interface MailBot {
  readonly bench: MailBench;
  readonly center: CommandCenter;
  /** Everything the bot logged. */
  readonly records: ReturnType<typeof createCapturingLogger>['records'];
  chat(): BotChat;
  /** The worker marks that it runs, with the settings of our application at Google or without. */
  workerRuns(withGoogle: boolean): Promise<void>;
  /** The bot looks for news of the mailboxes: the messages it brought to the chat. */
  tell(): Promise<ChatMessage[]>;
  /** The next message of the bot does not reach Telegram. */
  failOnce(): void;
  close(): Promise<void>;
}

export async function startMailBot(startsAt: string): Promise<MailBot> {
  const bench = await startMailBench(startsAt, BOT_SELLER);
  const database = bench.db;
  const { logger, records } = createCapturingLogger('bot');
  const now = () => bench.time();
  const center = createCommandCenter({
    database,
    logger,
    deliverDigest: () => Promise.resolve(),
    now: () => bench.now(),
    resolveMx: bench.resolveMx,
  });
  const replies = createOutreachRepliesFlow({ database, now, seller: ownerActor });
  const reviews = createSiteReviewsFlow({ database, now, seller: ownerActor });
  const outcomes = createOutreachOutcomesFlow({
    database,
    now,
    seller: ownerActor,
    replies,
    reviews,
  });
  let told: ChatMessage[] = [];
  let fails = false;
  const news = createMailboxNews({
    database,
    logger,
    letterArrived: replies.letterArrived,
    afterAnswer: outcomes.afterAnswer,
    deliver(text: string, keyboard: InlineKeyboard = []) {
      if (fails) {
        fails = false;
        return Promise.reject(new Error('telegram is down'));
      }
      told.push({ text, keyboard });
      return Promise.resolve();
    },
    now: () => bench.now(),
  });
  return {
    bench,
    center,
    records,
    chat: () =>
      ownerRouter({
        logger,
        commands: center.commands,
        callbacks: center.callbacks,
        text: center.text,
      }),
    workerRuns: (withGoogle) =>
      database.services.beat({
        service: 'worker',
        version: 'abc1234',
        startedAt: bench.time(),
        at: bench.time(),
        setup: { mailboxes: withGoogle },
      }),
    async tell() {
      told = [];
      await news.runOnce();
      return told;
    },
    failOnce() {
      fails = true;
    },
    async close() {
      await center.stopDigest();
      await bench.close();
    },
  };
}

/** What the bot said last. */
export const said = (chat: BotChat): string => chat.last()?.text ?? '';

/** The words of all buttons of a message. */
export const labels = (message: { readonly keyboard?: InlineKeyboard | undefined } | undefined) =>
  (message?.keyboard ?? []).flat().map((button) => button.text);

/** Presses the button with these words: of the last message, or of the one given. */
export async function press(chat: BotChat, label: string, message?: ChatMessage): Promise<string> {
  await chat.press(
    chat.button(label, message === undefined ? undefined : { ...message, edited: false }),
  );
  return said(chat);
}
