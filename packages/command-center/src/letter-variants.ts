import { modelName } from '@roi-dealer/ai-runtime';
import type { Database, LetterVariant, LetterVariants, VariantAnswer } from '@roi-dealer/database';
import {
  assertAutomationRunning,
  DomainError,
  toTimestamp,
  type Actor,
  type OutreachLetterId,
} from '@roi-dealer/domain';
import { agentModuleKey, moduleOf, moduleStateOf } from '@roi-dealer/modules';
import type { Logger } from '@roi-dealer/observability';
import { callbackButton, type InlineKeyboard } from '@roi-dealer/telegram';
import { createBotLoop } from './bot-loop.js';
import { loadAutomationControl } from './kill-switch.js';

/*
 * «Спросить другую AI» in words (D-109): who wrote a letter, what changed with each press, and the
 * loop that brings the finished variant to the person who asked. The worker writes the variant; the
 * buttons live in the seller's queue (`outreach-queue.ts`).
 */

/** Delivers answers as the system; the card itself is read as the person who asked. */
const LETTER_ANSWERS: Actor = { type: 'system', id: 'letter-answers' };
const ANSWERS_INTERVAL_MS = 5_000;
const ANSWERS_BATCH = 10;

const instructionOf = ({ author }: LetterVariant): string =>
  author === undefined ? '' : ` · инструкция ${String(author.taskVersion)}`;

/** «Claude Haiku 5.5», as people know the model. */
export function variantName({ author }: LetterVariant): string {
  return author === undefined ? 'модель не записана' : modelName(author.model);
}

/** «Claude Haiku 5.5 · инструкция 3». */
export const variantLabel = (variant: LetterVariant): string =>
  `${variantName(variant)}${instructionOf(variant)}`;

/**
 * Who wrote the text of a letter and what it replaced: «Было: … → стало: …», every step in order.
 * `undefined` when no author is known.
 */
export function authorsLine({
  written,
  current,
}: Pick<LetterVariants, 'written' | 'current'>): string | undefined {
  const now = written.find((variant) => variant.number === current);
  if (now === undefined) return undefined;
  if (written.length === 1) return `🤖 Написала ${variantLabel(now)}`;
  if (now !== written.at(-1)) {
    return `🤖 Вариант ${String(now.number)} из ${String(written.length)}: ${variantLabel(now)}`;
  }
  const before = written.filter((variant) => variant !== now);
  // The instruction is named once while it is the same for every variant.
  const same = before.every((variant) => instructionOf(variant) === instructionOf(now));
  const names = before.map(same ? variantName : variantLabel);
  return `🤖 Было: ${names.join(' → ')} → стало: ${variantLabel(now)}`;
}

/** Why an agent would not answer a press now, before anybody waits for it. */
export async function agentStopped(
  { repositories, modules }: Pick<Database, 'repositories' | 'modules'>,
  agent: string,
): Promise<string | undefined> {
  if ((await loadAutomationControl(repositories)).status === 'paused') {
    return '⏸ Автоматика на паузе, AI сейчас не пишет. Включить — /resume.';
  }
  const key = agentModuleKey(agent);
  if (moduleStateOf(await modules.control(key)) === 'on') return undefined;
  return `⏸ Агент «${moduleOf(key)?.name ?? agent}» выключен. Включить — /modules.`;
}

/** Why a press brought no new variant, and what the person can do. */
export function failureText(answer: VariantAnswer, variants: LetterVariants): string {
  const who = answer.author === undefined ? 'Другая AI' : modelName(answer.author.model);
  const code = answer.companyCode;
  switch (answer.failure) {
    case 'no_model':
      return [
        `🤖 ${code}: других моделей, которые сдали экзамен на письма, сейчас нет.`,
        `Писали: ${variants.written.map(variantName).join(', ')}.`,
        'Не нравится ни один вариант — нажмите «🔄 Переписать» и назовите причину.',
      ].join('\n');
    case 'budget':
      return `🤖 ${code}: лимит AI на сегодня исчерпан. Письмо прежнее, попытка не потрачена — спросите завтра.`;
    case 'rejected':
      return `🤖 ${code}: ${who} написала письмо, но проверка его не приняла. Письмо прежнее — можно спросить следующую модель.`;
    case 'failed':
    case 'closed':
    case 'refusal':
    case undefined:
      // Only an answer to a client can be a refusal: it has its own words (`outreach-replies.ts`).
      return `🤖 ${code}: модели сейчас не отвечают. Письмо прежнее, попытка не потрачена — спросите ещё раз через несколько минут.`;
  }
}

