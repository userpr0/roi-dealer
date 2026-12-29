import type { Loaded } from './panel';
import { Notice } from './ui';

const REFUSALS = {
  401: {
    title: 'Подпись Telegram не принята',
    text: 'Подпись устарела или не от этого бота. Закройте и откройте пульт из бота заново.',
  },
  403: {
    title: 'Пульт доступен только владельцу',
    text: 'Попытка записана в журнал доступа.',
  },
  503: {
    title: 'Пульт ещё не подключён',
    text: '/status в боте покажет, что настроить.',
  },
} as const;

/** Why there is nothing to show, and what to do about it. */
export function Refused({
  result,
}: {
  readonly result: Exclude<Loaded<unknown>, { readonly kind: 'ok' }>;
}) {
  switch (result.kind) {
    case 'not_configured':
      return (
        <Notice title="Пульт не подключён">
          Откройте его кнопкой «Пульт» слева от поля ввода в чате с ботом. Если не помогло, /status
          в боте покажет, что настроить.
        </Notice>
      );
    case 'outside_telegram':
      return (
        <Notice title="Пульт открывается только в Telegram">
          Это закрытый пульт: данные видит только владелец, внутри Telegram.
        </Notice>
      );
    case 'refused':
      return <Notice title={REFUSALS[result.status].title}>{REFUSALS[result.status].text}</Notice>;
    case 'not_found':
    case 'failed':
      return (
        <Notice title="Сервер не отвечает">
          Попробуйте «Обновить» через минуту. Бот работает и без пульта: /status, /economics.
        </Notice>
      );
  }
}
