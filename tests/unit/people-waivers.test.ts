import { describe, expect, it } from 'vitest';
import {
  canadianHolidays, checkWaiver, closesAt, describeRule, isBusinessDay, orderClaims, parsePlaces, seasonYear, waiverRule, whenText, whereFrom, yearsOld,
  type WaiverSettings,
} from '@/lib/people/waiver-rule';

const TZ = 'America/Toronto';
const TODAY = '2026-12-13';
const rule = (s: WaiverSettings, seasonStart: string | null = '2026-09-05') => waiverRule(s, { seasonStart, today: TODAY });
const QUEBEC_ONTARIO: WaiverSettings = { on: true, places: ['ON', 'Quebec'], ageMin: 15, ageMax: 17, days: 2, hour: 17 };

describe('where a player is from', () => {
  it('reads a province or state after the town, with or without a comma', () => {
    expect(whereFrom('Kemptville ON')).toMatchObject({ town: 'kemptville', region: { code: 'ON' }, country: 'Canada' });
    expect(whereFrom('Kingston Ontario')).toMatchObject({ town: 'kingston', region: { code: 'ON' } });
    expect(whereFrom('Lévis, Québec')).toMatchObject({ town: 'levis', region: { code: 'QC', name: 'Quebec' }, country: 'Canada' });
    expect(whereFrom('Buffalo, N.Y.')).toMatchObject({ town: 'buffalo', region: { code: 'NY' }, country: 'United States' });
    expect(whereFrom('Sault Ste. Marie, Ont.')).toMatchObject({ town: 'sault ste marie', region: { code: 'ON' } });
  });

  it('reads a country, and says nothing it can’t tell', () => {
    expect(whereFrom('Stockholm, Sweden')).toMatchObject({ town: 'stockholm', region: null, country: 'Sweden' });
    expect(whereFrom('Smiths Falls')).toMatchObject({ town: 'smiths falls', region: null, country: null });
    expect(whereFrom('')).toBeNull();
    expect(whereFrom(' , ')).toBeNull();
    expect(whereFrom(null)).toBeNull();
  });
});

describe('the places a rule covers', () => {
  it('takes provinces, states and countries, one an item or several on a line', () => {
    expect(parsePlaces(['ON', 'Quebec', 'Sweden']).map(p => [p.kind, p.label])).toEqual([['region', 'Ontario'], ['region', 'Quebec'], ['country', 'Sweden']]);
    expect(parsePlaces('ON, QC, Manitoba').map(p => p.label)).toEqual(['Ontario', 'Quebec', 'Manitoba']);
    expect(parsePlaces('NY\n\nUSA;').map(p => p.label)).toEqual(['New York', 'United States']);
    expect(parsePlaces(null)).toEqual([]);
  });

  it('keeps a town in a province as one place', () => {
    const [p] = parsePlaces(['Smiths Falls, ON']);
    expect(p).toMatchObject({ kind: 'town', town: 'smiths falls', region: { code: 'ON' }, label: 'Smiths Falls, ON' });
  });
});

describe('the waiver rule', () => {
  it('has safe defaults', () => {
    expect(waiverRule(null, { today: TODAY })).toMatchObject({ on: false, places: [], min: null, max: null, ageOn: 'season', days: 2, hour: 17, order: 'standings', year: 2026 });
  });

  it('drops what is out of range or not a date', () => {
    const r = rule({ on: true, ageMin: 5, ageMax: 40, days: 30, hour: 24, holidays: [{ date: '2026-12-25', name: 'Christmas Day' }, { date: 'soon', name: 'Bad' }] });
    expect(r).toMatchObject({ min: null, max: null, days: 2, hour: 17 });
    expect([...r.holidays]).toEqual([['2026-12-25', 'Christmas Day']]);
  });

  it('counts hockey ages from the year the season starts', () => {
    expect(seasonYear('2026-09-05', '2027-02-01')).toBe(2026);
    expect(seasonYear(null, '2027-02-01')).toBe(2026);
    expect(seasonYear(null, '2026-08-01')).toBe(2026);
    expect(yearsOld('2010-12-20', TODAY)).toBe(15);
    expect(yearsOld('2010-12-13', TODAY)).toBe(16);
  });

  it('puts a player from the places and ages on waivers', () => {
    const r = rule(QUEBEC_ONTARIO);
    expect(checkWaiver({ birthdate: '2010-05-02', hometown: 'Perth, ON' }, r, TODAY)).toEqual({ applies: true, text: 'From Ontario, age 16' });
    // turns 16 in the season's year, though still 15 today
    expect(checkWaiver({ birthdate: '2010-12-20', hometown: 'Lévis, QC' }, r, TODAY)).toEqual({ applies: true, text: 'From Quebec, age 16' });
    expect(checkWaiver({ birthdate: '2010-12-20', hometown: 'Lévis, QC' }, { ...r, ageOn: 'today' }, TODAY)).toEqual({ applies: true, text: 'From Quebec, age 15' });
  });

  it('lets other players go at once', () => {
    const r = rule(QUEBEC_ONTARIO);
    expect(checkWaiver({ birthdate: '2010-05-02', hometown: 'Buffalo, NY' }, r, TODAY))
      .toEqual({ applies: false, text: 'From Buffalo, NY: not one of the places the rule covers' });
    expect(checkWaiver({ birthdate: '2005-01-01', hometown: 'Perth, ON' }, r, TODAY))
      .toEqual({ applies: false, text: 'Age 21: the rule covers ages 15 to 17' });
    expect(checkWaiver({ birthdate: '2010-05-02', hometown: 'Perth, ON' }, rule({ ...QUEBEC_ONTARIO, on: false }), TODAY))
      .toEqual({ applies: false, text: 'Waivers are off' });
  });

  it('counts what the league doesn’t know against letting the player go', () => {
    const r = rule(QUEBEC_ONTARIO);
    expect(checkWaiver({}, r, TODAY)).toEqual({ applies: true, text: 'Hometown and birth date not on file' });
    expect(checkWaiver({ birthdate: '2010-05-02', hometown: 'Perth' }, r, TODAY))
      .toEqual({ applies: true, text: 'Age 16; hometown’s province or state not on file' });
    expect(checkWaiver({ hometown: 'Perth' }, rule({ on: true }), TODAY)).toEqual({ applies: true, text: 'Every release from a protected list' });
  });

  it('says the rule in a sentence', () => {
    expect(describeRule(rule(QUEBEC_ONTARIO))).toBe(
      'A player released from a protected list who is from Ontario or Quebec and aged 15 to 17 (the age they turn in 2026) goes on waivers for 2 business days. '
      + 'Claims close at 5:00 PM on the last one.',
    );
    expect(describeRule(rule({ on: true, days: 1, hour: 12, ageMin: 16, ageOn: 'today' }))).toBe(
      'A player released from a protected list who is aged 16 or older goes on waivers for 1 business day. Claims close at 12:00 PM on the last one.',
    );
    expect(describeRule(rule({}))).toMatch(/^Waivers are off/);
  });
});

