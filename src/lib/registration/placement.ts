// Placing an approved player on a team: the league's player they already are (the same name, and a
// birthdate that agrees) or a new one, on the team's roster for the form's season (the form's own
// season, else the league's current one), within the league's roster limits: with "warn" the
// office confirms going over, with "block" it can't.
import 'server-only';
import { and, eq, inArray, ne } from 'drizzle-orm';
import { db, type Tx } from '@/db';
import { players, rosterEntries, teams } from '@/db/schema';
import { todayIn } from '@/lib/dates';
import { matchPlayer } from '@/lib/draft/logic';
import { hasRosterLimits, problemsIfAdded, seasonStartYear, type RosterLimits, type RosterPlayerLike } from '@/lib/hockey/roster-rules';
import type { SeasonRow } from '@/lib/leagues';
import { OFF_ROSTER, recordJoined } from '@/lib/office/rosters';
import { playerSearchName, teamName } from '@/lib/text';
import { formSeason, type FormRow, type SignupRow } from './forms';

/** Roster statuses that put a player on a team (an AP call-up doesn't keep them from another roster). */
const ON_TEAM = ['active', 'injured', 'suspended'];

export interface Candidate {
  id: number;
  firstName: string;
  lastName: string;
  birthdate: string | null;
  position: string;
  /** the team they're on in the season ("Kingston Frontenacs"), if any */
  team: string | null;
}

/** The league's players a sign-up may be: the same name. `match` is the one whose birthdate agrees, when only one does. */
export async function playerCandidates(leagueId: number, r: Pick<SignupRow, 'firstName' | 'lastName' | 'birthdate'>, seasonId: number | null): Promise<{ list: Candidate[]; match: Candidate | null }> {
  const rows = await db.select({ id: players.id, firstName: players.firstName, lastName: players.lastName, birthdate: players.birthdate, position: players.position })
    .from(players).where(and(eq(players.leagueId, leagueId), eq(players.searchName, playerSearchName(r.firstName, r.lastName)))).limit(10);
  const onTeams = seasonId && rows.length
    ? await db.select({ playerId: rosterEntries.playerId, city: teams.city, name: teams.name }).from(rosterEntries).innerJoin(teams, eq(teams.id, rosterEntries.teamId))
      .where(and(eq(rosterEntries.seasonId, seasonId), inArray(rosterEntries.playerId, rows.map(p => p.id)), inArray(rosterEntries.status, ON_TEAM)))
    : [];
  const list = rows.map(p => {
    const t = onTeams.find(x => x.playerId === p.id);
    return { ...p, team: t ? teamName(t) : null };
  });
  return { list, match: matchPlayer(r.birthdate, list) };
}

interface Limited {
  id: number;
  timezone: string;
  rules: { roster: RosterLimits };
}

export interface Placement {
  team: { id: number; city: string; name: string };
  season: SeasonRow;
  /** the league's player, or null for a new one */
  player: { id: number; firstName: string; lastName: string } | null;
  /** the player's entry on this team's roster this season, if they have one */
  entry: { id: number; status: string } | null;
  /** the roster limits the team would go over ("26 players on the roster: the limit is 25") */
  problems: string[];
  /** with problems: the league blocks going over (else the office confirms) */
  blocked: boolean;
}

const nameOf = (p: { firstName: string; lastName: string }) => `${p.firstName} ${p.lastName}`;

/** Shoots in the form's words ("Left") as the player's profile keeps it ("L"). */
export function shootsCode(v: unknown): 'L' | 'R' | null {
  const c = String(v ?? '').trim().toUpperCase()[0];
  return c === 'L' || c === 'R' ? c : null;
}

/**
 * Where an approved sign-up would go, checked: the team is the league's, the season exists, the
 * player isn't on another team's roster that season, and the roster limits it would break.
 */
