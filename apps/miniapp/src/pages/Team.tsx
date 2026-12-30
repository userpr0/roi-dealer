import { useEffect, useState } from 'react';
import { Columns } from '../chart';
import {
  changeText,
  count,
  dayText,
  initials,
  ownDates,
  percentOf,
  plural,
  rangeText,
  usd,
} from '../format';
import {
  loadCard,
  type Bucket,
  type Card,
  type CardQuery,
  type Change,
  type Loaded,
  type Period,
  type Step,
  type TeamItem,
} from '../panel';
import { Refused } from '../refused';
import { telegramApp } from '../telegram';
import {
  BotRow,
  Choice,
  Group,
  LEVEL_WORDS,
  LevelMark,
  LevelWord,
  Meter,
  Page,
  PressRow,
  Row,
  Segments,
  Tile,
  Tiles,
  Updating,
  type Option,
} from '../ui';

const PERIODS: readonly Option<Period>[] = [
  { value: '7d', label: '7 дней' },
  { value: '30d', label: '30 дней' },
  { value: 'month', label: 'Месяц' },
  { value: 'all', label: 'Всё' },
  { value: 'custom', label: 'Даты' },
];

const STEPS: Readonly<Record<Step, string>> = { day: 'Дни', week: 'Недели', month: 'Месяцы' };

const EVERYONE = 'all';

/**
 * The card of a participant (D-107): from the name and the first day of work to results and
 * payouts, for any period. The drop-down switches the person; «Вся команда» sums everybody up.
 */
export function Team({
  team,
  apiUrl,
  attempt,
  query,
  onQuery,
}: {
  readonly team: readonly TeamItem[] | undefined;
  readonly apiUrl: string | undefined;
  /** Grows with every «Обновить». */
  readonly attempt: number;
  readonly query: CardQuery | undefined;
  readonly onQuery: (query: CardQuery) => void;
}) {
  const [first] = team ?? [];
  const known = team?.some((item) => item.code === query?.code) === true ? query : undefined;
  const asked = known ?? (first === undefined ? undefined : usual(first.code));
  if (team === undefined || asked === undefined) {
    return (
      <Page title="Команда">
        <Updating />
      </Page>
    );
  }
  return (
    <Page title="Команда">
      <Group
        note={
          team.length === 1
            ? 'Здесь появится каждый, кому вы откроете доступ к боту. Отделы, команды и тимлидов добавим в этот же список вместе с доступом для людей.'
            : undefined
        }
      >
        <Choice
          label="Кого показать"
          options={team.map((item) => ({
            value: item.code,
            label: item.active ? item.name : `${item.name} — ${item.state ?? 'без доступа'}`,
          }))}
          value={asked.code}
          onChange={(code) => {
            onQuery({ ...asked, code });
          }}
        />
      </Group>
      <PersonCard apiUrl={apiUrl} attempt={attempt} query={asked} onQuery={onQuery} />
    </Page>
  );
}

const usual = (code: string): CardQuery => ({ code, period: '30d' });

interface Shown {
  readonly key: string;
  readonly result: Loaded<Card>;
}

function PersonCard({
  apiUrl,
  attempt,
  query,
  onQuery,
}: {
  readonly apiUrl: string | undefined;
  readonly attempt: number;
  readonly query: CardQuery;
  readonly onQuery: (query: CardQuery) => void;
}) {
  const [shown, setShown] = useState<Shown>();
  const key = JSON.stringify([attempt, query]);

  useEffect(() => {
    const controller = new AbortController();
    const [, wanted] = JSON.parse(key) as [number, CardQuery];
    void loadCard(apiUrl, telegramApp()?.initData, wanted, controller.signal).then((result) => {
      if (!controller.signal.aborted) setShown({ key, result });
    });
    return () => {
      controller.abort();
    };
  }, [apiUrl, key]);

  if (shown === undefined) return <p className="wait">Загрузка…</p>;
  const { result } = shown;
  if (result.kind === 'not_found') return <Updating />;
  if (result.kind !== 'ok') return <Refused result={result} />;
  return (
    <div className={shown.key === key ? undefined : 'stale'} aria-busy={shown.key !== key}>
      <CardView card={result.data} query={query} onQuery={onQuery} />
    </div>
  );
}

