import { describe, expect, it } from 'vitest';
import { createCommandCenter } from '@roi-dealer/command-center';
import { createHealthRegistry } from '@roi-dealer/observability';
import {
  createBotCommands,
  formatDuration,
  START_LINKS,
  startedText,
  TEXT,
} from '../../../apps/bot/src/commands.js';
import { loadBotConfig, panelMenuButton } from '../../../apps/bot/src/config.js';
import { createCapturingLogger } from '../../support/logger.js';

const TOKEN = '1234567:TEST-fake-token-not-real-0000000000';

async function run(
  name: string,
  health = createHealthRegistry({ service: 'bot' }),
  statusLines?: () => Promise<string[]>,
) {
  const replies: string[] = [];
  const commands = createBotCommands({
    health,
    version: 'abc123',
    environment: 'production',
    startedAt: 0,
    now: () => 2 * 3_600_000 + 5 * 60_000,
    ...(statusLines === undefined ? {} : { statusLines }),
  });
  const command = commands.find((candidate) => candidate.name === name);
  if (command === undefined) throw new Error(`no command ${name}`);
  const { logger } = createCapturingLogger('bot');
  await command.handler({
    chatId: 1,
    userId: 1,
    updateId: 1,
    args: '',
    logger,
    reply: (text) => {
      replies.push(text);
      return Promise.resolve();
    },
  });
  return replies;
}

describe('bot commands', () => {
  it('exposes start, status and help', () => {
    const names = createBotCommands({
      health: createHealthRegistry({ service: 'bot' }),
      version: 'v',
      environment: 'test',
      startedAt: 0,
    }).map((command) => command.name);
    expect(names).toEqual(['start', 'status', 'help']);
  });

  it('/status reports health, version, environment and uptime', async () => {
    const [reply] = await run('status');
    expect(reply).toBe(
      [
        '🟢 ROI Dealer: ok',
        'Сервис: bot',
        'Версия: abc123',
        'Окружение: production',
        'Работает: 2 ч 5 мин',
      ].join('\n'),
    );
  });

  it('/status lists dependency checks', async () => {
    const health = createHealthRegistry({ service: 'bot' });
    health.register({ name: 'database', check: () => Promise.resolve({ status: 'down' }) });

    const [reply] = await run('status', health);

    expect(reply).toContain('🔴 ROI Dealer: down');
    expect(reply).toContain('🔴 database: down');
  });

  it('lists the command center commands between start and status', () => {
    const names = createBotCommands({
      health: createHealthRegistry({ service: 'bot' }),
      version: 'v',
      environment: 'test',
      startedAt: 0,
      panel: [{ name: 'decisions', description: 'Решения', handler: () => Promise.resolve() }],
    }).map((command) => command.name);
    expect(names).toEqual(['start', 'decisions', 'status', 'help']);
  });

  it('/status shows the kill switch, and still answers when its state is unavailable', async () => {
    const [running] = await run('status', undefined, () =>
      Promise.resolve(['▶️ Автоматизации: работают']),
    );
    expect(running).toMatch(/Работает: 2 ч 5 мин\n▶️ Автоматизации: работают$/);

    const [failed] = await run('status', undefined, () =>
      Promise.reject(new Error('database unavailable')),
    );
    expect(failed).toContain('⚠️ Стоп-кран: состояние недоступно');
  });

  it('/start and /help list the commands', async () => {
    expect((await run('start'))[0]).toContain('/status');
    for (const command of ['/decisions', '/stop', '/resume', '/journal', '/history', '/digest']) {
      expect(TEXT.help).toContain(command);
    }
    expect(await run('help')).toEqual([TEXT.help]);
  });

  it('/help names every command of the bot once and fits into one message', () => {
    const { logger } = createCapturingLogger('bot');
    const names = createBotCommands({
      health: createHealthRegistry({ service: 'bot' }),
      version: 'v',
      environment: 'test',
      startedAt: 0,
      panel: createCommandCenter({
        database: undefined,
        logger,
        deliverDigest: () => Promise.resolve(),
      }).commands,
    }).map((command) => command.name);
    const listed = [...TEXT.help.matchAll(/^\/([a-z]+) — /gm)].map((match) => match[1]);
    // /start is the greeting itself.
    expect([...listed].sort()).toEqual(names.filter((name) => name !== 'start').sort());
    expect(`👋 ROI Dealer — пульт владельца.\n\n${TEXT.help}`.length).toBeLessThan(4_096);
    for (const link of START_LINKS) expect(names).toContain(link);
  });

  it('/start with a link of the panel opens its command, and nothing else', async () => {
    const opened: { readonly name: string; readonly args: string }[] = [];
    const greetings: string[] = [];
    const command = (name: string) => ({
      name,
      description: name,
      handler: ({ args }: { readonly args: string }) => {
        opened.push({ name, args });
        return Promise.resolve();
      },
    });
    const start = createBotCommands({
      health: createHealthRegistry({ service: 'bot' }),
      version: 'v',
      environment: 'test',
      startedAt: 0,
      panel: [command('reply'), command('stop')],
    }).find((item) => item.name === 'start');
    const { logger } = createCapturingLogger('bot');
    for (const args of ['reply', 'stop', 'decisions', 'reply yes', '']) {
      await start?.handler({
        chatId: 1,
        userId: 1,
        updateId: 1,
        args,
        logger,
        reply: (text) => {
          greetings.push(text);
          return Promise.resolve();
        },
      });
    }
    // `stop` changes the system, so it is no link; `decisions` is unknown to this bot.
    expect(opened).toEqual([{ name: 'reply', args: '' }]);
    expect(greetings).toHaveLength(4);
    for (const text of greetings) expect(text).toContain('👋 ROI Dealer');
  });

  it('formats the startup notification', () => {
    expect(startedText({ version: 'abc', environment: 'production' })).toBe(
      '🟢 ROI Dealer bot запущен\nВерсия: abc\nОкружение: production',
    );
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '<1 мин'],
    [59_999, '<1 мин'],
    [60_000, '1 мин'],
    [14 * 60_000, '14 мин'],
    [2 * 3_600_000, '2 ч'],
    [2 * 3_600_000 + 5 * 60_000, '2 ч 5 мин'],
    [3 * 86_400_000, '3 д'],
    [3 * 86_400_000 + 4 * 3_600_000 + 59 * 60_000, '3 д 4 ч'],
  ])('%i ms → %s', (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected);
  });
});

