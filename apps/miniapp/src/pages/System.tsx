import { useState } from 'react';
import { agoText, callPrice, count, microUsd, plural, usd } from '../format';
import type { AiTask, Cycle, Panel, System as SystemData } from '../panel';
import {
  BotRow,
  Group,
  Page,
  Row,
  Segments,
  StateMark,
  Tile,
  Tiles,
  Updating,
  type Option,
} from '../ui';

type Part = 'state' | 'prompts' | 'ideas';

const PARTS: readonly Option<Part>[] = [
  { value: 'state', label: 'Состояние' },
  { value: 'prompts', label: 'Промпт-отдел' },
  { value: 'ideas', label: 'Идеи' },
];

export function System({ panel }: { readonly panel: Panel }) {
  const [part, setPart] = useState<Part>('state');
  const { system } = panel;
  return (
    <Page title="Система">
      <Segments label="Раздел" options={PARTS} value={part} onChange={setPart} />
      {part === 'ideas' ? (
        <Ideas panel={panel} />
      ) : system === undefined ? (
        <Updating />
      ) : part === 'prompts' ? (
        <Prompts tasks={system.aiTasks} />
      ) : (
        <State panel={panel} system={system} />
      )}
    </Page>
  );
}

const SERVICE_STATES = {
  ok: { mark: 'ok', text: 'работает' },
  silent: { mark: 'over', text: 'не отвечает' },
  absent: { mark: 'none', text: 'ещё не запускался' },
} as const;

const PROBLEM_MARKS = { off: 'none', fused: 'over', failed: 'warning' } as const;

const CONNECTION_STATES = {
  on: { mark: 'ok', text: 'подключено' },
  off: { mark: 'none', text: 'нет' },
  unknown: { mark: 'none', text: 'неизвестно' },
} as const;

function State({ panel, system }: { readonly panel: Panel; readonly system: SystemData }) {
  const now = Date.parse(panel.generatedAt);
  const { killSwitch } = panel;
  return (
    <>
      <Group>
        <Row
          mark={<StateMark state={killSwitch.running ? 'ok' : 'over'} />}
          label={killSwitch.running ? 'Автоматизации работают' : 'Автоматизации на паузе'}
          note={killSwitch.reason ?? 'остановить всё — /stop в боте'}
        />
      </Group>

      {system.incidents.length === 0 ? null : (
        <Group title="Сбои сейчас">
          {system.incidents.map((incident) => (
            <Row
              key={`${incident.text} ${incident.since}`}
              mark={<StateMark state="over" />}
              label={incident.text}
              note={agoText(incident.since, now)}
            />
          ))}
        </Group>
      )}

      <Group title="Службы">
        {system.services.map((service) => {
          const state = SERVICE_STATES[service.state];
          return (
            <Row
              key={service.name}
              mark={<StateMark state={state.mark} />}
              label={service.name}
              note={
                service.seenAt === undefined ? undefined : `отметка ${agoText(service.seenAt, now)}`
              }
              value={state.text}
            />
          );
        })}
        <BotRow command="status" label="Полное состояние" />
      </Group>

      <Group title="Модули">
        {system.modules.problems.map((module) => (
          <Row
            key={module.name}
            mark={<StateMark state={PROBLEM_MARKS[module.state]} />}
            label={module.name}
            note={module.text}
          />
        ))}
        <BotRow
          command="modules"
          label={system.modules.problems.length === 0 ? 'Все работают' : 'Включить или выключить'}
          note="агенты, источники и роботы"
          value={count(system.modules.total)}
        />
      </Group>

      <Group
        title="Ключи и API"
        note="Пульт показывает только, подключено или нет: сам ключ не виден никому. Меняются ключи пока в Railway → Variables."
      >
        {system.connections.map((connection) => {
          const state = CONNECTION_STATES[connection.state];
          return (
            <Row
              key={connection.name}
              mark={<StateMark state={state.mark} />}
              label={connection.name}
              note={
                connection.usedAt === undefined
                  ? connection.use
                  : `${connection.use} · работал ${agoText(connection.usedAt, now)}`
              }
              value={state.text}
            />
          );
        })}
        <BotRow command="sources" label="Источники данных" />
      </Group>
    </>
  );
}

