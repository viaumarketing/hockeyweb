// Season totals for players and teams, added up from each final game's analysis. Pure: the
// database loaders (queries.ts) hand in a season's games and events and cache what comes out.
import { countsForPlusMinus, type EventLike, type GameAnalysis, type GameLike } from './analyze';
import type { ResolvedSettings } from './settings';

export interface OnIce {
  eventId: number;
  teamId: number;
  playerId: number;
}

export interface LineupLike {
  gameId: number;
  teamId: number;
  playerId: number;
  starter?: boolean;
}

export interface PlayerGameStatLike {
  gameId: number;
  teamId: number;
  playerId: number;
  shots: number | null;
  toiSeconds: number | null;
  hits?: number | null;
  blocks?: number | null;
  faceoffsWon?: number | null;
  faceoffsLost?: number | null;
  takeaways?: number | null;
  giveaways?: number | null;
}

export interface ShootoutLike {
  gameId: number;
  teamId: number;
  shooterId: number | null;
  goalieId: number | null;
  scored: boolean;
}

export type SeasonGame = GameLike & { date: string; seasonId: number };

export interface SeasonData {
  games: SeasonGame[];
  evBy: Map<number, EventLike[]>;
  luBy: Map<number, LineupLike[]>;
  psBy: Map<number, PlayerGameStatLike[]>;
  /** players on the ice for each goal */
  oiBy: Map<number, OnIce[]>;
  analyses: Map<number, GameAnalysis>;
  /** shootout attempts, by game */
  soBy?: Map<number, ShootoutLike[]>;
  /** the league's penalty classes (majors and misconducts are counted by name) */
  classById?: Map<number, { name: string; minutes: number }>;
}

export interface SkaterTotals {
  playerId: number;
  teamId: number;
  gp: number;
  g: number;
  a: number;
  pts: number;
  pim: number;
  ppg: number;
  ppa: number;
  ppp: number;
  shg: number;
  sha: number;
  shp: number;
  evg: number;
  evp: number;
  gwg: number;
  otg: number;
  eng: number;
  a1: number;
  a2: number;
  hat: number;
  mpg: number;
  ptsPg: number;
  gPg: number;
  pm: number;
  pen: number;
  maj: number;
  mis: number;
  pimPg: number;
  sog: number;
  shPct: number | null;
  toi: number;
  atoi: number | null;
  hits: number;
  blk: number;
  fow: number;
  fol: number;
  foPct: number | null;
  tk: number;
  gv: number;
  soAtt: number;
  soG: number;
  soPct: number | null;
}

/** The parts of a penalty that make it a major or a misconduct. */
function penaltyKind(e: EventLike, classById: SeasonData['classById']): { major: boolean; misconduct: boolean } {
  const c = e.penaltyClassId ? classById?.get(e.penaltyClassId) : undefined;
  const name = (c?.name || '').toLowerCase();
  if (c) return { major: name.includes('major'), misconduct: name.includes('misconduct') };
  return { major: e.pim === 5, misconduct: e.pim === 10 };
}

