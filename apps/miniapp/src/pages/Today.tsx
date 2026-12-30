import { agoText, kyivDayText, plural, usd } from '../format';
import type { Panel } from '../panel';
import { BotRow, Group, Meter, Page, Row, StateMark } from '../ui';

interface Alert {
  readonly text: string;
  readonly note?: string | undefined;
  readonly state: 'warning' | 'over';
}

/** What is wrong right now, the worst first. */
function alerts({ economics, generatedAt, killSwitch, letters, system }: Panel): Alert[] {
  const now = Date.parse(generatedAt);
  const failed = system?.modules.problems.filter((item) => item.state !== 'off').length ?? 0;
  return [
    ...(killSwitch.running
      ? []
      : [{ text: 'Автоматизации на паузе', note: killSwitch.reason, state: 'over' as const }]),
    ...(system?.incidents ?? []).map((incident) => ({
      text: incident.text,
      note: agoText(incident.since, now),
      state: 'over' as const,
    })),
    ...economics.budgets
      .filter((budget) => budget.state !== 'ok')
      .map((budget) => ({
        text: `${budget.label}: ${usd(budget.spentCents)} из ${usd(budget.limitCents)}`,
        note: budget.state === 'over' ? 'лимит месяца исчерпан' : 'больше 80 % лимита месяца',
        state: budget.state === 'over' ? ('over' as const) : ('warning' as const),
      })),
    ...(letters?.alarms ?? []).map((text) => ({ text, state: 'warning' as const })),
    ...(failed === 0
      ? []
      : [
          {
            text: `Модули: ${String(failed)} ${plural(failed, 'требует', 'требуют', 'требуют')} внимания`,
            note: 'подробности — на странице «Система»',
            state: 'warning' as const,
          },
        ]),
  ];
}

export function Today({ panel }: { readonly panel: Panel }) {
  const { decisions, goal, letters } = panel;
  const wrong = alerts(panel);
  return (
    <Page title="Сегодня" note={kyivDayText(panel.generatedAt)}>
      {goal === undefined ? null : (
        <Group>
          <div className="hero">
            <span className="tile-label">Чистыми в день, в среднем за месяц</span>
            <strong>{usd(goal.perDayCents)}</strong>
            <Meter
              label={`Цель ступени ${String(goal.stage)}`}
              value={`${usd(goal.targetPerDayCents)} в день`}
              part={Math.max(0, goal.perDayCents)}
              whole={goal.targetPerDayCents}
              tone="plain"
              note={`За ${String(goal.days)} ${plural(goal.days, 'день', 'дня', 'дней')} месяца: ${usd(goal.netCents)}`}
            />
          </div>
        </Group>
      )}

      {wrong.length === 0 ? null : (
        <Group title="Требует внимания">
          {wrong.map((alert) => (
            <Row
              key={alert.text}
              label={alert.text}
              note={alert.note}
              mark={<StateMark state={alert.state} />}
            />
          ))}
        </Group>
      )}

      <Group title="Ждут вас">
        <BotRow command="day" label="Мой день" note="что сделать сейчас — по одному делу" />
        {letters === undefined ? null : (
          <>
            <BotRow
              command="reply"
              label="Ответить клиентам"
              note={
                letters.waiting.longest === undefined
                  ? 'никто не ждёт'
                  : `дольше всех ждёт ${letters.waiting.longest}`
              }
              value={String(letters.waiting.count)}
            />
            <BotRow
              command="queue"
              label="Отправить письма"
              note="черновики на сегодня, проверка и отправка"
              value={String(letters.drafts)}
            />
          </>
        )}
        <BotRow
          command="decisions"
          label="Запросы на решение"
          note="доступы, тесты, выплаты"
          value={String(decisions.requests)}
        />
        <BotRow
          command="opportunities"
          label="Идеи на решении"
          note="одобрить, доработать, отклонить"
          value={String(decisions.opportunities)}
        />
        <BotRow command="todo" label="Ваши дела" note="что проверено и что ждёт вас" />
      </Group>

      {letters === undefined ? null : <LettersToday letters={letters} />}
    </Page>
  );
}

function LettersToday({ letters }: { readonly letters: NonNullable<Panel['letters']> }) {
  if (letters.mailboxes.length === 0) {
    return (
      <Group title="Письма сегодня">
        <BotRow
          command="mailbox"
          label="Ящиков пока нет"
          note="добавьте рабочий ящик — система начнёт готовить черновики"
        />
      </Group>
    );
  }
  return (
    <Group title="Письма сегодня">
      <Meter
        label="Отправлено"
        value={`${String(letters.sentToday)} из ${String(letters.capToday)}`}
        part={letters.sentToday}
        whole={letters.capToday}
        tone="plain"
        note={
          letters.workingDay
            ? 'больше ящики сегодня не отправят: так они не попадут в спам'
            : 'у клиентов выходной — писем по плану нет'
        }
      />
    </Group>
  );
}
