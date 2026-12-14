// Comparing two or three players side by side (/<league>/compare?p=12&p=34): this season's and their
// career regular-season numbers, in the stats the league shows (Office → Rules → Player stats), with
// the leader of each row. Goalies compare with goalies, skaters with skaters. The rows and leaders
// are pure (unit tested in the integration test); the rest reads the stats the site already caches.
import 'server-only';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { players } from '@/db/schema';
import { getCurrentSeason, type League } from '@/lib/leagues';
import { goalieStatsFor, leagueTeams, playerSeasons, rosterIndex, skaterStatsFor, type TeamLite } from '@/lib/hockey/queries';
import { combineGoalies, combineSkaters, type GoalieTotals, type SkaterTotals } from '@/lib/hockey/stats';
import { cellText, GOALIE_COLUMNS, SKATER_COLUMNS, visibleColumns, type StatColumn } from './stat-columns';

export const MAX_COMPARE = 3;

/** The players asked for (?p=12&p=34): whole numbers, each once, at most three. */
export function comparedIds(raw: string | string[] | undefined): number[] {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  const out: number[] = [];
  for (const v of list.flatMap(x => String(x).split(','))) {
    if (!/^\d{1,9}$/.test(v.trim())) continue;
    const n = Number(v.trim());
    if (n > 0 && !out.includes(n)) out.push(n);
  }
  return out.slice(0, MAX_COMPARE);
}

/** The address of a comparison of these players (and a search). */
export function compareQuery(ids: number[], q?: string | null): string {
  const u = new URLSearchParams();
  for (const id of ids.slice(0, MAX_COMPARE)) u.append('p', String(id));
  if (q) u.set('q', q);
  const s = u.toString();
  return s ? `?${s}` : '';
}

/**
 * Who leads a row: the highest value (the lowest for a stat where lower is better), every player
 * tied for it. Nobody leads when fewer than two players have a value, or they're all equal.
 */
export function leadersOf(values: (number | string | null)[], lowFirst = false): number[] {
  const nums = values.map(v => (typeof v === 'number' && Number.isFinite(v) ? v : null));
  const have = nums.filter((v): v is number => v != null);
  if (have.length < 2) return [];
  const best = lowFirst ? Math.min(...have) : Math.max(...have);
  if (have.every(v => v === best)) return [];
  return nums.flatMap((v, i) => (v === best ? [i] : []));
}

export interface CompareRow {
  key: string;
  label: string;
  title: string;
  /** each player's value as it reads ('–' without a line) */
  cells: string[];
  /** the players (by place) who lead the row */
  leaders: number[];
}

/** One row a stat: each player's number and who leads it. */
export function compareRows<R>(cols: StatColumn<R>[], lines: (R | null)[]): CompareRow[] {
  return cols.map(c => ({
    key: c.key, label: c.label, title: c.title,
    cells: lines.map(l => (l ? cellText(c, l) : '–')),
    leaders: leadersOf(lines.map(l => (l ? c.value(l) : null)), c.lowFirst),
  }));
}

export interface ComparedPlayer {
  id: number;
  name: string;
  position: string;
  photoKey: string | null;
  team: TeamLite | null;
  number: string | null;
  goalie: boolean;
  season: SkaterTotals | GoalieTotals | null;
  career: SkaterTotals | GoalieTotals | null;
  /** regular seasons with a game */
  seasons: number;
}

export interface Comparison {
  players: ComparedPlayer[];
  /** players left out: a goalie with skaters, or a skater with goalies */
  left: { id: number; name: string }[];
  goalie: boolean;
  seasonName: string | null;
  seasonRows: CompareRow[];
  careerRows: CompareRow[];
}

const lite = (t: { id: number; slug: string; city: string; name: string; abbr: string; primaryColor: string; secondaryColor: string; logoKey: string | null }): TeamLite => ({
  id: t.id, slug: t.slug, city: t.city, name: t.name, abbr: t.abbr, primaryColor: t.primaryColor, secondaryColor: t.secondaryColor, logoKey: t.logoKey,
});

/** The players of the league with these ids, in the order asked, with this season's and their career numbers. */
export async function comparePlayers(league: League, ids: number[]): Promise<Comparison> {
  const rows = ids.length ? await db.select({ id: players.id, firstName: players.firstName, lastName: players.lastName, position: players.position, photoKey: players.photoKey })
    .from(players).where(and(eq(players.leagueId, league.id), inArray(players.id, ids))) : [];
  const found = ids.map(id => rows.find(r => r.id === id)).filter((r): r is (typeof rows)[number] => !!r);
  const goalie = found[0]?.position === 'G';
  const kept = found.filter(r => (r.position === 'G') === goalie);
  const left = found.filter(r => (r.position === 'G') !== goalie).map(r => ({ id: r.id, name: `${r.firstName} ${r.lastName}`.trim() }));
  const [season, teams] = await Promise.all([getCurrentSeason(league.id), leagueTeams(league.id)]);
  const gameLen = league.rules.periods.count * league.rules.periods.minutes * 60;
  const lines = async (seasonId: number, pid: number) => (goalie
    ? (await goalieStatsFor(league, seasonId, 'regular')).filter(r => r.playerId === pid)
    : (await skaterStatsFor(league, seasonId, 'regular')).filter(r => r.playerId === pid));
  const combine = (list: (SkaterTotals | GoalieTotals)[]) => (goalie ? combineGoalies(list as GoalieTotals[], gameLen) : combineSkaters(list as SkaterTotals[]));
  const ridx = season ? await rosterIndex(league.id, season.id) : null;

  const out: ComparedPlayer[] = [];
  for (const r of kept) {
    const seasonIds = [...new Set((await playerSeasons(r.id)).map(s => s.seasonId))];
    const all: (SkaterTotals | GoalieTotals)[] = [];
    let played = 0;
    let now: (SkaterTotals | GoalieTotals)[] = [];
    for (const sid of seasonIds) {
      const l = await lines(sid, r.id);
      if (l.length) played++;
      all.push(...l);
      if (season && sid === season.id) now = l;
    }
    // the team this season (not one they were traded from)
    let team: TeamLite | null = null;
    let number: string | null = null;
    if (ridx) {
      for (const [key, ro] of ridx) {
        const [tid, pid] = key.split(':').map(Number);
        if (pid !== r.id || ro.status === 'released' || ro.status === 'traded') continue;
        const t = teams.get(tid);
        if (t) { team = lite(t); number = ro.number; }
      }
    }
    out.push({
      id: r.id, name: `${r.firstName} ${r.lastName}`.trim(), position: r.position, photoKey: r.photoKey, team, number, goalie,
      season: now.length ? combine(now) : null, career: all.length ? combine(all) : null, seasons: played,
    });
  }
  const shown = goalie ? league.rules.playerStats.goalie : league.rules.playerStats.skater;
  const cols = (goalie ? GOALIE_COLUMNS : SKATER_COLUMNS) as StatColumn<SkaterTotals | GoalieTotals>[];
  const have = out.flatMap(p => [p.season, p.career].filter((x): x is SkaterTotals | GoalieTotals => !!x));
  const visible = visibleColumns(cols, have, shown);
  return {
    players: out, left, goalie, seasonName: season?.name ?? null,
    seasonRows: compareRows(visible, out.map(p => p.season)),
    careerRows: compareRows(visible, out.map(p => p.career)),
  };
}
