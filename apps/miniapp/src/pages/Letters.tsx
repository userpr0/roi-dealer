import { useState } from 'react';
import { capital, count, percentOf, usd } from '../format';
import type { LetterNumbers, Letters as LettersData } from '../panel';
import {
  BotRow,
  Choice,
  Group,
  Meter,
  Page,
  Row,
  Segments,
  Tile,
  Tiles,
  Updating,
  type Option,
} from '../ui';

type Span = 'week' | 'all';

/** Letters to companies: the same numbers as /outreach of the bot. */
export function Letters({ letters }: { readonly letters: LettersData | undefined }) {
  const [span, setSpan] = useState<Span>('week');
  if (letters === undefined) {
    return (
      <Page title="Письма">
        <Updating />
      </Page>
    );
  }
  const spans: readonly Option<Span>[] = [
    { value: 'week', label: `${String(letters.days)} дней` },
    { value: 'all', label: 'Всё время' },
  ];
  const numbers = letters[span];
  return (
    <Page title="Письма" note="Все продавцы вместе, дни — по времени клиентов">
      <Segments label="Период" options={spans} value={span} onChange={setSpan} />
      <Tiles>
        <Tile
          label="Письма"
          value={count(numbers.letters)}
          note={`первых ${count(numbers.first)}`}
        />
        <Tile label="Ответили" value={count(numbers.replied)} note="компаний" />
        <Tile label="Интерес" value={count(numbers.interested)} note="просят подробнее" />
        <Tile label="Сделки" value={count(numbers.deals)} note="по прайсу" />
        <Tile label="Вернулись" value={count(numbers.returned)} note="адрес не принял" />
        <Tile label="Жалобы" value={count(numbers.complaints)} note="норма — ноль" />
      </Tiles>

      <Funnel numbers={letters.all} />

      <Group title="Ящики">
        {letters.mailboxes.length === 0 ? (
          <Row label="Ящиков пока нет" note="добавить — /mailbox add в боте" />
        ) : (
          letters.mailboxes.map((mailbox) => (
            <Meter
              key={mailbox.code}
              label={mailbox.pause === undefined ? mailbox.code : `${mailbox.code} · на паузе`}
              value={`${String(mailbox.sentToday)} из ${String(mailbox.cap)}`}
              part={mailbox.sentToday}
              whole={mailbox.cap}
              tone="plain"
              note={mailbox.pause ?? 'отправлено сегодня'}
            />
          ))
        )}
        <BotRow command="mailbox" label="Управлять ящиками" note="добавить, пауза, включить" />
      </Group>

      <Group title="База компаний">
        {letters.companies.length === 0 ? (
          <Row label="Пока пусто" note="компании собирает система после одобрения источника" />
        ) : (
          letters.companies.map((item) => (
            <Row key={item.label} label={item.label} value={count(item.count)} />
          ))
        )}
        <BotRow command="companies" label="Открыть компании" note="проверки сайтов и находки" />
      </Group>

      <Cuts cuts={letters.cuts} />

      {letters.booking.length === 0 ? null : (
        <Group
          title="Какой повод лучше"
          note="Проверка двух поводов написать; решает код по числам"
        >
          {letters.booking.map((line) => (
            <Row key={line} label={capital(line.replace(/^• /, ''))} />
          ))}
        </Group>
      )}

      {letters.prices.length === 0 ? null : (
        <Group title="Вступительная цена">
          {letters.prices.map((price) => (
            <Row
              key={price.label}
              label={capital(price.label)}
              note={`написали ${count(price.written)}, сделок ${count(price.deals)}`}
              value={usd(price.moneyCents)}
            />
          ))}
        </Group>
      )}

      <Group>
        <BotRow command="outreach" label="Все цифры писем в боте" />
      </Group>
    </Page>
  );
}

/** From the first letter to a deal, all time: which step loses the most. */
function Funnel({ numbers }: { readonly numbers: LetterNumbers }) {
  const { first, replied, interested, deals } = numbers;
  const steps = [
    ['Написали', first],
    ['Ответили', replied],
    ['Интерес', interested],
    ['Сделки', deals],
  ] as const;
  return (
    <Group title="Путь клиента" note="За всё время. Доля — от компаний, которым написали.">
      {first === 0 ? (
        <Row label="Писем ещё не было" />
      ) : (
        steps.map(([label, value]) => (
          <Meter
            key={label}
            label={label}
            value={
              label === 'Написали' ? count(value) : `${count(value)} · ${percentOf(value, first)}`
            }
            part={value}
            whole={first}
            tone="plain"
          />
        ))
      )}
    </Group>
  );
}

/** One question at a time: which niche, area, version, mailbox or seller works better. */
function Cuts({ cuts }: { readonly cuts: LettersData['cuts'] }) {
  const [title, setTitle] = useState<string>();
  const cut = cuts.find((item) => item.title === title) ?? cuts[0];
  if (cut === undefined) return null;
  return (
    <Group
      title="Что работает лучше"
      note="Справа — доля ответивших. Сравнивать можно после 300 компаний в строке."
    >
      <Choice
        label="Сравнить"
        options={cuts.map((item) => ({ value: item.title, label: item.title }))}
        value={cut.title}
        onChange={setTitle}
      />
      {cut.rows.map((row) => (
        <Row
          key={row.label}
          label={capital(row.label)}
          note={`ответили ${count(row.replied)} из ${count(row.written)} · интерес ${count(row.interested)} · сделок ${count(row.deals)}`}
          value={percentOf(row.replied, row.written)}
        />
      ))}
    </Group>
  );
}
