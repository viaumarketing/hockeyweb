// Roster limits against the database: a team's roster as the limits count it, what putting a player
// on it (or back on it) would break, warnings for the office's messages, and the teams over a limit
// now (the dashboard, the teams page). The limits and the counting are in hockey/roster-rules.ts;
// a league's limits are league.rules.roster. They apply to the current season and the ones to come,
// never to a season already played.
import 'server-only';
import { and, eq, inArray } from 'drizzle-orm';
import { db, type Executor } from '@/db';
import { players, rosterEntries, seasons, teams } from '@/db/schema';
import { todayIn } from '@/lib/dates';
import {
  COUNTED_STATUSES, hasRosterLimits, rosterProblems, seasonStartYear, type RosterLimits, type RosterPlayerLike, type RosterProblem,
} from '@/lib/hockey/roster-rules';
import { teamName } from '@/lib/text';

export interface LimitLeague {
  id: number;
  timezone: string;
  rules: { roster: RosterLimits };
}

export interface LimitSeason {
  id: number;
  name: string;
  startDate: string | null;
  isCurrent: boolean;
}

/** The current season and seasons still to start answer to the limits; a season already played doesn't. */
export function limitsApply(league: LimitLeague, season: LimitSeason, now: Date | number = Date.now()): boolean {
  if (!hasRosterLimits(league.rules.roster)) return false;
  return season.isCurrent || (!!season.startDate && season.startDate >= todayIn(league.timezone, now));
}

/** A roster entry as the limits see it. */
export type LimitEntry = RosterPlayerLike & { rosterId: number };

/** A team's roster for a season as the limits count it (every status: the counting leaves out the ones that don't count). */
export async function rosterForLimits(ex: Executor, leagueId: number, seasonId: number, teamId: number): Promise<LimitEntry[]> {
  return ex.select({
    rosterId: rosterEntries.id, playerId: rosterEntries.playerId, status: rosterEntries.status, position: players.position,
    birthdate: players.birthdate, isImport: players.isImport,
  }).from(rosterEntries).innerJoin(players, eq(players.id, rosterEntries.playerId))
    .where(and(eq(rosterEntries.leagueId, leagueId), eq(rosterEntries.seasonId, seasonId), eq(rosterEntries.teamId, teamId)));
}

/** A player as the limits see them, from the database. */
export async function limitPlayer(leagueId: number, playerId: number): Promise<RosterPlayerLike | null> {
  const [p] = await db.select({ playerId: players.id, position: players.position, birthdate: players.birthdate, isImport: players.isImport })
    .from(players).where(and(eq(players.id, playerId), eq(players.leagueId, leagueId))).limit(1);
  return p ?? null;
}

export const counts = (status: string | null | undefined) => !status || COUNTED_STATUSES.includes(status);

/** The limits a roster goes over after a change that it wasn't over before, or goes further over. */
export function newProblems(before: RosterProblem[], after: RosterProblem[]): RosterProblem[] {
  const was = new Map(before.map(p => [p.kind, p.count]));
  return after.filter(p => p.count > (was.get(p.kind) ?? p.limit));
}

/**
 * What a change to one team's roster would break: the roster as it is, then with `change` applied
 * (players added, statuses changed). Nothing when the season doesn't answer to the limits.
 */
export async function problemsAfter(
  league: LimitLeague, season: LimitSeason, teamId: number, change: (roster: LimitEntry[]) => RosterPlayerLike[],
): Promise<RosterProblem[]> {
  if (!limitsApply(league, season)) return [];
  const limits = league.rules.roster;
  const year = seasonStartYear(season);
  const roster = await rosterForLimits(db, league.id, season.id, teamId);
  return newProblems(rosterProblems(roster, limits, year), rosterProblems(change(roster.map(r => ({ ...r }))), limits, year));
}

/** The roster with this player on it (added, or their entry's status changed). */
export const withPlayer = (player: RosterPlayerLike) => (roster: RosterPlayerLike[]) =>
  [...roster.filter(r => r.playerId !== player.playerId), player];

/** "26 players on the roster: the limit is 25; 3 import players on the roster: the limit is 2" */
export const problemText = (ps: RosterProblem[]) => ps.map(p => p.message).join('; ');

/** For a message after a save: "" when nothing is over. */
export function limitWarning(ps: RosterProblem[], team?: string | null): string {
  if (!ps.length) return '';
  return team ? ` The ${team} are over a roster limit now: ${problemText(ps)}.` : ` Over a roster limit now: ${problemText(ps)}.`;
}

/** Why the office can't do it, when the league doesn't allow going over its limits. */
export function limitRefusal(what: string, ps: RosterProblem[], isAdmin: boolean): string {
  return `${what} would go over the league’s roster limits (${problemText(ps)}). Take a player off the roster first${isAdmin ? ', or change the limits in Rules & standings' : ', or ask the league office'}.`;
}