function CardView({
  card,
  query,
  onQuery,
}: {
  readonly card: Card;
  readonly query: CardQuery;
  readonly onQuery: (query: CardQuery) => void;
}) {
  return (
    <>
      <Header card={card} />
      <Plan card={card} />
      <Filters card={card} query={query} onQuery={onQuery} />
      <Results card={card} />
      <Trend card={card} />
      {card.focus === undefined ? null : (
        <Group title="Главное на неделю">
          <Row label={card.focus.title} note={card.focus.text} />
        </Group>
      )}
      <Scores card={card} />
      <People card={card} query={query} onQuery={onQuery} />
      <Payouts card={card} />
      <Mailboxes card={card} />
    </>
  );
}

function Header({ card }: { readonly card: Card }) {
  const { startedOn, trial } = card;
  return (
    <Group>
      <div className="person">
        <span className="avatar" aria-hidden="true">
          {card.code === EVERYONE ? <TeamSign /> : initials(card.name)}
        </span>
        <span className="row-text">
          <strong>{card.name}</strong>
          <small>{card.role}</small>
        </span>
      </div>
      <Row
        label="Работа началась"
        value={startedOn === undefined ? 'с первого письма' : dayText(startedOn)}
      />
      {trial === undefined ? null : (
        <Row
          label="День работы"
          value={`${count(trial.day)}-й`}
          note={
            trial.nextCheck === undefined
              ? 'проверки испытательного срока пройдены'
              : `проверка на ${String(trial.nextCheck.day)}-й день — ${dayText(trial.nextCheck.on)}`
          }
        />
      )}
      {card.active ? null : <Row label="Доступ" value={card.state ?? 'закрыт'} />}
      {card.code === 'owner' ? (
        <BotRow
          command="reply"
          label="Клиенты ждут ответа"
          note={waitingNote(card)}
          value={count(card.waiting.count)}
        />
      ) : (
        <Row
          label="Клиенты ждут ответа"
          note={waitingNote(card)}
          value={count(card.waiting.count)}
        />
      )}
    </Group>
  );
}

const waitingNote = (card: Card): string =>
  card.waiting.longest === undefined ? 'никто не ждёт' : `дольше всех — ${card.waiting.longest}`;

function TeamSign() {
  return (
    <svg viewBox="0 0 24 24">
      <circle cx="9" cy="9" r="3.2" />
      <path d="M3.5 18.5c.5-3.2 2.7-5 5.5-5s5 1.8 5.5 5" />
      <path d="M15.2 6.1a3.2 3.2 0 0 1 0 5.8M16.8 13.9c2 .6 3.3 2.2 3.7 4.6" />
    </svg>
  );
}

const PLAN_LABELS: Readonly<Record<Step, string>> = {
  day: 'Сегодня',
  week: 'Неделя',
  month: 'Месяц',
};

function planNote(card: Card, item: Card['progress'][number]): string {
  if (item.plan === 0) {
    if (item.sent > 0) return 'сверх плана';
    return item.step === 'day' && !card.workingDay
      ? 'у клиентов выходной'
      : 'плана ещё нет: он начнётся с первого письма';
  }
  if (item.sent >= item.plan) return 'план выполнен';
  const missing = item.pace - item.sent;
  return [
    item.level === undefined ? 'идёт' : LEVEL_WORDS[item.level],
    ...(item.step !== 'day' && missing > 0
      ? [`к этому дню не хватает ${count(missing)} ${letters(missing)}`]
      : []),
    ...(item.sent + item.room < item.plan
      ? [`ящики отправят ещё не больше ${count(item.room)}`]
      : []),
  ].join(' · ');
}

const letters = (value: number): string => plural(value, 'письма', 'писем', 'писем');

/** The plan of today, of the week and of the month; the period below does not change it. */
function Plan({ card }: { readonly card: Card }) {
  return (
    <Group
      title="План писем"
      note={
        card.progress.some((item) => item.plan > 0)
          ? 'Чёрточка на полосе — где нужно быть к сегодняшнему дню.'
          : undefined
      }
    >
      {card.progress.map((item) => (
        <Meter
          key={item.step}
          label={PLAN_LABELS[item.step]}
          value={item.plan === 0 ? count(item.sent) : `${count(item.sent)} из ${count(item.plan)}`}
          part={item.sent}
          whole={item.plan}
          pace={item.step === 'day' ? undefined : item.pace}
          tone={item.level ?? 'plain'}
          note={planNote(card, item)}
        />
      ))}
    </Group>
  );
}

