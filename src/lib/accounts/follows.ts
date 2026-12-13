// The teams and leagues a person follows, in any league: they shape My Hockey and who gets a
// team's alerts.
import 'server-only';
import { and, asc, count, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { leagueFollows, leagues, teamFollows, teams } from '@/db/schema';

export type FollowedTeam = {
  id: number;
  slug: string;
  city: string;
  name: string;
  abbr: string;
  primaryColor: string;
  secondaryColor: string;
  logoKey: string | null;
  leagueId: number;
  leagueSlug: string;
  leagueName: string;
  leagueAbbr: string;
  since: Date;
};

export async function followedTeamIds(userId: number): Promise<number[]> {
  const rows = await db.select({ teamId: teamFollows.teamId }).from(teamFollows).where(eq(teamFollows.userId, userId));
  return rows.map(r => r.teamId);
}

/** The teams a person follows, by league then city. */
export async function followedTeams(userId: number): Promise<FollowedTeam[]> {
  return db.select({
    id: teams.id, slug: teams.slug, city: teams.city, name: teams.name, abbr: teams.abbr,
    primaryColor: teams.primaryColor, secondaryColor: teams.secondaryColor, logoKey: teams.logoKey,
    leagueId: leagues.id, leagueSlug: leagues.slug, leagueName: leagues.name, leagueAbbr: leagues.abbreviation,
    since: teamFollows.createdAt,
  }).from(teamFollows)
    .innerJoin(teams, eq(teams.id, teamFollows.teamId))
    .innerJoin(leagues, eq(leagues.id, teams.leagueId))
    .where(eq(teamFollows.userId, userId))
    .orderBy(asc(leagues.sortOrder), asc(leagues.name), asc(teams.city), asc(teams.name));
}

export async function isFollowingTeam(userId: number, teamId: number): Promise<boolean> {
  const [r] = await db.select({ t: teamFollows.teamId }).from(teamFollows)
    .where(and(eq(teamFollows.userId, userId), eq(teamFollows.teamId, teamId))).limit(1);
  return !!r;
}

/** Follow a team. False when there is no such team, or its league isn't open to the public. */
export async function followTeam(userId: number, teamId: number): Promise<boolean> {
  const [t] = await db.select({ id: teams.id, leagueId: teams.leagueId, active: teams.active, status: leagues.status })
    .from(teams).innerJoin(leagues, eq(leagues.id, teams.leagueId)).where(eq(teams.id, teamId)).limit(1);
  if (!t || !t.active || t.status !== 'active') return false;
  await db.insert(teamFollows).values({ userId, teamId: t.id, leagueId: t.leagueId }).onConflictDoNothing();
  return true;
}

export async function unfollowTeam(userId: number, teamId: number): Promise<void> {
  await db.delete(teamFollows).where(and(eq(teamFollows.userId, userId), eq(teamFollows.teamId, teamId)));
}

export async function followedLeagueIds(userId: number): Promise<number[]> {
  const rows = await db.select({ leagueId: leagueFollows.leagueId }).from(leagueFollows).where(eq(leagueFollows.userId, userId));
  return rows.map(r => r.leagueId);
}

export async function followLeague(userId: number, leagueId: number): Promise<boolean> {
  const [l] = await db.select({ id: leagues.id, status: leagues.status }).from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  if (!l || l.status !== 'active') return false;
  await db.insert(leagueFollows).values({ userId, leagueId }).onConflictDoNothing();
  return true;
}

export async function unfollowLeague(userId: number, leagueId: number): Promise<void> {
  await db.delete(leagueFollows).where(and(eq(leagueFollows.userId, userId), eq(leagueFollows.leagueId, leagueId)));
}

/** How many people follow each team. */
export async function followerCounts(teamIds: number[]): Promise<Map<number, number>> {
  if (!teamIds.length) return new Map();
  const rows = await db.select({ teamId: teamFollows.teamId, n: count() }).from(teamFollows)
    .where(inArray(teamFollows.teamId, teamIds)).groupBy(teamFollows.teamId);
  return new Map(rows.map(r => [r.teamId, Number(r.n)]));
}

export interface PickTeam {
  id: number;
  slug: string;
  city: string;
  name: string;
  abbr: string;
  primaryColor: string;
  secondaryColor: string;
  logoKey: string | null;
}

/** A league's teams to choose from (those playing now). */
export async function teamsToPick(leagueId: number): Promise<PickTeam[]> {
  return db.select({
    id: teams.id, slug: teams.slug, city: teams.city, name: teams.name, abbr: teams.abbr,
    primaryColor: teams.primaryColor, secondaryColor: teams.secondaryColor, logoKey: teams.logoKey,
  }).from(teams).where(and(eq(teams.leagueId, leagueId), eq(teams.active, true))).orderBy(asc(teams.city), asc(teams.name));
}

/** "Cedarbrook Stallions", for buttons read aloud. */
export async function teamLabel(teamId: number): Promise<string> {
  const [t] = await db.select({ city: teams.city, name: teams.name }).from(teams).where(eq(teams.id, teamId)).limit(1);
  return t ? `${t.city} ${t.name}`.trim() : 'this team';
}
