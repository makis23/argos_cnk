// apps/server/src/modules/issue-center/days.ts
//
// Day keys for the dashboard's series. A day is a UTC calendar date written as
// text, `YYYY-MM-DD`, on both sides of every match: the query returns it with
// DATE_FORMAT, and the day list is built here. They are never compared as Dates.
//
// The pool does not set `dateStrings`, so mysql2 hands a DATE column back as a
// JS Date at local midnight. `String(date).slice(0, 10)` of that is "Sun Oct 04",
// which matches nothing — that is how every sparkline came to be drawn from zeros.

const DAY = /^\d{4}-\d{2}-\d{2}/;
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * The `YYYY-MM-DD` of a value a query returned for a day. Text is checked and
 * trimmed; a Date (what mysql2 returns for a DATE) is read in the local zone,
 * because that is the zone mysql2 built it in. Anything else throws: a day that
 * cannot be read must stop the dashboard, not silently match nothing.
 */
export function dayKey(value: unknown): string {
  if (typeof value === 'string' && DAY.test(value)) return value.slice(0, 10);
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  throw new Error(`Not a day: ${String(value)}`);
}

/** The UTC date of an instant, in the same text form. */
export const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

/** `YYYY-MM-DD` for each of the last `days` UTC days, today last. */
export function dayList(days: number, now: Date = new Date()): string[] {
  const out: string[] = [];
  for (let ago = days - 1; ago >= 0; ago -= 1) out.push(utcDay(new Date(now.getTime() - ago * 86_400_000)));
  return out;
}

/** MySQL DATETIME for the first instant of a day (UTC). */
export const startOfDay = (day: string): string => `${day} 00:00:00`;

/** MySQL DATETIME for the last second of a day (UTC). */
export const endOfDay = (day: string): string => `${day} 23:59:59`;