function Filters({
  card,
  query,
  onQuery,
}: {
  readonly card: Card;
  readonly query: CardQuery;
  readonly onQuery: (query: CardQuery) => void;
}) {
  const { period, today } = card;
  const { code } = query;
  const from = query.from ?? period.from;
  const to = query.to ?? period.to;
  const dates = (changed: 'from' | 'to', day: string) => {
    if (day === '' || day > today) return;
    const next = changed === 'from' ? ownDates('from', day, to) : ownDates('to', from, day);
    onQuery({ code, period: 'custom', ...next });
  };
  return (
    <div className="filters">
      <h2>Результаты</h2>
      <Segments
        label="Период"
        options={PERIODS}
        value={query.period}
        onChange={(value) => {
          onQuery(
            value === 'custom'
              ? { code, period: value, from: period.from, to: period.to }
              : { code, period: value },
          );
        }}
      />
      {query.period === 'custom' ? (
        <div className="dates">
          <label>
            <span>с</span>
            <input
              type="date"
              value={from}
              max={today}
              onChange={(event) => {
                dates('from', event.target.value);
              }}
            />
          </label>
          <label>
            <span>по</span>
            <input
              type="date"
              value={to}
              max={today}
              onChange={(event) => {
                dates('to', event.target.value);
              }}
            />
          </label>
        </div>
      ) : null}
      {period.steps.length < 2 ? null : (
        <Segments
          label="Шаг графика"
          options={period.steps.map((step) => ({ value: step, label: STEPS[step] }))}
          value={period.step}
          onChange={(step) => {
            onQuery({ ...query, step });
          }}
        />
      )}
    </div>
  );
}

function Results({ card }: { readonly card: Card }) {
  const { changes, period, totals } = card;
  const change = (key: Change['key'], otherwise: string) => {
    const found = changes.find((item) => item.key === key);
    return found === undefined
      ? { note: otherwise }
      : { note: changeText(found.before, found.after), direction: found.direction };
  };
  const { speed } = totals;
  return (
    <>
      <Tiles>
        <Tile
          label="Письма"
          value={count(totals.letters)}
          {...change('letters', totals.plan === 0 ? 'плана нет' : `по плану ${count(totals.plan)}`)}
        />
        <Tile label="Ответили" value={count(totals.replied)} {...change('replied', 'компаний')} />
        <Tile
          label="Интерес"
          value={count(totals.interested)}
          {...change('interested', 'просят подробнее')}
        />
        <Tile label="Сделки" value={count(totals.deals)} {...change('deals', 'по прайсу')} />
        <Tile
          label="Оплачено"
          value={usd(totals.money)}
          {...change('money', 'клиентами этих сделок')}
        />
        <Tile
          label="Ответ за час"
          value={speed.total === 0 ? '—' : percentOf(speed.inTime, speed.total)}
          note={
            speed.total === 0
              ? 'ответов ещё не было'
              : `${count(speed.inTime)} из ${count(speed.total)}`
          }
        />
      </Tiles>
      <p className="group-note">
        {rangeText(period.from, period.to)}
        {period.before === undefined
          ? ''
          : `. Стрелки — против ${rangeText(period.before.from, period.before.to)}`}
        . Дни — по времени клиентов.
      </p>
    </>
  );
}

type Measure = 'letters' | 'replied' | 'deals' | 'moneyCents';

const MEASURES: readonly Option<Measure>[] = [
  { value: 'letters', label: 'Письма' },
  { value: 'replied', label: 'Ответы' },
  { value: 'deals', label: 'Сделки' },
  { value: 'moneyCents', label: 'Деньги' },
];

const EMPTY: Readonly<Record<Measure, string>> = {
  letters: 'За этот период писем не было.',
  replied: 'За этот период никто не ответил.',
  deals: 'За этот период сделок не было.',
  moneyCents: 'За этот период оплат не было.',
};

