import { describe, expect, it, vi } from 'vitest';
import {
  callbackButton,
  copyButtons,
  linkButton,
  createOwnerCommandRouter,
  createOwnerNotifier,
  parseCommand,
  toBotCommands,
  type BotCommandDefinition,
  type CallbackContext,
  type CallbackHandlerDefinition,
  type RejectedAttempt,
  type TelegramUpdate,
  type PhotoContext,
  type TextContext,
} from '@roi-dealer/telegram';
import { createCapturingLogger } from '../../support/logger.js';

const OWNER = 1001;

function update(text: string | undefined, fromId = OWNER, chatType = 'private'): TelegramUpdate {
  return {
    update_id: 55,
    message: {
      message_id: 1,
      date: 0,
      chat: { id: chatType === 'private' ? fromId : -1, type: chatType },
      from: { id: fromId, is_bot: false, first_name: 'User' },
      ...(text === undefined ? {} : { text }),
    },
  };
}

function press(
  data: string | undefined,
  { fromId = OWNER, chatType = 'private', withMessage = true } = {},
): TelegramUpdate {
  return {
    update_id: 56,
    callback_query: {
      id: '4382bfdwdsb323b2d9',
      from: { id: fromId, is_bot: false, first_name: 'User' },
      ...(withMessage
        ? {
            message: {
              message_id: 7,
              date: 0,
              chat: { id: chatType === 'private' ? fromId : -1, type: chatType },
            },
          }
        : {}),
      ...(data === undefined ? {} : { data }),
    },
  };
}

function setup(
  commands?: BotCommandDefinition[],
  callbacks?: CallbackHandlerDefinition[],
  text?: (context: TextContext) => Promise<boolean>,
) {
  const { logger, records } = createCapturingLogger('bot');
  const sendMessage = vi.fn<(params: { chatId: number; text: string }) => Promise<void>>(() =>
    Promise.resolve(),
  );
  const editMessageText = vi.fn<
    (params: { chatId: number; messageId: number; text: string }) => Promise<void>
  >(() => Promise.resolve());
  const answerCallbackQuery = vi.fn<
    (params: { callbackQueryId: string; text?: string | undefined }) => Promise<void>
  >(() => Promise.resolve());
  const status = vi.fn(async (context: { reply(text: string): Promise<void> }) => {
    await context.reply('status ok');
  });
  const confirm = vi.fn(async (context: CallbackContext) => {
    await context.edit(`confirmed ${context.data}`);
  });
  const onRejected = vi.fn<(attempt: RejectedAttempt) => Promise<void>>(() => Promise.resolve());
  const router = createOwnerCommandRouter({
    ownerUserId: OWNER,
    commands: commands ?? [{ name: 'status', description: 'Status', handler: status }],
    callbacks: callbacks ?? [{ prefix: 'ap', handler: confirm }],
    client: { sendMessage, editMessageText, answerCallbackQuery },
    ...(text === undefined ? {} : { text: { handler: text } }),
    logger,
    botUsername: 'roi_bot',
    unknownCommandReply: 'unknown',
    failureReply: 'failed',
    unknownCallbackReply: 'outdated',
    onRejected,
  });
  return {
    router,
    sendMessage,
    editMessageText,
    answerCallbackQuery,
    status,
    confirm,
    onRejected,
    records,
  };
}

describe('parseCommand', () => {
  it.each([
    ['/status', { name: 'status', args: '' }],
    ['/Status extra  args ', { name: 'status', args: 'extra  args' }],
    ['/status@roi_bot', { name: 'status', args: '' }],
    ['/status@ROI_BOT now', { name: 'status', args: 'now' }],
  ])('parses %j', (text, expected) => {
    expect(parseCommand(text, 'roi_bot')).toEqual(expected);
  });

  it.each(['status', 'hello /status', '/', '/status@other_bot', ''])('ignores %j', (text) => {
    expect(parseCommand(text, 'roi_bot')).toBeUndefined();
  });
});

