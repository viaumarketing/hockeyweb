// The player stat catalog, a league's stat settings, and the season totals behind each stat.
import { describe, expect, it } from 'vitest';
import { analyzeGame, type EventLike, type GameLike } from '@/lib/hockey/analyze';
import { defaultRules } from '@/lib/hockey/penalties';
import { DEFAULT_SETTINGS, resolveSettings } from '@/lib/hockey/settings';
import {
  DEFAULT_PLAYER_STATS, GOALIE_STATS, resolvePlayerStats, SKATER_STATS, STAT_GROUPS, storedPlayerStats, trackedInputs,
} from '@/lib/hockey/stat-catalog';
import { goalieTotals, skaterTotals, type SeasonData, type SeasonGame } from '@/lib/hockey/stats';
import { GOALIE_COLUMNS, SKATER_COLUMNS, visibleColumns } from '@/lib/site/stat-columns';
import { skaterTable } from '@/lib/site/stat-tables';

const H = 1;
const A = 2;
const rules = defaultRules();
const cls = (name: string) => rules.classes.find(c => c.name === name)!;

let nextId = 1;
function ev(type: string, teamId: number, period: number, elapsed: number, over: Partial<EventLike> = {}): EventLike {
  return {
    id: nextId++, type, teamId, period, elapsed, playerId: null, assist1Id: null, assist2Id: null, strength: 'EV',
    penaltyClassId: null, infraction: null, pim: null, servedById: null, ...over,
  };
}
const goal = (teamId: number, period: number, elapsed: number, playerId: number, over: Partial<EventLike> = {}) => ev('goal', teamId, period, elapsed, { playerId, ...over });
const inNet = (teamId: number, period: number, elapsed: number, playerId: number | null) => ev('goalie', teamId, period, elapsed, { playerId });
const pen = (teamId: number, playerId: number, name: string) => {
  const c = cls(name);
  return ev('penalty', teamId, 1, 100, { playerId, penaltyClassId: c.id, pim: c.minutes, infraction: 'Roughing' });
};

function game(id: number, over: Partial<GameLike> = {}): SeasonGame {
  return {
    id, gameType: 'regular', status: 'final', period: 3, intermission: false, clockMode: 'run', clockRemainingMs: 0, clockRunning: false,
    clockStartedAt: null, homeTeamId: H, awayTeamId: A, homeScore: 0, awayScore: 0, finalType: 'REG', date: '2026-11-01', seasonId: 1, ...over,
  };
}

function season(list: { g: SeasonGame; events: EventLike[] }[], extra: Partial<SeasonData> = {}): SeasonData {
  const evBy = new Map(list.map(x => [x.g.id, x.events]));
  return {
    games: list.map(x => x.g),
    evBy,
    luBy: new Map(list.map(x => [x.g.id, [
      { gameId: x.g.id, teamId: H, playerId: 10 }, { gameId: x.g.id, teamId: H, playerId: 11 }, { gameId: x.g.id, teamId: H, playerId: 31, starter: true },
      { gameId: x.g.id, teamId: A, playerId: 20 }, { gameId: x.g.id, teamId: A, playerId: 32, starter: true },
    ]])),
    psBy: new Map(),
    oiBy: new Map(),
    analyses: new Map(list.map(x => [x.g.id, analyzeGame(x.g, x.events, [], DEFAULT_SETTINGS, rules)])),
    classById: new Map(rules.classes.map(c => [c.id, { name: c.name, minutes: c.minutes }])),
    ...extra,
  };
}

