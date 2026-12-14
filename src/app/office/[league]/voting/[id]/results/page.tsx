// A ballot's results for the office, whatever the public may see: votes for each player in each
// group, the ballots cast and the fans who voted, each day's ballots, and the spreadsheet.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { BarChart3, CalendarDays, Download, Users, Vote } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Avatar } from '@/components/ui/Avatar';
import { Badge } from '@/components/ui/Badge';
import { buttonClass } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { Stat } from '@/components/ui/Stat';
import { formatDay } from '@/lib/dates';
import { contentOffice, idOf } from '@/lib/people/context';
import {
  ballotDays, ballotPeople, ballotState, ballotTotals, ballotWhen, getBallot, rankResults, resultsPublic, shareText, STATE_LABEL,
} from '@/lib/site/ballots';
import { STATE_TONE } from '../../labels';

export async function generateMetadata({ params }: PageProps<'/office/[league]/voting/[id]/results'>): Promise<Metadata> {
  const p = await params;
  const o = await contentOffice(p.league);
  const id = idOf(p.id);
  const b = id ? await getBallot(o.league.id, id) : null;
  return { title: b ? `Results: ${b.title}` : 'Results' };
}

export default async function BallotResultsPage({ params }: PageProps<'/office/[league]/voting/[id]/results'>) {
  const p = await params;
  const o = await contentOffice(p.league);
  const { league } = o;
  const id = idOf(p.id);
  const b = id ? await getBallot(league.id, id) : null;
  if (!b) notFound();
  const now = Date.now();
  const state = ballotState(b, now);
  const [totals, days, who] = await Promise.all([ballotTotals(b.id), ballotDays(b.id), ballotPeople(league, b)]);
  const byName = (x: number, y: number) => (who(x)?.lastName ?? '').localeCompare(who(y)?.lastName ?? '');
  const ranked = rankResults(b.groups, totals.counts, totals.ballots, byName);
  const base = `${o.base}/voting/${b.id}`;
  const shown = resultsPublic(b, now);
  const seen = b.results === 'office' ? 'Only the office sees these results.'
    : b.results === 'live' ? (shown ? 'Fans see these results on the site.' : 'Fans see these results once the ballot opens.')
      : shown ? 'Fans see these results on the site: the ballot is closed.' : 'Fans see these results once the ballot closes.';

  return (
    <>
      <PageHeader
        title="Results"
        crumbs={[{ href: `${o.base}/voting`, label: 'Fan voting' }, { href: base, label: b.title }, { label: 'Results' }]}
        subtitle={<span className="flex flex-wrap items-center gap-2"><Badge tone={STATE_TONE[state]}>{STATE_LABEL[state]}</Badge><span>{state === 'draft' ? b.title : `${b.title} · ${ballotWhen(b, league.timezone, now)}`}</span></span>}
        actions={totals.ballots > 0 ? <a href={`${base}/results.csv`} className={buttonClass('secondary', 'sm')} download><Download className="size-4" aria-hidden />Download the spreadsheet</a> : undefined}
      />
      <p className="-mt-3 mb-5 text-sm text-slate-600">{seen}</p>

      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Stat label="Ballots cast" value={totals.ballots} icon={<Vote />} hint={b.daily ? 'A fan can cast one a day.' : 'One for each fan.'} />
        <Stat label="Fans who voted" value={totals.voters} icon={<Users />} />
        <Stat label="Days with votes" value={days.length} icon={<CalendarDays />} hint={days.length ? `${formatDay(days[0].day, 'day')} to ${formatDay(days[days.length - 1].day, 'day')}` : undefined} />
      </div>

      {totals.ballots === 0 ? (
        <Card><Empty className="m-5" icon={<BarChart3 />} title="No votes yet">{state === 'open' ? 'Votes show here as fans cast them.' : 'Votes show here once the ballot is open and fans vote.'}</Empty></Card>
      ) : (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          {b.groups.map(g => {
            const rows = ranked.get(g.id) ?? [];
            return (
              <Card key={g.id} className="min-w-0">
                <CardHeader title={g.label} subtitle={`Fans pick ${g.picks}: the leading ${g.picks === 1 ? 'player is' : `${g.picks} are`} shaded. Shares are of the ${totals.ballots} ballots cast.`} />
                {rows.length === 0 ? <p className="px-5 py-4 text-sm text-slate-500">No votes in this group.</p> : (
                  <div className="overflow-x-auto">
                    <table className="data-table">
                      <caption className="sr-only">{g.label}: votes for each player</caption>
                      <thead>
                        <tr>
                          <th scope="col" className="num !pl-5">#</th>
                          <th scope="col">Player</th>
                          <th scope="col" className="num">Votes</th>
                          <th scope="col" className="!pr-5">Share of ballots</th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r, i) => {
                          const c = who(r.playerId);
                          return (
                            <tr key={r.playerId} className={i < g.picks ? 'bg-brand-soft/30' : undefined}>
                              <td className="num !pl-5 text-slate-500">{r.rank}</td>
                              <td>
                                <span className="flex items-center gap-2">
                                  <Avatar name={c?.name ?? 'Player'} photoKey={c?.photoKey} size={24} />
                                  <span className="font-medium text-slate-900">{c?.name ?? 'A deleted player'}</span>
                                  {c?.team && <span className="flex items-center gap-1 text-xs text-slate-500"><TeamLogo team={c.team} size={14} />{c.team.abbr || c.team.name}</span>}
                                </span>
                              </td>
                              <td className="num font-semibold text-slate-900">{r.votes}</td>
                              <td className="!pr-5">
                                <span className="flex items-center gap-2">
                                  <span aria-hidden className="h-1.5 w-24 overflow-hidden rounded-full bg-slate-100"><span className="block h-full rounded-full bg-brand" style={{ width: `${Math.max(2, r.share * 100)}%` }} /></span>
                                  <span className="tabular-nums text-slate-700">{shareText(r.share)}</span>
                                </span>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            );
          })}
          <Card className="min-w-0">
            <CardHeader title="By day" subtitle="Ballots cast and fans who voted each day (the league’s time zone)." />
            <div className="overflow-x-auto">
              <table className="data-table">
                <caption className="sr-only">Ballots cast each day</caption>
                <thead><tr><th scope="col" className="!pl-5">Day</th><th scope="col" className="num">Ballots</th><th scope="col" className="num !pr-5">Fans</th></tr></thead>
                <tbody>
                  {days.map(d => (
                    <tr key={d.day}>
                      <td className="!pl-5 text-slate-700">{formatDay(d.day, 'medium')}</td>
                      <td className="num">{d.ballots}</td>
                      <td className="num !pr-5">{d.voters}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        </div>
      )}
    </>
  );
}
