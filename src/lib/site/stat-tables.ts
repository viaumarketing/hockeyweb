// The stats tables as the stats page and the API show them: who's listed, which columns, and the
// order. Pure functions over the season's stats rows.
import type { GoalieStat, SkaterStat, teamStatsFor } from '@/lib/hockey/queries';
import { GOALIE_COLUMNS, SKATER_COLUMNS, TEAM_COLUMNS, sortRows, visibleColumns, type SortDir, type StatColumn } from './stat-columns';

export type TeamStat = Awaited<ReturnType<typeof teamStatsFor>>[number];

export interface TableQuery {
  teamId?: number | null;
  /** skaters only: F (forwards) or D (defence) */
  pos?: string | null;
  /** rookies only (this season's, Office → a team's roster) */
  rookies?: boolean;
  sort?: string | null;
  dir?: SortDir | null;
  /** the stats the league shows (league.rules.playerStats); every column without it */
  shown?: readonly string[] | null;
}

export interface Table<R> {
  rows: R[];
  cols: StatColumn<R>[];
  key: string;
  dir: SortDir;
}

function order<R>(rows: R[], all: StatColumn<R>[], q: TableQuery, fallback: string, tiebreak: (a: R, b: R) => number): Table<R> {
  const cols = visibleColumns(all, rows, q.shown);
  const key = q.sort && cols.some(c => c.key === q.sort) ? q.sort : fallback;
  const dir = q.dir ?? (cols.find(c => c.key === key)?.lowFirst ? 'asc' : 'desc');
  return { rows: sortRows(rows, cols, key, dir, tiebreak), cols, key, dir };
}

/** Skaters who played: by points unless asked otherwise. */
export function skaterTable(all: SkaterStat[], q: TableQuery = {}): Table<SkaterStat> {
  let rows = all.filter(r => r.position !== 'G' && r.gp > 0);
  if (q.teamId) rows = rows.filter(r => r.teamId === q.teamId);
  if (q.pos === 'D') rows = rows.filter(r => r.position === 'D');
  if (q.pos === 'F') rows = rows.filter(r => r.position !== 'D');
  if (q.rookies) rows = rows.filter(r => r.rookie);
  return order(rows, SKATER_COLUMNS, q, 'pts', (a, b) => b.pts - a.pts || b.g - a.g || a.gp - b.gp || a.lastName.localeCompare(b.lastName));
}

/** Goalies who played: by wins unless asked otherwise. */
export function goalieTable(all: GoalieStat[], q: TableQuery = {}): Table<GoalieStat> {
  let rows = all.filter(r => r.gp > 0);
  if (q.teamId) rows = rows.filter(r => r.teamId === q.teamId);
  if (q.rookies) rows = rows.filter(r => r.rookie);
  return order(rows, GOALIE_COLUMNS, q, 'w', (a, b) => b.w - a.w || (a.gaa ?? 99) - (b.gaa ?? 99) || a.lastName.localeCompare(b.lastName));
}

/** Every team: by goals a game unless asked otherwise. */
export function teamTable(all: TeamStat[], q: TableQuery = {}): Table<TeamStat> {
  return order(all, TEAM_COLUMNS, q, 'gfpg', (a, b) => b.gfpg - a.gfpg || a.team.name.localeCompare(b.team.name));
}
