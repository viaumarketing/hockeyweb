import { describe, expect, it } from 'vitest';
import { decideMarks, limits, markLegend, type TeamPlace } from '@/lib/hockey/clinch';
import { bracketShape, firstRound, homeIsHigh, normalizeFormat, planPlayoffs, seedOrder } from '@/lib/hockey/playoffs';
import { DEFAULT_SETTINGS, type ResolvedSettings } from '@/lib/hockey/settings';
import { computeStandings, type StandingsGame, type TeamInfo } from '@/lib/hockey/standings';

function team(id: number, name: string, div = 1, conference: string | null = null): TeamInfo {
  return {
    id, slug: name.toLowerCase(), city: name, name: 'Club', abbr: name.slice(0, 3).toUpperCase(), primaryColor: '#000000', secondaryColor: '#ffffff',
    logoKey: null, active: true, divisionId: div, divisionName: `Division ${div}`, conference, divisionSort: div,
  };
}
const g = (h: number, a: number, hs: number, as: number, finalType = 'REG'): StandingsGame => ({ homeTeamId: h, awayTeamId: a, homeScore: hs, awayScore: as, finalType });

describe('computeStandings', () => {
  const teams = [team(1, 'Avon'), team(2, 'Brant'), team(3, 'Cobourg')];

  it('awards points and keeps records', () => {
    const sd = computeStandings(teams, [g(1, 2, 3, 2), g(2, 3, 2, 1, 'OT'), g(3, 1, 4, 3, 'SO')], new Map(), DEFAULT_SETTINGS);
    const by = new Map(sd.rows.map(r => [r.team.id, r]));
    expect(by.get(1)).toMatchObject({ gp: 2, w: 1, l: 0, sol: 1, pts: 3, rw: 1, row: 1, gf: 6, ga: 6 });
    expect(by.get(2)).toMatchObject({ gp: 2, w: 1, l: 1, otl: 0, pts: 2, rw: 0, row: 1 });
    expect(by.get(3)).toMatchObject({ gp: 2, w: 1, otl: 1, pts: 3, row: 0 });
    expect(by.get(1)?.homeRec).toBe('1-0-0-0');
    expect(by.get(1)?.awayRec).toBe('0-0-0-1');
    expect(by.get(2)?.streak).toBe('W1');
  });

  it('breaks ties in the league\'s order: regulation wins before goal differential', () => {
    // 1 and 3 both have 3 points in 2 games; 1 has a regulation win, 3 doesn't
    const sd = computeStandings(teams, [g(1, 2, 3, 2), g(2, 3, 2, 1, 'OT'), g(3, 1, 4, 3, 'SO')], new Map(), DEFAULT_SETTINGS);
    expect(sd.rows.map(r => r.team.id)).toEqual([1, 3, 2]);
    expect(sd.rows.map(r => r.rank)).toEqual([1, 2, 3]);
  });

  it('compares only the tied teams head-to-head', () => {
    // 3 has 4 points; 1 and 2 have 2 each. 2 beat 1; 1 has the better goal differential.
    const games = [g(1, 3, 9, 0), g(2, 1, 2, 1), g(3, 2, 1, 0), g(3, 1, 1, 0)];
    const h2h = computeStandings(teams, games, new Map(), { ...DEFAULT_SETTINGS, tiebreakers: ['pts', 'h2h', 'diff'] });
    expect(h2h.rows.map(r => r.team.id)).toEqual([3, 2, 1]);
    const diff = computeStandings(teams, games, new Map(), { ...DEFAULT_SETTINGS, tiebreakers: ['pts', 'diff'] });
    expect(diff.rows.map(r => r.team.id)).toEqual([3, 1, 2]);
  });

  it('ranks each division on its own', () => {
    const t = [team(1, 'Avon', 1), team(2, 'Brant', 1), team(3, 'Cobourg', 2), team(4, 'Delhi', 2)];
    const sd = computeStandings(t, [g(1, 2, 1, 0), g(3, 4, 0, 1), g(1, 3, 5, 0)], new Map(), DEFAULT_SETTINGS);
    expect(sd.byDivision.map(d => d.rows.map(r => r.team.id))).toEqual([[1, 2], [4, 3]]);
    expect(sd.hasConferences).toBe(false);
  });

  it('uses penalty minutes when asked', () => {
    const s: ResolvedSettings = { ...DEFAULT_SETTINGS, tiebreakers: ['pts', 'pim'] };
    const sd = computeStandings(teams, [], new Map([[1, 30], [2, 10], [3, 20]]), s);
    expect(sd.rows.map(r => r.team.id)).toEqual([2, 3, 1]);
  });
});

