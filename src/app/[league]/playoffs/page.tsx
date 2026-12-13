// The playoffs: the bracket, round by round, with each series' wins and games. Before they start:
// the playoff picture (who's in if the season ended today, the first-round matchups, the race).
import type { Metadata } from 'next';
import Link from 'next/link';
import { Trophy } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { LiveRefresh } from '@/components/live/LiveRefresh';
import { FilterForm } from '@/components/site/Filters';
import { SeasonSelect } from '@/components/site/SeasonSelect';
import { Page, SectionTitle } from '@/components/site/Section';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { cx } from '@/lib/cx';
import { formatDay, formatTime } from '@/lib/dates';
import { describeFormat, firstRound, normalizeFormat, planPlayoffs, type Seeded } from '@/lib/hockey/playoffs';
import { playoffBracket, standingsFor, type TeamLite } from '@/lib/hockey/queries';
import { href, listSeasons, pickSeason, type Site } from '@/lib/leagues';
import { siteOr404 } from '@/lib/site/params';
import { chasing, championOf, seriesStatus, type Series } from '@/lib/site/playoffs';
import { plural } from '@/lib/text';

export async function generateMetadata({ params }: PageProps<'/[league]/playoffs'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  return { title: 'Playoffs', description: `The ${site.league.name} playoffs: the bracket, every series and the race for a spot.` };
}

const gameWhen = (g: { date: string; time: string | null }) => `${formatDay(g.date, 'short')}${g.time ? `, ${formatTime(g.time)}` : ''}`;

function SeriesCard({ site, s }: { site: Site; s: Series }) {
  const live = s.games.find(g => g.status === 'live');
  const next = live ?? s.games.find(g => g.status === 'scheduled') ?? s.games.findLast(g => g.status === 'final');
  const line = (t: TeamLite | null) => {
    if (!t) return <div className="flex h-10 items-center px-3 text-sm italic text-slate-400">To be decided</div>;
    const won = s.winnerTeamId === t.id;
    return (
      <div className={cx('flex h-10 items-center gap-2 px-3', s.winnerTeamId && !won && 'opacity-50')}>
        <TeamLogo team={t} size={22} />
        <Link href={href(site, `/teams/${t.slug}`)} className={cx('min-w-0 flex-1 truncate text-sm hover:underline', won ? 'font-bold text-slate-900' : 'font-medium text-slate-800')}>
          {t.city} {t.name}
        </Link>
        <span className="score text-xl text-slate-900">{s.wins[t.id] ?? 0}</span>
      </div>
    );
  };
  return (
    <div className={cx('w-64 overflow-hidden rounded-xl border bg-white shadow-card', live ? 'border-live/50 ring-1 ring-live/25' : 'border-slate-200')}>
      <div className="divide-y divide-slate-100">
        {line(s.high)}
        {line(s.low)}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-3 py-1.5 text-xs" aria-live={live ? 'polite' : undefined}>
        <span className={cx('font-semibold', live ? 'text-live' : 'text-slate-600')}>{live ? 'Live now' : seriesStatus(s, gameWhen)}</span>
        {next && (
          <Link href={href(site, `/games/${next.id}`)} className="shrink-0 font-semibold text-brand hover:underline">
            {live ? 'Game centre' : next.status === 'final' ? 'Last game' : 'Next game'}
          </Link>
        )}
      </div>
    </div>
  );
}

function SeedLine({ site, x }: { site: Site; x: Seeded | null }) {
  if (!x) return <div className="px-4 py-2.5 text-sm italic text-slate-400">Bye to the next round</div>;
  return (
    <div className="flex items-center gap-2.5 px-4 py-2.5">
      <span className="w-4 text-right text-xs font-bold tabular-nums text-slate-400">{x.seed}</span>
      <TeamLogo team={x.team} size={22} />
      <Link href={href(site, `/teams/${x.team.slug}`)} className="min-w-0 flex-1 truncate text-sm font-medium text-slate-900 hover:underline">{x.team.city} {x.team.name}</Link>
      <span className="text-xs tabular-nums text-slate-500">{x.row.pts} pts</span>
    </div>
  );
}