/** Where, when and what for each AI works, and what it costs (D-115). */
function Prompts({ tasks }: { readonly tasks: readonly AiTask[] }) {
  const departments = [...new Set(tasks.map((task) => task.department))];
  const cost = tasks.reduce((sum, task) => sum + task.costMicroUsd, 0);
  const calls = tasks.reduce((sum, task) => sum + task.calls, 0);
  return (
    <>
      <Tiles>
        <Tile label="Задач для AI" value={count(tasks.length)} note="у каждой своя инструкция" />
        <Tile
          label="Стоили за месяц"
          value={microUsd(cost)}
          note={`${count(calls)} ${plural(calls, 'вызов', 'вызова', 'вызовов')}`}
        />
      </Tiles>
      {departments.map((department) => (
        <Group key={department} title={department}>
          {tasks
            .filter((task) => task.department === department)
            .map((task) => (
              <PromptRow key={task.task} task={task} />
            ))}
        </Group>
      ))}
      <Group note="Экзамен — доля верных ответов на наших примерах с известным ответом. Работает самая дешёвая модель из тех, кто его сдал. Новую инструкцию включаем только после экзамена.">
        <BotRow command="models" label="Модели и допуск" note="кто сдал, кто ждёт вашего решения" />
      </Group>
    </>
  );
}

function PromptRow({ task }: { readonly task: AiTask }) {
  const who =
    task.model === undefined
      ? 'в этом месяце ещё не работала'
      : [
          task.model,
          ...(task.version === undefined ? [] : [`инструкция ${String(task.version)}`]),
          ...(task.quality === undefined
            ? []
            : [`экзамен ${String(Math.round(task.quality * 100))}\u00a0%`]),
        ].join(' · ');
  return (
    <details className="more">
      <summary className="row">
        <span className="row-text">
          <span>{task.title}</span>
          <small>{who}</small>
        </span>
        <span className="row-value">{task.calls === 0 ? '' : microUsd(task.costMicroUsd)}</span>
        <svg className="chevron" viewBox="0 0 8 14" aria-hidden="true">
          <path d="m1 1 6 6-6 6" />
        </svg>
      </summary>
      <dl>
        <Fact name="Когда" value={task.when} />
        <Fact name="Зачем" value={task.why} />
        <Fact name="Кто проверяет" value={task.check} />
        {task.calls === 0 ? null : (
          <>
            <Fact
              name="Один вызов"
              value={`${callPrice(task.costMicroUsd / task.calls)} · на входе ${count(task.inputTokens)}, в ответе ${count(task.outputTokens)} ${plural(task.outputTokens, 'токен', 'токена', 'токенов')}`}
            />
            <Fact
              name="За месяц"
              value={`${count(task.calls)} ${plural(task.calls, 'вызов', 'вызова', 'вызовов')}, сбоев ${count(task.failed)}`}
            />
          </>
        )}
      </dl>
    </details>
  );
}

function Fact({ name, value }: { readonly name: string; readonly value: string }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{value}</dd>
    </div>
  );
}

const CYCLE_ROWS: readonly (readonly [string, (cycle: Cycle) => string])[] = [
  ['Доказательства', (cycle) => count(cycle.evidence)],
  ['Сигналы', (cycle) => count(cycle.signals)],
  ['Боли', (cycle) => count(cycle.pains)],
  ['Боли подтверждены', (cycle) => count(cycle.painsValidated)],
  ['Идеи', (cycle) => count(cycle.opportunities)],
  ['Идеи на решении', (cycle) => count(cycle.opportunitiesUnderReview)],
  ['Идеи в работе', (cycle) => count(cycle.opportunitiesInWork)],
  ['Способы проверки', (cycle) => count(cycle.hypotheses)],
  ['Тесты запущены', (cycle) => count(cycle.experimentsStarted)],
  ['Тесты закончены', (cycle) => count(cycle.experimentsCompleted)],
  ['Клиенты', (cycle) => count(cycle.customers)],
  ['Выручка', (cycle) => usd(cycle.revenueCents)],
];

/** From a complaint on the internet to money: how many are at each step. */
function Ideas({ panel }: { readonly panel: Panel }) {
  const { stats } = panel;
  return (
    <>
      <Group title="От боли до денег">
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Шаг</th>
                <th scope="col">{stats.days} дней</th>
                <th scope="col">Всего</th>
              </tr>
            </thead>
            <tbody>
              {CYCLE_ROWS.map(([name, read]) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  <td>{read(stats.recent)}</td>
                  <td>{read(stats.allTime)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Group>
      <Group>
        <Row
          label="От сигнала до решения"
          note="половина решений быстрее"
          value={
            stats.decisionLatencyDays === undefined
              ? '—'
              : `${String(stats.decisionLatencyDays)} дн.`
          }
        />
        <Row
          label="Новые знания"
          note={`за ${String(stats.days)} дней`}
          value={count(stats.newKnowledge)}
        />
        <BotRow command="opportunities" label="Идеи с оценкой" />
        <BotRow command="agents" label="Агенты за сутки" />
      </Group>
    </>
  );
}