describe('playoffs', () => {
  it('orders a bracket so the top seeds meet last', () => {
    expect(seedOrder(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
    expect(bracketShape([4, 4])).toMatchObject({ groupRounds: 2, crossRounds: 1, totalRounds: 3, size: 8 });
  });

  it('plans division playoffs with byes for a short division', () => {
    const t = [1, 2, 3, 4].map(i => team(i, `T${i}`, 1)).concat([5, 6, 7].map(i => team(i, `T${i}`, 2)));
    const games = [g(1, 2, 5, 1), g(3, 4, 2, 1), g(5, 6, 3, 0), g(6, 7, 2, 1)];
    const sd = computeStandings(t, games, new Map(), DEFAULT_SETTINGS);
    const p = planPlayoffs(sd, normalizeFormat({ qualify: 'division', perGroup: 4, bracket: 'league' }));
    expect(p.groups[0].teams.length).toBe(7);
    const fr = firstRound(p);
    expect(fr.some(m => m.low === null)).toBe(true); // the best seed gets a bye
    expect(p.rounds.map(r => r.name)).toEqual(['Quarterfinals', 'Semifinals', 'League Final']);
  });

  it('knows the home rink for each game of a series', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(n => homeIsHigh('2-2-1-1-1', 7, n))).toEqual([true, true, false, false, true, false, true]);
    expect([1, 2, 3, 4, 5, 6, 7].map(n => homeIsHigh('2-3-2', 7, n))).toEqual([true, true, false, false, false, true, true]);
    expect([1, 2, 3].map(n => homeIsHigh('2-2-1-1-1', 3, n))).toEqual([true, false, true]);
  });
});

describe('clinch marks', () => {
  const s = DEFAULT_SETTINGS;
  it('knows the range of points a team can finish with', () => {
    expect(limits('pts', { pts: 10, gp: 5, w: 5, rw: 5, row: 5, l: 0 }, 3, s)).toEqual([10, 16]);
    expect(limits('diff', { pts: 10, gp: 5, w: 5, rw: 5, row: 5, l: 0 }, 3, s)).toBeNull();
  });

  it('marks clinched and eliminated teams', () => {
    const t = [1, 2, 3, 4].map(i => team(i, `T${i}`, 1));
    // T1 won 4 games, T2 2, T3 1, T4 0; one game left each; top 2 qualify
    const games = [g(1, 2, 1, 0), g(1, 3, 1, 0), g(1, 4, 1, 0), g(2, 4, 1, 0), g(3, 4, 1, 0), g(2, 3, 1, 0), g(1, 4, 2, 0)];
    const sd = computeStandings(t, games, new Map(), s);
    const info = new Map<number, TeamPlace>(sd.rows.map((r, i) => [r.team.id, { div: '1', conf: '', divFirst: i === 0, confFirst: i === 0 }]));
    const left = new Map(t.map(x => [x.id, 1]));
    const marks = decideMarks({
      rows: sd.rows, left, info, hasConf: false, oneDivision: true, format: normalizeFormat({ qualify: 'division', perGroup: 2 }),
      settings: s, key: sd.primary, over: false, inPlayoffs: null,
    });
    expect(marks.get(1)?.mark).toBe('y'); // 8 points: nobody can catch them
    expect(marks.get(4)?.mark).toBe('e'); // 2 points at most: can't pass 2nd place's 4
    expect(marks.has(2)).toBe(false);
    expect(marks.has(3)).toBe(false);
    expect(markLegend(marks).map(([m]) => m)).toEqual(['y', 'e']);
  });
});