describe('the stat catalog', () => {
  it('has unique keys, known groups, and a column for every stat', () => {
    for (const [kind, defs] of [['skater', SKATER_STATS], ['goalie', GOALIE_STATS]] as const) {
      const keys = defs.map(d => d.key);
      expect(new Set(keys).size).toBe(keys.length);
      const groups = new Set(STAT_GROUPS[kind].map(g => g.key));
      for (const d of defs) expect(groups.has(d.group), `${kind} ${d.key} group`).toBe(true);
      for (const d of defs) expect(d.core ? d.group === 'core' && d.on : d.group !== 'core', `${kind} ${d.key} core`).toBe(true);
    }
    expect(SKATER_COLUMNS.map(c => c.key)).toEqual(SKATER_STATS.map(d => d.key));
    expect(GOALIE_COLUMNS.map(c => c.key)).toEqual(GOALIE_STATS.map(d => d.key));
  });

  it('shows by default what the stats pages always showed', () => {
    expect(DEFAULT_PLAYER_STATS.skater).toEqual(['gp', 'g', 'a', 'pts', 'pm', 'pim', 'ppg', 'ppp', 'shg', 'gwg', 'sog', 'shPct', 'atoi', 'ptsPg']);
    expect(DEFAULT_PLAYER_STATS.goalie).toEqual(['gp', 'w', 'l', 'otl', 'sol', 'min', 'sa', 'ga', 'sv', 'svPct', 'gaa', 'so']);
    expect(resolveSettings(null).playerStats).toEqual(DEFAULT_PLAYER_STATS);
  });

  it('turns stats on and off from what a league stored, never the core ones', () => {
    const r = resolvePlayerStats({ skater: { hits: true, foPct: true, pm: false, g: false, nope: true }, goalie: { gaa: false, gs: true } });
    expect(r.skater).toContain('hits');
    expect(r.skater).toContain('foPct');
    expect(r.skater).not.toContain('pm');
    expect(r.skater).toContain('g');
    expect(r.skater).not.toContain('nope');
    expect(r.goalie).toEqual(['gp', 'gs', 'w', 'l', 'otl', 'sol', 'min', 'sa', 'ga', 'sv', 'svPct', 'so']);
    // garbage in storage reads as the defaults
    expect(resolvePlayerStats({ skater: 'all' as never })).toEqual(DEFAULT_PLAYER_STATS);
  });

  it('stores only the differences from the defaults', () => {
    expect(storedPlayerStats(DEFAULT_PLAYER_STATS)).toEqual({});
    const on = { skater: [...DEFAULT_PLAYER_STATS.skater.filter(k => k !== 'pm'), 'hits'], goalie: DEFAULT_PLAYER_STATS.goalie };
    expect(storedPlayerStats(on)).toEqual({ skater: { pm: false, hits: true } });
    expect(resolvePlayerStats(storedPlayerStats(on)).skater).toEqual(SKATER_STATS.map(d => d.key).filter(k => on.skater.includes(k)));
  });

  it('asks the console for what the shown stats need', () => {
    expect(trackedInputs(DEFAULT_PLAYER_STATS.skater)).toEqual(['shots', 'toiSeconds']);
    expect(trackedInputs(['gp', 'foPct', 'hits'])).toEqual(['hits', 'faceoffsWon', 'faceoffsLost']);
    expect(trackedInputs(['gp', 'g'])).toEqual([]);
  });
});

