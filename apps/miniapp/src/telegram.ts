import { useEffect, useState } from 'react';
import { botLink, botName, type BotCommand } from './bot-link';

/*
 * The part of Telegram's Mini App script (telegram-web-app.js, loaded in index.html) the panel
 * uses: the signed `initData` for the API, the theme, the colours around the page, a light tap
 * under the finger and links back to the bot. Everything newer than the first version is guarded
 * by `isVersionAtLeast`: an old Telegram shows the same page without the extras.
 */

type Theme = 'light' | 'dark';

interface TelegramWebApp {
  /** Signed by Telegram for the bot; empty when the page is opened outside Telegram. */
  readonly initData: string;
  readonly colorScheme?: Theme;
  readonly HapticFeedback?: { selectionChanged(): void };
  ready(): void;
  expand(): void;
  isVersionAtLeast?(version: string): boolean;
  onEvent?(event: 'themeChanged', handler: () => void): void;
  offEvent?(event: 'themeChanged', handler: () => void): void;
  setHeaderColor?(color: string): void;
  setBackgroundColor?(color: string): void;
  setBottomBarColor?(color: string): void;
  openTelegramLink?(url: string): void;
}

declare global {
  interface Window {
    readonly Telegram?: { readonly WebApp?: TelegramWebApp };
  }

  interface ImportMetaEnv {
    /**
     * The api service's public address at build time (GitHub variable MINIAPP_API_URL). Optional:
     * without it the address comes from the bot's menu button (`apiAddress`).
     */
    readonly VITE_API_URL?: string;
  }
}

export function telegramApp(): TelegramWebApp | undefined {
  return window.Telegram?.WebApp;
}

const since = (version: string): boolean => telegramApp()?.isVersionAtLeast?.(version) === true;

/** The page's own background, so Telegram's bars around it look like one sheet with it. */
const PAGE: Readonly<Record<Theme, string>> = { light: '#f2f2f7', dark: '#000000' };
const BAR: Readonly<Record<Theme, string>> = { light: '#f9f9f9', dark: '#161618' };

function systemTheme(): Theme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** Follows Telegram's theme, or the device's outside Telegram, and paints the bars around. */
export function useTheme(): void {
  const [theme, setTheme] = useState<Theme>(() => telegramApp()?.colorScheme ?? systemTheme());

  useEffect(() => {
    const app = telegramApp();
    const update = () => {
      setTheme(app?.colorScheme ?? systemTheme());
    };
    app?.onEvent?.('themeChanged', update);
    return () => {
      app?.offEvent?.('themeChanged', update);
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset['theme'] = theme;
    const app = telegramApp();
    if (since('6.9')) {
      app?.setHeaderColor?.(PAGE[theme]);
      app?.setBackgroundColor?.(PAGE[theme]);
    }
    if (since('7.10')) app?.setBottomBarColor?.(BAR[theme]);
  }, [theme]);
}

/** The light tap a phone gives when a choice changes. */
export function tick(): void {
  if (since('6.1')) telegramApp()?.HapticFeedback?.selectionChanged();
}

const BOT = botName(window.location.search);

/** Whether the panel knows the bot's name and may link to its commands. */
export const linksToBot = BOT !== undefined;

/** Opens the chat with the bot on a command; Telegram asks for one press of «Старт». */
export function openInBot(command: BotCommand): void {
  if (BOT === undefined) return;
  const url = botLink(BOT, command);
  const app = telegramApp();
  if (since('6.1') && app?.openTelegramLink !== undefined) app.openTelegramLink(url);
  else window.open(url, '_blank', 'noopener');
}
