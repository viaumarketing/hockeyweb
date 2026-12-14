// Roster limits and automatic suspension rules for a demo league (the junior one: its overage limit
// is for 20-year-olds). Safe to run again. It never applies the rules to games already played: a rule
// only suspends for games from the day it is added (lib/people/auto-suspensions.ts), and this doesn't
// run the engine. Runs after the league's players and rosters are in (outside the seed's transaction).
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { leagues, penaltyClasses, penaltyTypes, players, rosterEntries, suspensionRules } from '@/db/schema';
import type { LeagueSettings } from '@/db/schema/types';
import { invalidateLeague } from '@/lib/cache';
import { COUNTED_STATUSES, isOverage, seasonStartYear } from '@/lib/hockey/roster-rules';
import { getCurrentSeason } from '@/lib/leagues';

export const DEMO_ROSTER_LIMITS: NonNullable<LeagueSettings['roster']> = {
  maxPlayers: 25, maxGoalies: 3, maxOverage: 3, overageAge: 20, maxImports: 2, maxDressedSkaters: 18, maxDressedGoalies: 2, enforce: 'warn',
};

/** What it did: whether it set the limits, the players it marked as imports, the rules it added. */
export async function seedDemoRules(leagueId: number): Promise<{ limits: boolean; imports: number; rules: number; younger: number }> {
  const out = { limits: false, imports: 0, rules: 0, younger: 0 };
  const [lg] = await db.select({ settings: leagues.settings }).from(leagues).where(eq(leagues.id, leagueId)).limit(1);
  if (!lg) return out;

  // the roster limits, unless the league has its own
  if (!lg.settings?.roster) {
    await db.update(leagues).set({ settings: sql`coalesce(${leagues.settings}, '{}'::jsonb) || ${JSON.stringify({ roster: DEMO_ROSTER_LIMITS })}::jsonb` })
      .where(eq(leagues.id, leagueId));
    out.limits = true;
  }

  const season = await getCurrentSeason(leagueId);
  if (season) {
    const roster = await db.select({
      playerId: players.id, teamId: rosterEntries.teamId, position: players.position, birthdate: players.birthdate, isImport: players.isImport,
    }).from(rosterEntries).innerJoin(players, eq(players.id, rosterEntries.playerId))
      .where(and(eq(rosterEntries.leagueId, leagueId), eq(rosterEntries.seasonId, season.id), inArray(rosterEntries.status, [...COUNTED_STATUSES])))
      .orderBy(asc(rosterEntries.teamId), asc(players.id));
    const teamIds = [...new Set(roster.map(r => r.teamId))];

    // three import players: two on the first team, one on the second (within the limit of two)
    if (!roster.some(r => r.isImport)) {
      const picks = [
        ...roster.filter(r => r.teamId === teamIds[0] && r.position !== 'G').slice(0, 2),
        ...roster.filter(r => r.teamId === teamIds[1] && r.position !== 'G').slice(0, 1),
      ].map(r => r.playerId);
      if (picks.length) {
        await db.update(players).set({ isImport: true }).where(and(eq(players.leagueId, leagueId), inArray(players.id, picks)));
        out.imports = picks.length;
      }
    }

    // the demo's made-up birth years give a junior team about ten overage players: each team keeps
    // its three oldest, and the others turn 19 in the season's first year instead (same day and month)
    const limits = { ...DEMO_ROSTER_LIMITS, ...(lg.settings?.roster ?? {}) };
    if (!lg.settings?.roster && limits.overageAge && limits.maxOverage != null) {
      const year = seasonStartYear(season);
      for (const teamId of teamIds) {
        const old = roster.filter(r => r.teamId === teamId && isOverage(r.birthdate, year, limits.overageAge!))
          .sort((a, b) => String(a.birthdate).localeCompare(String(b.birthdate)) || a.playerId - b.playerId);
        for (const r of old.slice(limits.maxOverage)) {
          const birthdate = `${year - limits.overageAge + 1}${String(r.birthdate).slice(4)}`;
          await db.update(players).set({ birthdate }).where(and(eq(players.id, r.playerId), eq(players.leagueId, leagueId)));
          out.younger++;
        }
      }
    }
  }

  // two rules: fighting majors add up; a match penalty waits for the office
  const [classes, types, have] = await Promise.all([
    db.select({ id: penaltyClasses.id, name: penaltyClasses.name }).from(penaltyClasses).where(eq(penaltyClasses.leagueId, leagueId)),
    db.select({ name: penaltyTypes.name }).from(penaltyTypes).where(eq(penaltyTypes.leagueId, leagueId)),
    db.select({ name: suspensionRules.name }).from(suspensionRules).where(eq(suspensionRules.leagueId, leagueId)),
  ]);
  const cls = (name: string) => classes.find(c => c.name.toLowerCase() === name.toLowerCase())?.id ?? null;
  const fighting = types.find(t => t.name.toLowerCase() === 'fighting')?.name ?? 'Fighting';
  const wanted = [
    { name: 'Fighting majors', penaltyClassId: cls('Major'), infraction: fighting, count: 3, kind: 'games', games: 1, stepUp: 1, review: false, sortOrder: 1 },
    { name: 'Match penalties', penaltyClassId: cls('Match penalty'), infraction: null, count: 1, kind: 'indefinite', games: 1, stepUp: 0, review: true, sortOrder: 2 },
  ].filter(r => (r.penaltyClassId || r.infraction) && !have.some(h => h.name.toLowerCase() === r.name.toLowerCase()));
  if (wanted.length) {
    await db.insert(suspensionRules).values(wanted.map(r => ({ leagueId, ...r })));
    out.rules = wanted.length;
  }

  invalidateLeague(leagueId);
  return out;
}
