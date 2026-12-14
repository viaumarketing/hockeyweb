// A league's scoreboard for a day (?date=): live games first, then what's still to come, then
// the finals, with goal scorers, shots and stars. Moves between the days that have games.
import type { Metadata } from 'next';
import Link from 'next/link';
import { CalendarDays } from 'lucide-react';
import { LiveRefresh } from '@/components/live/LiveRefresh';
import { DateStrip } from '@/components/site/DateStrip';
import { ScoreCard } from '@/components/site/ScoreCard';
import { Page } from '@/components/site/Section';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { todayIn } from '@/lib/dates';
import { siteDay } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { href } from '@/lib/leagues';
import { dayStrip, pickDay } from '@/lib/site/days';
import { dayParam, siteOr404 } from '@/lib/site/params';
import { dayGames, leagueGameDates } from '@/lib/site/scores';

export async function generateMetadata({ params, searchParams }: PageProps<'/[league]/scores'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const date = dayParam((await searchParams).date);
  const t = await siteT(site.league);
  return {
    title: date ? `${t('Scores')} · ${siteDay(t.locale, date, 'medium')}` : t('Scores'),
    description: t('Live scores and results from the {league}.', { league: site.league.name }),
  };
}

const ORDER: Record<string, number> = { live: 0, scheduled: 1, final: 2 };

export default async function ScoresPage({ params, searchParams }: PageProps<'/[league]/scores'>) {
  const site = await siteOr404((await params).league);
  const { league } = site;
  const t = await siteT(league);
  const l = t.locale;
  const today = todayIn(league.timezone);
  const dates = await leagueGameDates(league.id);
  const pick = pickDay(dates, dayParam((await searchParams).date), today);
  const list = (await dayGames(league, pick.date)).sort((a, b) => (ORDER[a.status] ?? 3) - (ORDER[b.status] ?? 3));
  const regulation = league.rules.periods.count;
  const link = (d: string) => href(site, `/scores?date=${d}`);
  const live = list.filter(g => g.status === 'live');
  const watching = live.length > 0 || (pick.date === today && list.some(g => g.status === 'scheduled'));
  const card = (g: (typeof list)[number]) => (
    <ScoreCard key={g.id} g={g} gameHref={href(site, `/games/${g.id}`)} watchHref={href(site, `/games/${g.id}#video`)} regulation={regulation} />
  );

  return (
    <Page>
      {watching && <LiveRefresh topics={[`league:${league.id}`]} fallbackSec={live.length ? 30 : 120} />}
      <PageHeader
        title={t('Scores')}
        actions={<PillLinks items={[{ href: href(site, '/scores'), label: t('Scoreboard'), active: true }, { href: href(site, '/schedule'), label: t('Schedule') }]} />}
      />
      <DateStrip strip={dayStrip(dates, pick.date, today)} pick={pick} link={link} />
      <div className="mt-6 mb-3 flex flex-wrap items-end justify-between gap-3">
        <h2 className="font-display text-xl font-bold uppercase tracking-wide text-slate-900">
          {pick.date === today ? `${t('Today')} · ` : ''}{siteDay(l, pick.date, 'long')}
        </h2>
        <form method="get" action={href(site, '/scores')} className="flex items-center gap-2 text-sm">
          <label htmlFor="jump" className="font-medium text-slate-600">{t('Go to')}</label>
          <input id="jump" type="date" name="date" defaultValue={pick.date} className="h-9 rounded-lg border border-slate-300 bg-white px-2.5 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
          <button type="submit" className="h-9 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-700 shadow-sm hover:bg-slate-50">{t('Go')}</button>
        </form>
      </div>
      {list.length === 0 ? (
        <Empty
          icon={<CalendarDays />}
          title={t('No games on this day')}
          action={pick.next || pick.prev ? (
            <div className="flex flex-wrap justify-center gap-4 text-sm">
              {pick.prev && <Link className="link" href={link(pick.prev)}>{t('Previous games: {day}', { day: siteDay(l, pick.prev, 'short') })}</Link>}
              {pick.next && <Link className="link" href={link(pick.next)}>{t('Next games: {day}', { day: siteDay(l, pick.next, 'short') })}</Link>}
            </div>
          ) : undefined}
        >
          {dates.length ? t('Pick another day above.') : t('The schedule appears here once the league publishes it.')}
        </Empty>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">{list.map(card)}</div>
      )}
    </Page>
  );
}
