// apps/server/src/modules/issue-center/trend.test.ts
import { describe, it, expect } from 'vitest';
import type { IssueCriticalHistory } from '@argos/types';
import { endOfDay } from './days';
import {
  buildClosedSeries,
  buildCriticalSeries,
  buildOpenSeries,
  daysWithHistory,
  lastOf,
  launchesInWindow,
  toTrend,
} from './trend';

const days = ['2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08'];
const m = (o: Record<string, number>) => new Map(Object.entries(o));

describe('buildOpenSeries', () => {
  it('is the number open at the end of each day', () => {
    // 10 open before the window; 5 first seen on the 6th; 2 closed on the 7th; 1 first seen and 1 closed on the 8th.
    const open = buildOpenSeries(days, 10, m({ '2026-10-06': 5, '2026-10-08': 1 }), m({ '2026-10-07': 2, '2026-10-08': 1 }));
    expect(open).toEqual([10, 15, 13, 13]);
  });

  it('counts an issue first seen and closed inside the window on neither end', () => {
    const open = buildOpenSeries(days, 0, m({ '2026-10-06': 1 }), m({ '2026-10-07': 1 }));
    expect(open).toEqual([0, 1, 0, 0]);
  });

  it('is flat when nothing moved', () => {
    expect(buildOpenSeries(days, 7, m({}), m({}))).toEqual([7, 7, 7, 7]);
  });
});

describe('buildClosedSeries', () => {
  it('is closures per day and sums to the card for the window', () => {
    const closed = m({ '2026-10-06': 3, '2026-10-08': 8 });
    const series = buildClosedSeries(days, closed);
    expect(series).toEqual([0, 3, 0, 8]);
    expect(series.reduce((a, b) => a + b, 0)).toBe(11);
  });
});

describe('buildCriticalSeries', () => {
  const issues: IssueCriticalHistory[] = [
    // Critical from the start, closed on the 7th.
    { firstSeen: '2026-10-05 04:00:00', closedAt: '2026-10-07 04:00:00', observations: [
      { observedAt: '2026-10-05 04:00:00', severity: 'critical' }, { observedAt: '2026-10-06 04:00:00', severity: 'critical' } ] },
    // High at first, critical from the 7th, still open.
    { firstSeen: '2026-10-05 05:00:00', closedAt: null, observations: [
      { observedAt: '2026-10-05 05:00:00', severity: 'high' }, { observedAt: '2026-10-07 05:00:00', severity: 'critical' } ] },
    // Critical, then lowered on the 8th.
    { firstSeen: '2026-10-06 05:00:00', closedAt: null, observations: [
      { observedAt: '2026-10-06 05:00:00', severity: 'critical' }, { observedAt: '2026-10-08 05:00:00', severity: 'medium' } ] },
  ];

  it('counts open issues whose latest observation up to the day was critical', () => {
    expect(buildCriticalSeries(days, issues, endOfDay)).toEqual([1, 2, 2, 1]);
  });

  it('ends on the card: open critical issues today', () => {
    const today = buildCriticalSeries(days, issues, endOfDay).at(-1);
    const cardNow = issues.filter((i) => i.closedAt === null && i.observations.at(-1)?.severity === 'critical').length;
    expect(today).toBe(cardNow);
  });

  it('does not count an issue before it was first seen', () => {
    expect(buildCriticalSeries(['2026-10-04'], issues, endOfDay)).toEqual([0]);
  });
});