export default async function PlayoffsPage({ params, searchParams }: PageProps<'/[league]/playoffs'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  const { league } = site;
  const [seasons, season] = await Promise.all([listSeasons(league.id), pickSeason(league.id, sp.season)]);
  const header = (
    <PageHeader
      title="Playoffs"
      subtitle={season?.name}
      actions={season && seasons.length > 1 ? <FilterForm action={href(site, '/playoffs')}><SeasonSelect seasons={seasons} value={season.id} /></FilterForm> : undefined}
    />
  );
  if (!season) {
    return <Page>{header}<Empty icon={<Trophy />} title="No season yet">The playoffs appear here once the league has a season.</Empty></Page>;
  }
  const [rounds, sd] = await Promise.all([playoffBracket(league, season.id), standingsFor(league, season.id)]);
  const format = normalizeFormat(season.playoffFormat);

  if (rounds.length) {
    const live = rounds.some(r => (r.series as Series[]).some(s => s.games.some(g => g.status === 'live')));
    const champion = championOf(rounds);
    return (
      <Page>
        {live && <LiveRefresh topics={[`league:${league.id}`]} fallbackSec={60} />}
        {header}
        {champion && (
          <div className="mb-6 flex items-center gap-4 rounded-card bg-brand p-5 text-brand-contrast shadow-card">
            <Trophy className="size-8 shrink-0 text-accent" aria-hidden />
            <TeamLogo team={champion} size={44} />
            <div>
              <p className="text-xs font-bold uppercase tracking-widest opacity-75">{season.name} champions</p>
              <p className="font-display text-2xl font-extrabold uppercase">{champion.city} {champion.name}</p>
            </div>
          </div>
        )}
        <div className="no-scrollbar -mx-4 overflow-x-auto px-4 pb-4 sm:-mx-6 sm:px-6">
          <ol className="flex min-w-max gap-8">
            {rounds.map(r => {
              const list = r.series as Series[];
              return (
                <li key={r.round} className="flex flex-col">
                  <h2 className="mb-3 font-display text-lg font-bold uppercase tracking-wide text-slate-900">
                    {r.name}
                    {list[0]?.bestOf && <span className="ml-2 text-xs font-semibold normal-case tracking-normal text-slate-500">best of {list[0].bestOf}</span>}
                  </h2>
                  <ul className="flex flex-1 flex-col justify-around gap-4">
                    {list.map((s, i) => (
                      <li key={s.id ?? i}>
                        {s.group && list[i - 1]?.group !== s.group && <p className="eyebrow mb-1.5">{s.group}</p>}
                        <SeriesCard site={site} s={s} />
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ol>
        </div>
        <p className="mt-4 text-sm text-slate-500">{describeFormat(format)}.</p>
      </Page>
    );
  }

  // no playoff games yet: the picture if the regular season ended today
  const plan = planPlayoffs(sd, format);
  const matchups = firstRound(plan);
  const race = chasing(plan);
  const played = sd.rows.some(r => r.gp > 0);
  return (
    <Page>
      {header}
      {!played || !plan.groups.length ? (
        <Empty icon={<Trophy />} title="The race starts with the first game">
          {describeFormat(format)}. The playoff picture appears here once games are played.
        </Empty>
      ) : (
        <div className="space-y-8">
          <div className="rounded-card border border-slate-200 bg-white p-5 shadow-card">
            <p className="eyebrow">The playoff picture</p>
            <p className="mt-1 text-slate-700">
              If the regular season ended today. {describeFormat(format)}.
              {plan.rounds.length > 0 && <> {plan.rounds.map(r => `${r.name} (best of ${r.bestOf})`).join(', then ')}.</>}
            </p>
          </div>
          <section aria-labelledby="matchups">
            <SectionTitle id="matchups" title={plan.rounds[0]?.name || 'First round'} />
            <div className={cx('grid gap-4 sm:grid-cols-2', matchups.length >= 4 ? 'lg:grid-cols-4' : matchups.length === 3 && 'lg:grid-cols-3')}>
              {matchups.map(m => (
                <Card key={m.slot} className="divide-y divide-slate-100 overflow-hidden">
                  {m.group && <p className="eyebrow px-4 py-2">{m.group}</p>}
                  <SeedLine site={site} x={m.high} />
                  <SeedLine site={site} x={m.low} />
                </Card>
              ))}
            </div>
          </section>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title="In a playoff spot" subtitle={plural(plan.groups.reduce((n, g) => n + g.teams.length, 0), 'team')} />
              <ul className="divide-y divide-slate-100">
                {plan.groups.flatMap(g => g.teams).sort((a, b) => a.rank - b.rank).map(x => (
                  <li key={x.team.id} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                    <TeamLogo team={x.team} size={22} />
                    <Link href={href(site, `/teams/${x.team.slug}`)} className="min-w-0 flex-1 truncate font-medium text-slate-900 hover:underline">{x.team.city} {x.team.name}</Link>
                    <span className="hidden text-slate-500 sm:inline">{x.how}</span>
                    <span className="w-14 text-right font-semibold tabular-nums text-slate-900">{x.row.pts} pts</span>
                  </li>
                ))}
              </ul>
            </Card>
            {race.length > 0 && (
              <Card>
                <CardHeader title="Chasing" subtitle="Points back of the nearest spot" />
                <ul className="divide-y divide-slate-100">
                  {race.map(c => (
                    <li key={c.team.id} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                      <TeamLogo team={c.team} size={22} />
                      <Link href={href(site, `/teams/${c.team.slug}`)} className="min-w-0 flex-1 truncate font-medium text-slate-900 hover:underline">{c.team.city} {c.team.name}</Link>
                      <span className="text-right text-slate-500">
                        <span className="font-semibold text-slate-900">{c.behind ? `${c.behind} back` : 'Level'}</span>
                        <span className="hidden sm:inline">{c.behind ? ' of ' : ' with '}{c.spot}</span>
                        {c.inHand > 0 && <span className="block text-xs">{plural(c.inHand, 'game')} in hand</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </div>
        </div>
      )}
    </Page>
  );
}