describe('skater totals', () => {
  it('splits goals and assists by strength, overtime, empty net and first or second assist', () => {
    const g1 = game(1, { homeScore: 4, awayScore: 3, finalType: 'OT', period: 4 });
    const events = [
      inNet(H, 1, 0, 31), inNet(A, 1, 0, 32),
      goal(H, 1, 100, 10, { assist1Id: 11, strength: 'PP' }),
      goal(H, 1, 500, 10, { assist1Id: 11, assist2Id: 12, strength: 'SH' }),
      goal(A, 2, 100, 20),
      goal(A, 2, 300, 20),
      goal(A, 3, 200, 20, { strength: 'EV' }),
      goal(H, 3, 1100, 11, { assist1Id: 10 }),
      goal(H, 4, 120, 10, { assist1Id: 12 }),
    ];
    const t = skaterTotals(season([{ g: g1, events }]), 3);
    const p10 = t.find(r => r.playerId === 10)!;
    const p11 = t.find(r => r.playerId === 11)!;
    const p12 = t.find(r => r.playerId === 12)!;
    const p20 = t.find(r => r.playerId === 20)!;
    expect(p10).toMatchObject({ g: 3, a: 1, ppg: 1, shg: 1, evg: 1, evp: 2, otg: 1, gwg: 1, a1: 1, a2: 0, hat: 1, mpg: 1, shp: 1 });
    expect(p11).toMatchObject({ g: 1, a: 2, ppa: 1, sha: 1, a1: 2, a2: 0, ppp: 1, shp: 1, evp: 1, mpg: 1, hat: 0 });
    expect(p12).toMatchObject({ a: 2, a1: 1, a2: 1, sha: 1, evp: 1, mpg: 1 });
    expect(p20).toMatchObject({ g: 3, hat: 1, evg: 3, otg: 0, gwg: 0 });
  });

  it('counts empty-net goals, penalties, majors, misconducts and per-game rates', () => {
    const g1 = game(1, { homeScore: 2, awayScore: 0 });
    const g2 = game(2, { homeScore: 1, awayScore: 0 });
    const s = season([
      { g: g1, events: [inNet(H, 1, 0, 31), inNet(A, 1, 0, 32), goal(H, 1, 60, 10), inNet(A, 3, 1100, null), goal(H, 3, 1150, 11), pen(H, 10, 'Major'), pen(H, 10, 'Misconduct'), pen(H, 11, 'Minor')] },
      { g: g2, events: [inNet(H, 1, 0, 31), inNet(A, 1, 0, 32), goal(H, 2, 60, 10, { strength: 'EN' }), pen(H, 10, 'Game misconduct')] },
    ]);
    const t = skaterTotals(s);
    expect(t.find(r => r.playerId === 11)).toMatchObject({ eng: 1, pen: 1, maj: 0, mis: 0, pim: 2, gp: 2, pimPg: 1 });
    const p10 = t.find(r => r.playerId === 10)!;
    expect(p10).toMatchObject({ g: 2, eng: 1, pen: 3, maj: 1, mis: 2, gp: 2, gPg: 1 });
  });

  it('adds up the numbers typed in for each player, and the shootout', () => {
    const g1 = game(1, { homeScore: 2, awayScore: 1, finalType: 'SO', period: 4 });
    const s = season([{ g: g1, events: [inNet(H, 1, 0, 31), inNet(A, 1, 0, 32), goal(H, 1, 60, 10), goal(A, 2, 60, 20)] }], {
      psBy: new Map([[1, [
        { gameId: 1, teamId: H, playerId: 10, shots: 4, toiSeconds: 1000, hits: 3, blocks: 1, faceoffsWon: 7, faceoffsLost: 3, takeaways: 2, giveaways: 1 },
        { gameId: 1, teamId: H, playerId: 11, shots: null, toiSeconds: null, hits: null },
      ]]]),
      soBy: new Map([[1, [
        { gameId: 1, teamId: H, shooterId: 10, goalieId: 32, scored: true },
        { gameId: 1, teamId: A, shooterId: 20, goalieId: 31, scored: false },
        { gameId: 1, teamId: H, shooterId: 11, goalieId: 32, scored: false },
        { gameId: 1, teamId: A, shooterId: 20, goalieId: 31, scored: false },
      ]]]),
    });
    const t = skaterTotals(s);
    expect(t.find(r => r.playerId === 10)).toMatchObject({ sog: 4, shPct: 0.25, hits: 3, blk: 1, fow: 7, fol: 3, foPct: 0.7, tk: 2, gv: 1, soAtt: 1, soG: 1, soPct: 1 });
    expect(t.find(r => r.playerId === 11)).toMatchObject({ hits: 0, foPct: null, soAtt: 1, soG: 0, soPct: 0 });
    expect(t.find(r => r.playerId === 20)).toMatchObject({ soAtt: 2, soG: 0 });

    const g = goalieTotals(s, DEFAULT_SETTINGS);
    expect(g.find(r => r.playerId === 31)).toMatchObject({ soSa: 2, soGa: 0, soSvPct: 1, gs: 1 });
    expect(g.find(r => r.playerId === 32)).toMatchObject({ soSa: 2, soGa: 1, soSvPct: 0.5, gs: 1 });
  });
});

