// Every league's games on a day (?date=), league by league: leagues with live games first, and in
// each league the live games, then what's still to come, then the finals. ?league= narrows it.
import type { Metadata } from 'next';
import Link from 'next/link';
import { ArrowRight, CalendarDays } from 'lucide-react';
import { LeagueMark } from '@/components/league/LeagueMark';
import { LiveRefresh } from '@/components/live/LiveRefresh';
import { DateStrip } from '@/components/site/DateStrip';
import { qs } from '@/components/site/Filters';
import { ScoreCard } from '@/components/site/ScoreCard';
import { Badge, LiveDot } from '@/components/ui/Badge';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { formatDay, todayIn } from '@/lib/dates';
import { href, listLeagues } from '@/lib/leagues';
import { dayStrip, pickDay } from '@/lib/site/days';
import { dayParam, one } from '@/lib/site/params';
import { datesAcross, platformDay } from '@/lib/site/scores';

export async function generateMetadata({ searchParams }: PageProps<'/scores'>): Promise<Metadata> {
  const date = dayParam((await searchParams).date);
  return {
    title: date ? `Scores · ${formatDay(date, 'medium')}` : 'Scores',
    description: 'Live scores and results from every league, on one scoreboard.',
  };
}

export default async function PlatformScores({ searchParams }: PageProps<'/scores'>) {
  const sp = await searchParams;
  const leagues = await listLeagues();
  const today = todayIn(leagues[0]?.timezone ?? 'America/Toronto');
  const dates = await datesAcross(leagues.map(l => l.id));
  const pick = pickDay(dates, dayParam(sp.date), today);
  const day = await platformDay(leagues, pick.date);
  const want = one(sp.league);
  const shown = want ? day.filter(d => d.league.slug === want) : day;
  const link = (d: string | null, league = want) => `/scores${qs({ date: d, league })}`;
  const liveTotal = day.reduce((n, d) => n + d.games.filter(g => g.status === 'live').length, 0);
  const watching = liveTotal > 0 || (pick.date === today && day.some(d => d.games.some(g => g.status === 'scheduled')));

  return (
    <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      {watching && <LiveRefresh topics={['live', ...day.map(d => `league:${d.league.id}`)]} fallbackSec={liveTotal ? 30 : 120} />}
      <PageHeader
        title="Scores"
        subtitle={leagues.length > 1 ? `Every game from ${leagues.length} leagues` : undefined}
        actions={liveTotal > 0 ? <Badge tone="red"><LiveDot /> {liveTotal} live now</Badge> : undefined}
      />
      <DateStrip strip={dayStrip(dates, pick.date, today)} pick={pick} link={d => link(d)} />
      <div className="mt-6 mb-4 flex flex-wrap items-end justify-between gap-3">
        <h2 className="font-display text-xl font-bold uppercase tracking-wide text-slate-900">
          {pick.date === today ? 'Today · ' : ''}{formatDay(pick.date, 'long')}
        </h2>
        <form method="get" action="/scores" className="flex items-center gap-2 text-sm">
          {want && <input type="hidden" name="league" value={want} />}
          <label htmlFor="jump" className="font-medium text-slate-600">Go to</label>
          <input id="jump" type="date" name="date" defaultValue={pick.date} className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
          <button type="submit" className="h-9 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-700 shadow-sm hover:bg-slate-50">Go</button>
        </form>
      </div>
      {day.length > 1 && (
        <PillLinks
          className="mb-6"
          items={[
            { href: link(pick.date, ''), label: 'All leagues', active: !want, count: day.reduce((n, d) => n + d.games.length, 0) },
            ...day.map(d => ({ href: link(pick.date, d.league.slug), label: d.league.abbreviation || d.league.name, active: want === d.league.slug, count: d.games.length })),
          ]}
        />
      )}
      {shown.length === 0 ? (
        <Empty
          icon={<CalendarDays />}
          title="No games on this day"
          action={pick.next || pick.prev ? (
            <div className="flex flex-wrap justify-center gap-4 text-sm">
              {pick.prev && <Link className="link" href={link(pick.prev)}>Previous games: {formatDay(pick.prev, 'short')}</Link>}
              {pick.next && <Link className="link" href={link(pick.next)}>Next games: {formatDay(pick.next, 'short')}</Link>}
            </div>
          ) : undefined}
        >
          {dates.length ? 'Pick another day above.' : 'Scores appear here once the leagues publish their schedules.'}
        </Empty>
      ) : (
        <div className="space-y-10">
          {shown.map(({ league, games }) => {
            const base = `/${league.slug}`;
            const live = games.filter(g => g.status === 'live').length;
            return (
              <section key={league.id} aria-labelledby={`league-${league.id}`}>
                <div className="mb-3 flex flex-wrap items-center gap-3">
                  <LeagueMark league={league} size={36} />
                  <h3 id={`league-${league.id}`} className="font-display text-xl font-extrabold uppercase tracking-wide text-slate-900">
                    <Link href={base} className="hover:underline">{league.name}</Link>
                  </h3>
                  {live > 0 && <Badge tone="red"><LiveDot /> {live} live</Badge>}
                  <Link href={href(base, `/scores?date=${pick.date}`)} className="ml-auto inline-flex items-center gap-1 text-sm font-semibold text-brand hover:underline">
                    League scoreboard <ArrowRight className="size-3.5" aria-hidden />
                  </Link>
                </div>
                <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {games.map(g => (
                    <ScoreCard
                      key={g.id}
                      g={g}
                      gameHref={href(base, `/games/${g.id}`)}
                      watchHref={href(base, `/games/${g.id}#video`)}
                      regulation={league.rules.periods.count}
                    />
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </main>
  );
}
