// A team's public page: its record and place, games, roster with season numbers, leaders, staff.
import 'server-only';
import { and, asc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { staff, venues } from '@/db/schema';
import { MARK_TITLES } from '@/lib/hockey/clinch';
import {
  clinchFor, goalieStatsFor, leagueTeams, scheduleFor, skaterStatsFor, standingsFor, teamRoster, teamStatsFor,
  type GoalieStat, type SkaterStat, type TeamRow,
} from '@/lib/hockey/queries';
import type { StandingsRow } from '@/lib/hockey/standings';
import type { League } from '@/lib/leagues';
import { suspendedNow } from './discipline';
import { withExtras } from './scores';

/** A team of the league by its slug or id. */
export async function findTeam(leagueId: number, key: string | null | undefined): Promise<TeamRow | null> {
  if (!key) return null;
  const k = decodeURIComponent(String(key)).trim().toLowerCase();
  const tm = await leagueTeams(leagueId);
  for (const t of tm.values()) if (t.slug === k) return t;
  if (/^\d{1,10}$/.test(k)) return tm.get(Number(k)) ?? null;
  return null;
}

export interface TeamPlace {
  row: StandingsRow;
  /** place in its division, and the division's name */
  divRank: number | null;
  divName: string | null;
  /** clinched a playoff spot or first place (eliminations are not shown on a team's own page) */
  clinched: { mark: string; title: string } | null;
}

export async function teamPlace(league: League, seasonId: number, teamId: number): Promise<TeamPlace | null> {
  const [sd, cl] = await Promise.all([standingsFor(league, seasonId), clinchFor(league, seasonId)]);
  const row = sd.rows.find(r => r.team.id === teamId);
  if (!row) return null;
  const div = sd.byDivision.find(d => d.rows.some(r => r.team.id === teamId));
  const m = cl.marks.get(teamId);
  return {
    row,
    divRank: div && sd.byDivision.length > 1 ? div.rows.findIndex(r => r.team.id === teamId) + 1 : row.rank,
    divName: div && sd.byDivision.length > 1 ? div.name : null,
    clinched: m && m.mark !== 'e' ? { mark: m.mark, title: m.title || MARK_TITLES[m.mark] } : null,
  };
}

export interface TeamLeaders {
  points: SkaterStat | null;
  goals: SkaterStat | null;
  assists: SkaterStat | null;
  plusMinus: SkaterStat | null;
  goalie: GoalieStat | null;
}

export async function teamPageData(league: League, seasonId: number, team: TeamRow, today: string) {
  const [place, schedule, skAll, gAll, tStats, roster, staffRows, venueRows] = await Promise.all([
    teamPlace(league, seasonId, team.id),
    scheduleFor(league, seasonId, { teamId: team.id }),
    skaterStatsFor(league, seasonId),
    goalieStatsFor(league, seasonId),
    teamStatsFor(league, seasonId),
    teamRoster(league.id, seasonId, team.id),
    db.select({ id: staff.id, name: staff.name, role: staff.role, photoKey: staff.photoKey, bio: staff.bio }).from(staff)
      .where(and(eq(staff.leagueId, league.id), eq(staff.teamId, team.id))).orderBy(asc(staff.sortOrder), asc(staff.id)),
    team.homeVenueId ? db.select().from(venues).where(and(eq(venues.id, team.homeVenueId), eq(venues.leagueId, league.id))).limit(1) : Promise.resolve([]),
  ]);
  const skaters = skAll.filter(r => r.teamId === team.id && r.position !== 'G' && r.gp > 0);
  const goalies = gAll.filter(r => r.teamId === team.id && r.gp > 0);
  const best = <T>(arr: T[], cmp: (a: T, b: T) => number) => (arr.length ? [...arr].sort(cmp)[0] : null);
  const leaders: TeamLeaders = {
    points: best(skaters, (a, b) => b.pts - a.pts || b.g - a.g),
    goals: best(skaters, (a, b) => b.g - a.g || b.pts - a.pts),
    assists: best(skaters, (a, b) => b.a - a.a || b.pts - a.pts),
    plusMinus: skaters.some(r => r.pm !== 0) ? best(skaters, (a, b) => b.pm - a.pm || b.pts - a.pts) : null,
    goalie: best(goalies, (a, b) => b.gp - a.gp || b.w - a.w),
  };
  const live = schedule.find(g => g.status === 'live') ?? null;
  const next = schedule.find(g => g.status === 'scheduled' && g.date >= today) ?? null;
  const finals = schedule.filter(g => g.status === 'final');
  const recent = finals.slice(-5).reverse();
  const upcoming = schedule.filter(g => g.status === 'scheduled' && g.date >= today && g.id !== next?.id).slice(0, 4);
  const cards = await withExtras(league, [...(live ? [live] : []), ...(next ? [next] : []), ...recent, ...upcoming]);
  const card = (id: number | undefined) => cards.find(c => c.id === id) ?? null;
  return {
    place,
    schedule,
    live: card(live?.id),
    next: card(next?.id),
    recent: recent.map(g => card(g.id)!).filter(Boolean),
    upcoming: upcoming.map(g => card(g.id)!).filter(Boolean),
    roster: roster.filter(r => r.status !== 'released' && r.status !== 'traded'),
    /** players serving (or about to serve) a published suspension: the SUSP mark */
    suspended: new Set((await suspendedNow(league.id)).keys()),
    skaters,
    goalies,
    skaterById: new Map(skAll.filter(r => r.teamId === team.id).map(r => [r.playerId, r])),
    goalieById: new Map(goalies.map(r => [r.playerId, r])),
    leaders,
    teamStats: tStats.find(r => r.teamId === team.id) ?? null,
    staff: staffRows,
    venue: venueRows[0] ?? null,
  };
}
export type TeamPageData = Awaited<ReturnType<typeof teamPageData>>;
