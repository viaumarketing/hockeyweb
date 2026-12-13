// Home dates the schedule can't fill: days when more than half the teams are at home.
import { describe, expect, it } from 'vitest';
import { crowdedDays } from '@/lib/office/home-dates';

describe('crowdedDays', () => {
  const d = (date: string, teamId: number) => ({ date, teamId });

  it('flags a day with more teams at home than games fit', () => {
    // six teams: three games a day at most
    const dates = [d('2027-01-08', 1), d('2027-01-08', 2), d('2027-01-08', 3), d('2027-01-09', 1), d('2027-01-09', 2), d('2027-01-09', 3), d('2027-01-09', 4)];
    expect(crowdedDays(dates, 6)).toEqual([{ date: '2027-01-09', teamIds: [1, 2, 3, 4] }]);
  });

  it('counts a team once a day, rounds down for an odd league, and sorts by date', () => {
    const dates = [d('2027-02-01', 5), d('2027-02-01', 2), d('2027-02-01', 2), d('2027-01-15', 1), d('2027-01-15', 3)];
    // five teams: two games a day
    expect(crowdedDays(dates, 5)).toEqual([]);
    expect(crowdedDays([...dates, d('2027-02-01', 4), d('2027-01-15', 4)], 5)).toEqual([
      { date: '2027-01-15', teamIds: [1, 3, 4] },
      { date: '2027-02-01', teamIds: [2, 4, 5] },
    ]);
  });

  it('flags any home date in a league of one team', () => {
    expect(crowdedDays([d('2027-03-01', 1)], 1)).toEqual([{ date: '2027-03-01', teamIds: [1] }]);
    expect(crowdedDays([], 4)).toEqual([]);
  });
});
