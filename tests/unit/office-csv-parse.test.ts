import { describe, expect, it } from 'vitest';
import { parseCsv, parseCsvObjects, toCsv } from '@/lib/office/csv';
import { parseClock, parseDateList, readDay, TimeError } from '@/lib/office/parse';

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, CRLF, a byte-order mark and blank lines', () => {
    const text = '﻿Name,Note\r\n"Smith, Jo","said ""hi"""\r\n\r\nLee,"two\nlines"\r\n';
    expect(parseCsv(text)).toEqual([['Name', 'Note'], ['Smith, Jo', 'said "hi"'], ['Lee', 'two\nlines']]);
  });
  it('detects semicolons and tabs from the heading row', () => {
    expect(parseCsv('a;b;c\n1;2;3')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('keys rows by their heading', () => {
    expect(parseCsvObjects('Home Team,Date\n RAP ,2027-01-08')).toEqual([{ home_team: 'RAP', date: '2027-01-08' }]);
  });
});

describe('toCsv', () => {
  it('quotes what needs it and defuses formulas', () => {
    const out = toCsv(['A', 'B'], [['=SUM(A1)', 'x,y'], ['+1', 'say "no"'], [null, 3]]);
    expect(out).toBe('A,B\r\n\'=SUM(A1),"x,y"\r\n\'+1,"say ""no"""\r\n,3\r\n');
  });
  it('round-trips through parseCsv', () => {
    const rows = [['17', 'Alex', 'O\'Neil, Jr.'], ['', 'line\nbreak', '"quoted"']];
    expect(parseCsv(toCsv(['#', 'First', 'Last'], rows)).slice(1)).toEqual(rows);
  });
});

describe('readDay', () => {
  it('reads ISO, day-first and month-first dates when they can only be one day', () => {
    expect(readDay('2027-01-08')).toBe('2027-01-08');
    expect(readDay('2027/1/8')).toBe('2027-01-08');
    expect(readDay('25/12/2026')).toBe('2026-12-25');
    expect(readDay('12/25/2026')).toBe('2026-12-25');
    expect(readDay('Jan 8, 2027')).toBe('2027-01-08');
    expect(readDay('8 January 2027')).toBe('2027-01-08');
  });
  it('refuses dates that could be two days, or no day at all', () => {
    expect(readDay('03/04/2027')).toBeNull();
    expect(readDay('2027-02-30')).toBeNull();
    expect(readDay('soon')).toBeNull();
    expect(readDay('')).toBeNull();
  });
});

describe('parseClock', () => {
  it('reads the ways people write a start time', () => {
    expect(parseClock('19:30')).toBe('19:30');
    expect(parseClock('7:30 PM')).toBe('19:30');
    expect(parseClock('7pm')).toBe('19:00');
    expect(parseClock('12:15 a.m.')).toBe('00:15');
    expect(parseClock('1930')).toBe('19:30');
    expect(parseClock('19:30:00')).toBe('19:30');
  });
  it('treats empty and TBA as no time, and throws on nonsense', () => {
    expect(parseClock('')).toBeNull();
    expect(parseClock('TBA')).toBeNull();
    expect(() => parseClock('25:00')).toThrow(TimeError);
    expect(() => parseClock('13pm')).toThrow(TimeError);
    expect(() => parseClock('evening')).toThrow(TimeError);
  });
});

describe('parseDateList', () => {
  it('reads one date per line with an optional time, and lists what it could not read', () => {
    const r = parseDateList('2027-01-08\n2027-01-15 8:00 PM\nnext week', '19:30');
    expect(r.rows).toEqual([{ date: '2027-01-08', time: '19:30' }, { date: '2027-01-15', time: '20:00' }]);
    expect(r.errors).toEqual(['next week']);
  });
});
