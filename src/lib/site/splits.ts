// A player's season split up: home and away, recent games, by month, by opponent. Pure functions
// on the game log (playerGameLog in lib/hockey/queries).
import { MONTHS_LONG } from '@/lib/dates';

export interface LogLike {
  game: { date: string };
  home: boolean;
  opp: { id: number; city: string | null; name: string; abbr: string | null };
  g: number;
  a: number;
  pim: number;
  pm: number;
  goalie: { toi: number; sa: number; ga: number; decision: string | null; so: boolean | number } | null;
}

export interface SplitRow {
  label: string;
  gp: number;
  g: number;
  a: number;
  pts: number;
  pim: number;
  pm: number;
  // goalies
  w: number;
  l: number;
  otl: number;
  sa: number;
  ga: number;
  so: number;
  toi: number;
  svPct: number | null;
  gaa: number | null;
}

export interface SplitGroup {
  title: string;
  rows: SplitRow[];
}

function total(label: string, list: LogLike[], gameLenSec: number): SplitRow {
  const r: SplitRow = { label, gp: 0, g: 0, a: 0, pts: 0, pim: 0, pm: 0, w: 0, l: 0, otl: 0, sa: 0, ga: 0, so: 0, toi: 0, svPct: null, gaa: null };
  for (const x of list) {
    r.gp++;
    r.g += x.g;
    r.a += x.a;
    r.pim += x.pim;
    r.pm += x.pm;
    if (x.goalie) {
      r.sa += x.goalie.sa;
      r.ga += x.goalie.ga;
      r.toi += x.goalie.toi;
      if (x.goalie.so) r.so++;
      if (x.goalie.decision === 'W') r.w++;
      else if (x.goalie.decision === 'L') r.l++;
      else if (x.goalie.decision === 'OTL' || x.goalie.decision === 'SOL') r.otl++;
    }
  }
  r.pts = r.g + r.a;
  r.svPct = r.sa ? (r.sa - r.ga) / r.sa : null;
  r.gaa = r.toi ? (r.ga * gameLenSec) / r.toi : null;
  return r;
}

/**
 * Splits of a season's game log (newest game first, as playerGameLog gives it).
 * gameLenSec: a regulation game's length, for goals-against average.
 */
export function splitsOf(log: LogLike[], gameLenSec: number): SplitGroup[] {
  if (!log.length) return [];
  const groups: SplitGroup[] = [];
  groups.push({
    title: 'Home and away',
    rows: [total('Home', log.filter(x => x.home), gameLenSec), total('Away', log.filter(x => !x.home), gameLenSec)].filter(r => r.gp > 0),
  });
  const recent: SplitRow[] = [];
  if (log.length > 5) recent.push(total('Last 5 games', log.slice(0, 5), gameLenSec));
  if (log.length > 10) recent.push(total('Last 10 games', log.slice(0, 10), gameLenSec));
  if (recent.length) groups.push({ title: 'Recent games', rows: recent });

  const months = new Map<string, LogLike[]>();
  for (const x of [...log].reverse()) {
    const k = x.game.date.slice(0, 7);
    months.set(k, [...(months.get(k) || []), x]);
  }
  if (months.size > 1) {
    groups.push({
      title: 'By month',
      rows: [...months].map(([k, list]) => total(`${MONTHS_LONG[Number(k.slice(5, 7)) - 1]} ${k.slice(0, 4)}`, list, gameLenSec)),
    });
  }

  const opps = new Map<number, { name: string; list: LogLike[] }>();
  for (const x of log) {
    const o = opps.get(x.opp.id) ?? { name: `vs ${x.opp.city ? `${x.opp.city} ` : ''}${x.opp.name}`.trim(), list: [] };
    o.list.push(x);
    opps.set(x.opp.id, o);
  }
  if (opps.size > 1) {
    groups.push({
      title: 'By opponent',
      rows: [...opps.values()].map(o => total(o.name, o.list, gameLenSec)).sort((a, b) => a.label.localeCompare(b.label)),
    });
  }
  return groups.filter(g => g.rows.length);
}
