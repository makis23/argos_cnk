// apps/server/src/modules/issue-center/trend.ts
//
// The dashboard's series, as pure functions over rows the queries return. Every
// series is built so it adds up to the figure beside it:
//   - Open: the number open at the end of each day; the last day is today's card.
//   - Critical: the open issues that are critical at the end of each day; the
//     last day is today's card.
//   - Closed: closures per day; the days sum to the card for the window.
//
// Known limit: the writer clears `closed_at` when an issue reopens, so a
// reopened issue looks as if it was never closed. Its earlier closure is not in
// the history, and the Open series counts it as open throughout.
import type { IssueCenterLaunch, IssueCenterTrendPoint, IssueCriticalHistory } from '@argos/types';

/**
 * Open at the end of each day: what was open when the window began, plus what
 * was first seen on each day, minus what closed. An issue first seen and closed
 * inside the window is added and taken off again.
 */
export function buildOpenSeries(
  days: string[],
  openBeforeWindow: number,
  firstSeenByDay: ReadonlyMap<string, number>,
  closedByDay: ReadonlyMap<string, number>,
): number[] {
  let open = openBeforeWindow;
  return days.map((day) => {
    open += (firstSeenByDay.get(day) ?? 0) - (closedByDay.get(day) ?? 0);
    return open;
  });
}

/** Closures per day. The values sum to the Closed card for the same window. */
export function buildClosedSeries(days: string[], closedByDay: ReadonlyMap<string, number>): number[] {
  return days.map((day) => closedByDay.get(day) ?? 0);
}

/**
 * Open critical issues at the end of each day. An issue counts on a day if it
 * had been seen and had not been closed by the end of it, and its latest
 * observation up to then said critical.
 */
export function buildCriticalSeries(
  days: string[],
  issues: IssueCriticalHistory[],
  endOf: (day: string) => string,
): number[] {
  return days.map((day) => {
    const end = endOf(day);
    let n = 0;
    for (const issue of issues) {
      if (issue.firstSeen > end) continue;
      if (issue.closedAt !== null && issue.closedAt <= end) continue;
      let latest: string | null = null;
      for (const o of issue.observations) {
        if (o.observedAt > end) break;
        latest = o.severity;
      }
      if (latest === 'critical') n += 1;
    }
    return n;
  });
}

/**
 * The days that have history. Nothing before the first successful run is drawn:
 * padding earlier days with zeros would say nothing was wrong when nothing was
 * measured. No run at all means no days.
 */
export function daysWithHistory(days: string[], firstRunDay: string | null): string[] {
  if (firstRunDay === null) return [];
  return days.filter((day) => day >= firstRunDay);
}

/** The series, keeping only the last `keep` values (the days that have history). */
export function lastOf<T>(values: T[], keep: number): T[] {
  return keep >= values.length ? values : values.slice(values.length - keep);
}

export function toTrend(days: string[], open: number[], closed: number[], critical: number[]): IssueCenterTrendPoint[] {
  return days.map((date, i) => ({ date, open: open[i] ?? 0, closed: closed[i] ?? 0, critical: critical[i] ?? 0 }));
}

/**
 * The days inside the window on which a check first had a successful run. The first day of
 * history (the earliest run of any check) is left out: a check that ran then may not have been new.
 */
export function launchesInWindow(
  firstRuns: { checkKey: string; checkName: string; day: string }[],
  days: string[],
  firstRunDay: string | null,
): IssueCenterLaunch[] {
  const inWindow = new Set(days);
  return firstRuns
    .filter((r) => inWindow.has(r.day) && r.day !== firstRunDay)
    .map((r) => ({ date: r.day, checkKey: r.checkKey, checkName: r.checkName }))
    .sort((a, b) => (a.date === b.date ? a.checkKey.localeCompare(b.checkKey) : a.date.localeCompare(b.date)));
}
