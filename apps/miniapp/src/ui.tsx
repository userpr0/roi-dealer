import type { ReactNode } from 'react';
import { share } from './format';
import type { Level, Tone } from './panel';
import { linksToBot, openInBot, tick } from './telegram';
import type { BotCommand } from './bot-link';

/*
 * The pieces the pages are made of, in the classic look of a phone's settings: grouped lists on
 * white cards, thin lines, one blue accent. Everything a colour says is also said in words.
 */

export function Page({
  title,
  note,
  children,
}: {
  readonly title: string;
  readonly note?: string | undefined;
  readonly children: ReactNode;
}) {
  return (
    <>
      <header className="title">
        <h1>{title}</h1>
        {note === undefined ? null : <p>{note}</p>}
      </header>
      {children}
    </>
  );
}

/** A titled group: a card with rows, and a small explanation under it. */
export function Group({
  title,
  note,
  action,
  children,
}: {
  readonly title?: string | undefined;
  readonly note?: ReactNode;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="group">
      {title === undefined ? null : (
        <div className="group-title">
          <h2>{title}</h2>
          {action}
        </div>
      )}
      <div className="card">{children}</div>
      {note === undefined ? null : <p className="group-note">{note}</p>}
    </section>
  );
}

export function Row({
  label,
  note,
  value,
  strong,
  mark,
}: {
  readonly label: ReactNode;
  readonly note?: ReactNode;
  readonly value?: ReactNode;
  readonly strong?: boolean;
  readonly mark?: ReactNode;
}) {
  return (
    <div className="row">
      {mark}
      <span className="row-text">
        <span>{label}</span>
        {note === undefined ? null : <small>{note}</small>}
      </span>
      {value === undefined ? null : (
        <span className={strong === true ? 'row-value strong' : 'row-value'}>{value}</span>
      )}
    </div>
  );
}

const CHEVRON = (
  <svg className="chevron" viewBox="0 0 8 14" aria-hidden="true">
    <path d="m1 1 6 6-6 6" />
  </svg>
);

/** A row that does something when pressed. */
export function PressRow({
  label,
  note,
  value,
  mark,
  onPress,
}: {
  readonly label: ReactNode;
  readonly note?: ReactNode;
  readonly value?: ReactNode;
  readonly mark?: ReactNode;
  readonly onPress: () => void;
}) {
  return (
    <button
      type="button"
      className="row press"
      onClick={() => {
        tick();
        onPress();
      }}
    >
      {mark}
      <span className="row-text">
        <span>{label}</span>
        {note === undefined ? null : <small>{note}</small>}
      </span>
      {value === undefined ? null : <span className="row-value">{value}</span>}
      {CHEVRON}
    </button>
  );
}

/** A row that opens a command of the bot; without the bot's name it only tells the command. */
export function BotRow({
  command,
  label,
  note,
  value,
  mark,
}: {
  readonly command: BotCommand;
  readonly label: string;
  readonly note?: ReactNode;
  readonly value?: ReactNode;
  readonly mark?: ReactNode;
}) {
  if (!linksToBot) {
    return <Row label={label} note={note ?? `в боте: /${command}`} value={value} mark={mark} />;
  }
  return (
    <PressRow
      label={label}
      note={note}
      value={value}
      mark={mark}
      onPress={() => {
        openInBot(command);
      }}
    />
  );
}

export interface Option<T extends string> {
  readonly value: T;
  readonly label: string;
}

