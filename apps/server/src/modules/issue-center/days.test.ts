// apps/server/src/modules/issue-center/days.test.ts
import { describe, it, expect } from 'vitest';
import { dayKey, dayList, endOfDay, startOfDay, utcDay } from './days';

describe('dayKey', () => {
  it('reads the Date mysql2 returns for a DATE column (local midnight)', () => {
    // mysql2 builds a DATE as new Date(year, month - 1, day), in the process's zone.
    const fromMysql2 = new Date(2026, 9, 4);
    expect(dayKey(fromMysql2)).toBe('2026-10-04');
  });

  it('is what the old key was not: String(date).slice(0, 10) is "Sun Oct 04"', () => {
    const fromMysql2 = new Date(2026, 9, 4);
    expect(String(fromMysql2).slice(0, 10)).not.toBe('2026-10-04');
    expect(String(fromMysql2).slice(0, 10)).toMatch(/^[A-Z][a-z]{2} [A-Z][a-z]{2} \d{2}$/);
  });

  it('keeps the text a DATE_FORMAT query returns, and trims a datetime to its day', () => {
    expect(dayKey('2026-10-04')).toBe('2026-10-04');
    expect(dayKey('2026-10-04 23:59:59')).toBe('2026-10-04');
  });

  it('matches the day list, which is the point of it', () => {
    const list = dayList(3, new Date('2026-10-11T10:50:00Z'));
    expect(list).toEqual(['2026-10-09', '2026-10-10', '2026-10-11']);
    expect(list.includes(dayKey(new Date(2026, 9, 10)))).toBe(true);
    expect(list.includes(dayKey('2026-10-11'))).toBe(true);
  });

  it('throws on a value that is not a day, so a mismatch cannot pass as zeros', () => {
    expect(() => dayKey('Sun Oct 04')).toThrow(/Not a day/);
    expect(() => dayKey(null)).toThrow(/Not a day/);
    expect(() => dayKey(new Date('nope'))).toThrow(/Not a day/);
    expect(() => dayKey(20261004)).toThrow(/Not a day/);
  });
});

describe('dayList', () => {
  it('is UTC calendar days ending today, oldest first, as text', () => {
    expect(dayList(7, new Date('2026-10-11T10:50:00Z'))).toEqual([
      '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08', '2026-10-09', '2026-10-10', '2026-10-11',
    ]);
  });

  it('uses the UTC date, not the local one, around midnight', () => {
    expect(dayList(1, new Date('2026-10-11T23:30:00Z'))).toEqual(['2026-10-11']);
    expect(dayList(1, new Date('2026-10-12T00:30:00Z'))).toEqual(['2026-10-12']);
    expect(utcDay(new Date('2026-10-11T23:59:59Z'))).toBe('2026-10-11');
  });

  it('crosses month and year ends', () => {
    expect(dayList(3, new Date('2027-01-01T05:00:00Z'))).toEqual(['2026-12-30', '2026-12-31', '2027-01-01']);
  });
});

describe('day bounds', () => {
  it('gives the first and last second of a day as MySQL DATETIME text', () => {
    expect(startOfDay('2026-10-04')).toBe('2026-10-04 00:00:00');
    expect(endOfDay('2026-10-04')).toBe('2026-10-04 23:59:59');
  });
});
