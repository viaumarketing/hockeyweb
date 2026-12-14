// A ballot's results as a spreadsheet for the office: each player's votes in each group, their share
// of the ballots cast, and their votes each day. No fan's name or address is in it.
import { notFound } from 'next/navigation';
import { toCsv } from '@/lib/office/csv';
import { contentOffice, idOf } from '@/lib/people/context';
import { ballotDailyCounts, ballotPeople, ballotTotals, getBallot, rankResults } from '@/lib/site/ballots';
import { posName } from '@/lib/hockey/format';

export async function GET(_req: Request, ctx: RouteContext<'/office/[league]/voting/[id]/results.csv'>) {
  const { league: slug, id: raw } = await ctx.params;
  const o = await contentOffice(slug);
  const id = idOf(raw);
  const b = id ? await getBallot(o.league.id, id) : null;
  if (!b) notFound();
  const [totals, daily, who] = await Promise.all([ballotTotals(b.id), ballotDailyCounts(b.id), ballotPeople(o.league, b)]);
  const days = [...new Set(daily.map(d => d.day))].sort();
  const perDay = new Map(daily.map(d => [`${d.groupId}:${d.playerId}:${d.day}`, d.votes]));
  const ranked = rankResults(b.groups, totals.counts, totals.ballots, (x, y) => (who(x)?.lastName ?? '').localeCompare(who(y)?.lastName ?? ''));
  const header = ['Group', 'Rank', 'Player', 'Team', 'Position', 'Votes', '% of ballots', ...days.map(d => `Votes ${d}`)];
  const rows: unknown[][] = [];
  for (const g of b.groups) {
    for (const r of ranked.get(g.id) ?? []) {
      const c = who(r.playerId);
      rows.push([
        g.label, r.rank, c?.name ?? `Player ${r.playerId}`, c?.team ? `${c.team.city} ${c.team.name}`.trim() : '', c ? posName(c.position) : '',
        r.votes, (r.share * 100).toFixed(1), ...days.map(d => perDay.get(`${g.id}:${r.playerId}:${d}`) ?? 0),
      ]);
    }
  }
  rows.push([], ['Ballots cast', '', totals.ballots], ['Fans who voted', '', totals.voters]);
  return new Response(`﻿${toCsv(header, rows)}`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${b.slug}-results.csv"`,
      'cache-control': 'private, no-store',
    },
  });
}