export async function planPlacement(league: Limited, form: Pick<FormRow, 'seasonId'>, r: SignupRow, teamId: number, choice: 'new' | number): Promise<Placement | { error: string; field?: string }> {
  const [team] = await db.select({ id: teams.id, city: teams.city, name: teams.name }).from(teams)
    .where(and(eq(teams.id, teamId), eq(teams.leagueId, league.id))).limit(1);
  if (!team) return { error: 'Choose one of the league’s teams.', field: 'teamId' };
  const season = await formSeason(league.id, form);
  if (!season) return { error: 'The league has no current season to put the player on. Add a season first, or approve without a team.', field: 'teamId' };

  let player: Placement['player'] = null;
  let like: RosterPlayerLike = { playerId: -1, position: r.position || 'F', birthdate: r.birthdate, isImport: false };
  if (choice !== 'new') {
    const [p] = await db.select({ id: players.id, firstName: players.firstName, lastName: players.lastName, position: players.position, birthdate: players.birthdate, isImport: players.isImport })
      .from(players).where(and(eq(players.id, choice), eq(players.leagueId, league.id))).limit(1);
    if (!p) return { error: 'That player isn’t in this league. Choose another, or create a new player.', field: 'player' };
    player = { id: p.id, firstName: p.firstName, lastName: p.lastName };
    like = { playerId: p.id, position: p.position, birthdate: p.birthdate, isImport: p.isImport };
    const away = await db.select({ city: teams.city, name: teams.name }).from(rosterEntries).innerJoin(teams, eq(teams.id, rosterEntries.teamId))
      .where(and(eq(rosterEntries.seasonId, season.id), eq(rosterEntries.playerId, p.id), ne(rosterEntries.teamId, team.id), inArray(rosterEntries.status, ON_TEAM))).limit(1);
    if (away.length) {
      return { error: `${nameOf(p)} is on the ${teamName(away[0])} roster this season. Move them from that roster first, or approve without a team.`, field: 'teamId' };
    }
  }
  const [entry] = player
    ? await db.select({ id: rosterEntries.id, status: rosterEntries.status }).from(rosterEntries)
      .where(and(eq(rosterEntries.seasonId, season.id), eq(rosterEntries.teamId, team.id), eq(rosterEntries.playerId, player.id))).limit(1)
    : [];
  const joins = !entry || OFF_ROSTER.includes(entry.status) || !ON_TEAM.includes(entry.status);

  // the limits answer for the current season and the ones to come, never a season already played
  const limits = league.rules.roster;
  let problems: string[] = [];
  if (joins && hasRosterLimits(limits) && (season.isCurrent || (!!season.startDate && season.startDate >= todayIn(league.timezone)))) {
    const roster = await db.select({ playerId: rosterEntries.playerId, status: rosterEntries.status, position: players.position, birthdate: players.birthdate, isImport: players.isImport })
      .from(rosterEntries).innerJoin(players, eq(players.id, rosterEntries.playerId))
      .where(and(eq(rosterEntries.seasonId, season.id), eq(rosterEntries.teamId, team.id)));
    problems = problemsIfAdded(roster, like, limits, seasonStartYear(season)).map(p => p.message);
  }
  return { team, season, player, entry: entry ?? null, problems, blocked: problems.length > 0 && limits.enforce === 'block' };
}

/**
 * Put the player on the roster (inside the office's save): a new player made from the sign-up when
 * there's none to match, an entry on the team's roster (or a released one brought back), and the
 * roster move when the season is the current one. Returns the player's id.
 */
export async function place(tx: Tx, league: { id: number; timezone: string }, plan: Placement, r: SignupRow, userId: number): Promise<number> {
  let playerId = plan.player?.id ?? null;
  if (!playerId) {
    const [row] = await tx.insert(players).values({
      leagueId: league.id, firstName: r.firstName, lastName: r.lastName, searchName: playerSearchName(r.firstName, r.lastName),
      position: r.position || 'F', shoots: shootsCode(r.answers?.shoots), birthdate: r.birthdate,
    }).returning({ id: players.id });
    playerId = row.id;
  }
  const joined = !plan.entry || !ON_TEAM.includes(plan.entry.status);
  if (!plan.entry) {
    await tx.insert(rosterEntries).values({ leagueId: league.id, seasonId: plan.season.id, teamId: plan.team.id, playerId, status: 'active' });
  } else if (joined) {
    await tx.update(rosterEntries).set({ status: 'active' }).where(eq(rosterEntries.id, plan.entry.id));
  }
  if (joined && plan.season.isCurrent) {
    await recordJoined(tx, { leagueId: league.id, seasonId: plan.season.id, teamId: plan.team.id, playerId, status: 'active', date: todayIn(league.timezone), userId });
  }
  return playerId;
}