/** A message of the bot with its buttons. */
export interface ChatMessage {
  readonly text: string;
  readonly keyboard: InlineKeyboard;
}

export interface LetterAnswersOptions {
  readonly database: Database;
  readonly logger: Logger;
  /** The letter as its seller sees it in /queue, with its buttons. */
  readonly letterCard: (seller: Actor, letterId: OutreachLetterId) => Promise<ChatMessage>;
  /** The button that opens the letter from a message without its text. */
  readonly openButton: (letterId: OutreachLetterId) => string;
  /** What a press on an answer to a client brought (step 2b-3c). */
  readonly answerMessages: (answer: VariantAnswer) => Promise<readonly ChatMessage[]>;
  /** Sends to the person who asked — the owner until phase 40; must throw when it fails. */
  readonly deliver: (text: string, keyboard?: InlineKeyboard) => Promise<void>;
  readonly intervalMs?: number | undefined;
  readonly now?: (() => number) | undefined;
}

export interface LetterAnswers {
  start(): void;
  /** Sends every finished answer not shown yet; returns how many were sent. */
  runOnce(): Promise<number>;
  stop(): Promise<void>;
}

/**
 * Brings the answers of «Спросить другую AI» (D-109): each one once, inside an idempotent command
 * that keeps only the time of sending, so a failed delivery is tried again and the letter's words
 * are stored nowhere else. The kill switch stops it like every automation.
 */
export function createLetterAnswers(options: LetterAnswersOptions): LetterAnswers {
  const { database, logger } = options;
  const now = options.now ?? Date.now;

  /** The new letter as in the queue, the draft of an answer, or why there is none. */
  async function messagesOf(answer: VariantAnswer): Promise<readonly ChatMessage[]> {
    if (answer.kind === 'answer') return options.answerMessages(answer);
    if (answer.failure === undefined)
      return [await options.letterCard(answer.askedBy, answer.letterId)];
    const variants = await database.outreachVariants.of(answer.letterId, answer.askedBy);
    const open = callbackButton('✉️ Открыть письмо', options.openButton(answer.letterId));
    return [{ text: failureText(answer, variants), keyboard: [[open]] }];
  }

  async function send(answer: VariantAnswer): Promise<boolean> {
    const messages = await messagesOf(answer);
    const key = `letter-answer-${String(answer.id)}`;
    const { outcome } = await database.command(
      { name: 'outreach.letter_answer', idempotencyKey: key, correlationId: key },
      async (scope) => {
        const sentAt = toTimestamp(new Date(now()));
        for (const message of messages) await options.deliver(message.text, message.keyboard);
        await scope.outreachVariants.markShown(answer.id, LETTER_ANSWERS, sentAt);
        return { sentAt };
      },
    );
    return outcome === 'executed';
  }

  async function runOnce(): Promise<number> {
    try {
      assertAutomationRunning(await loadAutomationControl(database.repositories));
    } catch (error) {
      if (error instanceof DomainError && error.code === 'automation_paused') return 0;
      throw error;
    }
    let sent = 0;
    for (const answer of await database.outreachVariants.unshown(ANSWERS_BATCH, LETTER_ANSWERS)) {
      if (await send(answer)) sent += 1;
    }
    if (sent > 0) logger.info('letter variants shown', { sent });
    return sent;
  }

  const loop = createBotLoop({
    logger,
    intervalMs: options.intervalMs ?? ANSWERS_INTERVAL_MS,
    run: runOnce,
    failure: 'letter variants not shown',
  });
  return { ...loop, runOnce };
}
