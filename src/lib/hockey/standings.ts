// Standings: records from final regular-season games, ranked by the league's tiebreakers.
// Teams are ranked one criterion at a time; teams still level move on to the next one, so
// head-to-head criteria compare only the teams that are tied. Pure functions.
import type { ResolvedSettings } from './settings';

export interface TeamInfo {
  id: number;
  slug: string;
  city: string | null;
  name: string;
  abbr: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  logoKey: string | null;
  active: boolean;
  divisionId: number | null;
  divisionName: string | null;
  conference: string | null;
  divisionSort: number;
}

export interface StandingsGame {
  homeTeamId: number;
  awayTeamId: number;
  homeScore: number | null;
  awayScore: number | null;
  finalType: string | null;
}

interface Side { w: number; l: number; otl: number; sol: number; t: number }

export interface StandingsRow {
  team: TeamInfo;
  rank: number;
  gp: number;
  w: number;
  l: number;
  otl: number;
  sol: number;
  t: number;
  pts: number;
  rw: number;
  row: number;
  gf: number;
  ga: number;
  diff: number;
  pim: number;
  pct: number;
  home: Side;
  away: Side;
  homeRec: string;
  awayRec: string;
  l10: string;
  streak: string;
}

export interface H2H { gp: number; pts: number; gf: number; ga: number }
export type H2HMap = Map<string, H2H>;

export interface Tiebreaker {
  key: string;
  label: string;
  col: string;
  h2h?: boolean;
  val: (r: StandingsRow, tied: Set<number>, h: H2HMap) => number;
  show?: (r: StandingsRow) => string;
}

function h2hSum(r: StandingsRow, ids: Set<number>, h: H2HMap, field: 'pts' | 'gf' | 'ga'): number {
  let n = 0;
  for (const o of ids) {
    if (o === r.team.id) continue;
    const x = h.get(`${r.team.id}:${o}`);
    if (x) n += x[field];
  }
  return n;
}

/** What a league can rank teams by, in the order it chooses. */
export const TIEBREAKERS: Tiebreaker[] = [
  { key: 'pts', label: 'Points', col: 'PTS', val: r => r.pts },
  { key: 'pct', label: 'Points percentage', col: 'P%', val: r => Math.round(r.pct * 1e6), show: r => r.pct.toFixed(3).replace(/^0/, '') },
  { key: 'gp', label: 'Fewest games played', col: 'GP', val: r => -r.gp },
  { key: 'w', label: 'Wins', col: 'W', val: r => r.w },
  { key: 'rw', label: 'Regulation wins', col: 'RW', val: r => r.rw },
  { key: 'row', label: 'Regulation + overtime wins', col: 'ROW', val: r => r.row },
  { key: 'h2h', label: 'Head-to-head points', col: 'H2H', h2h: true, val: (r, ids, h) => h2hSum(r, ids, h, 'pts') },
  { key: 'h2hgd', label: 'Head-to-head goal differential', col: 'H2H GD', h2h: true, val: (r, ids, h) => h2hSum(r, ids, h, 'gf') - h2hSum(r, ids, h, 'ga') },
  { key: 'diff', label: 'Goal differential', col: 'DIFF', val: r => r.diff },
  { key: 'gf', label: 'Goals for', col: 'GF', val: r => r.gf },
  { key: 'ga', label: 'Fewest goals against', col: 'GA', val: r => -r.ga },
  { key: 'l', label: 'Fewest regulation losses', col: 'L', val: r => -r.l },
  { key: 'pim', label: 'Fewest penalty minutes', col: 'PIM', val: r => -r.pim },
];
export const TIEBREAKER_BY_KEY = new Map(TIEBREAKERS.map(t => [t.key, t]));

export function tiebreakerKeys(s: Pick<ResolvedSettings, 'tiebreakers'>): string[] {
  const keys: string[] = [];
  for (const k of s.tiebreakers || []) if (TIEBREAKER_BY_KEY.has(k) && !keys.includes(k)) keys.push(k);
  return keys.length ? keys : ['pts', 'gp', 'rw', 'row', 'w', 'diff', 'gf'];
}

const teamSortName = (t: TeamInfo) => `${t.city || ''} ${t.name}`.trim();

/** Rank rows by the keys in order; name order is the last resort. */
export function rankRows<R extends { team: TeamInfo }>(rows: R[], keys: string[], h: H2HMap): R[] {
  const out: R[] = [];
  const byName = (a: R, b: R) => teamSortName(a.team).localeCompare(teamSortName(b.team));
  const go = (list: R[], i: number) => {
    if (list.length < 2) {
      out.push(...list);
      return;
    }
    if (i >= keys.length) {
      out.push(...[...list].sort(byName));
      return;
    }
    const tb = TIEBREAKER_BY_KEY.get(keys[i])!;
    const ids = new Set(list.map(r => r.team.id));
    const v = new Map(list.map(r => [r, tb.val(r as unknown as StandingsRow, ids, h)]));
    const sorted = [...list].sort((a, b) => v.get(b)! - v.get(a)! || byName(a, b));
    for (let j = 0; j < sorted.length;) {
      let k = j + 1;
      while (k < sorted.length && v.get(sorted[k]) === v.get(sorted[j])) k++;
      go(sorted.slice(j, k), i + 1);
      j = k;
    }
  };
  go(rows, 0);
  return out;
}

export interface StandingsGroup {
  key: string;
  name: string;
  sort: number;
  rows: StandingsRow[];
}

