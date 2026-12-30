import { latestEvals, modelName, modelTag } from '@roi-dealer/ai-runtime';
import type { AiProvider, Database, ServiceIncident, ServiceName } from '@roi-dealer/database';
import { startOfUtcMonth, timestampMs, toTimestamp, type Timestamp } from '@roi-dealer/domain';
import { MODULES, moduleOf, moduleStateOf } from '@roi-dealer/modules';
import { AI_TASK_GUIDE, type AiTaskGuide } from './ai-guide.js';
import { AI_PROVIDER_SETUP, BACKUP_SILENT_AFTER_MS, SILENT_AFTER_MS } from './watchdog.js';

/*
 * The panel's page of the system (D-107, ADR-0033): which services run, what is broken, which
 * modules stand still and what is connected. Names and switches only, as the services report them
 * (13c): never a key, a value or an address.
 */

export type PanelServiceState = 'ok' | 'silent' | 'absent';

export interface PanelService {
  readonly name: string;
  readonly state: PanelServiceState;
  readonly seenAt?: Timestamp | undefined;
  readonly version?: string | undefined;
}

/** One AI task of the prompt department (D-115): its place in the chain and its month. */
export interface PanelAiTask extends AiTaskGuide {
  readonly calls: number;
  readonly failed: number;
  readonly costMicroUsd: number;
  /** Tokens of one call on average. */
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** Who answered last and by which version of the instruction; absent before the first call. */
  readonly model?: string | undefined;
  readonly version?: number | undefined;
  /** The golden set of this model, in [0, 1]. */
  readonly quality?: number | undefined;
}

export interface PanelModuleProblem {
  readonly name: string;
  /** `off` — the owner's own choice; the other two need a look. */
  readonly state: 'off' | 'fused' | 'failed';
  readonly text: string;
}

export interface PanelSystem {
  readonly services: readonly PanelService[];
  /** What the watchdog has told the owner and is not over yet. */
  readonly incidents: readonly { readonly text: string; readonly since: Timestamp }[];
  readonly modules: {
    readonly total: number;
    /** Modules that stand still, and agents whose last run failed. */
    readonly problems: readonly PanelModuleProblem[];
  };
  /** Keys and connections by name; `unknown` when the service that uses one has not reported. */
  readonly connections: readonly {
    readonly name: string;
    readonly use: string;
    readonly state: 'on' | 'off' | 'unknown';
    /** The latest successful call of an AI provider. */
    readonly usedAt?: Timestamp | undefined;
  }[];
  readonly aiTasks: readonly PanelAiTask[];
}

const SERVICES: readonly ServiceName[] = ['bot', 'worker', 'api', 'backup'];

const SERVICE_NAMES: Readonly<Record<ServiceName, string>> = {
  bot: 'Бот',
  worker: 'Рабочие циклы',
  api: 'Пульт и страницы',
  backup: 'Ночная копия базы',
};

const PROVIDER_USES: Readonly<Record<AiProvider, string>> = {
  anthropic: 'письма, решения, судьи',
  openai: 'второе мнение, проверка писем',
  google: 'массовые разборы, картинки, видео',
};

function incidentText({ kind, subject }: ServiceIncident): string {
  const service = SERVICE_NAMES[subject as ServiceName] ?? subject;
  switch (kind) {
    case 'silent':
      return `${service}: нет отметок`;
    case 'version':
      return `${service}: другая версия, чем у бота`;
    case 'ai_key':
      return `Ключ ${AI_PROVIDER_SETUP[subject as AiProvider]?.name ?? subject} не принят`;
    case 'fuse':
      return `Модуль «${moduleOf(subject)?.name ?? subject}» выключил предохранитель`;
  }
}