/** Each team's problems this season (teams over no limit left out). */
export async function problemsByTeam(league: LimitLeague, season: LimitSeason, teamIds?: number[]): Promise<Map<number, RosterProblem[]>> {
  const out = new Map<number, RosterProblem[]>();
  if (!limitsApply(league, season) || (teamIds && !teamIds.length)) return out;
  const rows = await db.select({
    teamId: rosterEntries.teamId, playerId: rosterEntries.playerId, status: rosterEntries.status,
    position: players.position, birthdate: players.birthdate, isImport: players.isImport,
  }).from(rosterEntries).innerJoin(players, eq(players.id, rosterEntries.playerId))
    .where(and(
      eq(rosterEntries.leagueId, league.id), eq(rosterEntries.seasonId, season.id), inArray(rosterEntries.status, [...COUNTED_STATUSES]),
      teamIds ? inArray(rosterEntries.teamId, teamIds) : undefined,
    ));
  const byTeam = new Map<number, RosterPlayerLike[]>();
  for (const r of rows) byTeam.set(r.teamId, [...(byTeam.get(r.teamId) ?? []), r]);
  const year = seasonStartYear(season);
  for (const [teamId, roster] of byTeam) {
    const ps = rosterProblems(roster, league.rules.roster, year);
    if (ps.length) out.set(teamId, ps);
  }
  return out;
}

/**
 * After a change to several teams (a trade): the warning for the limits each went over, or further
 * over, compared with `before` (problemsByTeam taken before the change). "" when none did.
 */
export async function limitWarningAfter(league: LimitLeague, season: LimitSeason, teamIds: number[], before: Map<number, RosterProblem[]>): Promise<string> {
  if (!teamIds.length || !limitsApply(league, season)) return '';
  const after = await problemsByTeam(league, season, teamIds);
  const worse = [...after].map(([teamId, ps]) => [teamId, newProblems(before.get(teamId) ?? [], ps)] as const).filter(([, ps]) => ps.length);
  if (!worse.length) return '';
  const names = new Map((await db.select({ id: teams.id, city: teams.city, name: teams.name }).from(teams)
    .where(inArray(teams.id, worse.map(([id]) => id)))).map(t => [t.id, teamName({ city: t.city ?? '', name: t.name }).trim()]));
  return worse.map(([teamId, ps]) => limitWarning(ps, names.get(teamId))).join('');
}

/** The limits in a line: "25 players, 3 goalies, 3 overage players (20 and older), 2 import players". "" when none. */
export function limitsSummary(l: RosterLimits): string {
  const n = (v: number, one: string, many: string) => `${v} ${v === 1 ? one : many}`;
  const parts = [
    l.maxPlayers !== null ? n(l.maxPlayers, 'player', 'players') : '',
    l.maxGoalies !== null ? n(l.maxGoalies, 'goalie', 'goalies') : '',
    l.maxOverage !== null && l.overageAge ? `${n(l.maxOverage, 'overage player', 'overage players')} (${l.overageAge} and older)` : '',
    l.maxImports !== null ? n(l.maxImports, 'import player', 'import players') : '',
  ].filter(Boolean);
  const dressed = [
    l.maxDressedSkaters !== null ? n(l.maxDressedSkaters, 'skater', 'skaters') : '',
    l.maxDressedGoalies !== null ? n(l.maxDressedGoalies, 'goalie', 'goalies') : '',
  ].filter(Boolean);
  return [parts.length ? `${parts.join(', ')} on a roster` : '', dressed.length ? `${dressed.join(' and ')} dressed for a game` : ''].filter(Boolean).join('; ');
}

/**
 * Before players move between rosters outside the roster page (a trade): the receiving teams'
 * problems now, and after the move the warning for the limits it broke. Null when nothing to check.
 * A trade is never stopped by the limits.
 */
export async function limitsBeforeMove(league: LimitLeague, seasonId: number | null | undefined, teamIds: number[]): Promise<{ warning: () => Promise<string> } | null> {
  const ids = [...new Set(teamIds)];
  if (!seasonId || !ids.length || !hasRosterLimits(league.rules.roster)) return null;
  const [season] = await db.select({ id: seasons.id, name: seasons.name, startDate: seasons.startDate, isCurrent: seasons.isCurrent })
    .from(seasons).where(and(eq(seasons.id, seasonId), eq(seasons.leagueId, league.id))).limit(1);
  if (!season || !limitsApply(league, season)) return null;
  const before = await problemsByTeam(league, season, ids);
  return { warning: () => limitWarningAfter(league, season, ids, before) };
}
