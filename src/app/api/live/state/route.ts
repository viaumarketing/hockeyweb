// A snapshot of games for live pages and other sites: the score, clock, shots and the last goal of
// each game asked for (?ids=41,42, at most 50). Pages call it when /api/live says a game changed,
// and on load. Hidden and archived leagues' games are left out. Never cached.
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db';
import { gameEvents, games, gameShots, leagues, players, teams } from '@/db/schema';
import { leaguePlanState } from '@/lib/billing/standing';
import { periodLabel, mmss } from '@/lib/hockey/format';
import { tickerOf } from '@/lib/live/publish';
import { CORS, preflight } from '@/lib/site/api';

export const dynamic = 'force-dynamic';

export const OPTIONS = preflight;

export async function GET(req: Request) {
  const ids = [...new Set((new URL(req.url).searchParams.get('ids') || '').split(',').map(Number).filter(n => Number.isInteger(n) && n > 0 && n < 2 ** 31))].slice(0, 50);
  const headers = { ...CORS, 'Cache-Control': 'no-store' };
  if (!ids.length) return Response.json({ error: 'Ask for games by id, e.g. ?ids=41,42' }, { status: 400, headers });
  const found = await db.select({ g: games, periods: sql<number | null>`(${leagues.settings} -> 'periods' ->> 'count')::int` })
    .from(games).innerJoin(leagues, eq(leagues.id, games.leagueId))
    .where(and(inArray(games.id, ids), eq(leagues.status, 'active')));
  // a league whose plan ran out (past its grace period) has its site paused: its games too
  const paused = new Set<number>();
  for (const leagueId of new Set(found.map(r => r.g.leagueId))) {
    if ((await leaguePlanState(leagueId)).standing.sitePaused) paused.add(leagueId);
  }
  const rows = found.filter(r => !paused.has(r.g.leagueId));
  if (!rows.length) return Response.json({ serverNow: Date.now(), games: [] }, { headers });
  const gameIds = rows.map(r => r.g.id);
  const teamIds = [...new Set(rows.flatMap(r => [r.g.homeTeamId, r.g.awayTeamId]))];
  const [teamRows, shotRows, goalRows] = await Promise.all([
    db.select({ id: teams.id, city: teams.city, name: teams.name, abbr: teams.abbr, slug: teams.slug }).from(teams).where(inArray(teams.id, teamIds)),
    db.select({ gameId: gameShots.gameId, teamId: gameShots.teamId, n: sql<number>`sum(${gameShots.shots})`.mapWith(Number) })
      .from(gameShots).where(inArray(gameShots.gameId, gameIds)).groupBy(gameShots.gameId, gameShots.teamId),
    // each game's last goal
    db.selectDistinctOn([gameEvents.gameId], {
      gameId: gameEvents.gameId, id: gameEvents.id, teamId: gameEvents.teamId, period: gameEvents.period, elapsed: gameEvents.elapsed,
      strength: gameEvents.strength, playerId: gameEvents.playerId, first: players.firstName, last: players.lastName, createdAt: gameEvents.createdAt,
    }).from(gameEvents).leftJoin(players, eq(players.id, gameEvents.playerId))
      .where(and(inArray(gameEvents.gameId, gameIds), eq(gameEvents.type, 'goal')))
      .orderBy(gameEvents.gameId, desc(gameEvents.period), desc(gameEvents.elapsed), desc(gameEvents.id)),
  ]);
  const team = new Map(teamRows.map(t => [t.id, t]));
  const shots = new Map(shotRows.map(s => [`${s.gameId}:${s.teamId}`, s.n]));
  const lastGoal = new Map(goalRows.map(x => [x.gameId, x]));
  const side = (gameId: number, teamId: number, score: number) => {
    const t = team.get(teamId);
    return { id: teamId, slug: t?.slug ?? null, city: t?.city ?? '', name: t?.name ?? 'Team', abbr: t?.abbr || t?.name || '', score, shots: shots.get(`${gameId}:${teamId}`) ?? 0 };
  };
  const out = rows.map(({ g, periods }) => {
    const reg = periods && periods > 0 ? periods : 3;
    const lg = lastGoal.get(g.id);
    return {
      ...tickerOf(g),
      gameType: g.gameType,
      date: g.date,
      time: g.time,
      periodLabel: g.period ? periodLabel(g.period, reg) : null,
      home: side(g.id, g.homeTeamId, g.homeScore ?? 0),
      away: side(g.id, g.awayTeamId, g.awayScore ?? 0),
      lastGoal: lg ? {
        id: lg.id, teamId: lg.teamId, team: team.get(lg.teamId)?.abbr || team.get(lg.teamId)?.name || '',
        scorer: lg.playerId ? `${lg.first ?? ''} ${lg.last ?? ''}`.trim() : null, playerId: lg.playerId,
        strength: lg.strength && lg.strength !== 'EV' ? lg.strength : null, period: periodLabel(lg.period, reg), time: mmss(lg.elapsed),
        at: lg.createdAt ? lg.createdAt.getTime() : null,
      } : null,
    };
  });
  out.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  return Response.json({ serverNow: Date.now(), games: out }, { headers });
}