describe('createOwnerCommandRouter', () => {
  it('runs the command for the owner and replies in the same chat', async () => {
    const { router, sendMessage, status } = setup();

    await router(update('/status'));

    expect(status).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledWith({ chatId: OWNER, text: 'status ok' });
  });

  it('drops messages from other users without replying and logs only their id', async () => {
    const { router, sendMessage, status, records } = setup();

    await router(update('/status secret words', 666));

    expect(status).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(records).toContainEqual(
      expect.objectContaining({
        message: 'telegram message rejected: sender is not the owner',
        user_id: 666,
        correlation_id: 'tg-update-55',
      }),
    );
    expect(JSON.stringify(records)).not.toContain('secret words');
  });

  it('ignores the owner in group chats', async () => {
    const { router, sendMessage } = setup();
    await router(update('/status', OWNER, 'group'));
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('ignores updates without text', async () => {
    const { router, sendMessage } = setup();
    await router(update(undefined));
    await router({ update_id: 1 });
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('answers plain text and unknown commands with a hint', async () => {
    const { router, sendMessage } = setup();

    await router(update('hello'));
    await router(update('/deploy'));

    expect(sendMessage.mock.calls.map(([params]) => params.text)).toEqual(['unknown', 'unknown']);
  });

  it('replies with a generic failure and logs the error when a handler throws', async () => {
    const { router, sendMessage, records } = setup([
      {
        name: 'status',
        description: 'Status',
        handler: () => Promise.reject(new Error('database unavailable')),
      },
    ]);

    await router(update('/status'));

    expect(sendMessage).toHaveBeenCalledWith({ chatId: OWNER, text: 'failed' });
    expect(records).toContainEqual(
      expect.objectContaining({
        level: 'error',
        message: 'telegram command failed',
        command: 'status',
      }),
    );
  });

  it('passes the update id to the command for correlation', async () => {
    const handler = vi.fn((context: { updateId: number }) => {
      expect(context.updateId).toBe(55);
      return Promise.resolve();
    });
    const { router } = setup([{ name: 'status', description: 'Status', handler }]);
    await router(update('/status'));
    expect(handler).toHaveBeenCalledOnce();
  });

  it('exposes commands for the Telegram menu', () => {
    expect(
      toBotCommands([{ name: 'status', description: 'Status', handler: () => Promise.resolve() }]),
    ).toEqual([{ command: 'status', description: 'Status' }]);
  });
});

describe('plain messages of the owner (step 2b-3c)', () => {
  const WORDS = 'Yes please, send me the review';

  it('gives them to the text handler and never logs their words', async () => {
    const handler = vi.fn(async (context: TextContext) => {
      await context.reply(`took ${String(context.text.length)} characters`);
      return true;
    });
    const { router, sendMessage, records } = setup(undefined, undefined, handler);

    await router(update(WORDS));

    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0]?.[0]).toMatchObject({
      chatId: OWNER,
      userId: OWNER,
      updateId: 55,
      text: WORDS,
    });
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({
      chatId: OWNER,
      text: `took ${String(WORDS.length)} characters`,
    });
    expect(JSON.stringify(records)).not.toContain('review');
  });

  it('answers with the hint when nobody waits for a text', async () => {
    const { router, sendMessage } = setup(undefined, undefined, () => Promise.resolve(false));
    await router(update('hello'));
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ chatId: OWNER, text: 'unknown' });
  });

  it('keeps commands, strangers and groups away from the handler', async () => {
    const handler = vi.fn(() => Promise.resolve(true));
    const { router, sendMessage, status } = setup(undefined, undefined, handler);

    await router(update('/status'));
    await router(update('/deploy'));
    await router(update(WORDS, 666));
    await router(update(WORDS, OWNER, 'group'));

    expect(handler).not.toHaveBeenCalled();
    expect(status).toHaveBeenCalledOnce();
    expect(sendMessage.mock.calls.map(([params]) => params.text)).toEqual(['status ok', 'unknown']);
  });

  it('replies with a generic failure when the handler throws', async () => {
    const { router, sendMessage, records } = setup(undefined, undefined, () =>
      Promise.reject(new Error('database unavailable')),
    );
    await router(update(WORDS));
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith({ chatId: OWNER, text: 'failed' });
    expect(records).toContainEqual(
      expect.objectContaining({ level: 'error', message: 'telegram text failed' }),
    );
    expect(JSON.stringify(records)).not.toContain('review');
  });
});

