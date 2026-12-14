// Discipline: a league's suspensions worked out from its schedule, the penalties waiting for the
// league's review, and incident reports. Other modules read eligibility from here:
// suspendedPlayerIds(leagueId, gameId) for the scorekeeper's lineup and the game sheet.
import 'server-only';
import { and, asc, desc, eq, gte, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import {
  gameEvents, games, incidentReports, leagueMembers, players, rosterEntries, seasons, staff, suspensionMoves, suspensions, teams, users,
} from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import { addDays, todayIn } from '@/lib/dates';
import { needsReview, penaltyRules } from '@/lib/hockey/penalties';
import { getLeagueById, type League } from '@/lib/leagues';
import { computeSuspension, flaggedPenalty, type Move, type ScheduleGame, type Suspension, type SuspensionRow } from './suspensions';

export type TeamName = { id: number; city: string | null; name: string; abbr: string | null; active: boolean };

export async function leagueTeams(leagueId: number): Promise<Map<number, TeamName>> {
  const rows = await db.select({ id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr, active: teams.active })
    .from(teams).where(eq(teams.leagueId, leagueId)).orderBy(asc(teams.city), asc(teams.name));
  return new Map(rows.map(t => [t.id, t]));
}
export const teamLabel = (t: TeamName | null | undefined) => (t ? `${t.city || ''} ${t.name}`.trim() : 'A team since deleted');
export const teamAbbr = (t: TeamName | null | undefined) => (t ? t.abbr || t.name : '?');

/** Every suspension of the league, worked out for today (newest first). */
export async function leagueSuspensions(leagueId: number): Promise<Suspension[]> {
  const league = await getLeagueById(leagueId);
  if (!league) return [];
  const today = todayIn(league.timezone);
  return cached(`people:suspensions:${leagueId}:${today}`, [scopes.league(leagueId), scopes.results(leagueId)], async () => {
    const rows = await db.select().from(suspensions).where(eq(suspensions.leagueId, leagueId))
      .orderBy(desc(suspensions.startDate), desc(suspensions.id));
    if (!rows.length) return [];
    const minDate = rows.reduce((m, r) => (r.startDate < m ? r.startDate : m), rows[0].startDate);
    const [gameRows, moveRows] = await Promise.all([
      db.select({
        id: games.id, date: games.date, time: games.time, status: games.status, startsAt: games.startsAt,
        homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId,
      }).from(games).where(and(
        eq(games.leagueId, leagueId), gte(games.date, minDate),
        notInArray(games.status, ['postponed', 'cancelled']), ne(games.gameType, 'exhibition'),
      )).orderBy(asc(games.date), asc(games.time), asc(games.id)),
      db.select().from(suspensionMoves).where(inArray(suspensionMoves.suspensionId, rows.map(r => r.id))).orderBy(asc(suspensionMoves.fromDate)),
    ]);
    const byTeam = new Map<number, ScheduleGame[]>();
    for (const g of gameRows) {
      const sg: ScheduleGame = { id: g.id, date: g.date, time: g.time, status: g.status, startsAt: g.startsAt };
      for (const t of [g.homeTeamId, g.awayTeamId]) {
        const list = byTeam.get(t);
        if (list) list.push(sg);
        else byTeam.set(t, [sg]);
      }
    }
    const moves = new Map<number, Move[]>();
    for (const m of moveRows) moves.set(m.suspensionId, [...(moves.get(m.suspensionId) || []), { teamId: m.teamId, fromDate: m.fromDate }]);
    return rows.map(r => computeSuspension(r as SuspensionRow, byTeam, moves.get(r.id) || [], today, league.timezone));
  });
}

export async function getSuspension(leagueId: number, id: number): Promise<Suspension | null> {
  return (await leagueSuspensions(leagueId)).find(s => s.id === id) ?? null;
}

/** Everyone serving a suspension in this game. */
export async function suspensionsForGame(leagueId: number, gameId: number): Promise<Array<{ s: Suspension; nth: number; teamId: number; served: boolean }>> {
  const out: Array<{ s: Suspension; nth: number; teamId: number; served: boolean }> = [];
  for (const s of await leagueSuspensions(leagueId)) {
    const g = s.covered.find(x => x.id === gameId);
    if (g) out.push({ s, nth: g.nth, teamId: g.teamId, served: g.served });
  }
  return out;
}

/** The players who may not play in this game (every suspension, shown on the site or not). */
export async function suspendedPlayerIds(leagueId: number, gameId: number): Promise<Set<number>> {
  const ids = new Set<number>();
  for (const x of await suspensionsForGame(leagueId, gameId)) if (x.s.playerId) ids.add(x.s.playerId);
  return ids;
}

/** Players serving (or about to serve) a suspension, by player id: for roster badges. */
export async function currentByPlayer(leagueId: number, publicOnly = false): Promise<Map<number, Suspension>> {
  const m = new Map<number, Suspension>();
  for (const s of await leagueSuspensions(leagueId)) {
    if (s.current && s.playerId && (!publicOnly || s.public) && !m.has(s.playerId)) m.set(s.playerId, s);
  }
  return m;
}

// ---- The review list ----

export interface ReviewItem {
  id: number;
  gameId: number;
  date: string;
  teamId: number | null;
  opponentId: number | null;
  playerId: number | null;
  who: string;
  infraction: string | null;
  pim: number | null;
  period: number | null;
  elapsed: number | null;
  gameStatus: string;
}

/** Penalties of the last 60 days the league should look at, not yet reviewed or suspended. */
export async function reviewQueue(league: League, days = 60): Promise<ReviewItem[]> {
  const since = addDays(todayIn(league.timezone), -days);
  const rows = await db.select({
    id: gameEvents.id, gameId: gameEvents.gameId, teamId: gameEvents.teamId, playerId: gameEvents.playerId,
    infraction: gameEvents.infraction, pim: gameEvents.pim, penaltyClassId: gameEvents.penaltyClassId,
    period: gameEvents.period, elapsed: gameEvents.elapsed, date: games.date, homeTeamId: games.homeTeamId,
    awayTeamId: games.awayTeamId, gameStatus: games.status, first: players.firstName, last: players.lastName,
  }).from(gameEvents)
    .innerJoin(games, eq(games.id, gameEvents.gameId))
    .leftJoin(players, eq(players.id, gameEvents.playerId))
    .where(and(
      eq(gameEvents.leagueId, league.id), eq(gameEvents.type, 'penalty'), gte(games.date, since), inArray(games.status, ['live', 'final']),
      sql`not exists (select 1 from penalty_reviews r where r.event_id = ${gameEvents.id})`,
      // handled: a suspension for this penalty (an automatic one too, even dismissed), or one the office
      // gave the player for this game (an automatic one is for its own penalty only)
      sql`not exists (select 1 from suspensions s where s.league_id = ${league.id} and (s.event_id = ${gameEvents.id}
        or (s.rule_id is null and s.game_id = ${gameEvents.gameId} and ${gameEvents.playerId} is not null and s.player_id = ${gameEvents.playerId})))`,
    ))
    .orderBy(desc(games.date), desc(games.time), desc(gameEvents.period), desc(gameEvents.elapsed));
  const rules = await penaltyRules(league.id);
  return rows
    .filter(e => flaggedPenalty(e, needsReview(rules, e), league.rules.reviewMinutes))
    .map(e => ({
      id: e.id, gameId: e.gameId, date: e.date, teamId: e.teamId, playerId: e.playerId,
      opponentId: e.teamId === e.homeTeamId ? e.awayTeamId : e.homeTeamId,
      who: e.first || e.last ? `${e.first ?? ''} ${e.last ?? ''}`.trim() : 'Bench penalty',
      infraction: e.infraction, pim: e.pim, period: e.period, elapsed: e.elapsed, gameStatus: e.gameStatus,
    }));
}

/** Is this penalty one for the review list? (The game-event listener asks, to tell the admins.) */
export async function penaltyToReview(leagueId: number, eventId: number) {
  const league = await getLeagueById(leagueId);
  if (!league) return null;
  const [e] = await db.select({
    id: gameEvents.id, type: gameEvents.type, gameId: gameEvents.gameId, teamId: gameEvents.teamId, playerId: gameEvents.playerId,
    infraction: gameEvents.infraction, pim: gameEvents.pim, penaltyClassId: gameEvents.penaltyClassId,
    period: gameEvents.period, elapsed: gameEvents.elapsed, first: players.firstName, last: players.lastName,
  }).from(gameEvents).leftJoin(players, eq(players.id, gameEvents.playerId))
    .where(and(eq(gameEvents.id, eventId), eq(gameEvents.leagueId, leagueId))).limit(1);
  if (!e || e.type !== 'penalty') return null;
  const rules = await penaltyRules(leagueId);
  if (!flaggedPenalty(e, needsReview(rules, e), league.rules.reviewMinutes)) return null;
  return { league, event: e };
}

/** The league's admins (accounts still on), for discipline emails. */
export async function leagueAdmins(leagueId: number) {
  return db.selectDistinct({ id: users.id, email: users.email, name: users.name })
    .from(leagueMembers).innerJoin(users, eq(users.id, leagueMembers.userId))
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.role, 'admin'), isNull(users.disabledAt)));
}

