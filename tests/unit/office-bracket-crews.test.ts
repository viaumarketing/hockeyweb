import { describe, expect, it } from 'vitest';
import { nextMatchups, seriesGames, seriesStatus, seriesWinner, seriesWins, suggestedStart, type Entrant } from '@/lib/office/bracket';
import { allClashes, crewProblems, openPlaces, suggestCrews, tooClose, type CrewGame } from '@/lib/office/crews';
import { isLate, matchesStatus } from '@/lib/office/games';

const series = { id: 1, round: 1, slot: 1, groupName: null, bestOf: 5, highTeamId: 10, lowTeamId: 20 };
const game = (home: number, away: number, hs: number, as: number, status = 'final') => ({ seriesId: 1, homeTeamId: home, awayTeamId: away, homeScore: hs, awayScore: as, status });
const name = (id: number) => (id === 10 ? 'Bears' : 'Wolves');

describe('series', () => {
  it('counts wins and names the leader, the tie and the winner', () => {
    const g1 = game(10, 20, 3, 1);
    const g2 = game(10, 20, 1, 2);
    const g3 = game(20, 10, 0, 4);
    expect(seriesWins(series, [g1, g2])).toEqual({ 10: 1, 20: 1 });
    expect(seriesStatus(series, [], name)).toBe('Best of 5');
    expect(seriesStatus(series, [g1, g2], name)).toBe('Series tied 1–1');
    expect(seriesStatus(series, [g1, g2, g3], name)).toBe('Bears lead 2–1');
    expect(seriesWinner(series, [g1, g2, g3])).toBeNull();
    const g4 = game(20, 10, 2, 5);
    expect(seriesWinner(series, [g1, g2, g3, g4])).toBe(10);
    expect(seriesStatus(series, [g1, g2, g3, g4], name)).toBe('Bears win 3–1');
    // a scheduled game counts for nothing
    expect(seriesWins(series, [game(10, 20, 0, 0, 'scheduled')])).toEqual({ 10: 0, 20: 0 });
  });
  it('a bye goes through', () => {
    const bye = { ...series, lowTeamId: null };
    expect(seriesWinner(bye, [])).toBe(10);
    expect(seriesStatus(bye, [], name)).toBe('Bye to the next round');
  });
});

describe('nextMatchups', () => {
  const e = (teamId: number, seed: number, rank: number, group: string | null = null): Entrant => ({ teamId, seed, rank, group });
  it('follows the bracket as drawn without reseeding', () => {
    const m = nextMatchups([
      { slot: 1, group: null, entrant: e(1, 1, 1) }, { slot: 2, group: null, entrant: e(4, 4, 4) },
      { slot: 3, group: null, entrant: e(3, 3, 3) }, { slot: 4, group: null, entrant: e(7, 7, 7) },
    ], false);
    expect(m.map(x => [x.high.teamId, x.low?.teamId])).toEqual([[1, 4], [3, 7]]);
  });
  it('puts the best left against the worst when reseeding', () => {
    const m = nextMatchups([
      { slot: 1, group: null, entrant: e(1, 1, 1) }, { slot: 2, group: null, entrant: e(4, 4, 4) },
      { slot: 3, group: null, entrant: e(3, 3, 3) }, { slot: 4, group: null, entrant: e(7, 7, 7) },
    ], true);
    expect(m.map(x => [x.high.teamId, x.low?.teamId])).toEqual([[1, 7], [3, 4]]);
  });
  it('compares teams of different groups by their regular season', () => {
    const m = nextMatchups([{ slot: 1, group: 'East', entrant: e(5, 1, 4, 'East') }, { slot: 2, group: 'West', entrant: e(6, 2, 2, 'West') }], false);
    expect(m[0].high.teamId).toBe(6);
  });
});

describe('seriesGames', () => {
  it('schedules the games with the home-ice pattern', () => {
    const list = seriesGames(10, 20, 7, '2-2-1-1-1', { startDate: '2027-03-01', gap: 2, time: '19:30' });
    expect(list.map(g => g.homeTeamId)).toEqual([10, 10, 20, 20, 10, 20, 10]);
    expect(list.map(g => g.date)).toEqual(['2027-03-01', '2027-03-03', '2027-03-05', '2027-03-07', '2027-03-09', '2027-03-11', '2027-03-13']);
    expect(seriesGames(10, 20, 7, '2-2-1-1-1', { startDate: '2027-03-01', gap: 1, time: null }, 6).map(g => g.n)).toEqual([6, 7]);
  });
  it('suggests a start two days after the last game, never in the past', () => {
    const now = Date.UTC(2027, 2, 10, 12);
    expect(suggestedStart('2027-03-20', 'UTC', now)).toBe('2027-03-22');
    expect(suggestedStart('2027-02-01', 'UTC', now)).toBe('2027-03-10');
    expect(suggestedStart(null, 'UTC', now)).toBe('2027-03-10');
  });
});

