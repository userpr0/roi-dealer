import { describe, expect, it } from 'vitest';
import { authorsLine, failureText, openLetterButton } from '@roi-dealer/command-center';
import type { LetterVariant, LetterVariants, VariantAnswer } from '@roi-dealer/database';
import { outreachLetterIdSchema, VARIANT_FAILURES } from '@roi-dealer/domain';
import { OWNER } from '../../support/domain.js';

/*
 * «Спросить другую AI» in words (D-109): the person reads which AI and which version wrote a
 * letter and what each press changed.
 */

const HAIKU: LetterVariant = {
  number: 1,
  author: { provider: 'anthropic', model: 'claude-haiku-5-5', taskVersion: 3 },
};
const GPT: LetterVariant = {
  number: 2,
  author: { provider: 'openai', model: 'gpt-5.4-mini', taskVersion: 3 },
};
const FLASH: LetterVariant = {
  number: 3,
  author: { provider: 'google', model: 'gemini-3.1-flash-lite', taskVersion: 3 },
};
const variants = (written: readonly LetterVariant[], current?: number): LetterVariants => ({
  written,
  ...(current === undefined ? {} : { current }),
  waiting: false,
  asks: Math.max(0, written.length - 1),
});

describe('who wrote a letter (D-109)', () => {
  it('names the model and the instruction, then every step of the change', () => {
    expect(authorsLine(variants([HAIKU], 1))).toBe('🤖 Написала Claude Haiku 5.5 · инструкция 3');
    expect(authorsLine(variants([HAIKU, GPT], 2))).toBe(
      '🤖 Было: Claude Haiku 5.5 → стало: GPT-5.4 mini · инструкция 3',
    );
    expect(authorsLine(variants([HAIKU, GPT, FLASH], 3))).toBe(
      '🤖 Было: Claude Haiku 5.5 → GPT-5.4 mini → стало: Gemini 3.1 Flash-Lite · инструкция 3',
    );
    expect(authorsLine(variants([HAIKU, GPT, FLASH], 1))).toBe(
      '🤖 Вариант 1 из 3: Claude Haiku 5.5 · инструкция 3',
    );
  });

  it('shows the version of each instruction when it changed between the variants', () => {
    const next: LetterVariant = {
      number: 2,
      author: { provider: 'openai', model: 'gpt-5.4-mini', taskVersion: 4 },
    };
    expect(authorsLine(variants([HAIKU, next], 2))).toBe(
      '🤖 Было: Claude Haiku 5.5 · инструкция 3 → стало: GPT-5.4 mini · инструкция 4',
    );
  });

  it('says nothing about a letter without a known author, and does not guess one', () => {
    expect(authorsLine(variants([]))).toBeUndefined();
    expect(authorsLine(variants([{ number: 1 }, GPT], 2))).toBe(
      '🤖 Было: модель не записана → стало: GPT-5.4 mini · инструкция 3',
    );
  });
});

describe('a press without a new variant (D-109)', () => {
  const answer: VariantAnswer = {
    id: 7,
    letterId: outreachLetterIdSchema.parse('0198f0aa-0000-7000-8000-000000000001'),
    kind: 'chain',
    companyCode: 'P-000007',
    askedBy: OWNER,
  };
  const text = (extra: Partial<VariantAnswer>) =>
    failureText({ ...answer, ...extra }, variants([HAIKU, GPT], 2));

  it('says why, that the letter is the same and what to do', () => {
    expect(text({ failure: 'no_model' })).toBe(
      [
        '🤖 P-000007: других моделей, которые сдали экзамен на письма, сейчас нет.',
        'Писали: Claude Haiku 5.5, GPT-5.4 mini.',
        'Не нравится ни один вариант — нажмите «🔄 Переписать» и назовите причину.',
      ].join('\n'),
    );
    expect(text({ failure: 'budget' })).toContain('лимит AI на сегодня исчерпан');
    expect(text({ failure: 'rejected', author: FLASH.author })).toContain(
      'Gemini 3.1 Flash-Lite написала письмо, но проверка его не приняла.',
    );
    expect(text({ failure: 'failed' })).toContain('модели сейчас не отвечают');
    for (const failure of VARIANT_FAILURES) expect(text({ failure })).toContain('P-000007');
  });

  it('opens the letter with a button Telegram keeps whole', () => {
    expect(openLetterButton(answer.letterId).length).toBeLessThanOrEqual(64);
  });
});