describe('createOwnerCommandRouter with inline buttons', () => {
  it('routes the owner press by prefix, edits the message and answers once', async () => {
    const { router, confirm, editMessageText, answerCallbackQuery, records } = setup();

    await router(press('ap:ya:0190c5a6'));

    expect(confirm).toHaveBeenCalledOnce();
    const [context] = confirm.mock.calls[0] ?? [];
    expect(context).toMatchObject({
      chatId: OWNER,
      messageId: 7,
      userId: OWNER,
      updateId: 56,
      callbackQueryId: '4382bfdwdsb323b2d9',
      data: 'ya:0190c5a6',
    });
    expect(editMessageText).toHaveBeenCalledWith({
      chatId: OWNER,
      messageId: 7,
      text: 'confirmed ya:0190c5a6',
    });
    expect(answerCallbackQuery).toHaveBeenCalledExactlyOnceWith({
      callbackQueryId: '4382bfdwdsb323b2d9',
    });
    expect(records).toContainEqual(
      expect.objectContaining({
        message: 'telegram button press handled',
        prefix: 'ap',
        correlation_id: 'tg-update-56',
      }),
    );
  });

  it('keeps the notice given by the handler', async () => {
    const { router, answerCallbackQuery } = setup(undefined, [
      { prefix: 'ap', handler: (context) => context.answer('Already decided') },
    ]);
    await router(press('ap:x'));
    expect(answerCallbackQuery).toHaveBeenCalledExactlyOnceWith({
      callbackQueryId: '4382bfdwdsb323b2d9',
      text: 'Already decided',
    });
  });

  it('drops presses of other users and in group chats without answering', async () => {
    const { router, confirm, answerCallbackQuery, records } = setup();

    await router(press('ap:x', { fromId: 666 }));
    await router(press('ap:x', { chatType: 'group' }));

    expect(confirm).not.toHaveBeenCalled();
    expect(answerCallbackQuery).not.toHaveBeenCalled();
    expect(records).toContainEqual(
      expect.objectContaining({
        message: 'telegram button press rejected: sender is not the owner',
        user_id: 666,
      }),
    );
  });

  it.each([
    ['unknown prefix', press('zz:x')],
    ['malformed data', press('ap:<script>')],
    ['no data', press(undefined)],
    ['message too old to show', press('ap:x', { withMessage: false })],
  ])('answers %s as outdated without running a handler', async (_case, pressed) => {
    const { router, confirm, answerCallbackQuery, records } = setup();

    await router(pressed);

    expect(confirm).not.toHaveBeenCalled();
    expect(answerCallbackQuery).toHaveBeenCalledWith({
      callbackQueryId: '4382bfdwdsb323b2d9',
      text: 'outdated',
    });
    expect(JSON.stringify(records)).not.toContain('<script>');
  });

  it('answers with a generic failure when the handler throws', async () => {
    const { router, answerCallbackQuery, records } = setup(undefined, [
      { prefix: 'ap', handler: () => Promise.reject(new Error('database unavailable')) },
    ]);

    await router(press('ap:x'));

    expect(answerCallbackQuery).toHaveBeenCalledWith({
      callbackQueryId: '4382bfdwdsb323b2d9',
      text: 'failed',
    });
    expect(records).toContainEqual(
      expect.objectContaining({ level: 'error', message: 'telegram button press failed' }),
    );
  });

  it('survives a press that can no longer be answered', async () => {
    const { router, answerCallbackQuery, records } = setup();
    answerCallbackQuery.mockRejectedValueOnce(new Error('query is too old'));

    await expect(router(press('ap:x'))).resolves.toBeUndefined();
    expect(records).toContainEqual(
      expect.objectContaining({ level: 'warn', message: 'telegram button press not answered' }),
    );
  });

  it('refuses invalid or duplicate prefixes', () => {
    const handler = () => Promise.resolve();
    expect(() => setup(undefined, [{ prefix: 'Bad', handler }])).toThrow(/prefix/);
    expect(() =>
      setup(undefined, [
        { prefix: 'ap', handler },
        { prefix: 'ap', handler },
      ]),
    ).toThrow(/prefix/);
  });
});

describe('refused attempts (PHASE 04)', () => {
  it('reports strangers and group chats without their text, and never the owner', async () => {
    const { router, onRejected } = setup();

    await router(update('/status secret words', 666));
    await router(update('/status', OWNER, 'group'));
    await router(press('ap:x', { fromId: 666 }));
    await router(update('/status'));
    await router(press('ap:x'));

    expect(onRejected.mock.calls.map(([attempt]) => attempt)).toEqual([
      { updateId: 55, kind: 'message', userId: 666, reason: 'not_owner' },
      { updateId: 55, kind: 'message', userId: OWNER, reason: 'not_private_chat' },
      { updateId: 56, kind: 'button press', userId: 666, reason: 'not_owner' },
    ]);
    expect(JSON.stringify(onRejected.mock.calls)).not.toContain('secret');
  });

  it('keeps refusing when recording the refusal fails', async () => {
    const { router, onRejected, sendMessage, records } = setup();
    onRejected.mockRejectedValueOnce(new Error('database unavailable'));

    await expect(router(update('/status', 666))).resolves.toBeUndefined();

    expect(sendMessage).not.toHaveBeenCalled();
    expect(records).toContainEqual(
      expect.objectContaining({ level: 'warn', message: 'telegram refusal not recorded' }),
    );
  });
});

describe('callbackButton', () => {
  it('builds a button with checked data', () => {
    expect(callbackButton('✅', 'ap:a:0190c5a6-7b8e-7c3d-9f00-123456789abc')).toEqual({
      text: '✅',
      callback_data: 'ap:a:0190c5a6-7b8e-7c3d-9f00-123456789abc',
    });
  });

  it.each(['ap', 'AP:x', 'ap:with space', `ap:${'x'.repeat(56)}`, 'toolongprefix:x'])(
    'refuses %j',
    (data) => {
      expect(() => callbackButton('x', data)).toThrow(/callback data/);
    },
  );
});