/** A season's skater totals, a row for each player and team. `regulation`: periods before overtime. */
export function skaterTotals(sd: SeasonData, regulation = 3): SkaterTotals[] {
  type Acc = {
    playerId: number; teamId: number; games: Set<number>;
    g: number; a: number; pim: number; ppg: number; ppa: number; shg: number; sha: number; evg: number; eva: number;
    gwg: number; otg: number; eng: number; a1: number; a2: number; hat: number; mpg: number; pm: number;
    pen: number; maj: number; mis: number; sog: number; toi: number; toiGp: number;
    hits: number; blk: number; fow: number; fol: number; tk: number; gv: number; soAtt: number; soG: number;
  };
  const m = new Map<string, Acc>();
  const R = (pid: number, tid: number) => {
    const k = `${pid}:${tid}`;
    let r = m.get(k);
    if (!r) {
      r = {
        playerId: pid, teamId: tid, games: new Set(), g: 0, a: 0, pim: 0, ppg: 0, ppa: 0, shg: 0, sha: 0, evg: 0, eva: 0,
        gwg: 0, otg: 0, eng: 0, a1: 0, a2: 0, hat: 0, mpg: 0, pm: 0, pen: 0, maj: 0, mis: 0, sog: 0, toi: 0, toiGp: 0,
        hits: 0, blk: 0, fow: 0, fol: 0, tk: 0, gv: 0, soAtt: 0, soG: 0,
      };
      m.set(k, r);
    }
    return r;
  };
  for (const g of sd.games) {
    const an = sd.analyses.get(g.id);
    if (!an) continue;
    for (const l of sd.luBy.get(g.id) || []) R(l.playerId, l.teamId).games.add(g.id);
    // this game's goals and points per player, for hat tricks and multi-point games
    const night = new Map<Acc, { g: number; pts: number }>();
    const tally = (r: Acc, goal: boolean) => {
      const x = night.get(r) ?? { g: 0, pts: 0 };
      if (goal) x.g++;
      x.pts++;
      night.set(r, x);
    };
    for (const gl of an.goals) {
      const pp = gl.strength === 'PP';
      const sh = gl.strength === 'SH';
      if (gl.playerId) {
        const r = R(gl.playerId, gl.teamId);
        r.g++;
        r.games.add(g.id);
        if (pp) r.ppg++;
        else if (sh) r.shg++;
        else r.evg++;
        if (gl.gwg) r.gwg++;
        if (gl.period > regulation) r.otg++;
        if (gl.emptyNet) r.eng++;
        tally(r, true);
      }
      for (const [i, aid] of [gl.assist1Id, gl.assist2Id].entries()) {
        if (!aid) continue;
        const r = R(aid, gl.teamId);
        r.a++;
        r.games.add(g.id);
        if (i === 0) r.a1++;
        else r.a2++;
        if (pp) r.ppa++;
        else if (sh) r.sha++;
        else r.eva++;
        tally(r, false);
      }
      if (countsForPlusMinus(gl)) {
        for (const o of sd.oiBy.get(gl.id) || []) R(o.playerId, o.teamId).pm += o.teamId === gl.teamId ? 1 : -1;
      }
    }
    for (const [r, x] of night) {
      if (x.g >= 3) r.hat++;
      if (x.pts >= 2) r.mpg++;
    }
    for (const e of sd.evBy.get(g.id) || []) {
      if (e.type === 'penalty' && e.playerId) {
        const r = R(e.playerId, e.teamId);
        r.pim += e.pim || 0;
        r.pen++;
        const k = penaltyKind(e, sd.classById);
        if (k.major) r.maj++;
        if (k.misconduct) r.mis++;
        r.games.add(g.id);
      }
    }
    for (const ps of sd.psBy.get(g.id) || []) {
      const r = R(ps.playerId, ps.teamId);
      r.sog += ps.shots || 0;
      if (ps.toiSeconds != null) {
        r.toi += ps.toiSeconds;
        r.toiGp++;
      }
      r.hits += ps.hits || 0;
      r.blk += ps.blocks || 0;
      r.fow += ps.faceoffsWon || 0;
      r.fol += ps.faceoffsLost || 0;
      r.tk += ps.takeaways || 0;
      r.gv += ps.giveaways || 0;
    }
    for (const so of sd.soBy?.get(g.id) || []) {
      if (!so.shooterId) continue;
      const r = R(so.shooterId, so.teamId);
      r.soAtt++;
      if (so.scored) r.soG++;
    }
  }
  return [...m.values()].map(r => {
    const gp = r.games.size;
    const fo = r.fow + r.fol;
    return {
      playerId: r.playerId, teamId: r.teamId, gp, g: r.g, a: r.a, pts: r.g + r.a, pim: r.pim,
      ppg: r.ppg, ppa: r.ppa, ppp: r.ppg + r.ppa, shg: r.shg, sha: r.sha, shp: r.shg + r.sha, evg: r.evg, evp: r.evg + r.eva,
      gwg: r.gwg, otg: r.otg, eng: r.eng, a1: r.a1, a2: r.a2, hat: r.hat, mpg: r.mpg,
      ptsPg: gp ? (r.g + r.a) / gp : 0, gPg: gp ? r.g / gp : 0, pm: r.pm,
      pen: r.pen, maj: r.maj, mis: r.mis, pimPg: gp ? r.pim / gp : 0,
      sog: r.sog, shPct: r.sog ? r.g / r.sog : null, toi: r.toi, atoi: r.toiGp ? r.toi / r.toiGp : null,
      hits: r.hits, blk: r.blk, fow: r.fow, fol: r.fol, foPct: fo ? r.fow / fo : null, tk: r.tk, gv: r.gv,
      soAtt: r.soAtt, soG: r.soG, soPct: r.soAtt ? r.soG / r.soAtt : null,
    };
  });
}

