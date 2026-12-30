import { count, decimal, microUsd, monthText, plural, share, usd } from '../format';
import type { Panel, Test } from '../panel';
import { BotRow, Group, Meter, Page, Row, Tile, Tiles } from '../ui';

/** The value in the unit of its metric: «заявки / посетители ≥ 5 %» → «4,2 %». */
const metricValue = (metric: string, value: number | undefined): string =>
  value === undefined ? '—' : `${decimal(value)}${metric.endsWith('%') ? '\u00a0%' : ''}`;

const percent = (value: number | undefined): string =>
  value === undefined ? '—' : `${String(Math.round(value))}\u00a0%`;

/** The month's money and the tests that spend it: the same numbers as /economics of the bot. */
export function Money({ panel }: { readonly panel: Panel }) {
  const { economics, experiments, goal } = panel;
  const income = economics.paymentsCents - economics.refundsCents;
  return (
    <Page title="Деньги" note={monthText(economics.month)}>
      <Tiles>
        <Tile
          label="Получено"
          value={usd(income)}
          note={
            economics.refundsCents === 0
              ? 'без возвратов'
              : `возвраты ${usd(economics.refundsCents)}`
          }
        />
        <Tile label="Расходы" value={usd(economics.totalCostsCents)} note="всё за месяц" />
        <Tile
          label="Чистыми"
          value={usd(goal?.netCents ?? income - economics.totalCostsCents)}
          note={goal === undefined ? 'за месяц' : `${usd(goal.perDayCents)} в день`}
        />
        <Tile
          label="Клиенты"
          value={count(economics.customers)}
          note={`возврат вложений ${percent(economics.roiPercent)}`}
        />
      </Tiles>

      <Group
        title="Лимиты месяца"
        note="AI не потратит больше лимита месяца: остаток делится на оставшиеся дни."
      >
        {economics.budgets.map((budget) => (
          <Meter
            key={budget.label}
            label={budget.label}
            value={`${usd(budget.spentCents)} из ${usd(budget.limitCents)}`}
            part={budget.spentCents}
            whole={budget.limitCents}
            tone={budget.state === 'ok' ? 'plain' : budget.state}
            note={
              budget.state === 'ok'
                ? undefined
                : budget.state === 'over'
                  ? 'лимит исчерпан'
                  : 'больше 80 % лимита'
            }
          />
        ))}
        <Meter
          label="AI сегодня"
          value={`${microUsd(economics.aiTodayMicroUsd)} из ${microUsd(economics.aiAllowanceMicroUsd)}`}
          part={economics.aiTodayMicroUsd}
          whole={economics.aiAllowanceMicroUsd}
          tone={economics.aiTodayMicroUsd >= economics.aiAllowanceMicroUsd ? 'over' : 'plain'}
        />
        {(economics.otherCosts ?? []).map((cost) => (
          <Row key={cost.label} label={cost.label} value={usd(cost.spentCents)} />
        ))}
        <BotRow command="economics" label="Отчёт месяца в боте" note="расходы, лимиты, выручка" />
      </Group>

      <Group title="Тесты идей">
        <Row
          label="Идут"
          note={`потрачено ${usd(economics.tests.spentCents)} из одобренных ${usd(economics.tests.approvedCents)}`}
          value={count(economics.tests.active)}
        />
        <Row
          label="Предзаказы"
          note="обязательство: если продукта не будет, деньги возвращаются"
          value={usd(economics.preordersCents)}
        />
        {economics.costPerTestedHypothesisCents === undefined ? null : (
          <Row label="Цена одной проверки" value={usd(economics.costPerTestedHypothesisCents)} />
        )}
        <BotRow command="experiments" label="Запуск и итоги тестов" />
      </Group>
      {experiments.map((test) => (
        <TestCard key={test.number} test={test} />
      ))}

      <Group title="Клиенты и выплаты">
        <BotRow command="clients" label="Клиенты" note="воронка, работы, оплаты" />
        <BotRow command="rewards" label="Выплаты людям" note="вклады, начисления, что к выплате" />
      </Group>
    </Page>
  );
}

function TestCard({ test }: { readonly test: Test }) {
  const spentTone =
    test.spentCents >= test.budgetCents
      ? 'over'
      : test.spentCents >= test.stopLossCents
        ? 'warning'
        : 'plain';
  return (
    <Group title={`Тест №${String(test.number)}`}>
      <Row
        label={test.title}
        note={`${test.method} · ${test.status}${test.overdue ? ' · срок вышел' : ''}`}
      />
      {test.day === undefined ? null : (
        <Meter
          label="Срок"
          value={`день ${String(Math.min(test.day, test.days))} из ${String(test.days)}`}
          part={test.day}
          whole={test.days}
          tone={test.overdue ? 'over' : 'plain'}
        />
      )}
      <Row
        label="Что меряем"
        note={test.metric}
        value={`${metricValue(test.metric, test.value)}${test.reached ? ' ✓' : ''}`}
      />
      <Meter
        label="Потрачено"
        value={`${usd(test.spentCents)} из ${usd(test.budgetCents)}`}
        part={test.spentCents}
        whole={test.budgetCents}
        pace={test.stopLossCents}
        tone={spentTone}
        note={`чёрточка — стоп на ${usd(test.stopLossCents)}, это ${String(Math.round(share(test.stopLossCents, test.budgetCents)))} % бюджета`}
      />
      <Row
        label="Выручка"
        note={`${count(test.customers)} ${plural(test.customers, 'клиент', 'клиента', 'клиентов')} · возврат вложений ${percent(test.roiPercent)}`}
        value={usd(test.revenueCents)}
      />
    </Group>
  );
}
