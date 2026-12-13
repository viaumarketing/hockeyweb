// A season's home dates as a CSV file, in the columns the home dates import reads (Team, Date, Time,
// Venue, Opponent, Notes), then whether a game is scheduled that day. Team managers get their own
// team's dates.
import { and, eq, ne } from 'drizzle-orm';
import { forbidden, notFound } from 'next/navigation';
import { db } from '@/db';
import { games } from '@/db/schema';
import { seasonTeamList } from '@/lib/hockey/queries';
import { office, officeSeason, toId } from '@/lib/office/context';
import { toCsv } from '@/lib/office/csv';
import { hhmm } from '@/lib/office/parse';
import { homeDatesFor } from '@/lib/office/schedule';
import { slugify } from '@/lib/text';

export async function GET(req: Request, ctx: RouteContext<'/office/[league]/schedule/home-dates.csv'>) {
  const { league: slug } = await ctx.params;
  const o = await office(slug);
  if (!o.isAdmin && !o.teamIds.length) forbidden();
  const q = new URL(req.url).searchParams;
  const season = await officeSeason(o, q.get('season') ?? undefined);
  if (!season) notFound();
  const teamId = toId(q.get('team'));
  if (teamId && !o.isAdmin && !o.teamIds.includes(teamId)) notFound();
  const [teamList, dates, booked] = await Promise.all([
    seasonTeamList(o.league.id, season.id),
    homeDatesFor(o.league.id, season.id),
    db.select({ date: games.date, homeTeamId: games.homeTeamId }).from(games)
      .where(and(eq(games.leagueId, o.league.id), eq(games.seasonId, season.id), ne(games.status, 'cancelled'))),
  ]);
  const abbr = new Map(teamList.map(t => [t.id, t.abbr || t.name]));
  const played = new Set(booked.map(g => `${g.date}:${g.homeTeamId}`));
  const rows = dates
    .filter(d => (teamId ? d.teamId === teamId : o.isAdmin || o.teamIds.includes(d.teamId)))
    .map(d => [abbr.get(d.teamId) ?? '', d.date, hhmm(d.time), d.venueName ?? '', d.opponentId ? abbr.get(d.opponentId) ?? '' : '', d.notes ?? '',
      played.has(`${d.date}:${d.teamId}`) ? 'yes' : 'no']);
  const csv = toCsv(['Team', 'Date', 'Time', 'Venue', 'Opponent', 'Notes', 'Scheduled'], rows);
  const name = `${slugify(`${o.league.slug} ${season.name}${teamId ? ` ${abbr.get(teamId) ?? ''}` : ''}`)}-home-dates.csv`;
  return new Response(`﻿${csv}`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'private, no-store',
    },
  });
}