describe('copyButtons', () => {
  it('copies a text in one tap when it fits a button', () => {
    expect(copyButtons('📋', 'info@sunny.example')).toEqual([
      { text: '📋', copy_text: { text: 'info@sunny.example' } },
    ]);
    expect(copyButtons('📋', 'x'.repeat(256))).toHaveLength(1);
  });

  it.each([undefined, '', '  ', 'x'.repeat(257)])('shows no button for %j', (copied) => {
    expect(copyButtons('📋', copied)).toEqual([]);
  });
});

describe('linkButton', () => {
  it('opens a page over https and nothing else', () => {
    const url = 'https://accounts.google.com/o/oauth2/v2/auth?state=x';
    expect(linkButton('🔗 Войти в Google', url)).toEqual({ text: '🔗 Войти в Google', url });
    for (const bad of [
      'http://accounts.google.com/',
      'tg://user?id=1',
      'javascript:alert(1)',
      '',
    ]) {
      expect(() => linkButton('x', bad)).toThrow('https');
    }
  });
});

describe('createOwnerNotifier', () => {
  it('sends to the owner chat', async () => {
    const { logger } = createCapturingLogger('bot');
    const sendMessage = vi.fn(() => Promise.resolve());
    const notifier = createOwnerNotifier({ client: { sendMessage }, ownerChatId: OWNER, logger });

    await expect(notifier.notify('hello')).resolves.toBe(true);
    expect(sendMessage).toHaveBeenCalledWith({ chatId: OWNER, text: 'hello' });
  });

  it('never throws and logs a failure', async () => {
    const { logger, records } = createCapturingLogger('bot');
    const notifier = createOwnerNotifier({
      client: { sendMessage: () => Promise.reject(new Error('network down')) },
      ownerChatId: OWNER,
      logger,
    });

    await expect(notifier.notify('hello')).resolves.toBe(false);
    expect(records).toContainEqual(
      expect.objectContaining({ message: 'owner notification failed' }),
    );
  });
});

describe('photos of the owner (phase 36)', () => {
  function photoRouter(withHandler: boolean) {
    const { logger } = createCapturingLogger('bot');
    const sendMessage = vi.fn<(params: { chatId: number; text: string }) => Promise<void>>(() =>
      Promise.resolve(),
    );
    const handler = vi.fn(async (context: PhotoContext) => {
      const [, largest] = context.sizes;
      const bytes = await context.download(largest?.file_id ?? '', 100);
      await context.reply(`got ${String(bytes.length)} bytes of ${String(largest?.width)} px`);
    });
    const onRejected = vi.fn<(attempt: RejectedAttempt) => Promise<void>>(() => Promise.resolve());
    const router = createOwnerCommandRouter({
      ownerUserId: OWNER,
      commands: [],
      client: {
        sendMessage,
        editMessageText: () => Promise.resolve(),
        answerCallbackQuery: () => Promise.resolve(),
        getFile: ({ fileId }) => Promise.resolve({ filePath: `photos/${fileId}.jpg`, fileSize: 3 }),
        downloadFile: () => Promise.resolve(new Uint8Array([0xff, 0xd8, 0xff])),
      },
      photo: withHandler ? { handler } : undefined,
      logger,
      unknownCommandReply: 'unknown',
      failureReply: 'failed',
      onRejected,
    });
    const send = (fromId: number, chatType = 'private') =>
      router({
        update_id: 77,
        message: {
          message_id: 1,
          date: 0,
          chat: { id: fromId, type: chatType },
          from: { id: fromId, is_bot: false, first_name: 'X' },
          // Telegram lists sizes in no promised order: the router sorts them, smallest first.
          photo: [
            { file_id: 'big', width: 1280, height: 960 },
            { file_id: 'small', width: 320, height: 240 },
          ],
        },
      });
    return { send, sendMessage, handler, onRejected };
  }

  it('gives the owner’s photo to its handler with the sizes sorted and a download', async () => {
    const { send, sendMessage, handler } = photoRouter(true);
    await send(OWNER);
    expect(handler).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledWith({ chatId: OWNER, text: 'got 3 bytes of 1280 px' });
  });

  it('refuses a stranger’s photo and answers the owner without a handler', async () => {
    const strangers = photoRouter(true);
    await strangers.send(555);
    expect(strangers.handler).not.toHaveBeenCalled();
    expect(strangers.onRejected).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'message', reason: 'not_owner' }),
    );
    const plain = photoRouter(false);
    await plain.send(OWNER);
    expect(plain.sendMessage).toHaveBeenCalledWith({ chatId: OWNER, text: 'unknown' });
  });
});