/** Every AI task with what it cost this month and how its model passed our golden set. */
async function aiTasks(
  { aiCalls, repositories }: Pick<Database, 'aiCalls' | 'repositories'>,
  nowMs: number,
): Promise<PanelAiTask[]> {
  const [spent, assets] = await Promise.all([
    aiCalls.byTask({
      purpose: 'task',
      from: toTimestamp(new Date(startOfUtcMonth(nowMs))),
    }),
    repositories.knowledgeAssets.listByTags(['eval'], { limit: 1_000 }),
  ]);
  const evals = latestEvals(assets.map((asset) => ({ tags: asset.tags, body: asset.body })));
  return AI_TASK_GUIDE.map((guide) => {
    const own = spent.find((item) => item.task === guide.task);
    if (own === undefined) {
      return { ...guide, calls: 0, failed: 0, costMicroUsd: 0, inputTokens: 0, outputTokens: 0 };
    }
    const { calls, failed, costMicroUsd, inputTokens, outputTokens, model, taskVersion } = own;
    const quality =
      model === undefined ? undefined : evals.get(guide.task)?.get(modelTag(model))?.quality;
    return {
      ...guide,
      calls,
      failed,
      costMicroUsd,
      inputTokens: Math.round(inputTokens / calls),
      outputTokens: Math.round(outputTokens / calls),
      ...(model === undefined ? {} : { model: modelName(model) }),
      ...(taskVersion === undefined ? {} : { version: taskVersion }),
      ...(quality === undefined ? {} : { quality }),
    };
  });
}

export async function panelSystem(
  database: Pick<Database, 'services' | 'modules' | 'agentRuns' | 'aiCalls' | 'repositories'>,
  nowMs: number,
): Promise<PanelSystem> {
  const [heartbeats, incidents, controls, runs, lastCalls, tasks] = await Promise.all([
    database.services.heartbeats(),
    database.services.openIncidents(),
    database.modules.controls(),
    database.agentRuns.latest(),
    database.aiCalls.lastSuccess(),
    aiTasks(database, nowMs),
  ]);
  const beat = (service: ServiceName) => heartbeats.find((item) => item.service === service);

  const services = SERVICES.flatMap((service): PanelService[] => {
    const mark = beat(service);
    if (mark === undefined) {
      // Where the host keeps the copies (Railway), our nightly backup never marks.
      return service === 'backup' ? [] : [{ name: SERVICE_NAMES[service], state: 'absent' }];
    }
    const silentAfter = service === 'backup' ? BACKUP_SILENT_AFTER_MS : SILENT_AFTER_MS;
    const silent = nowMs - timestampMs(mark.seenAt) > silentAfter;
    return [
      {
        name: SERVICE_NAMES[service],
        state: silent ? 'silent' : 'ok',
        seenAt: mark.seenAt,
        version: mark.version,
      },
    ];
  });

  const problems = MODULES.flatMap((module): PanelModuleProblem[] => {
    if (!module.switchable) return [];
    const state = moduleStateOf(controls.get(module.key));
    if (state === 'off') return [{ name: module.name, state, text: 'выключен вами' }];
    if (state === 'fused')
      return [{ name: module.name, state, text: 'предохранитель: 3 сбоя подряд' }];
    const run = module.kind === 'agent' ? runs.get(module.key.slice('agent:'.length)) : undefined;
    return run?.outcome === 'failed'
      ? [{ name: module.name, state: 'failed', text: 'последний запуск — сбой' }]
      : [];
  });

  const worker = beat('worker')?.setup;
  const api = beat('api')?.setup;
  const connected = worker?.['ai'];
  const flag = (setup: typeof worker, key: string) =>
    setup === undefined
      ? ('unknown' as const)
      : setup[key] === true
        ? ('on' as const)
        : ('off' as const);
  return {
    services,
    incidents: incidents.map((incident) => ({
      text: incidentText(incident),
      since: incident.openedAt,
    })),
    modules: { total: MODULES.length, problems },
    connections: [
      ...(Object.keys(AI_PROVIDER_SETUP) as AiProvider[]).map((provider) => {
        const usedAt = lastCalls[provider];
        return {
          name: AI_PROVIDER_SETUP[provider].name,
          use: PROVIDER_USES[provider],
          state:
            worker === undefined
              ? ('unknown' as const)
              : Array.isArray(connected) && connected.includes(provider)
                ? ('on' as const)
                : ('off' as const),
          ...(usedAt === undefined ? {} : { usedAt }),
        };
      }),
      {
        name: 'Gemini, бесплатная квота',
        use: 'массовые задачи без личных данных',
        state: flag(worker, 'ai_free'),
      },
      { name: 'Робот сайтов', use: 'проверка сайтов компаний', state: flag(worker, 'site_robot') },
      {
        name: 'Gmail',
        use: 'письма одной кнопкой и ответы компаний',
        state: flag(worker, 'mailboxes'),
      },
      { name: 'Lemon Squeezy', use: 'оплаты предзаказов', state: flag(api, 'payments') },
      { name: 'Форма заявки', use: 'заявки со страниц', state: flag(api, 'form') },
    ],
    aiTasks: tasks,
  };
}
