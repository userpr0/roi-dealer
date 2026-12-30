export {
  CALLBACK_DATA_PATTERN,
  callbackButton,
  copyButtons,
  linkButton,
  MAX_COPY_TEXT,
  telegramCallbackQuerySchema,
  telegramChatSchema,
  telegramMessageSchema,
  telegramPhotoSizeSchema,
  telegramUpdateSchema,
  telegramUserSchema,
  type BotCommand,
  type BotCommandScope,
  type CallbackButton,
  type CopyButton,
  type LinkButton,
  type InlineKeyboard,
  type InlineKeyboardButton,
  type MenuButton,
  type TelegramCallbackQuery,
  type TelegramChat,
  type TelegramMessage,
  type TelegramPhotoSize,
  type TelegramUpdate,
  type TelegramUser,
} from './api-types.js';
export {
  DEFAULT_TELEGRAM_API_BASE_URL,
  telegramApiBaseUrlSchema,
  telegramBotTokenSchema,
  telegramUserIdSchema,
} from './config.js';
export {
  createTelegramClient,
  MAX_MESSAGE_LENGTH,
  messageParts,
  redactSecret,
  TelegramApiError,
  TelegramRequestError,
  type GetUpdatesParams,
  type TelegramClient,
  type TelegramClientOptions,
} from './client.js';
export { createLongPoller, type LongPoller, type LongPollerOptions } from './polling.js';
export {
  createOwnerCommandRouter,
  parseCommand,
  toBotCommands,
  type BotCommandDefinition,
  type CallbackContext,
  type CallbackHandlerDefinition,
  type CommandContext,
  type OwnerCommandRouterOptions,
  type ParsedCommand,
  type PhotoContext,
  type PhotoHandlerDefinition,
  type RejectedAttempt,
  type TextContext,
  type TextHandlerDefinition,
} from './commands.js';
export { createOwnerNotifier, type OwnerNotifier, type OwnerNotifierOptions } from './notifier.js';
export {
  INIT_DATA_MAX_AGE_SECONDS,
  signInitData,
  verifyInitData,
  type InitDataCheck,
  type InitDataRejection,
} from './init-data.js';

export const PACKAGE_NAME = '@roi-dealer/telegram';