export interface GoalieTotals {
  playerId: number;
  teamId: number;
  gp: number;
  gs: number;
  w: number;
  l: number;
  otl: number;
  sol: number;
  toi: number;
  sa: number;
  ga: number;
  so: number;
  sv: number;
  svPct: number | null;
  gaa: number | null;
  min: number;
  soSa: number;
  soGa: number;
  soSvPct: number | null;
  a: number;
  pim: number;
}

type GoalieAcc = Omit<GoalieTotals, 'sv' | 'svPct' | 'gaa' | 'min' | 'soSvPct'>;

export function goalieTotals(sd: SeasonData, s: ResolvedSettings): GoalieTotals[] {
  const m = new Map<string, GoalieAcc>();
  for (const g of sd.games) {
    const an = sd.analyses.get(g.id);
    for (const gr of an?.goalies || []) {
      const k = `${gr.playerId}:${gr.teamId}`;
      let r = m.get(k);
      if (!r) {
        r = { playerId: gr.playerId, teamId: gr.teamId, gp: 0, gs: 0, w: 0, l: 0, otl: 0, sol: 0, toi: 0, sa: 0, ga: 0, so: 0, soSa: 0, soGa: 0, a: 0, pim: 0 };
        m.set(k, r);
      }
      if (gr.toi > 0) r.gp++;
      // the goalie in net at puck drop (the last change at 0:00), or the lineup's starter
      const atStart = (an?.tenures[gr.teamId] || []).filter(t => t.st === 0);
      const starter = atStart.length ? atStart[atStart.length - 1].playerId : (sd.luBy.get(g.id) || []).find(l => l.teamId === gr.teamId && l.starter)?.playerId;
      if (starter === gr.playerId) r.gs++;
      r.toi += gr.toi;
      r.sa += gr.sa;
      r.ga += gr.ga;
      r.so += gr.so;
      if (gr.decision === 'W') r.w++;
      else if (gr.decision === 'L') r.l++;
      else if (gr.decision === 'OTL') r.otl++;
      else if (gr.decision === 'SOL') r.sol++;
    }
    if (!an) continue;
    // a goalie's assists and penalty minutes, and shootout shots faced
    for (const gl of an.goals) {
      for (const aid of [gl.assist1Id, gl.assist2Id]) {
        const r = aid ? m.get(`${aid}:${gl.teamId}`) : undefined;
        if (r) r.a++;
      }
    }
    for (const e of sd.evBy.get(g.id) || []) {
      const r = e.type === 'penalty' && e.playerId ? m.get(`${e.playerId}:${e.teamId}`) : undefined;
      if (r) r.pim += e.pim || 0;
    }
    for (const so of sd.soBy?.get(g.id) || []) {
      const defending = so.teamId === g.homeTeamId ? g.awayTeamId : g.homeTeamId;
      const r = so.goalieId ? m.get(`${so.goalieId}:${defending}`) : undefined;
      if (!r) continue;
      r.soSa++;
      if (so.scored) r.soGa++;
    }
  }
  const gameLen = s.periods.count * s.periods.minutes * 60;
  return [...m.values()].map(r => finishGoalie(r, gameLen));
}