describe('bot config', () => {
  it('requires the token and the owner id', () => {
    expect(() => loadBotConfig({})).toThrow(/TELEGRAM_BOT_TOKEN.*TELEGRAM_OWNER_USER_ID/);
  });

  it('applies defaults', () => {
    expect(loadBotConfig({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_OWNER_USER_ID: '1001' })).toEqual({
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
      APP_VERSION: 'dev',
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_OWNER_USER_ID: 1001,
      TELEGRAM_API_BASE_URL: 'https://api.telegram.org',
      DATABASE_POOL_MAX: 5,
      DATABASE_CONNECT_TIMEOUT_SECONDS: 10,
      MINIAPP_URL: 'https://userpr0.github.io/roi-dealer/',
      WATCHDOG_INTERVAL_MS: 60_000,
      DECISION_CARDS_INTERVAL_MS: 300_000,
    });
  });

  it('builds the owner menu button with the api address only when it is known', () => {
    const base = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_OWNER_USER_ID: '1001' };
    expect(panelMenuButton(loadBotConfig(base))).toBeUndefined();
    expect(
      panelMenuButton(loadBotConfig({ ...base, PUBLIC_API_URL: 'https://api.example.test/' })),
    ).toEqual({
      type: 'web_app',
      text: 'Пульт',
      web_app: {
        url: 'https://userpr0.github.io/roi-dealer/?api=https%3A%2F%2Fapi.example.test',
      },
    });
    // With the bot's own name the panel can open a command in the chat.
    expect(
      panelMenuButton(
        loadBotConfig({ ...base, PUBLIC_API_URL: 'https://api.example.test/' }),
        'roi_dealer_bot',
      ),
    ).toMatchObject({
      web_app: {
        url: 'https://userpr0.github.io/roi-dealer/?api=https%3A%2F%2Fapi.example.test&bot=roi_dealer_bot',
      },
    });
    expect(() => loadBotConfig({ ...base, MINIAPP_URL: 'http://example.test/' })).toThrow(
      /MINIAPP_URL/,
    );
  });

  it('runs without the api address when it is not a valid https address', () => {
    const base = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_OWNER_USER_ID: '1001' };
    for (const value of ['https://', 'https://${{api.RAILWAY_PUBLIC_DOMAIN}}', 'http://api.test']) {
      expect(loadBotConfig({ ...base, PUBLIC_API_URL: value }).PUBLIC_API_URL).toBeUndefined();
    }
  });

  it('accepts an optional PostgreSQL URL for the command center', () => {
    const base = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_OWNER_USER_ID: '1001' };
    expect(
      loadBotConfig({ ...base, DATABASE_URL: 'postgresql://u:p@db.example:5432/roi' }).DATABASE_URL,
    ).toBe('postgresql://u:p@db.example:5432/roi');
    expect(() => loadBotConfig({ ...base, DATABASE_URL: 'mysql://db' })).toThrow(/DATABASE_URL/);
  });

  it('rejects a non-numeric owner id', () => {
    expect(() =>
      loadBotConfig({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_OWNER_USER_ID: '@owner' }),
    ).toThrow(/TELEGRAM_OWNER_USER_ID/);
  });
});