/** How the work goes from day to day, from week to week, from month to month. */
function Trend({ card }: { readonly card: Card }) {
  const [measure, setMeasure] = useState<Measure>('letters');
  const { buckets, period, totals } = card;
  const money = measure === 'moneyCents';
  const total = { letters: totals.letters, replied: totals.replied, deals: totals.deals };
  return (
    <Group title="Как идёт работа">
      <div className="chart-box">
        <Segments label="Что показать" options={MEASURES} value={measure} onChange={setMeasure} />
        <Columns
          key={`${card.code} ${period.from} ${period.to} ${period.step} ${measure}`}
          columns={buckets.map((bucket: Bucket) => ({
            from: bucket.from,
            to: bucket.to,
            value: bucket[measure],
            ...(measure === 'letters' ? { plan: bucket.plan } : {}),
          }))}
          step={period.step}
          label={MEASURES.find((item) => item.value === measure)?.label ?? ''}
          total={money ? usd(totals.money) : count(total[measure])}
          totalNote={rangeText(period.from, period.to)}
          format={money ? usd : count}
          empty={EMPTY[measure]}
        />
      </div>
    </Group>
  );
}

function Scores({ card }: { readonly card: Card }) {
  return (
    <Group
      title="Показатели"
      note="Оценку ставит код по этим числам, а не AI. Мало данных — без оценки."
    >
      {card.scores.map((score) => (
        <Row
          key={score.key}
          mark={<LevelMark level={score.level} />}
          label={score.title}
          note={
            <>
              <LevelWord level={score.level} /> · {score.text}
              {score.note === undefined ? '' : `; ${score.note}`}
            </>
          }
        />
      ))}
    </Group>
  );
}

function People({
  card,
  query,
  onQuery,
}: {
  readonly card: Card;
  readonly query: CardQuery;
  readonly onQuery: (query: CardQuery) => void;
}) {
  if (card.people === undefined) return null;
  return (
    <Group
      title="Кто сколько сделал"
      note="Нажмите на человека — откроется его карточка за этот же период."
    >
      {card.people.map((person) => (
        <PressRow
          key={person.code}
          mark={<LevelMark level={person.level} />}
          label={person.name}
          note={`писем ${count(person.letters)}${person.plan === 0 ? '' : ` из ${count(person.plan)}`} · ответили ${count(person.replied)} · сделок ${count(person.deals)}`}
          value={usd(person.moneyCents)}
          onPress={() => {
            onQuery({ ...query, code: person.code });
            window.scrollTo({ top: 0 });
          }}
        />
      ))}
    </Group>
  );
}

function Payouts({ card }: { readonly card: Card }) {
  const { payouts } = card;
  if (payouts === undefined) return null;
  return (
    <>
      <Group
        title="Выплаты"
        note="Каждую выплату одобряете вы и переводите сами: система денег не отправляет."
      >
        <Row label="Выплачено за всё время" value={usd(payouts.paidCents)} strong />
        <Row label="За выбранный период" value={usd(payouts.periodCents)} />
        <Row label="К выплате" note="одобрено, ещё не отправлено" value={usd(payouts.dueCents)} />
        <Row label="Ждёт вашего решения" value={usd(payouts.askedCents)} />
        <BotRow command="rewards" label="Вклады и начисления" />
      </Group>
      {payouts.items.length === 0 ? null : (
        <Group title="История выплат">
          {payouts.items.map((item, index) => (
            <Row
              key={`${item.on} ${String(index)}`}
              label={dayText(item.on)}
              note={item.note === undefined ? item.state : `${item.state} · ${item.note}`}
              value={usd(item.amountCents)}
            />
          ))}
        </Group>
      )}
    </>
  );
}

function Mailboxes({ card }: { readonly card: Card }) {
  return (
    <Group title="Ящики">
      {card.mailboxes.length === 0 ? (
        <Row label="Ящика пока нет" note="без ящика письма не отправить" />
      ) : (
        card.mailboxes.map((mailbox) => (
          <Row
            key={mailbox.code}
            label={mailbox.active ? mailbox.code : `${mailbox.code} · на паузе`}
            note={
              mailbox.firstSentOn === undefined
                ? 'ещё не отправлял'
                : `пишет с ${dayText(mailbox.firstSentOn)}`
            }
            value={`до ${String(mailbox.cap)} в день`}
          />
        ))
      )}
      {card.code === 'owner' ? <BotRow command="mailbox" label="Управлять ящиками" /> : null}
    </Group>
  );
}
