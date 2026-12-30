import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { columnAt, niceTop, rangeText, tickIndexes, tickText } from './format';
import type { Step } from './panel';
import { tick } from './telegram';

export interface Column {
  readonly from: string;
  readonly to: string;
  readonly value: number;
  /** What it should have been; drawn as a dashed mark across the column. */
  readonly plan?: number | undefined;
}

/**
 * Columns over time, one measure at a time. A finger, a mouse or the arrow keys pick a column and
 * its number shows above, as in a phone's health app; the same numbers are in a table below.
 */
export function Columns({
  columns,
  step,
  label,
  total,
  totalNote,
  format,
  empty,
}: {
  readonly columns: readonly Column[];
  readonly step: Step;
  /** What is counted, e.g. «Письма». */
  readonly label: string;
  /** The number of the whole period, shown while no column is picked. */
  readonly total: string;
  readonly totalNote: string;
  readonly format: (value: number) => string;
  readonly empty: string;
}) {
  const plot = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<number>();
  const planned = columns.some((column) => (column.plan ?? 0) > 0);
  const top = niceTop(Math.max(0, ...columns.map((item) => Math.max(item.value, item.plan ?? 0))));
  const height = (value: number) => `${String(Math.min(100, Math.max(0, (value / top) * 100)))}%`;
  const marks = new Set(tickIndexes(columns.length));
  const column = picked === undefined ? undefined : columns[picked];
  const nothing = columns.every((item) => item.value === 0 && (item.plan ?? 0) === 0);

  const pick = (index: number) => {
    if (index !== picked) tick();
    setPicked(index);
  };
  const point = (event: PointerEvent<HTMLDivElement>) => {
    const box = plot.current?.getBoundingClientRect();
    if (box !== undefined) pick(columnAt(event.clientX - box.left, box.width, columns.length));
  };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    const last = columns.length - 1;
    const current = picked ?? last;
    const next =
      event.key === 'ArrowLeft'
        ? Math.max(0, picked === undefined ? last : current - 1)
        : event.key === 'ArrowRight'
          ? Math.min(last, current + 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : undefined;
    if (event.key === 'Escape') setPicked(undefined);
    if (next === undefined) return;
    event.preventDefault();
    pick(next);
  };

  return (
    <div className="chart">
      <div className="chart-head" aria-live="polite">
        <span className="tile-label">
          {column === undefined ? totalNote : rangeText(column.from, column.to, step)}
        </span>
        <strong>{column === undefined ? total : format(column.value)}</strong>
        <span className="tile-note">
          {column?.plan === undefined ? ' ' : `по плану ${format(column.plan)}`}
        </span>
      </div>
      {nothing ? (
        <p className="chart-empty">{empty}</p>
      ) : (
        <>
          <div className="chart-body">
            <div
              ref={plot}
              className={picked === undefined ? 'plot' : 'plot picked'}
              role="group"
              aria-label={`${label}: график, стрелки влево и вправо выбирают столбец`}
              tabIndex={0}
              onPointerDown={point}
              onPointerMove={(event) => {
                if (event.pointerType === 'mouse' || event.buttons > 0) point(event);
              }}
              onPointerLeave={(event) => {
                if (event.pointerType === 'mouse') setPicked(undefined);
              }}
              onKeyDown={keys}
            >
              {columns.map((item, index) => (
                <div key={item.from} className={index === picked ? 'column on' : 'column'}>
                  <span className="bar" style={{ height: height(item.value) }} />
                  {(item.plan ?? 0) > 0 ? (
                    <span className="plan" style={{ bottom: height(item.plan ?? 0) }} />
                  ) : null}
                </div>
              ))}
            </div>
            <div className="scale" aria-hidden="true">
              <span>{format(top)}</span>
              <span>{format(top / 2)}</span>
              <span>0</span>
            </div>
            <div className="ticks" aria-hidden="true">
              {columns.map((item, index) => (
                <span key={item.from}>
                  {marks.has(index) ? <i>{tickText(item.from, step, columns.length)}</i> : null}
                </span>
              ))}
            </div>
          </div>
          {planned ? (
            <p className="chart-key">
              <span className="plan-key" /> план
            </p>
          ) : null}
          <details className="table-view">
            <summary>Показать таблицей</summary>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col">Когда</th>
                    <th scope="col">{label}</th>
                    {planned ? <th scope="col">План</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {columns.map((item) => (
                    <tr key={item.from}>
                      <th scope="row">{rangeText(item.from, item.to, step)}</th>
                      <td>{format(item.value)}</td>
                      {planned ? <td>{format(item.plan ?? 0)}</td> : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </div>
  );
}