describe('when claims close', () => {
  const two = rule({ on: true, days: 2, hour: 17, holidays: canadianHolidays(2026) });

  it('counts business days after the day the player went on, at the league’s hour', () => {
    // put on Friday: Monday and Tuesday count
    expect(closesAt(new Date('2026-12-11T15:30:00Z'), two, TZ)).toEqual({ date: '2026-12-15', at: new Date('2026-12-15T22:00:00Z') });
    // a weekend day counts nothing either
    expect(closesAt(new Date('2026-12-12T15:30:00Z'), two, TZ).date).toBe('2026-12-15');
    // late on Friday night in Toronto is already Saturday in UTC: the league's day counts
    expect(closesAt(new Date('2026-12-12T03:00:00Z'), two, TZ).date).toBe('2026-12-15');
  });

  it('skips the league’s holidays', () => {
    // Christmas (Friday) and Boxing Day (moved to Monday the 28th)
    expect(closesAt(new Date('2026-12-23T15:00:00Z'), two, TZ).date).toBe('2026-12-29');
    expect(isBusinessDay('2026-12-25', two.holidays)).toBe(false);
    expect(isBusinessDay('2026-12-13', two.holidays)).toBe(false);
    expect(isBusinessDay('2026-12-14', two.holidays)).toBe(true);
  });

  it('follows the clocks changing', () => {
    // the clocks go forward on Sunday March 8, 2026: 5 PM is 21:00 UTC after it
    expect(closesAt(new Date('2026-03-06T15:00:00Z'), two, TZ)).toEqual({ date: '2026-03-10', at: new Date('2026-03-10T21:00:00Z') });
    expect(whenText(new Date('2026-12-15T22:00:00Z'), TZ)).toBe('Tue, Dec 15 at 5:00 PM');
  });

  it('knows Canada’s holidays, moved off weekends', () => {
    expect(canadianHolidays(2026).map(h => h.date)).toEqual([
      '2026-01-01', '2026-02-16', '2026-04-03', '2026-05-18', '2026-07-01', '2026-08-03', '2026-09-07', '2026-10-12', '2026-12-25', '2026-12-28',
    ]);
    // 2027: New Year's on a Friday, Canada Day on a Thursday, Christmas on a Saturday
    const y27 = new Map(canadianHolidays(2027).map(h => [h.name, h.date]));
    expect(y27.get('Good Friday')).toBe('2027-03-26');
    expect(y27.get('Victoria Day')).toBe('2027-05-24');
    expect(y27.get('Christmas Day')).toBe('2027-12-27');
    expect(y27.get('Boxing Day')).toBe('2027-12-28');
  });
});

describe('the order claims are decided in', () => {
  const at = (h: number) => new Date(Date.UTC(2026, 11, 13, h));
  const claims = [
    { id: 1, teamId: 1, status: 'pending', createdAt: at(10) },
    { id: 2, teamId: 2, status: 'pending', createdAt: at(11) },
    { id: 3, teamId: 3, status: 'pending', createdAt: at(12) },
    { id: 4, teamId: 4, status: 'withdrawn', createdAt: at(9) },
    { id: 5, teamId: 5, status: 'pending', createdAt: at(8) },
  ];
  // team 1 is first in the standings, team 2 last; team 5 isn't in them
  const rank = new Map([[1, 1], [3, 2], [2, 3]]);

  it('puts the lowest team in the standings first, and a team not in them last', () => {
    expect(orderClaims(claims, 'standings', rank).map(c => [c.id, c.place, c.rank])).toEqual([[2, 1, 3], [3, 2, 2], [1, 3, 1], [5, 4, null]]);
  });

  it('or the first claim made first', () => {
    expect(orderClaims(claims, 'first', rank).map(c => c.id)).toEqual([5, 1, 2, 3]);
  });

  it('breaks a tie in the standings by the first claim', () => {
    const tied = new Map([[1, 2], [2, 2], [3, 2], [5, 2]]);
    expect(orderClaims(claims, 'standings', tied).map(c => c.id)).toEqual([5, 1, 2, 3]);
  });
});
