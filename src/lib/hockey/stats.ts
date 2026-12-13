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
  gwg: number;
  ptsPg: number;
  pm: number;
  sog: number;
  shPct: number | null;
  toi: number;
  atoi: number | null;
}

export function skaterTotals(sd: SeasonData): SkaterTotals[] {
  type Acc = { playerId: number; teamId: number; games: Set<number>; g: number; a: number; pim: number; ppg: number; ppa: number; shg: number; sha: number; gwg: number; pm: number; sog: number; toi: number; toiGp: number };
  const m = new Map<string, Acc>();
  const R = (pid: number, tid: number) => {
    const k = `${pid}:${tid}`;
    let r = m.get(k);
    if (!r) {
      r = { playerId: pid, teamId: tid, games: new Set(), g: 0, a: 0, pim: 0, ppg: 0, ppa: 0, shg: 0, sha: 0, gwg: 0, pm: 0, sog: 0, toi: 0, toiGp: 0 };
      m.set(k, r);
    }
    return r;
  };
  for (const g of sd.games) {
    const an = sd.analyses.get(g.id);
    if (!an) continue;
    for (const l of sd.luBy.get(g.id) || []) R(l.playerId, l.teamId).games.add(g.id);
    for (const gl of an.goals) {
      if (gl.playerId) {
        const r = R(gl.playerId, gl.teamId);
        r.g++;
        r.games.add(g.id);
        if (gl.strength === 'PP') r.ppg++;
        if (gl.strength === 'SH') r.shg++;
        if (gl.gwg) r.gwg++;
      }
      for (const aid of [gl.assist1Id, gl.assist2Id]) {
        if (!aid) continue;
        const r = R(aid, gl.teamId);
        r.a++;
        r.games.add(g.id);
        if (gl.strength === 'PP') r.ppa++;
        if (gl.strength === 'SH') r.sha++;
      }
      if (countsForPlusMinus(gl)) {
        for (const o of sd.oiBy.get(gl.id) || []) R(o.playerId, o.teamId).pm += o.teamId === gl.teamId ? 1 : -1;
      }
    }
    for (const e of sd.evBy.get(g.id) || []) {
      if (e.type === 'penalty' && e.playerId) {
        const r = R(e.playerId, e.teamId);
        r.pim += e.pim || 0;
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
    }
  }
  return [...m.values()].map(r => {
    const gp = r.games.size;
    return {
      playerId: r.playerId, teamId: r.teamId, gp, g: r.g, a: r.a, pts: r.g + r.a, pim: r.pim,
      ppg: r.ppg, ppa: r.ppa, ppp: r.ppg + r.ppa, shg: r.shg, sha: r.sha, gwg: r.gwg,
      ptsPg: gp ? (r.g + r.a) / gp : 0, pm: r.pm, sog: r.sog, shPct: r.sog ? r.g / r.sog : null,
      toi: r.toi, atoi: r.toiGp ? r.toi / r.toiGp : null,
    };
  });
}

export interface GoalieTotals {
  playerId: number;
  teamId: number;
  gp: number;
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
}

export function goalieTotals(sd: SeasonData, s: ResolvedSettings): GoalieTotals[] {
  const m = new Map<string, Omit<GoalieTotals, 'sv' | 'svPct' | 'gaa' | 'min'>>();
  for (const g of sd.games) {
    for (const gr of sd.analyses.get(g.id)?.goalies || []) {
      const k = `${gr.playerId}:${gr.teamId}`;
      let r = m.get(k);
      if (!r) {
        r = { playerId: gr.playerId, teamId: gr.teamId, gp: 0, w: 0, l: 0, otl: 0, sol: 0, toi: 0, sa: 0, ga: 0, so: 0 };
        m.set(k, r);
      }
      if (gr.toi > 0) r.gp++;
      r.toi += gr.toi;
      r.sa += gr.sa;
      r.ga += gr.ga;
      r.so += gr.so;
      if (gr.decision === 'W') r.w++;
      else if (gr.decision === 'L') r.l++;
      else if (gr.decision === 'OTL') r.otl++;
      else if (gr.decision === 'SOL') r.sol++;
    }
  }
  const gameLen = s.periods.count * s.periods.minutes * 60;
  return [...m.values()].map(r => ({
    ...r,
    sv: r.sa - r.ga,
    svPct: r.sa ? (r.sa - r.ga) / r.sa : null,
    gaa: r.toi ? (r.ga * gameLen) / r.toi : null,
    min: Math.round(r.toi / 60),
  }));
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
