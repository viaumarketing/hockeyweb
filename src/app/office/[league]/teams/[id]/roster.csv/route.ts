// A team's roster for a season as a CSV file (the roster import reads it back).
import { and, eq } from 'drizzle-orm';
import { notFound } from 'next/navigation';
import { db } from '@/db';
import { teams } from '@/db/schema';
import { teamRoster } from '@/lib/hockey/queries';
import { office, officeSeason, requireTeam, toId } from '@/lib/office/context';
import { toCsv } from '@/lib/office/csv';
import { ROSTER_EXPORT_HEADER } from '@/lib/office/roster-read';
import { slugify } from '@/lib/text';

export async function GET(req: Request, ctx: RouteContext<'/office/[league]/teams/[id]/roster.csv'>) {
  const { league: slug, id } = await ctx.params;
  const o = await office(slug);
  const teamId = toId(id);
  if (!teamId) notFound();
  requireTeam(o, teamId);
  const [team] = await db.select().from(teams).where(and(eq(teams.id, teamId), eq(teams.leagueId, o.league.id))).limit(1);
  const season = await officeSeason(o, new URL(req.url).searchParams.get('season') ?? undefined);
  if (!team || !season) notFound();
  const rows = await teamRoster(o.league.id, season.id, team.id);
  const csv = toCsv(ROSTER_EXPORT_HEADER, rows.map(r => [
    r.number ?? '', r.player.firstName, r.player.lastName, r.player.position, r.player.shoots ?? '', r.player.birthdate ?? '',
    r.player.hometown ?? '', r.player.height ?? '', r.player.weight ?? '', r.status, r.letter ?? '', r.rookie ? 'yes' : '',
  ]));
  const name = `${slugify(`${team.abbr} ${season.name}`)}-roster.csv`;
  return new Response(`﻿${csv}`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'private, no-store',
    },
  });
}
