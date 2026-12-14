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
import { firstRound, normalizeFormat, planPlayoffs, type Seeded } from '@/lib/hockey/playoffs';
import type { Translator } from '@/lib/i18n';
import { siteDay, siteTime } from '@/lib/i18n/format';
import { playoffFormatText, roundText, spotText } from '@/lib/i18n/hockey';
import { siteT } from '@/lib/i18n/server';
import { playoffBracket, standingsFor, type ScheduleGame, type TeamLite } from '@/lib/hockey/queries';
import { href, listSeasons, pickSeason, type Site } from '@/lib/leagues';
import { siteOr404 } from '@/lib/site/params';
import { chasing, championOf, seriesStatus, type Series } from '@/lib/site/playoffs';

export async function generateMetadata({ params }: PageProps<'/[league]/playoffs'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  return { title: t('Playoffs'), description: t('The {league} playoffs: the bracket, every series and the race for a spot.', { league: site.league.name }) };
}

const gameWhen = (t: Translator) => (g: { date: string; time: string | null }) => {
  const day = siteDay(t.locale, g.date, 'short');
  return g.time ? t('{day}, {time}', { day, time: siteTime(t.locale, g.time) }) : day;
};

/** seriesStatus (src/lib/site/playoffs.ts) in the site's language. */
function statusText(t: Translator, s: Series, when: (g: ScheduleGame) => string): string {
  if (t.locale === 'en') return seriesStatus(s, when);
  if (!s.high || !s.low) return s.high || s.low ? t('Bye|series') : t('To be decided');
  const h = s.wins[s.high.id] ?? 0;
  const l = s.wins[s.low.id] ?? 0;
  const score = `${Math.max(h, l)}-${Math.min(h, l)}`;
  const label = (x: TeamLite) => x.abbr || x.name;
  if (s.winnerTeamId) return t('{team} wins {score}|series', { team: label(s.winnerTeamId === s.high.id ? s.high : s.low), score });
  if (!h && !l) {
    const first = s.games.find(g => g.status === 'scheduled');
    return first ? t('Game 1 · {when}', { when: when(first) }) : t('Not started|series');
  }
  if (h === l) return t('Series tied {score}', { score });
  return t('{team} leads {score}|series', { team: label(h > l ? s.high : s.low), score });
}