/** A goalie's rates from the counts. `gameLen`: seconds in a regulation game. */
function finishGoalie(r: GoalieAcc, gameLen: number): GoalieTotals {
  return {
    ...r,
    sv: r.sa - r.ga,
    svPct: r.sa ? (r.sa - r.ga) / r.sa : null,
    gaa: r.toi ? (r.ga * gameLen) / r.toi : null,
    min: Math.round(r.toi / 60),
    soSvPct: r.soSa ? (r.soSa - r.soGa) / r.soSa : null,
  };
}

const SKATER_COUNTS = [
  'gp', 'g', 'a', 'pts', 'pim', 'ppg', 'ppa', 'ppp', 'shg', 'sha', 'shp', 'evg', 'evp', 'gwg', 'otg', 'eng', 'a1', 'a2', 'hat', 'mpg',
  'pm', 'pen', 'maj', 'mis', 'sog', 'toi', 'hits', 'blk', 'fow', 'fol', 'tk', 'gv', 'soAtt', 'soG',
] as const;
const GOALIE_COUNTS = ['gp', 'gs', 'w', 'l', 'otl', 'sol', 'toi', 'sa', 'ga', 'so', 'soSa', 'soGa', 'a', 'pim'] as const;

const addUp = <K extends string>(keys: readonly K[], rows: Record<K, number>[]) =>
  Object.fromEntries(keys.map(k => [k, rows.reduce((n, r) => n + (r[k] || 0), 0)])) as Record<K, number>;

/** Several lines of one skater's numbers (seasons, teams) as one: the counts added up, the rates worked out again. */
export function combineSkaters(rows: SkaterTotals[]): SkaterTotals {
  const t = addUp(SKATER_COUNTS, rows);
  // average time on ice is over the games that have a time: get those back from each line
  const toiGames = rows.reduce((n, r) => n + (r.atoi ? r.toi / r.atoi : 0), 0);
  const fo = t.fow + t.fol;
  return {
    ...t, playerId: rows[0]?.playerId ?? 0, teamId: rows[0]?.teamId ?? 0,
    ptsPg: t.gp ? t.pts / t.gp : 0, gPg: t.gp ? t.g / t.gp : 0, pimPg: t.gp ? t.pim / t.gp : 0,
    shPct: t.sog ? t.g / t.sog : null, atoi: toiGames ? t.toi / toiGames : null,
    foPct: fo ? t.fow / fo : null, soPct: t.soAtt ? t.soG / t.soAtt : null,
  };
}

/** Several lines of one goalie's numbers as one. `gameLen`: seconds in a regulation game. */
export function combineGoalies(rows: GoalieTotals[], gameLen: number): GoalieTotals {
  return finishGoalie({ ...addUp(GOALIE_COUNTS, rows), playerId: rows[0]?.playerId ?? 0, teamId: rows[0]?.teamId ?? 0 }, gameLen);
}

export interface TeamTotals {
  teamId: number;
  gp: number;
  gf: number;
  ga: number;
  sf: number;
  sa: number;
  ppg: number;
  ppo: number;
  ppga: number;
  /** times shorthanded */
  tsh: number;
  shg: number;
  shga: number;
  pim: number;
  gfpg: number;
  gapg: number;
  sfpg: number;
  sapg: number;
  ppPct: number | null;
  pkPct: number | null;
  pimpg: number;
  shPct: number | null;
}