export interface Standings {
  rows: StandingsRow[];
  byDivision: StandingsGroup[];
  byConference: StandingsGroup[];
  hasTies: boolean;
  hasConferences: boolean;
  h2h: H2HMap;
  tiebreakers: Tiebreaker[];
  /** what ranks the standings first */
  primary: string;
}

/**
 * The standings from the season's teams, its final regular-season games (in the order played) and
 * each team's penalty minutes.
 */
export function computeStandings(teams: TeamInfo[], games: StandingsGame[], pimByTeam: Map<number, number>, s: ResolvedSettings): Standings {
  const P = s.points;
  const blank = (): Side => ({ w: 0, l: 0, otl: 0, sol: 0, t: 0 });
  type Acc = Omit<StandingsRow, 'rank' | 'diff' | 'pct' | 'homeRec' | 'awayRec' | 'l10' | 'streak'> & { seq: string[] };
  const rec = new Map<number, Acc>(teams.map(t => [t.id, {
    team: t, gp: 0, w: 0, l: 0, otl: 0, sol: 0, t: 0, pts: 0, rw: 0, row: 0, gf: 0, ga: 0, pim: pimByTeam.get(t.id) || 0,
    home: blank(), away: blank(), seq: [],
  }]));
  const h2h: H2HMap = new Map();
  const apply = (r: Acc, gf: number, ga: number, ft: string | null, side: 'home' | 'away', opp: number) => {
    r.gp++;
    r.gf += gf;
    r.ga += ga;
    const sp = r[side];
    let res: string;
    let pts = 0;
    if (gf > ga) {
      r.w++;
      sp.w++;
      pts = P.win;
      res = 'W';
      if (ft !== 'SO') {
        r.row++;
        if (ft !== 'OT') r.rw++;
      }
    } else if (gf < ga) {
      if (ft === 'OT') {
        r.otl++;
        sp.otl++;
        pts = P.otl;
        res = 'OTL';
      } else if (ft === 'SO') {
        r.sol++;
        sp.sol++;
        pts = P.sol;
        res = 'SOL';
      } else {
        r.l++;
        sp.l++;
        res = 'L';
      }
    } else {
      r.t++;
      sp.t++;
      pts = P.tie;
      res = 'T';
    }
    r.pts += pts;
    r.seq.push(res);
    const k = `${r.team.id}:${opp}`;
    const x = h2h.get(k) || { gp: 0, pts: 0, gf: 0, ga: 0 };
    x.gp++;
    x.pts += pts;
    x.gf += gf;
    x.ga += ga;
    h2h.set(k, x);
  };
  for (const g of games) {
    const hs = g.homeScore ?? 0;
    const as = g.awayScore ?? 0;
    const h = rec.get(g.homeTeamId);
    const a = rec.get(g.awayTeamId);
    if (h) apply(h, hs, as, g.finalType, 'home', g.awayTeamId);
    if (a) apply(a, as, hs, g.finalType, 'away', g.homeTeamId);
  }
  const hasTies = [...rec.values()].some(r => r.t > 0);
  const recStr = (o: Side) => (hasTies ? `${o.w}-${o.l}-${o.t}-${o.otl + o.sol}` : `${o.w}-${o.l}-${o.otl}-${o.sol}`);
  const rows: StandingsRow[] = [...rec.values()].map(({ seq, ...r }) => {
    const l10: Side = blank();
    for (const x of seq.slice(-10)) l10[x.toLowerCase() as keyof Side]++;
    let streak = '';
    if (seq.length) {
      const norm = (x: string) => (x === 'OTL' || x === 'SOL' ? 'OT' : x);
      const last = norm(seq[seq.length - 1]);
      let n = 0;
      for (let i = seq.length - 1; i >= 0 && norm(seq[i]) === last; i--) n++;
      streak = `${last}${n}`;
    }
    return {
      ...r, rank: 0, diff: r.gf - r.ga,
      pct: r.gp ? r.pts / (r.gp * (P.win || 1)) : 0,
      homeRec: recStr(r.home), awayRec: recStr(r.away), l10: recStr(l10), streak,
    };
  });
  const keys = tiebreakerKeys(s);
  const ranked = rankRows(rows, keys, h2h);
  ranked.forEach((r, i) => {
    r.rank = i + 1;
  });

  // each division and conference is ranked on its own (head-to-head only looks inside the group)
  const groups = (keyFn: (t: TeamInfo) => string, labelFn: (t: TeamInfo) => string): StandingsGroup[] => {
    const m = new Map<string, StandingsGroup>();
    for (const r of ranked) {
      const k = keyFn(r.team);
      let grp = m.get(k);
      if (!grp) {
        grp = { key: k, name: labelFn(r.team), sort: r.team.divisionSort, rows: [] };
        m.set(k, grp);
      }
      grp.sort = Math.min(grp.sort, r.team.divisionSort);
      grp.rows.push(r);
    }
    for (const grp of m.values()) grp.rows = rankRows(grp.rows, keys, h2h);
    return [...m.values()].sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  };
  const byDivision = groups(t => String(t.divisionId || 0), t => t.divisionName || 'League');
  const byConference = groups(t => t.conference || '', t => t.conference || 'League');
  return {
    rows: ranked, byDivision, byConference, hasTies, h2h,
    tiebreakers: keys.map(k => TIEBREAKER_BY_KEY.get(k)!),
    primary: keys[0],
    hasConferences: byConference.length > 1 && byConference.some(c => c.name !== 'League'),
  };
}
