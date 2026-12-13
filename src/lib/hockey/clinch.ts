// Clinched and eliminated: the teams sure of a playoff spot (x), of first place in their division
// (y) or conference (z), and the teams that can no longer make the playoffs (e).
//
// A team has clinched when it makes the playoffs even after losing every game it has left while
// every other team wins all of theirs; it's out when winning every game it has left isn't enough
// even if every other team loses all of theirs. A team that could finish level on the first
// ranking item counts as ahead of it for clinching and behind it for elimination, since who wins a
// tiebreaker isn't known until the games are played. Once the regular season is over the final
// standings decide, and once the playoffs have started, the teams in them. Pure functions.
import type { Format } from './playoffs';
import type { ResolvedSettings } from './settings';
import type { StandingsRow } from './standings';

export type Mark = 'z' | 'y' | 'x' | 'e';

export const MARK_TITLES: Record<Mark, string> = {
  z: 'Clinched first place in the conference',
  y: 'Clinched first place in the division',
  x: 'Clinched a playoff spot',
  e: 'Eliminated from the playoffs',
};
const FIRST = 'Clinched first place'; // y, in a league of one division
const ORDER: Mark[] = ['z', 'y', 'x', 'e'];

type Counts = Pick<StandingsRow, 'pts' | 'gp' | 'w' | 'rw' | 'row' | 'l'>;

/**
 * The lowest and highest a team can finish on the item that ranks the standings, with `left`
 * games to play, on the scale the standings compare. null when it can't be known before the games
 * are played (goal differential, say).
 */
export function limits(key: string, r: Counts, left: number, s: Pick<ResolvedSettings, 'points'>): [number, number] | null {
  const P = s.points;
  const most = Math.max(P.win, P.otl, P.sol, P.tie, 0);
  switch (key) {
    case 'pts':
      return [r.pts, r.pts + left * most];
    case 'pct': {
      const n = r.gp + left;
      const pw = P.win || 1;
      return n ? [Math.round((r.pts / (n * pw)) * 1e6), Math.round(((r.pts + left * most) / (n * pw)) * 1e6)] : [0, 0];
    }
    case 'w':
    case 'rw':
    case 'row':
      return [r[key], r[key] + left];
    case 'l':
      return [-(r.l + left), -r.l]; // fewest regulation losses
    default:
      return null;
  }
}

export interface TeamPlace {
  div: string;
  conf: string;
  divFirst: boolean;
  confFirst: boolean;
}

/** The teams that make the playoffs if the standings finish in this order (best first). */
export function qualifiers(order: number[], f: Format, info: Map<number, TeamPlace>, hasConf: boolean): Set<number> {
  const inn = new Set<number>();
  const conf = (id: number) => (hasConf ? info.get(id)!.conf : '');
  const top = (group: (id: number) => string, n: number) => {
    const seen = new Map<string, number>();
    for (const id of order) {
      const k = group(id);
      const c = seen.get(k) || 0;
      if (c < n) inn.add(id);
      seen.set(k, c + 1);
    }
  };
  if (f.qualify === 'division' || f.qualify === 'wildcard') top(id => info.get(id)!.div, f.perGroup);
  else if (f.qualify === 'conference') top(conf, f.perGroup);
  else top(() => '', f.total);
  if (f.qualify === 'wildcard') {
    const leaders = new Set(inn);
    const seen = new Map<string, number>();
    for (const id of order) {
      if (leaders.has(id)) continue;
      const k = conf(id);
      const c = seen.get(k) || 0;
      if (c < f.wildcards) inn.add(id);
      seen.set(k, c + 1);
    }
  }
  return inn;
}

export interface DecideInput {
  /** the standings, best first */
  rows: StandingsRow[];
  /** games each team has left */
  left: Map<number, number>;
  info: Map<number, TeamPlace>;
  hasConf: boolean;
  oneDivision: boolean;
  format: Format;
  settings: Pick<ResolvedSettings, 'points'>;
  /** what ranks the standings */
  key: string;
  /** no team has a game left */
  over: boolean;
  /** the teams in the playoffs, when that's known (bracket made, or season over) */
  inPlayoffs: Set<number> | null;
}

export function decideMarks(x: DecideInput): Map<number, { mark: Mark; title: string }> {
  const { rows, left, info, hasConf, oneDivision, format: f, settings: s, key, over, inPlayoffs } = x;
  const marks = new Map<number, { mark: Mark; title: string }>();
  const ids = rows.map(r => r.team.id);
  if (ids.length < 2) return marks;
  const allIn = inPlayoffs ? ids.every(id => inPlayoffs.has(id)) : qualifiers(ids, f, info, hasConf).size >= ids.length;
  let lim: Map<number, [number, number]> | null = null;
  if (!over) {
    lim = new Map();
    for (const r of rows) {
      const b = limits(key, r, left.get(r.team.id) || 0, s);
      if (!b) {
        lim = null;
        break;
      }
      lim.set(r.team.id, b);
    }
  }
  // the standings as they would finish for team t: t at its lowest and every other team at its
  // highest (worst), or the other way round (best). Teams level with t go ahead of it in the worst
  // case and behind it in the best.
  const finish = (t: number, worst: boolean) => {
    const v = (id: number) => lim!.get(id)![(id === t) === worst ? 0 : 1];
    return [...ids].sort((a, b) => v(b) - v(a) || (a === t ? (worst ? 1 : -1) : b === t ? (worst ? -1 : 1) : 0));
  };
  const firstIn = (order: number[], t: number, group: (id: number) => string) => order.find(id => group(id) === group(t)) === t;
  for (const t of ids) {
    let isIn = false;
    let isOut = false;
    let divFirst = false;
    let confFirst = false;
    if (over) {
      divFirst = !!info.get(t)?.divFirst;
      confFirst = !!info.get(t)?.confFirst;
    } else if (lim) {
      const worst = finish(t, true);
      divFirst = firstIn(worst, t, id => info.get(id)!.div);
      confFirst = firstIn(worst, t, id => info.get(id)!.conf);
      if (!inPlayoffs) {
        isIn = qualifiers(worst, f, info, hasConf).has(t);
        isOut = !isIn && !qualifiers(finish(t, false), f, info, hasConf).has(t);
      }
    }
    if (inPlayoffs) {
      isIn = inPlayoffs.has(t);
      isOut = !isIn;
    }
    // first place counts once the team is sure of the playoffs (or everyone makes them)
    const sure = isIn || allIn;
    let m: Mark | null = null;
    if (sure && hasConf && confFirst) m = 'z';
    else if (sure && divFirst) m = 'y';
    else if (isIn && !allIn) m = 'x';
    else if (isOut) m = 'e';
    if (m) marks.set(t, { mark: m, title: m === 'y' && oneDivision ? FIRST : MARK_TITLES[m] });
  }
  return marks;
}

/** The legend for the marks present, in order. */
export function markLegend(m: Map<number, { mark: Mark; title: string }>): [Mark, string][] {
  const seen = new Map<Mark, string>();
  for (const x of m.values()) if (!seen.has(x.mark)) seen.set(x.mark, x.title);
  return ORDER.filter(k => seen.has(k)).map(k => [k, seen.get(k)!]);
}
