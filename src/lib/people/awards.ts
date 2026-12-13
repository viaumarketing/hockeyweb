// Season awards for the office and the league site: the league's award list (started with the usual
// ones), the winners the office names, and the ones the stats decide.
import 'server-only';
import { and, asc, eq, inArray, max, sql } from 'drizzle-orm';
import { db } from '@/db';
import { awards, awardTypes, games, leagues, players, rosterEntries, seasons } from '@/db/schema';
import { goalieStatsFor, leaguePlayers, leagueTeams, playoffBracket, skaterStatsFor, standingsFor, type TeamRow } from '@/lib/hockey/queries';
import { listSeasons, type League } from '@/lib/leagues';
import { championOf } from '@/lib/site/playoffs';
import { AUTO, STARTERS, statsPick, type SeasonNumbers } from './award-rules';

export type AwardType = typeof awardTypes.$inferSelect & { how: string };
export type SeasonRow = typeof seasons.$inferSelect;

/** The usual awards, once: a league that deletes some doesn't get them back. True when it changed the league. */
export async function ensureAwards(league: League): Promise<boolean> {
  if ((league.settings as { awardsReady?: boolean } | null)?.awardsReady) return false;
  return db.transaction(async tx => {
    const [l] = await tx.select({ ready: sql<boolean | null>`(${leagues.settings} ->> 'awardsReady')::boolean` }).from(leagues).where(eq(leagues.id, league.id)).for('update');
    if (l?.ready) return true;
    const [any] = await tx.select({ id: awardTypes.id }).from(awardTypes).where(eq(awardTypes.leagueId, league.id)).limit(1);
    if (!any) {
      await tx.insert(awardTypes).values(STARTERS.map((x, i) => ({
        leagueId: league.id, name: x.name || AUTO[x.auto!].name, description: x.description ?? null, auto: x.auto ?? null,
        winner: x.auto ? AUTO[x.auto].winner : x.winner ?? 'player', sortOrder: (i + 1) * 10, active: true,
      })));
    }
    await tx.update(leagues).set({ settings: sql`coalesce(${leagues.settings}, '{}'::jsonb) || '{"awardsReady": true}'::jsonb` }).where(eq(leagues.id, league.id));
    return true;
  });
}

export async function awardTypesOf(leagueId: number, o: { retired?: boolean } = {}): Promise<AwardType[]> {
  const rows = await db.select().from(awardTypes).where(and(eq(awardTypes.leagueId, leagueId), o.retired ? undefined : eq(awardTypes.active, true)))
    .orderBy(asc(awardTypes.sortOrder), asc(awardTypes.id));
  return rows.map(t => ({ ...t, how: t.auto && AUTO[t.auto] ? AUTO[t.auto].how : t.description || '' }));
}

export async function nextSortOrder(leagueId: number): Promise<number> {
  const [r] = await db.select({ m: max(awardTypes.sortOrder) }).from(awardTypes).where(eq(awardTypes.leagueId, leagueId));
  return (r?.m ?? 0) + 10;
}

/** Every regular-season game of the season is played (none left to play). */
async function regularOver(seasonId: number): Promise<boolean> {
  const [r] = await db.select({
    left: sql<number>`count(*) filter (where ${games.status} in ('scheduled', 'live'))`.mapWith(Number),
    played: sql<number>`count(*) filter (where ${games.status} = 'final')`.mapWith(Number),
  }).from(games).where(and(eq(games.seasonId, seasonId), eq(games.gameType, 'regular')));
  return !!r && r.played > 0 && r.left === 0;
}

export async function seasonNumbers(league: League, seasonId: number): Promise<SeasonNumbers> {
  const [st, sk, gs, psk, bracket, over] = await Promise.all([
    standingsFor(league, seasonId), skaterStatsFor(league, seasonId, 'regular'), goalieStatsFor(league, seasonId, 'regular'),
    skaterStatsFor(league, seasonId, 'playoff'), playoffBracket(league, seasonId), regularOver(seasonId),
  ]);
  return {
    standings: st.rows.map(r => ({ teamId: r.team.id, gp: r.gp, pts: r.pts, w: r.w, l: r.l, otl: r.otl, sol: r.sol, t: r.t })),
    skaters: sk, goalies: gs, playoffSkaters: psk, championId: championOf(bracket)?.id ?? null, regularOver: over,
  };
}

export interface Winner {
  /** the awards row, for a winner the office named */
  id: number | null;
  playerId: number | null;
  playerName: string | null;
  team: TeamRow | null;
  personName: string | null;
  note: string;
  number: string | null;
}

export interface SeasonAward { type: AwardType; winners: Winner[]; decided: boolean; from: 'office' | 'stats' }

