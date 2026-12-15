import { randomBytes } from 'node:crypto';
import type { Database, StoredAgentRun } from '@roi-dealer/database';
import { timestampMs, type Actor, type SystemControl, type Timestamp } from '@roi-dealer/domain';
import {
  MODULE_KINDS,
  MODULES,
  moduleOf,
  moduleStateOf,
  switchModuleIn,
  type ModuleKind,
  type ModulePassport,
} from '@roi-dealer/modules';
import {
  callbackButton,
  type CallbackContext,
  type CommandContext,
  type InlineKeyboardButton,
} from '@roi-dealer/telegram';
import { CONFIRMATION_TTL_MS } from './kill-switch.js';
import { formatKyivDateTime } from './kyiv-time.js';

/*
 * /modules (phase 41, ADR-0023): what the system consists of — every module of the registry
 * with its state, version and, for agents, the last run — and a switch for the modules that
 * have one. Switching asks for confirmation and runs as one owner command; the kill switch
 * (/stop) still stops everything.
 */

export const MODULES_PREFIX = 'mo';
const MAX_PENDING = 20;

const KIND_TITLES: Readonly<Record<ModuleKind, string>> = {
  service: 'Службы',
  agent: 'Агенты',
  source: 'Источники',
  pulse: '«Пульс»',
  robot: 'Роботы',
  loop: 'Циклы',
};

const OUTCOME_LABELS: Readonly<Record<string, string>> = {
  done: 'готово',
  idle: 'нет работы',
  no_access: 'ждёт доступа',
  stopped: 'остановлен лимитом',
  failed: 'сбой',
};

function mark(module: ModulePassport, control: SystemControl | undefined, run?: StoredAgentRun) {
  if (!module.switchable) return '•';
  const state = moduleStateOf(control);
  if (state === 'off') return '⏸';
  if (state === 'fused') return '🟡';
  return run?.outcome === 'failed' ? '🔴' : '🟢';
}

function moduleLine(
  module: ModulePassport,
  control: SystemControl | undefined,
  run: StoredAgentRun | undefined,
): string {
  const parts = [`${mark(module, control, run)} ${module.name} · v${String(module.version)}`];
  const state = moduleStateOf(control);
  if (state === 'off') parts.push('выключен вами');
  else if (state === 'fused') parts.push('предохранитель: 3 сбоя подряд');
  if (run !== undefined) {
    const outcome = OUTCOME_LABELS[run.outcome] ?? run.outcome;
    parts.push(
      `${formatKyivDateTime(timestampMs(run.finishedAt))} ${outcome}${run.failure === undefined ? '' : ` (${run.failure})`}`,
    );
  }
  if (module.kind === 'service') parts.push('смотрит сторож (/status)');
  else if (!module.switchable) parts.push('не выключается');
  return parts.join(' · ');
}

/** The list of modules and the switch buttons of those that have one. */
export async function modulesView(
  database: Pick<Database, 'modules' | 'agentRuns'>,
): Promise<{ readonly text: string; readonly keyboard: InlineKeyboardButton[][] }> {
  const [controls, runs] = await Promise.all([
    database.modules.controls(),
    database.agentRuns.latest(),
  ]);
  const runOf = (module: ModulePassport): StoredAgentRun | undefined =>
    module.kind === 'agent' ? runs.get(module.key.slice('agent:'.length)) : undefined;
  const switchable = MODULES.filter((module) => module.switchable);
  const off = switchable.filter((module) => moduleStateOf(controls.get(module.key)) === 'off');
  const fused = switchable.filter((module) => moduleStateOf(controls.get(module.key)) === 'fused');
  const lines = [
    `🧩 Модули — ${String(MODULES.length)}: с выключателем ${String(switchable.length)}, выключено ${String(off.length)}, предохранитель ${String(fused.length)}`,
  ];
  for (const kind of MODULE_KINDS) {
    const modules = MODULES.filter((module) => module.kind === kind);
    if (modules.length === 0) continue;
    lines.push(
      '',
      KIND_TITLES[kind],
      ...modules.map((module) => moduleLine(module, controls.get(module.key), runOf(module))),
    );
  }
  lines.push(
    '',
    'Кнопки выключают или включают один модуль, остальные работают. Стоп-кран /stop останавливает всё.',
  );
  const buttons = switchable.map((module) =>
    moduleStateOf(controls.get(module.key)) === 'on'
      ? callbackButton(`⏸ ${module.name}`, `${MODULES_PREFIX}:p:${module.key}`)
      : callbackButton(`▶️ ${module.name}`, `${MODULES_PREFIX}:r:${module.key}`),
  );
  const keyboard: InlineKeyboardButton[][] = [];
  for (let index = 0; index < buttons.length; index += 2) {
    keyboard.push(buttons.slice(index, index + 2));
  }
  return { text: lines.join('\n'), keyboard };
}

