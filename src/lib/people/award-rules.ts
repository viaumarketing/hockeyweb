// Season awards: the ones the stats decide (the scoring champion, the top goaltender, the league
// champion...) fill themselves in, as leaders while that part of the season is still being played;
// the office names the winners of the others. Pure: what the stats say, given the season's numbers.

export type WinnerKind = 'player' | 'team' | 'person';
export const WINNERS: Record<WinnerKind, string> = { player: 'A player', team: 'A team', person: 'A person (a coach, official or volunteer)' };

/** Goalies qualify for the averages with 30% of their team's games, as on the stats pages. */
export const GOALIE_SHARE = 0.3;

export const AUTO: Record<string, { winner: 'team' | 'player'; name: string; how: string }> = {
  champion: { winner: 'team', name: 'League Champion', how: 'Won the playoffs' },
  first: { winner: 'team', name: 'Regular-Season Champion', how: 'First place in the regular-season standings' },
  points: { winner: 'player', name: 'Scoring Champion', how: 'Most points in the regular season (a tie goes to more goals)' },
  goals: { winner: 'player', name: 'Top Goal Scorer', how: 'Most goals in the regular season' },
  defence: { winner: 'player', name: 'Top Scorer on Defence', how: 'Most points by a defence player in the regular season (a tie goes to more goals)' },
  gaa: { winner: 'player', name: 'Top Goaltender', how: `Lowest goals-against average in the regular season, among goalies who played ${GOALIE_SHARE * 100}% of the games` },
  svp: { winner: 'player', name: 'Best Save Percentage', how: `Highest save percentage in the regular season, among goalies who played ${GOALIE_SHARE * 100}% of the games` },
  wins: { winner: 'player', name: 'Most Wins', how: 'Most wins by a goalie in the regular season' },
  playoff_points: { winner: 'player', name: 'Playoff Scoring Leader', how: 'Most points in the playoffs (a tie goes to more goals)' },
};
export const isAuto = (k: unknown): k is string => typeof k === 'string' && Object.hasOwn(AUTO, k);

/** What a league starts with (the office changes them as it likes). */
export const STARTERS: Array<{ auto?: string; name?: string; description?: string; winner?: WinnerKind }> = [
  { auto: 'champion' }, { auto: 'first' },
  { name: 'Most Valuable Player', description: 'The player most valuable to their team, chosen by the league.' },
  { auto: 'points' }, { auto: 'goals' }, { auto: 'gaa' },
  { name: 'Top Defence Player', description: 'The best defence player in the league.' },
  { name: 'Rookie of the Year', description: 'The best player in their first season in the league.' },
  { name: 'Playoff MVP', description: 'The most valuable player in the playoffs.' },
  { name: 'Sportsmanship Award', description: 'Skill and sportsmanship, on and off the ice.' },
  { name: 'Coach of the Year', winner: 'person', description: 'The coach chosen by the league.' },
];

/** The rows tied for the best by f (higher is better), then g; none when nobody has any. */
export function topTied<R>(rows: R[], f: (r: R) => number | null, g: (r: R) => number = () => 0): R[] {
  const ok = rows.filter(r => { const v = f(r); return v != null && Number.isFinite(v); });
  const cmp = (a: R, b: R) => (f(b)! - f(a)!) || (g(b) - g(a));
  ok.sort(cmp);
  return ok.length ? ok.filter(r => cmp(r, ok[0]) === 0) : [];
}

export interface SkaterLike { playerId: number; teamId: number; gp: number; g: number; a: number; pts: number; position: string }
export interface GoalieLike { playerId: number; teamId: number; gp: number; w: number; gaa: number | null; svPct: number | null }
export interface TeamLine { teamId: number; gp: number; pts: number; w: number; l: number; otl: number; sol: number; t: number }

export interface SeasonNumbers {
  standings: TeamLine[];
  skaters: SkaterLike[];
  goalies: GoalieLike[];
  playoffSkaters: SkaterLike[];
  championId: number | null;
  /** every regular-season game is played */
  regularOver: boolean;
}

export interface StatsWinner { playerId: number | null; teamId: number | null; note: string }

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const line = (r: SkaterLike) => `${plural(r.g, 'goal')}, ${plural(r.a, 'assist')}, ${plural(r.pts, 'point')}`;
const avg = (v: number | null) => (v == null ? '–' : v.toFixed(2));
const pct = (v: number | null) => (v == null ? '–' : v.toFixed(3).replace(/^0/, ''));

/** The stats' pick for an award: the winners, and whether it is decided (or they only lead). */
export function statsPick(key: string, n: SeasonNumbers): { winners: StatsWinner[]; decided: boolean } {
  const player = (r: SkaterLike | GoalieLike, note: string): StatsWinner => ({ playerId: r.playerId, teamId: r.teamId, note });
  if (key === 'champion') return { winners: n.championId ? [{ playerId: null, teamId: n.championId, note: '' }] : [], decided: !!n.championId };
  if (key === 'first') {
    const r = n.standings[0];
    if (!r || !r.gp) return { winners: [], decided: false };
    return { winners: [{ playerId: null, teamId: r.teamId, note: `${plural(r.pts, 'point')}, ${r.w}-${r.l}-${r.otl + r.sol}${r.t ? `-${r.t}` : ''}` }], decided: n.regularOver };
  }
  if (key === 'playoff_points') {
    const w = topTied(n.playoffSkaters, r => (r.pts > 0 ? r.pts : null), r => r.g).map(r => player(r, line(r)));
    return { winners: w, decided: !!n.championId && w.length > 0 };
  }
  let w: StatsWinner[] = [];
  const sk = n.skaters.filter(r => r.position !== 'G');
  if (key === 'points') w = topTied(sk, r => (r.pts > 0 ? r.pts : null), r => r.g).map(r => player(r, line(r)));
  else if (key === 'goals') w = topTied(sk, r => (r.g > 0 ? r.g : null)).map(r => player(r, `${plural(r.g, 'goal')} in ${plural(r.gp, 'game')}`));
  else if (key === 'defence') w = topTied(sk.filter(r => r.position === 'D'), r => (r.pts > 0 ? r.pts : null), r => r.g).map(r => player(r, line(r)));
  else if (key === 'wins') w = topTied(n.goalies, r => (r.w > 0 ? r.w : null)).map(r => player(r, `${plural(r.w, 'win')} in ${plural(r.gp, 'game')}`));
  else if (key === 'gaa' || key === 'svp') {
    const maxGp = n.standings.reduce((m, r) => Math.max(m, r.gp), 0);
    const q = n.goalies.filter(r => r.gp >= Math.max(1, Math.floor(maxGp * GOALIE_SHARE)));
    const best = key === 'gaa' ? topTied(q, r => (r.gaa == null ? null : -Math.round(r.gaa * 100))) : topTied(q, r => (r.svPct == null ? null : Math.round(r.svPct * 1000)));
    w = best.map(r => player(r, `${avg(r.gaa)} goals-against average, ${pct(r.svPct)} save percentage, ${plural(r.gp, 'game')}`));
  }
  return { winners: w, decided: n.regularOver && w.length > 0 };
}
