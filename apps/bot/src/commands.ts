import type { HealthRegistry, HealthStatus } from '@roi-dealer/observability';
import type { BotCommandDefinition, CommandContext } from '@roi-dealer/telegram';

/** /help: every command, grouped by what the owner does; a test keeps the list complete. */
const HELP: readonly (readonly [title: string, commands: readonly string[]])[] = [
  [
    '📌 Каждый день',
    [
      '/day — мой день: что сделать сейчас, цель недели и месяца',
      '/todo — ваши открытые дела',
      '/decisions — решения, которые ждут вас',
      '/queue — следующее письмо: проверить и отправить',
      '/reply — компания ответила: ответ, отказ, сделка',
      '/digest — дайджест сейчас (сам приходит в 10:00 по Киеву)',
    ],
  ],
  [
    '✉️ Письма',
    [
      '/outreach — письма в цифрах: ответы, сделки, разрезы',
      '/companies — компании, проверки сайтов, находки',
      '/edit — изменить текст письма из очереди',
      '/deal — сделка с компанией по прайсу',
      '/mailbox — ящики: место на сегодня, добавить, пауза',
      '/signature — подпись писем',
    ],
  ],
  [
    '💵 Клиенты и деньги',
    [
      '/client — новый клиент',
      '/clients — клиенты: воронка, оплаты',
      '/work — работы клиента: цена и статус',
      '/income — записать доход',
      '/cost — записать расход',
      '/economics — месяц: расходы, лимиты, выручка',
      '/roi — что сколько стоило и что дало',
    ],
  ],
  [
    '👥 Люди и выплаты',
    [
      '/rewards — вклады, начисления, выплаты',
      '/contribution — записать вклад участника',
      '/reward — начислить вознаграждение',
      '/paid — отметить выплату',
      '/access — доступы и отклонённые попытки',
    ],
  ],
  [
    '💡 Идеи и тесты',
    [
      '/pains — найденные боли',
      '/opportunities — идеи с оценкой',
      '/hypotheses — способы проверки',
      '/experiments — тесты: запуск, итог',
      '/funnel — внести цифры теста',
      '/portfolio — идеи в работе',
      '/allocate — бюджет тестов на месяц',
      '/watchlist — отсечённое, которое снова растёт',
      '/seek — тема поиска (английские слова)',
      '/radar — радар вертикали',
      '/pulse — праздники и растущие темы',
      '/stats — статистика',
      '/review — недельный разбор',
    ],
  ],
  [
    '📄 Страницы и объекты',
    [
      '/leads — заявки со страниц',
      '/audience — подписчики по темам',
      '/checkout — ссылка на оплату предзаказа',
      '/forget — удалить почту по просьбе человека',
      '/property — добавить объект недвижимости',
      '/properties — объекты: продажа, сделка, снятие',
    ],
  ],
  [
    '📚 Память',
    [
      '/search — поиск по базе',
      '/ask — ответ из базы с источником',
      '/note — записать знание',
      '/library — вертикаль, проект, тема',
      '/journal — журнал изменений',
      '/history — решения и деньги',
    ],
  ],
  [
    '⚙️ Система',
    [
      '/status — состояние',
      '/stop — стоп-кран: остановить автоматизации',
      '/resume — возобновить',
      '/agents — агенты и AI за сутки',
      '/modules — модули и выключатели',
      '/models — модели AI и допуск',
      '/sources — источники данных',
      '/help — эта подсказка',
    ],
  ],
];

/**
 * Commands a link of the panel opens: `t.me/<bot>?start=<name>` (D-107). Only lists and cards:
 * whatever changes something still asks for its own confirmation on a button.
 */
export const START_LINKS: readonly string[] = [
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
];

/**
 * Owner-facing texts. /status and /help are read-only; the command center commands that change
 * state (decisions, /stop, /resume) always ask for confirmation first.
 */
export const TEXT = {
  help: [
    ...HELP.map(([title, commands]) => [title, ...commands, ''].join('\n')),
    'Одобрение, стоп-кран и доступы — только после подтверждения кнопкой.',
    'Кнопка «Пульт» открывает панель управления.',
  ].join('\n'),
  unknownButton: 'Кнопка устарела. Повторите команду.',
  unknownCommand: 'Неизвестная команда. /help — список команд.',
  failure: '⚠️ Не удалось выполнить команду. Подробности в логах сервиса.',
  stopped: '🔴 ROI Dealer bot остановлен',
} as const;

const STATUS_ICON: Readonly<Record<HealthStatus, string>> = {
  ok: '🟢',
  degraded: '🟡',
  down: '🔴',
};

/** Human-readable uptime in Russian: `<1 мин`, `14 мин`, `2 ч 5 мин`, `3 д 4 ч`. */
export function formatDuration(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return '<1 мин';
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const mins = minutes % 60;
  if (days > 0) return hours > 0 ? `${days} д ${hours} ч` : `${days} д`;
  if (hours > 0) return mins > 0 ? `${hours} ч ${mins} мин` : `${hours} ч`;
  return `${mins} мин`;
}

export interface RuntimeInfo {
  readonly version: string;
  readonly environment: string;
}

export function startedText(info: RuntimeInfo): string {
  return `🟢 ROI Dealer bot запущен\nВерсия: ${info.version}\nОкружение: ${info.environment}`;
}

export interface BotCommandsDeps extends RuntimeInfo {
  readonly health: HealthRegistry;
  readonly startedAt: number;
  /** Command center commands, listed in the menu before /status and /help. */
  readonly panel?: readonly BotCommandDefinition[];
  /** Extra /status lines (the kill switch); the request lets the view be audited. */
  readonly statusLines?: (request: {
    readonly userId: number;
    readonly updateId: number;
  }) => Promise<string[]>;
  readonly now?: () => number;
}

export function createBotCommands(deps: BotCommandsDeps): BotCommandDefinition[] {
  const now = deps.now ?? Date.now;

  /** The database may be down: /status still answers and shows the failed check. */
  async function statusLines(context: CommandContext): Promise<string[]> {
    if (deps.statusLines === undefined) return [];
    try {
      return await deps.statusLines({ userId: context.userId, updateId: context.updateId });
    } catch (error) {
      context.logger.warn('kill switch state unavailable for /status', { error });
      return ['⚠️ Стоп-кран: состояние недоступно'];
    }
  }

  const commands: BotCommandDefinition[] = [
    {
      name: 'start',
      description: 'Начало работы с пультом',
      handler: (context) => {
        const link = context.args.trim();
        const opened = START_LINKS.includes(link)
          ? commands.find((command) => command.name === link)
          : undefined;
        return opened === undefined
          ? context.reply(`👋 ROI Dealer — пульт владельца.\n\n${TEXT.help}`)
          : opened.handler({ ...context, args: '' });
      },
    },
    ...(deps.panel ?? []),
    {
      name: 'status',
      description: 'Состояние системы',
      handler: async (context) => {
        const report = await deps.health.run();
        const lines = [
          `${STATUS_ICON[report.status]} ROI Dealer: ${report.status}`,
          `Сервис: ${report.service}`,
          `Версия: ${deps.version}`,
          `Окружение: ${deps.environment}`,
          `Работает: ${formatDuration(now() - deps.startedAt)}`,
          ...Object.entries(report.checks ?? {}).map(
            ([name, check]) => `${STATUS_ICON[check.status]} ${name}: ${check.status}`,
          ),
          ...(await statusLines(context)),
        ];
        await context.reply(lines.join('\n'));
      },
    },
    {
      name: 'help',
      description: 'Список команд',
      handler: (context) => context.reply(TEXT.help),
    },
  ];
  return commands;
}
