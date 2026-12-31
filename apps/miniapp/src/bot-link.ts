/*
 * Links from the panel to a command of the bot (D-107): `t.me/<bot>?start=<command>`. The bot's
 * name comes with the menu button as `?bot=`.
 */

/** The same list as `START_LINKS` of the bot: a test keeps them equal. They change nothing. */
export const BOT_COMMANDS = [
  'day',
  'todo',
  'decisions',
  'queue',
  'reply',
  'outreach',
  'companies',
  'mailbox',
  'clients',
  'economics',
  'rewards',
  'access',
  'experiments',
  'opportunities',
  'stats',
  'agents',
  'modules',
  'models',
  'sources',
  'status',
] as const;
export type BotCommand = (typeof BOT_COMMANDS)[number];

/** A Telegram username, as Telegram allows it; anything else is no link. */
export function botName(search: string): string | undefined {
  const given = new URLSearchParams(search).get('bot');
  return given !== null && /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(given) ? given : undefined;
}

export function botLink(bot: string, command: BotCommand): string {
  return `https://t.me/${bot}?start=${command}`;
}