/** The segmented control: one choice of a few. */
export function Segments<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  readonly label: string;
  readonly options: readonly Option<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
}) {
  return (
    <div className="segments" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => {
            if (option.value === value) return;
            tick();
            onChange(option.value);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** A drop-down list in a row: the phone shows its own wheel or menu. */
export function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  readonly label: string;
  readonly options: readonly Option<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
}) {
  return (
    <label className="row choice">
      <span className="row-text">{label}</span>
      <span className="choice-value">
        <select
          value={value}
          onChange={(event) => {
            const chosen = options.find((option) => option.value === event.target.value);
            if (chosen === undefined) return;
            tick();
            onChange(chosen.value);
          }}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        <svg viewBox="0 0 10 14" aria-hidden="true">
          <path d="m1.5 5 3.5-3.5L8.5 5M1.5 9 5 12.5 8.5 9" />
        </svg>
      </span>
    </label>
  );
}

export function Tiles({ children }: { readonly children: ReactNode }) {
  return <div className="tiles">{children}</div>;
}

/** One number: its name, the number, and what it is measured against. */
export function Tile({
  label,
  value,
  note,
  direction,
}: {
  readonly label: string;
  readonly value: string;
  readonly note?: string | undefined;
  /** An arrow before the note: which way the number went. */
  readonly direction?: 'up' | 'down' | 'flat' | undefined;
}) {
  return (
    <div className="tile">
      <span className="tile-label">{label}</span>
      <strong>{value}</strong>
      {note === undefined ? null : (
        <span className="tile-note">
          {direction === 'up' ? '↑ ' : direction === 'down' ? '↓ ' : ''}
          {note}
        </span>
      )}
    </div>
  );
}

/** A bar of how much is used or done; `pace` marks where it should be by now. */
export function Meter({
  label,
  value,
  part,
  whole,
  pace,
  tone,
  note,
}: {
  readonly label: ReactNode;
  readonly value: string;
  readonly part: number;
  readonly whole: number;
  readonly pace?: number | undefined;
  readonly tone: Tone | Level | 'plain';
  readonly note?: ReactNode;
}) {
  const filled = share(part, whole);
  return (
    <div className="meter">
      <div className="meter-head">
        <span>{label}</span>
        <span className="meter-value">{value}</span>
      </div>
      <div
        className="track"
        role="meter"
        aria-valuenow={Math.round(filled)}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={value}
        aria-label={typeof label === 'string' ? label : undefined}
      >
        <span className={`fill ${tone}`} style={{ width: `${String(filled)}%` }} />
        {pace === undefined || pace <= 0 || pace >= whole ? null : (
          <span className="pace" style={{ left: `${String(share(pace, whole))}%` }} />
        )}
      </div>
      {note === undefined ? null : <small>{note}</small>}
    </div>
  );
}

export const LEVEL_WORDS: Readonly<Record<Level, string>> = {
  good: 'хорошо',
  fair: 'можно подтянуть',
  weak: 'нужно поработать',
  bad: 'плохо',
};

const LEVEL_SIGNS: Readonly<Record<Level, string>> = {
  good: 'm5.5 9.2 2.4 2.4 4.8-5',
  fair: 'M5.6 9h6.8',
  weak: 'M9 5v4.6M9 12.6v.2',
  bad: 'm6.2 6.2 5.6 5.6m0-5.6-5.6 5.6',
};

/** The colour of an indicator: a sign of its own shape and a word, never the colour alone. */
export function LevelMark({ level }: { readonly level: Level | undefined }) {
  return (
    <svg className={`sign ${level ?? 'none'}`} viewBox="0 0 18 18" aria-hidden="true">
      <circle cx="9" cy="9" r="8.5" />
      <path d={level === undefined ? 'M7 9h.01M11 9h.01' : LEVEL_SIGNS[level]} />
    </svg>
  );
}

export function LevelWord({ level }: { readonly level: Level | undefined }) {
  return <span className="level">{level === undefined ? 'мало данных' : LEVEL_WORDS[level]}</span>;
}

/** Works, needs a look, stands still: a sign for the lists of the system. */
export function StateMark({ state }: { readonly state: 'ok' | 'warning' | 'over' | 'none' }) {
  const level = { ok: 'good', warning: 'weak', over: 'bad', none: undefined } as const;
  return <LevelMark level={level[state]} />;
}

export function Notice({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="group">
      <div className="card notice">
        <h2>{title}</h2>
        <p>{children}</p>
      </div>
    </section>
  );
}

/** The api of a minute ago does not know this section yet. */
export function Updating() {
  return (
    <Notice title="Сервер обновляется">
      Эта страница появится через несколько минут — нажмите «Обновить» вверху.
    </Notice>
  );
}