/**
 * Every award of a season, in the league's order. A winner the office named takes the stats' place
 * (a tie it settled). A retired award shows only for a season it has a winner in; an award the office
 * names without one yet shows only in the current season (to be announced), or in every season for
 * the office (all).
 */
export async function seasonAwards(league: League, season: SeasonRow, types?: AwardType[], o: { all?: boolean } = {}): Promise<SeasonAward[]> {
  const [list, named, tm, pm] = await Promise.all([
    types ?? awardTypesOf(league.id, { retired: true }),
    db.select().from(awards).where(and(eq(awards.leagueId, league.id), eq(awards.seasonId, season.id))).orderBy(asc(awards.id)),
    leagueTeams(league.id), leaguePlayers(league.id),
  ]);
  const needStats = list.some(t => t.active && t.auto && !named.some(a => a.awardTypeId === t.id));
  const numbers = needStats ? await seasonNumbers(league, season.id) : null;
  const pids = [...new Set(named.map(a => a.playerId).filter((x): x is number => !!x))];
  const numbersOf = new Map((pids.length ? await db.select({ playerId: rosterEntries.playerId, teamId: rosterEntries.teamId, number: rosterEntries.number }).from(rosterEntries)
    .where(and(eq(rosterEntries.seasonId, season.id), inArray(rosterEntries.playerId, pids))) : []).map(r => [`${r.teamId}:${r.playerId}`, r.number]));
  const out: SeasonAward[] = [];
  for (const t of list) {
    const mine = named.filter(a => a.awardTypeId === t.id);
    if (mine.length) {
      out.push({
        type: t, decided: true, from: 'office',
        winners: mine.map(a => ({
          id: a.id, playerId: a.playerId, playerName: a.playerId ? pm.get(a.playerId)?.name ?? 'A former player' : null,
          team: a.teamId ? tm.get(a.teamId) ?? null : null, personName: a.personName, note: a.note ?? '',
          number: a.playerId && a.teamId ? numbersOf.get(`${a.teamId}:${a.playerId}`) ?? null : null,
        })),
      });
      continue;
    }
    if (!t.active) continue;
    if (t.auto && numbers) {
      const pick = statsPick(t.auto, numbers);
      out.push({
        type: t, decided: pick.decided, from: 'stats',
        winners: pick.winners.map(w => ({
          id: null, playerId: w.playerId, playerName: w.playerId ? pm.get(w.playerId)?.name ?? null : null,
          team: w.teamId ? tm.get(w.teamId) ?? null : null, personName: null, note: w.note, number: null,
        })),
      });
      continue;
    }
    if (season.isCurrent || o.all) out.push({ type: t, winners: [], decided: false, from: 'office' });
  }
  return out;
}

/** An award's winners, season by season (newest first): the seasons it was given in. */
export async function awardHistory(league: League, typeId: number): Promise<{ type: AwardType; seasons: Array<{ season: SeasonRow; award: SeasonAward }> } | null> {
  const type = (await awardTypesOf(league.id, { retired: true })).find(t => t.id === typeId);
  if (!type) return null;
  const out: Array<{ season: SeasonRow; award: SeasonAward }> = [];
  for (const season of (await listSeasons(league.id)).slice(0, 25)) {
    const [a] = await seasonAwards(league, season, [type]);
    if (a && (a.winners.length || season.isCurrent)) out.push({ season, award: a });
  }
  return { type, seasons: out };
}

/** A player's team in a season: the one chosen, or the one they finished the season with. */
export async function seasonTeamOf(seasonId: number, playerId: number, chosen: number | null): Promise<number | null> {
  const rows = await db.select({ teamId: rosterEntries.teamId, status: rosterEntries.status }).from(rosterEntries)
    .where(and(eq(rosterEntries.seasonId, seasonId), eq(rosterEntries.playerId, playerId))).orderBy(sql`case when ${rosterEntries.status} in ('traded', 'released') then 1 else 0 end`, sql`${rosterEntries.id} desc`);
  const ids = rows.map(r => r.teamId);
  return chosen && ids.includes(chosen) ? chosen : ids[0] ?? null;
}

/** The players who played for the league in a season, for the office's winner picker. */
export async function seasonPlayers(leagueId: number, seasonId: number) {
  return db.selectDistinctOn([players.id], { id: players.id, first: players.firstName, last: players.lastName, teamId: rosterEntries.teamId })
    .from(rosterEntries).innerJoin(players, eq(players.id, rosterEntries.playerId))
    .where(and(eq(rosterEntries.leagueId, leagueId), eq(rosterEntries.seasonId, seasonId)))
    .orderBy(players.id, sql`case when ${rosterEntries.status} in ('traded', 'released') then 1 else 0 end`);
}
