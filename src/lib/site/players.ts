// A player's public page: profile, career by season, a season's game log and its splits, honours.
import 'server-only';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import { awards, awardTypes, players, seasons } from '@/db/schema';
import {
  goalieStatsFor, leagueTeams, playerGameLog, playerSeasons, skaterStatsFor,
  type GameType, type GoalieStat, type SkaterStat, type TeamLite,
} from '@/lib/hockey/queries';
import type { League } from '@/lib/leagues';
import { splitsOf } from './splits';

export type PlayerRow = typeof players.$inferSelect;

export interface CareerLine {
  seasonId: number;
  seasonName: string;
  type: GameType;
  team: TeamLite;
  skater: SkaterStat | null;
  goalie: GoalieStat | null;
}

export async function getPlayer(leagueId: number, id: number): Promise<PlayerRow | null> {
  if (!Number.isInteger(id) || id <= 0 || id > 2_147_483_647) return null;
  const [p] = await db.select().from(players).where(and(eq(players.id, id), eq(players.leagueId, leagueId))).limit(1);
  return p ?? null;
}

const toLite = (t: { id: number; slug: string; city: string; name: string; abbr: string; primaryColor: string; secondaryColor: string; logoKey: string | null }): TeamLite => ({
  id: t.id, slug: t.slug, city: t.city, name: t.name, abbr: t.abbr, primaryColor: t.primaryColor, secondaryColor: t.secondaryColor, logoKey: t.logoKey,
});

/** Everything the player page shows. `seasonId` picks the game log's season (default: the latest). */
export async function playerPageData(league: League, p: PlayerRow, opts: { seasonId?: number | null; type?: GameType } = {}) {
  const isGoalie = p.position === 'G';
  const [entries, tm] = await Promise.all([playerSeasons(p.id), leagueTeams(league.id)]);
  // one roster line per season (the team the player is on now, not the one traded from)
  const bySeason = new Map<number, (typeof entries)[number]>();
  for (const e of entries) if (!bySeason.has(e.seasonId)) bySeason.set(e.seasonId, e);
  const seasonList = [...bySeason.values()];

  // career: each season's regular season and playoffs, a line per team played for
  const career: CareerLine[] = [];
  for (const s of seasonList) {
    for (const type of ['regular', 'playoff'] as const) {
      const rows = isGoalie
        ? (await goalieStatsFor(league, s.seasonId, type)).filter(r => r.playerId === p.id)
        : (await skaterStatsFor(league, s.seasonId, type)).filter(r => r.playerId === p.id);
      for (const r of rows) {
        career.push({
          seasonId: s.seasonId, seasonName: s.seasonName, type, team: r.team,
          skater: isGoalie ? null : (r as SkaterStat), goalie: isGoalie ? (r as GoalieStat) : null,
        });
      }
      if (!rows.length && type === 'regular') {
        const t = tm.get(s.teamId);
        if (t) career.push({ seasonId: s.seasonId, seasonName: s.seasonName, type, team: toLite(t), skater: null, goalie: null });
      }
    }
  }

  const current = seasonList.find(s => s.isCurrent) ?? seasonList[0] ?? null;
  const logSeason = seasonList.find(s => s.seasonId === opts.seasonId) ?? current;
  const type = opts.type === 'playoff' ? 'playoff' : 'regular';
  const fullLog = logSeason ? await playerGameLog(league, p.id, logSeason.seasonId, type) : [];
  // a goalie's games are the ones played in net, not the ones dressed as the backup
  const log = isGoalie ? fullLog.filter(x => x.goalie) : fullLog;
  const gameLen = league.rules.periods.count * league.rules.periods.minutes * 60;
  const splits = splitsOf(log, gameLen);
  const hasPlayoffs = !!logSeason && career.some(c => c.seasonId === logSeason.seasonId && c.type === 'playoff');
  const currentTeam = current ? tm.get(current.teamId) ?? null : null;
  const line = current ? career.find(c => c.seasonId === current.seasonId && c.type === 'regular' && (c.skater || c.goalie)) ?? null : null;

  const honours = await db.select({
    id: awards.id, name: awardTypes.name, seasonName: seasons.name, note: awards.note,
  }).from(awards).innerJoin(awardTypes, eq(awardTypes.id, awards.awardTypeId)).innerJoin(seasons, eq(seasons.id, awards.seasonId))
    .where(and(eq(awards.playerId, p.id), eq(awards.leagueId, league.id))).orderBy(desc(seasons.startDate), asc(awardTypes.sortOrder));

  return {
    isGoalie,
    seasons: seasonList,
    current,
    currentTeam: currentTeam ? toLite(currentTeam) : null,
    line,
    career,
    logSeason,
    type,
    log,
    splits,
    hasPlayoffs,
    honours,
  };
}
export type PlayerPageData = Awaited<ReturnType<typeof playerPageData>>;

/** Players of a league by id, with their current number and team (for search results). */
export async function playersByIds(leagueId: number, ids: number[]) {
  if (!ids.length) return [];
  return db.select().from(players).where(and(eq(players.leagueId, leagueId), inArray(players.id, ids)));
}