describe('add-up: the last point equals the card', () => {
  it('Open, Critical and Closed on one fixture', () => {
    // Fixture of issues: [firstSeenDay, closedDay | null, severity history]
    const rows = [
      { fs: '2026-10-04', closed: null, sev: 'critical' }, { fs: '2026-10-04', closed: '2026-10-06', sev: 'low' },
      { fs: '2026-10-06', closed: null, sev: 'low' }, { fs: '2026-10-07', closed: '2026-10-08', sev: 'critical' },
      { fs: '2026-10-08', closed: null, sev: 'high' },
    ];
    const first = '2026-10-05';
    const firstSeen = new Map<string, number>(); const closedBy = new Map<string, number>();
    for (const r of rows) {
      if (r.fs >= first) firstSeen.set(r.fs, (firstSeen.get(r.fs) ?? 0) + 1);
      if (r.closed && r.closed >= first) closedBy.set(r.closed, (closedBy.get(r.closed) ?? 0) + 1);
    }
    const before = rows.filter((r) => r.fs < first && (r.closed === null || r.closed >= first)).length;
    const open = buildOpenSeries(days, before, firstSeen, closedBy);
    const closed = buildClosedSeries(days, closedBy);
    const critical = buildCriticalSeries(days, rows.filter((r) => r.sev === 'critical').map((r) => ({
      firstSeen: `${r.fs} 01:00:00`, closedAt: r.closed ? `${r.closed} 01:00:00` : null, observations: [{ observedAt: `${r.fs} 01:00:00`, severity: 'critical' }] })), endOfDay);

    const openCard = rows.filter((r) => r.closed === null).length;
    const criticalCard = rows.filter((r) => r.closed === null && r.sev === 'critical').length;
    const closedCard = rows.filter((r) => r.closed !== null && r.closed >= first).length;
    expect(open.at(-1)).toBe(openCard);
    expect(critical.at(-1)).toBe(criticalCard);
    expect(closed.reduce((a, b) => a + b, 0)).toBe(closedCard);
  });
});

describe('launch days', () => {
  it('keeps the first-run days inside the window, in order, with their check keys', () => {
    const out = launchesInWindow([
      { checkKey: 'b.check', checkName: 'B check', day: '2026-10-07' }, { checkKey: 'a.check', checkName: 'A check', day: '2026-10-07' },
      { checkKey: 'old.check', checkName: 'Old', day: '2026-09-01' }, { checkKey: 'c.check', checkName: 'C check', day: '2026-10-05' },
    ], days, '2026-09-01');
    expect(out).toEqual([
      { date: '2026-10-05', checkKey: 'c.check', checkName: 'C check' },
      { date: '2026-10-07', checkKey: 'a.check', checkName: 'A check' },
      { date: '2026-10-07', checkKey: 'b.check', checkName: 'B check' },
    ]);
  });
});

describe('launches on the first day of history', () => {
  const runs = [
    { checkKey: 'a.check', checkName: 'A check', day: '2026-10-05' },
    { checkKey: 'b.check', checkName: 'B check', day: '2026-10-07' },
  ];

  it('leaves out the first day of history, which may not be a launch', () => {
    expect(launchesInWindow(runs, days, '2026-10-05')).toEqual([
      { date: '2026-10-07', checkKey: 'b.check', checkName: 'B check' },
    ]);
  });

  it('keeps a launch on the first day of the window when data exists before it', () => {
    expect(launchesInWindow(runs, days, '2026-09-26').map((l) => l.date)).toEqual(['2026-10-05', '2026-10-07']);
  });
});

describe('short history and flat series', () => {
  it('starts at the first day with data and never pads earlier days', () => {
    const shown = daysWithHistory(days, '2026-10-07');
    expect(shown).toEqual(['2026-10-07', '2026-10-08']);
    const open = lastOf(buildOpenSeries(days, 4, m({}), m({})), shown.length);
    const trend = toTrend(shown, open, lastOf([0, 0, 0, 0], shown.length), lastOf([0, 0, 0, 0], shown.length));
    expect(trend.map((p) => p.date)).toEqual(['2026-10-07', '2026-10-08']);
    expect(trend).toHaveLength(2);
  });

  it('has no days when no check has run, and all of them when history covers the window', () => {
    expect(daysWithHistory(days, null)).toEqual([]);
    expect(daysWithHistory(days, '2026-09-01')).toEqual(days);
  });

  it('keeps one point when history is a single day (the client draws nothing for it)', () => {
    expect(daysWithHistory(days, '2026-10-08')).toEqual(['2026-10-08']);
  });

  it('a quiet scope gives a flat series: every value equal', () => {
    const open = buildOpenSeries(days, 3, m({}), m({}));
    expect(new Set(open).size).toBe(1);
    expect(new Set(buildClosedSeries(days, m({}))).size).toBe(1);
  });
});
