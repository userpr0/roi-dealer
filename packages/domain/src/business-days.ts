import { addDays } from './pulse.js';

/*
 * The days letters go out (phase 44, D-084): the clients' working days — weekdays without the US
 * federal holidays. The holidays come from the rules of 5 U.S.C. 6103, as they are observed: a
 * holiday on Saturday moves to Friday, one on Sunday to Monday. A test compares them with the
 * schedule OPM publishes.
 */

const iso = (year: number, month: number, day: number): string =>
  new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);

const weekdayOf = (day: string): number => new Date(`${day}T00:00:00Z`).getUTCDay();

/** The nth weekday (0 = Sunday) of a month. */
function nthWeekday(year: number, month: number, weekday: number, nth: number): string {
  const first = weekdayOf(iso(year, month, 1));
  return iso(year, month, 1 + ((weekday - first + 7) % 7) + (nth - 1) * 7);
}

function lastMonday(year: number, month: number): string {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return iso(year, month, last - ((weekdayOf(iso(year, month, last)) + 6) % 7));
}

/** The day a fixed date is observed on. */
function observed(day: string): string {
  const weekday = weekdayOf(day);
  if (weekday === 6) return addDays(day, -1);
  return weekday === 0 ? addDays(day, 1) : day;
}

/**
 * The federal holidays that belong to `year`, as observed: New Year's Day of a year that starts on
 * Saturday is 31 December of the year before.
 */
export function usFederalHolidays(year: number): readonly string[] {
  return [
    observed(iso(year, 1, 1)),
    nthWeekday(year, 1, 1, 3),
    nthWeekday(year, 2, 1, 3),
    lastMonday(year, 5),
    observed(iso(year, 6, 19)),
    observed(iso(year, 7, 4)),
    nthWeekday(year, 9, 1, 1),
    nthWeekday(year, 10, 1, 2),
    observed(iso(year, 11, 11)),
    nthWeekday(year, 11, 4, 4),
    observed(iso(year, 12, 25)),
  ];
}

const holidays = new Map<number, ReadonlySet<string>>();

function holidaysOf(year: number): ReadonlySet<string> {
  const known = holidays.get(year);
  if (known !== undefined) return known;
  const days = new Set(usFederalHolidays(year));
  holidays.set(year, days);
  return days;
}

/** Whether the clients work on `day` (`YYYY-MM-DD`): a weekday that is no federal holiday. */
export function isBusinessDay(day: string): boolean {
  const weekday = weekdayOf(day);
  if (weekday === 0 || weekday === 6) return false;
  const year = Number(day.slice(0, 4));
  return !holidaysOf(year).has(day) && !holidaysOf(year + 1).has(day);
}