export interface ModulesFlowDeps {
  readonly database: Database;
  readonly now: () => Timestamp;
  readonly owner: (userId: number) => Actor;
}

export interface ModulesFlow {
  readonly modules: (context: CommandContext) => Promise<void>;
  readonly handleButton: (context: CallbackContext) => Promise<void>;
}

export function createModulesFlow(deps: ModulesFlowDeps): ModulesFlow {
  const pending = new Map<string, { moduleKey: string; on: boolean; expiresAtMs: number }>();
  const nowMs = (): number => timestampMs(deps.now());

  return {
    async modules(context) {
      const view = await modulesView(deps.database);
      await context.reply(view.text, view.keyboard);
    },

    async handleButton(context) {
      // The router passes the data after `mo:`: p|r:<module key> asks, y|n:<nonce> answers.
      const [action = '', ...rest] = context.data.split(':');
      const argument = rest.join(':');
      if (action === 'p' || action === 'r') {
        const module = moduleOf(argument);
        if (module?.switchable !== true) {
          await context.answer('У этого модуля нет выключателя');
          return;
        }
        const current = nowMs();
        for (const [nonce, item] of pending) if (item.expiresAtMs <= current) pending.delete(nonce);
        while (pending.size >= MAX_PENDING) {
          const oldest = pending.keys().next().value;
          if (oldest === undefined) break;
          pending.delete(oldest);
        }
        const nonce = randomBytes(8).toString('hex');
        const on = action === 'r';
        pending.set(nonce, {
          moduleKey: module.key,
          on,
          expiresAtMs: current + CONFIRMATION_TTL_MS,
        });
        await context.reply(
          on
            ? `▶️ Включить модуль «${module.name}»? Подтверждение действует 10 минут.`
            : `⏸ Выключить модуль «${module.name}»? Остальные модули продолжат работать. Подтверждение действует 10 минут.`,
          [
            [
              callbackButton(on ? '▶️ Включить' : '⏸ Выключить', `${MODULES_PREFIX}:y:${nonce}`),
              callbackButton('Отмена', `${MODULES_PREFIX}:n:${nonce}`),
            ],
          ],
        );
        return;
      }
      const confirmation = pending.get(argument);
      if (action === 'n') {
        pending.delete(argument);
        await context.edit('Отменено. Ничего не изменилось.');
        return;
      }
      if (action !== 'y' || confirmation === undefined || confirmation.expiresAtMs <= nowMs()) {
        await context.edit('⌛ Подтверждение устарело. Повторите /modules.');
        return;
      }
      const name = moduleOf(confirmation.moduleKey)?.name ?? confirmation.moduleKey;
      const { result } = await deps.database.command(
        {
          name: confirmation.on ? 'module.resume' : 'module.pause',
          idempotencyKey: `tg-callback-${context.callbackQueryId}`,
          correlationId: `tg-update-${String(context.updateId)}`,
        },
        async (scope) => ({
          changed: await switchModuleIn(scope, {
            moduleKey: confirmation.moduleKey,
            on: confirmation.on,
            actor: deps.owner(context.userId),
            at: deps.now(),
          }),
        }),
      );
      pending.delete(argument);
      await context.edit(
        confirmation.on
          ? `▶️ Модуль «${name}» ${result.changed ? 'включён' : 'уже был включён'}. Список — /modules.`
          : `⏸ Модуль «${name}» ${result.changed ? 'выключен' : 'уже был выключен'}. Остальные работают. Включить — /modules.`,
      );
    },
  };
}