/** A team's managers (accounts still on), told when someone on their team is suspended. */
export async function teamManagers(leagueId: number, teamId: number) {
  return db.selectDistinct({ id: users.id, email: users.email, name: users.name })
    .from(leagueMembers).innerJoin(users, eq(users.id, leagueMembers.userId))
    .where(and(eq(leagueMembers.leagueId, leagueId), eq(leagueMembers.role, 'team'), eq(leagueMembers.teamId, teamId), isNull(users.disabledAt)));
}

/** Automatic suspensions waiting for the office to confirm them (the dashboard and the discipline menu). */
export async function pendingSuspensionCount(leagueId: number): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(suspensions)
    .where(and(eq(suspensions.leagueId, leagueId), eq(suspensions.status, 'pending')));
  return r?.n ?? 0;
}

export async function openReportCount(leagueId: number): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(incidentReports)
    .where(and(eq(incidentReports.leagueId, leagueId), eq(incidentReports.status, 'open')));
  return r?.n ?? 0;
}

// ---- What the forms offer ----

export interface GameChoice { id: number; date: string; homeTeamId: number; awayTeamId: number; status: string }

/** The people of a team (its roster this season, then its staff) and its recent games. */
export async function teamFormOptions(leagueId: number, teamId: number) {
  const [cur] = await db.select({ id: seasons.id }).from(seasons).where(and(eq(seasons.leagueId, leagueId), eq(seasons.isCurrent, true))).limit(1);
  const [roster, staffRows, gameRows] = await Promise.all([
    cur ? db.select({ id: players.id, first: players.firstName, last: players.lastName, number: rosterEntries.number, status: rosterEntries.status })
      .from(rosterEntries).innerJoin(players, eq(players.id, rosterEntries.playerId))
      .where(and(eq(rosterEntries.seasonId, cur.id), eq(rosterEntries.teamId, teamId), notInArray(rosterEntries.status, ['released', 'traded'])))
      .orderBy(asc(players.lastName), asc(players.firstName)) : Promise.resolve([]),
    db.select({ id: staff.id, name: staff.name, role: staff.role }).from(staff)
      .where(and(eq(staff.leagueId, leagueId), eq(staff.teamId, teamId))).orderBy(asc(staff.sortOrder), asc(staff.id)),
    db.select({ id: games.id, date: games.date, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId, status: games.status })
      .from(games).where(and(eq(games.leagueId, leagueId), inArray(games.status, ['live', 'final']),
        sql`(${games.homeTeamId} = ${teamId} or ${games.awayTeamId} = ${teamId})`))
      .orderBy(desc(games.date), desc(games.time)).limit(60),
  ]);
  return {
    people: [
      ...roster.map(p => ({ value: `player:${p.id}`, label: `${p.number ? `#${p.number} ` : ''}${p.first} ${p.last}`, group: 'Players' })),
      ...staffRows.map(m => ({ value: `staff:${m.id}`, label: `${m.name} (${m.role})`, group: 'Team staff' })),
    ],
    games: gameRows as GameChoice[],
  };
}

/** Recent games of the league that were played (for an incident report). */
export async function recentGames(leagueId: number, limit = 80): Promise<GameChoice[]> {
  return db.select({ id: games.id, date: games.date, homeTeamId: games.homeTeamId, awayTeamId: games.awayTeamId, status: games.status })
    .from(games).where(and(eq(games.leagueId, leagueId), inArray(games.status, ['live', 'final'])))
    .orderBy(desc(games.date), desc(games.time)).limit(limit);
}