describe('goalie totals', () => {
  it('counts starts, a goalie’s assists and penalty minutes', () => {
    const g1 = game(1, { homeScore: 3, awayScore: 1 });
    const events = [
      inNet(H, 1, 0, 31), inNet(A, 1, 0, 32),
      goal(H, 1, 60, 10, { assist1Id: 31 }),
      inNet(A, 2, 0, 33),
      goal(H, 2, 60, 11), goal(A, 3, 60, 20), goal(H, 3, 300, 10),
      ev('penalty', H, 2, 500, { playerId: 31, penaltyClassId: cls('Minor').id, pim: 2, servedById: 10, infraction: 'Delay of game' }),
    ];
    const g = goalieTotals(season([{ g: g1, events }]), DEFAULT_SETTINGS);
    expect(g.find(r => r.playerId === 31)).toMatchObject({ gp: 1, gs: 1, w: 1, a: 1, pim: 2 });
    expect(g.find(r => r.playerId === 32)).toMatchObject({ gp: 1, gs: 1 });
    expect(g.find(r => r.playerId === 33)).toMatchObject({ gp: 1, gs: 0, l: 1 });
  });
});

describe('stat columns for a league', () => {
  it('shows only the stats a league turned on, and tracked ones only once typed in', () => {
    const g1 = game(1, { homeScore: 1, awayScore: 0 });
    const s = season([{ g: g1, events: [inNet(H, 1, 0, 31), inNet(A, 1, 0, 32), goal(H, 1, 60, 10)] }]);
    const rows = skaterTotals(s);
    const shown = resolvePlayerStats({ skater: { hits: true, a1: true, pm: false } }).skater;
    const keys = visibleColumns(SKATER_COLUMNS, rows, shown).map(c => c.key);
    expect(keys).toContain('a1');
    expect(keys).not.toContain('pm');
    // hits are on, but nobody typed any in yet
    expect(keys).not.toContain('hits');
    expect(visibleColumns(SKATER_COLUMNS, rows.map(r => ({ ...r, hits: 2 })), shown).map(c => c.key)).toContain('hits');
  });

  it('sorts by a stat only when it is shown', () => {
    const row = (o: object) => ({
      playerId: 0, teamId: H, gp: 1, g: 0, a: 0, pts: 0, pim: 0, ppg: 0, ppa: 0, ppp: 0, shg: 0, sha: 0, shp: 0, evg: 0, evp: 0, gwg: 0, otg: 0,
      eng: 0, a1: 0, a2: 0, hat: 0, mpg: 0, ptsPg: 0, gPg: 0, pm: 0, pen: 0, maj: 0, mis: 0, pimPg: 0, sog: 0, shPct: null, toi: 0, atoi: null,
      hits: 0, blk: 0, fow: 0, fol: 0, foPct: null, tk: 0, gv: 0, soAtt: 0, soG: 0, soPct: null, position: 'C', lastName: 'X', ...o,
    });
    const all = [row({ playerId: 1, g: 3, pts: 3, lastName: 'A' }), row({ playerId: 2, a: 2, pts: 2, a1: 2, lastName: 'B' })] as never[];
    const on = skaterTable(all, { sort: 'a1', shown: resolvePlayerStats({ skater: { a1: true } }).skater });
    expect(on.key).toBe('a1');
    expect(on.rows.map(r => (r as { playerId: number }).playerId)).toEqual([2, 1]);
    const off = skaterTable(all, { sort: 'a1', shown: DEFAULT_PLAYER_STATS.skater });
    expect(off.key).toBe('pts');
    expect(off.cols.map(c => c.key)).not.toContain('a1');
  });
});
