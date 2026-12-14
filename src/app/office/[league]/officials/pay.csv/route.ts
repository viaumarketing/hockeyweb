// Officials' pay for the dates picked as a CSV file for payroll: one line per official (games, fees,
// expenses, total, paid, unpaid), or with ?rows=games one line per game worked. League admins only.
import { asc, eq } from 'drizzle-orm';
import { db } from '@/db';
import { officials } from '@/db/schema';
import { localParts, todayIn } from '@/lib/dates';
import { leagueTeams } from '@/lib/hockey/queries';
import { officeAdmin } from '@/lib/office/context';
import { toCsv } from '@/lib/office/csv';
import { officiatingOf, payRows } from '@/lib/office/officials';
import { payCsv, payRange, payReport, type PayPerson } from '@/lib/people/official-pay';
import { slugify } from '@/lib/text';

export async function GET(req: Request, ctx: RouteContext<'/office/[league]/officials/pay.csv'>) {
  const { league: slug } = await ctx.params;
  const o = await officeAdmin(slug);
  const q = new URL(req.url).searchParams;
  const tz = o.league.timezone;
  const range = payRange({ range: q.get('range'), from: q.get('from'), to: q.get('to') }, todayIn(tz));
  const kind = q.get('rows') === 'games' ? 'games' : 'officials';
  const officiating = officiatingOf(o.league);
  const [rows, tm, people] = await Promise.all([
    payRows(o.league.id, range.from, range.to),
    leagueTeams(o.league.id),
    db.select({ id: officials.id, firstName: officials.firstName, lastName: officials.lastName, number: officials.number, email: officials.email })
      .from(officials).where(eq(officials.leagueId, o.league.id)).orderBy(asc(officials.lastName), asc(officials.firstName)),
  ]);
  const report = payReport(rows, officiating, todayIn(tz));
  const who = new Map<number, PayPerson>(people.map(p => [p.id, { name: `${p.lastName}, ${p.firstName}`, number: p.number, email: p.email }]));
  const abbr = (teamId: number) => tm.get(teamId)?.abbr ?? '?';
  const { headers, rows: lines } = payCsv(report, who, officiating.currency, kind,
    r => `${abbr(r.awayTeamId)} at ${abbr(r.homeTeamId)}`, at => localParts(at, tz).date);
  const name = `${slugify(`${o.league.slug} officials ${kind === 'games' ? 'games' : 'pay'} ${range.from} ${range.to}`)}.csv`;
  return new Response(`﻿${toCsv(headers, lines)}`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${name}"`,
      'cache-control': 'private, no-store',
    },
  });
}