describe('crews', () => {
  const g = (id: number, date: string, time: string | null): CrewGame => ({ id, date, time, homeTeamId: 1, awayTeamId: 2 });
  it('keeps an official off two games less than three hours apart', () => {
    expect(tooClose(g(1, '2027-01-08', '19:00'), g(2, '2027-01-08', '21:30'))).toBe(true);
    expect(tooClose(g(1, '2027-01-08', '17:00'), g(2, '2027-01-08', '20:00'))).toBe(false);
    expect(tooClose(g(1, '2027-01-08', null), g(2, '2027-01-08', '20:00'))).toBe(true);
    expect(tooClose(g(1, '2027-01-08', '19:00'), g(2, '2027-01-09', '19:00'))).toBe(false);
  });
  it('fills open places with the least busy free official of the right role', () => {
    const games = [g(1, '2027-01-08', '19:00'), g(2, '2027-01-08', '20:00'), g(3, '2027-01-09', '19:00')];
    const offs = [
      { id: 1, role: 'referee', active: true }, { id: 2, role: 'referee', active: true }, { id: 3, role: 'referee', active: true },
      { id: 4, role: 'referee', active: true }, { id: 5, role: 'referee', active: false },
      { id: 6, role: 'linesman', active: true }, { id: 7, role: 'linesman', active: true },
    ];
    const added = suggestCrews(games, offs, []);
    expect(added.some(a => a.officialId === 5)).toBe(false);
    // games 1 and 2 are an hour apart: nobody works both
    for (const id of [1, 2, 3, 4, 6, 7]) expect(added.filter(a => a.officialId === id && a.gameId !== 3)).toHaveLength(Math.min(1, added.filter(a => a.officialId === id && a.gameId !== 3).length));
    expect(added.filter(a => a.gameId === 1 && a.role === 'referee')).toHaveLength(2);
    expect(added.filter(a => a.gameId === 2 && a.role === 'referee')).toHaveLength(2);
    expect(allClashes(added, new Map(games.map(x => [x.id, x])))).toEqual([]);
    expect(openPlaces(2, added).map(p => p.role)).toEqual(['linesman', 'linesman']);
  });
  it('lists clashes and crew problems', () => {
    const games = new Map([[1, g(1, '2027-01-08', '19:00')], [2, g(2, '2027-01-08', '20:00')]]);
    expect(allClashes([{ gameId: 1, officialId: 9 }, { gameId: 2, officialId: 9 }], games)).toHaveLength(1);
    const offs = new Map([[1, { id: 1, role: 'referee', active: true, name: 'A B' }], [2, { id: 2, role: 'referee', active: false, name: 'C D' }]]);
    expect(crewProblems([{ officialId: 1, role: 'referee', slot: 1 }, { officialId: 1, role: 'referee', slot: 2 }], offs, new Set())).toEqual(['A B is in the crew twice.']);
    expect(crewProblems([{ officialId: 2, role: 'referee', slot: 1 }], offs, new Set())).toHaveLength(1);
    expect(crewProblems([{ officialId: 2, role: 'referee', slot: 1 }], offs, new Set([2]))).toEqual([]);
  });
});

describe('late games', () => {
  const base = { status: 'scheduled', date: '2027-01-08', time: '19:00:00', startsAt: new Date('2027-01-08T19:00:00Z'), autoCancelled: false, officialAt: null };
  it('is late on a later day, or three hours after its start', () => {
    expect(isLate(base, '2027-01-09')).toBe(true);
    expect(isLate(base, '2027-01-08', Date.parse('2027-01-08T21:00:00Z'))).toBe(false);
    expect(isLate(base, '2027-01-08', Date.parse('2027-01-08T22:30:00Z'))).toBe(true);
    expect(isLate({ ...base, status: 'final' }, '2027-01-09')).toBe(false);
    expect(isLate({ ...base, autoCancelled: true }, '2027-01-09')).toBe(false);
  });
  it('filters by status', () => {
    expect(matchesStatus(base, 'upcoming', '2027-01-01')).toBe(true);
    expect(matchesStatus(base, 'late', '2027-01-09')).toBe(true);
    expect(matchesStatus({ ...base, status: 'final' }, 'unsigned', '2027-01-09')).toBe(true);
    expect(matchesStatus({ ...base, status: 'final', officialAt: new Date() }, 'unsigned', '2027-01-09')).toBe(false);
    expect(matchesStatus(base, null, '2027-01-09')).toBe(true);
  });
});
