import { describe, expect, it } from 'vitest';
import { START_LINKS } from '../../../apps/bot/src/commands.js';
import { BOT_COMMANDS, botLink, botName } from '../../../apps/miniapp/src/bot-link.js';

describe('links from the panel to the bot (D-107)', () => {
  it('opens only the commands the bot answers to', () => {
    expect([...BOT_COMMANDS].sort()).toEqual([...START_LINKS].sort());
  });

  it('takes the bot’s name from the page address only when it is a Telegram username', () => {
    expect(botName('?api=x&bot=roi_dealer_bot')).toBe('roi_dealer_bot');
    for (const search of [
      '',
      '?bot=',
      '?bot=abc',
      '?bot=1bot_name',
      '?bot=evil.example/x',
      '?bot=a%2Fb%2Fc%2Fd',
    ]) {
      expect(botName(search)).toBeUndefined();
    }
    expect(botLink('roi_dealer_bot', 'reply')).toBe('https://t.me/roi_dealer_bot?start=reply');
  });
});