function SeriesCard({ site, s, t }: { site: Site; s: Series; t: Translator }) {
  const live = s.games.find(g => g.status === 'live');
  const next = live ?? s.games.find(g => g.status === 'scheduled') ?? s.games.findLast(g => g.status === 'final');
  const line = (x: TeamLite | null) => {
    if (!x) return <div className="flex h-10 items-center px-3 text-sm italic text-slate-400">{t('To be decided')}</div>;
    const won = s.winnerTeamId === x.id;
    return (
      <div className={cx('flex h-10 items-center gap-2 px-3', s.winnerTeamId && !won && 'opacity-50')}>
        <TeamLogo team={x} size={22} />
        <Link href={href(site, `/teams/${x.slug}`)} className={cx('min-w-0 flex-1 truncate text-sm hover:underline', won ? 'font-bold text-slate-900' : 'font-medium text-slate-800')}>
          {x.city} {x.name}
        </Link>
        <span className="score text-xl text-slate-900">{s.wins[x.id] ?? 0}</span>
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
        <span className={cx('font-semibold', live ? 'text-live' : 'text-slate-600')}>{live ? t('Live now') : statusText(t, s, gameWhen(t))}</span>
        {next && (
          <Link href={href(site, `/games/${next.id}`)} className="shrink-0 font-semibold text-brand hover:underline">
            {live ? t('Game centre') : next.status === 'final' ? t('Last game') : t('Next game')}
          </Link>
        )}
      </div>
    </div>
  );
}

function SeedLine({ site, x, t }: { site: Site; x: Seeded | null; t: Translator }) {
  if (!x) return <div className="px-4 py-2.5 text-sm italic text-slate-400">{t('Bye to the next round')}</div>;
  return (
    <div className="flex items-center gap-2.5 px-4 py-2.5">
      <span className="w-4 text-right text-xs font-bold tabular-nums text-slate-400">{x.seed}</span>
      <TeamLogo team={x.team} size={22} />
      <Link href={href(site, `/teams/${x.team.slug}`)} className="min-w-0 flex-1 truncate text-sm font-medium text-slate-900 hover:underline">{x.team.city} {x.team.name}</Link>
      <span className="text-xs tabular-nums text-slate-500">{t('{n} pts', { n: x.row.pts })}</span>
    </div>
  );
}

export default async function PlayoffsPage({ params, searchParams }: PageProps<'/[league]/playoffs'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  const { league } = site;
  const t = await siteT(league);
  const [seasons, season] = await Promise.all([listSeasons(league.id), pickSeason(league.id, sp.season)]);
  const header = (
    <PageHeader
      title={t('Playoffs')}
      subtitle={season?.name}
      actions={season && seasons.length > 1 ? <FilterForm action={href(site, '/playoffs')}><SeasonSelect seasons={seasons} value={season.id} /></FilterForm> : undefined}
    />
  );
  if (!season) {
    return <Page>{header}<Empty icon={<Trophy />} title={t('No season yet')}>{t('The playoffs appear here once the league has a season.')}</Empty></Page>;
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
              <p className="text-xs font-bold uppercase tracking-widest opacity-75">{t('{season} champions', { season: season.name })}</p>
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
                    {roundText(t, r.name)}
                    {list[0]?.bestOf && <span className="ml-2 text-xs font-semibold normal-case tracking-normal text-slate-500">{t('best of {n}', { n: list[0].bestOf })}</span>}
                  </h2>
                  <ul className="flex flex-1 flex-col justify-around gap-4">
                    {list.map((s, i) => (
                      <li key={s.id ?? i}>
                        {s.group && list[i - 1]?.group !== s.group && <p className="eyebrow mb-1.5">{s.group}</p>}
                        <SeriesCard site={site} s={s} t={t} />
                      </li>
                    ))}
                  </ul>
                </li>
              );
            })}
          </ol>
        </div>
        <p className="mt-4 text-sm text-slate-500">{playoffFormatText(t, format)}.</p>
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
        <Empty icon={<Trophy />} title={t('The race starts with the first game')}>
          {playoffFormatText(t, format)}. {t('The playoff picture appears here once games are played.')}
        </Empty>
      ) : (
        <div className="space-y-8">
          <div className="rounded-card border border-slate-200 bg-white p-5 shadow-card">
            <p className="eyebrow">{t('The playoff picture')}</p>
            <p className="mt-1 text-slate-700">
              {t('If the regular season ended today.')} {playoffFormatText(t, format)}.
              {plan.rounds.length > 0 && <> {plan.rounds.map(r => t('{round} (best of {n})', { round: roundText(t, r.name), n: r.bestOf })).join(t(', then '))}.</>}
            </p>
          </div>
          <section aria-labelledby="matchups">
            <SectionTitle id="matchups" title={plan.rounds[0]?.name ? roundText(t, plan.rounds[0].name) : t('First round')} />
            <div className={cx('grid gap-4 sm:grid-cols-2', matchups.length >= 4 ? 'lg:grid-cols-4' : matchups.length === 3 && 'lg:grid-cols-3')}>
              {matchups.map(m => (
                <Card key={m.slot} className="divide-y divide-slate-100 overflow-hidden">
                  {m.group && <p className="eyebrow px-4 py-2">{m.group}</p>}
                  <SeedLine site={site} x={m.high} t={t} />
                  <SeedLine site={site} x={m.low} t={t} />
                </Card>
              ))}
            </div>
          </section>
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader title={t('In a playoff spot')} subtitle={t.n(plan.groups.reduce((n, g) => n + g.teams.length, 0), '{n} team', '{n} teams')} />
              <ul className="divide-y divide-slate-100">
                {plan.groups.flatMap(g => g.teams).sort((a, b) => a.rank - b.rank).map(x => (
                  <li key={x.team.id} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                    <TeamLogo team={x.team} size={22} />
                    <Link href={href(site, `/teams/${x.team.slug}`)} className="min-w-0 flex-1 truncate font-medium text-slate-900 hover:underline">{x.team.city} {x.team.name}</Link>
                    <span className="hidden text-slate-500 sm:inline">{spotText(t, x.how)}</span>
                    <span className="w-14 text-right font-semibold tabular-nums text-slate-900">{t('{n} pts', { n: x.row.pts })}</span>
                  </li>
                ))}
              </ul>
            </Card>
            {race.length > 0 && (
              <Card>
                <CardHeader title={t('Chasing')} subtitle={t('Points back of the nearest spot')} />
                <ul className="divide-y divide-slate-100">
                  {race.map(c => (
                    <li key={c.team.id} className="flex items-center gap-3 px-5 py-2.5 text-sm">
                      <TeamLogo team={c.team} size={22} />
                      <Link href={href(site, `/teams/${c.team.slug}`)} className="min-w-0 flex-1 truncate font-medium text-slate-900 hover:underline">{c.team.city} {c.team.name}</Link>
                      <span className="text-right text-slate-500">
                        <span className="font-semibold text-slate-900">{c.behind ? t.n(c.behind, '{n} back|one', '{n} back') : t('Level|points')}</span>
                        <span className="hidden sm:inline"> {c.behind ? t('of {spot}|chase', { spot: spotText(t, c.spot) }) : t('with {spot}|chase', { spot: spotText(t, c.spot) })}</span>
                        {c.inHand > 0 && <span className="block text-xs">{t.n(c.inHand, '{n} game in hand', '{n} games in hand')}</span>}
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
