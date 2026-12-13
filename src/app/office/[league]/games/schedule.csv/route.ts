// A season's games as a CSV file: the columns the schedule import reads (Date, Time, Away, Home,
// Venue, Type, Game number), then the status and score.
import { asc, eq } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { db } from '@/db';
import { venues } from '@/db/schema';
import { scheduleFor } from '@/lib/hockey/queries';
import { office, officeSeason, toId } from '@/lib/office/context';
import { toCsv } from '@/lib/office/csv';
import { isTeamInGame } from '@/lib/office/games';
import { hhmm } from '@/lib/office/parse';
import { slugify } from '@/lib/text';

const TYPES = new Set(['regular', 'playoff', 'exhibition']);

export async function GET(req: Request, ctx: RouteContext<'/office/[league]/games/schedule.csv'>) {
  const { league: slug } = await ctx.params;
  const o = await office(slug);
  const q = new URL(req.url).searchParams;
  const season = await officeSeason(o, q.get('season') ?? undefined);
  if (!season) notFound();
  const mineOnly = !o.isAdmin && !o.isScorekeeper && !o.isEditor;
  const teamId = toId(q.get('team'));
  if (teamId && mineOnly && !o.teamIds.includes(teamId)) notFound();
  const type = q.get('type');
  const [list, venueRows] = await Promise.all([
    scheduleFor(o.league, season.id, { teamId: teamId ?? undefined, gameType: type && TYPES.has(type) ? (type as 'regular') : undefined }),
    db.select({ id: venues.id, name: venues.name }).from(venues).where(eq(venues.leagueId, o.league.id)).orderBy(asc(venues.name)),
  ]);
  const venueName = new Map(venueRows.map(v => [v.id, v.name]));
  const rows = (mineOnly ? list.filter(g => isTeamInGame(g, o.teamIds)) : list).map(g => [
    g.date, hhmm(g.time), g.away.abbr, g.home.abbr, g.venueName || (g.venueId ? venueName.get(g.venueId) ?? '' : ''), g.gameType,
    g.gameNumber ?? '', g.status, g.status === 'final' || g.status === 'live' ? `${g.awayScore}-${g.homeScore}${g.finalType && g.finalType !== 'REG' ? ` ${g.finalType}` : ''}` : '',
  ]);
  const csv = toCsv(['Date', 'Time', 'Away', 'Home', 'Venue', 'Type', 'Game number', 'Status', 'Score (away-home)'], rows);
  const name = `${slugify(`${o.league.slug} ${season.name}`)}-schedule.csv`;
  return new Response(`﻿${csv}`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'private, no-store',
    },
  });
}