export function teamTotals(sd: SeasonData, teamIds: number[]): TeamTotals[] {
  type Acc = Pick<TeamTotals, 'teamId' | 'gp' | 'gf' | 'ga' | 'sf' | 'sa' | 'ppg' | 'ppo' | 'ppga' | 'tsh' | 'shg' | 'shga' | 'pim'>;
  const m = new Map<number, Acc>(teamIds.map(id => [id, { teamId: id, gp: 0, gf: 0, ga: 0, sf: 0, sa: 0, ppg: 0, ppo: 0, ppga: 0, tsh: 0, shg: 0, shga: 0, pim: 0 }]));
  for (const g of sd.games) {
    const an = sd.analyses.get(g.id);
    if (!an) continue;
    for (const [tid, opp] of [[g.homeTeamId, g.awayTeamId], [g.awayTeamId, g.homeTeamId]]) {
      const r = m.get(tid);
      if (!r) continue;
      const home = tid === g.homeTeamId;
      r.gp++;
      r.gf += (home ? g.homeScore : g.awayScore) ?? 0;
      r.ga += (home ? g.awayScore : g.homeScore) ?? 0;
      r.sf += an.shotTotals[tid] || 0;
      r.sa += an.shotTotals[opp] || 0;
      r.ppo += an.ppOpp[tid] || 0;
      r.tsh += an.ppOpp[opp] || 0;
      for (const gl of an.goals) {
        if (gl.teamId === tid) {
          if (gl.strength === 'PP') r.ppg++;
          if (gl.strength === 'SH') r.shg++;
        } else {
          if (gl.strength === 'PP') r.ppga++;
          if (gl.strength === 'SH') r.shga++;
        }
      }
      for (const e of sd.evBy.get(g.id) || []) if (e.type === 'penalty' && e.teamId === tid) r.pim += e.pim || 0;
    }
  }
  return [...m.values()].map(r => ({
    ...r,
    gfpg: r.gp ? r.gf / r.gp : 0,
    gapg: r.gp ? r.ga / r.gp : 0,
    sfpg: r.gp ? r.sf / r.gp : 0,
    sapg: r.gp ? r.sa / r.gp : 0,
    ppPct: r.ppo ? r.ppg / r.ppo : null,
    pkPct: r.tsh ? 1 - r.ppga / r.tsh : null,
    pimpg: r.gp ? r.pim / r.gp : 0,
    shPct: r.sf ? r.gf / r.sf : null,
  }));
}

/** Penalty minutes per team, for the standings' PIM tiebreaker. */
export function pimByTeam(sd: SeasonData): Map<number, number> {
  const m = new Map<number, number>();
  for (const evs of sd.evBy.values()) for (const e of evs) if (e.type === 'penalty') m.set(e.teamId, (m.get(e.teamId) || 0) + (e.pim || 0));
  return m;
}

/** Leaders: n at the top of each category. Goalies need 30% of the most games played (playoffs: 1). */
export function pickLeaders<S extends SkaterTotals & { lastName: string; position: string }, G extends GoalieTotals>(
  skaters: S[], goalies: G[], maxTeamGp: number, n: number, playoff: boolean,
) {
  const sk = skaters.filter(r => r.position !== 'G' && r.gp > 0);
  const minGp = playoff ? 1 : Math.max(1, Math.floor(maxTeamGp * 0.3));
  const q = goalies.filter(r => r.gp >= minGp);
  const top = <T>(arr: T[], cmp: (a: T, b: T) => number) => [...arr].sort(cmp).slice(0, n);
  return {
    points: top(sk, (a, b) => b.pts - a.pts || b.g - a.g || a.gp - b.gp || a.lastName.localeCompare(b.lastName)),
    goals: top(sk, (a, b) => b.g - a.g || b.pts - a.pts || a.gp - b.gp),
    assists: top(sk, (a, b) => b.a - a.a || b.pts - a.pts || a.gp - b.gp),
    ppg: top(sk.filter(r => r.ppg > 0), (a, b) => b.ppg - a.ppg || b.g - a.g),
    pim: top(sk.filter(r => r.pim > 0), (a, b) => b.pim - a.pim),
    gaa: top(q, (a, b) => (a.gaa ?? 99) - (b.gaa ?? 99)),
    svPct: top(q, (a, b) => (b.svPct ?? 0) - (a.svPct ?? 0)),
    wins: top(goalies, (a, b) => b.w - a.w || (a.gaa ?? 99) - (b.gaa ?? 99)),
    shutouts: top(goalies.filter(r => r.so > 0), (a, b) => b.so - a.so || b.w - a.w),
    minGp,
  };
}
