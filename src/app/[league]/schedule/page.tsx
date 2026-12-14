// A season's schedule and results, day by day, filtered by team, month and game type, with a
// calendar feed to subscribe to and a CSV download.
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { LiveRefresh } from '@/components/live/LiveRefresh';
import { AutoSelect } from '@/components/site/AutoSelect';
import { FilterForm, qs } from '@/components/site/Filters';
import { groupByDay, ScheduleDay } from '@/components/site/ScheduleList';
import { SeasonSelect } from '@/components/site/SeasonSelect';
import { Page } from '@/components/site/Section';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { TeamSiteSchedule } from '@/components/site/teamsite/TeamSitePages';
import { cx } from '@/lib/cx';
import { todayIn } from '@/lib/dates';
import { monthOf } from '@/lib/i18n/format';
import { siteT } from '@/lib/i18n/server';
import { scheduleFor, seasonTeamList, type GameType } from '@/lib/hockey/queries';
import { href, listSeasons, pickSeason } from '@/lib/leagues';
import { monthsOf } from '@/lib/site/days';
import { one, siteOr404 } from '@/lib/site/params';
import { findTeam } from '@/lib/site/teams';

const TYPE_LABEL: Record<string, string> = { regular: 'Regular season', playoff: 'Playoffs', exhibition: 'Exhibition' };

export async function generateMetadata({ params, searchParams }: PageProps<'/[league]/schedule'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const team = await findTeam(site.league.id, one((await searchParams).team));
  const t = await siteT(site.league);
  const name = team ? `${team.city} ${team.name}`.trim() : site.league.name;
  return {
    title: team ? t('{team} schedule', { team: name }) : t('Schedule & results'),
    description: t('Every {name} game this season: dates, times, arenas and results.', { name }),
  };
}

export default async function SchedulePage({ params, searchParams }: PageProps<'/[league]/schedule'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  if (site.teamId) return <TeamSiteSchedule site={site} sp={sp} />;
  const { league } = site;
  const t = await siteT(league);
  const l = t.locale;
  const monthName = (m: string) => monthOf(l, m);
  const [seasons, season] = await Promise.all([listSeasons(league.id), pickSeason(league.id, sp.season)]);
  const today = todayIn(league.timezone);
  const regulation = league.rules.periods.count;
  const header = (
    <PageHeader
      title={t('Schedule')}
      actions={<PillLinks items={[{ href: href(site, '/scores'), label: t('Scoreboard') }, { href: href(site, '/schedule'), label: t('Schedule'), active: true }]} />}
    />
  );
  if (!season) {
    return (
      <Page>
        {header}
        <Empty icon={<CalendarDays />} title={t('No season yet')}>{t('The schedule appears here once the league sets up its season.')}</Empty>
      </Page>
    );
  }

  const [teams, all, team] = await Promise.all([
    seasonTeamList(league.id, season.id),
    scheduleFor(league, season.id),
    findTeam(league.id, one(sp.team)),
  ]);
  const types = (['regular', 'playoff', 'exhibition'] as const).filter(x => all.some(g => g.gameType === x));
  const type = (types as readonly string[]).includes(one(sp.type)) ? (one(sp.type) as GameType) : null;
  const filtered = await scheduleFor(league, season.id, { teamId: team?.id, gameType: type ?? undefined });
  const months = monthsOf(filtered.map(g => g.date));
  // a month (?month=2026-12), the whole season (?month=all), or by default the month of the next
  // games (the last month once the season is over)
  const asked = one(sp.month);
  const upcoming = filtered.find(g => g.date >= today)?.date.slice(0, 7);
  const month = asked === 'all' ? null : months.includes(asked) ? asked : (upcoming ?? months[months.length - 1] ?? null);
  const list = month ? filtered.filter(g => g.date.startsWith(month)) : filtered;
  const days = groupByDay(list);
  // the first day from today on, to jump to
  const nextDay = days.find(d => d.date >= today)?.date ?? null;
  const seasonParam = season.isCurrent ? null : season.id;
  const filters = { season: seasonParam, team: team?.slug ?? null, type };
  const monthLink = (m: string) => href(site, `/schedule${qs({ ...filters, month: m })}`);
  const mi = month ? months.indexOf(month) : -1;
  const host = (await headers()).get('host');
  const icsPath = `/api/v2/leagues/${league.slug}/calendar.ics${qs({ team: team?.slug ?? null })}`;
  const csvPath = `/api/v2/leagues/${league.slug}/schedule${qs({ season: season.id, team: team?.slug ?? null, type, month, format: 'csv' })}`;
  const live = list.some(g => g.status === 'live');
  const games = t.n(list.length, '{n} game|count', '{n} games|count');
  const teamName = team ? `${team.city} ${team.name}`.trim() : '';
  const counted = team && month ? t('{games} for the {team} in {month}', { games, team: teamName, month: monthName(month) })
    : team ? t('{games} for the {team}', { games, team: teamName })
    : month ? t('{games} in {month}', { games, month: monthName(month) })
    : games;

  return (
    <Page>
      {live && <LiveRefresh topics={[`league:${league.id}`]} fallbackSec={60} />}
      {header}
      <div className="card mb-6 flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between">
        <FilterForm action={href(site, '/schedule')}>
          <SeasonSelect seasons={seasons} value={season.id} />
          <AutoSelect key={`t${team?.id ?? ''}`} label={t('Team')} name="team" defaultValue={team?.slug ?? ''}>
            <option value="">{t('All teams')}</option>
            {teams.map(tm => <option key={tm.id} value={tm.slug}>{tm.city} {tm.name}</option>)}
          </AutoSelect>
          {types.length > 1 && (
            <AutoSelect key={`y${type ?? ''}`} label={t('Games')} name="type" defaultValue={type ?? ''}>
              <option value="">{t('All games')}</option>
              {types.map(x => <option key={x} value={x}>{t(TYPE_LABEL[x])}</option>)}
            </AutoSelect>
          )}
          {month && <input type="hidden" name="month" value={month} />}
        </FilterForm>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          {host && (
            <a href={`webcal://${host}${icsPath}`} className="inline-flex items-center gap-1.5 font-semibold text-brand hover:underline">
              <CalendarPlus className="size-4" aria-hidden /> {team ? t('Subscribe to the {team}', { team: team.name }) : t('Subscribe')}
            </a>
          )}
          <a href={icsPath} className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-slate-900 hover:underline">
            <CalendarDays className="size-4" aria-hidden /> .ics
          </a>
          <a href={csvPath} className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-slate-900 hover:underline">
            <Download className="size-4" aria-hidden /> CSV
          </a>
        </div>
      </div>

      {months.length > 1 && (
        <nav aria-label={t('Months')} className="mb-4 flex items-center gap-2">
          <a
            href={mi > 0 ? monthLink(months[mi - 1]) : undefined}
            aria-disabled={mi <= 0}
            aria-label={t('Previous month')}
            className={cx('flex size-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 hover:bg-slate-50', mi <= 0 && 'pointer-events-none opacity-40')}
          >
            <ChevronLeft className="size-4" aria-hidden />
          </a>
          <PillLinks
            className="no-scrollbar min-w-0 flex-1 !flex-nowrap overflow-x-auto"
            items={[...months.map(m => ({ href: monthLink(m), label: monthName(m), active: m === month })), { href: monthLink('all'), label: t('Full season'), active: !month }]}
          />
          <a
            href={mi >= 0 && mi < months.length - 1 ? monthLink(months[mi + 1]) : undefined}
            aria-disabled={mi < 0 || mi >= months.length - 1}
            aria-label={t('Next month')}
            className={cx('flex size-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 hover:bg-slate-50', (mi < 0 || mi >= months.length - 1) && 'pointer-events-none opacity-40')}
          >
            <ChevronRight className="size-4" aria-hidden />
          </a>
        </nav>
      )}
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3 text-sm text-slate-500">
        <p>
          {counted}{type ? ` · ${t(TYPE_LABEL[type])}` : ''} · {season.name}
        </p>
        {nextDay && days[0]?.date !== nextDay && <a href={`#next`} className="link">{nextDay === today ? t('Jump to today') : t('Jump to the next games')}</a>}
      </div>
      {days.length ? (
        <div className="space-y-4">
          {days.map(d => (
            <ScheduleDay
              key={d.date}
              id={d.date === nextDay ? 'next' : undefined}
              date={d.date}
              games={d.games}
              today={today}
              regulation={regulation}
              gameHref={id => href(site, `/games/${id}`)}
              teamHref={slug => href(site, `/teams/${slug}`)}
            />
          ))}
        </div>
      ) : (
        <Empty icon={<CalendarDays />} title={t('No games match')} action={<a className="link text-sm" href={href(site, `/schedule${qs({ season: filters.season, month: 'all' })}`)}>{t('Show the whole schedule')}</a>}>
          {t('Try another team, month or game type.')}
        </Empty>
      )}
    </Page>
  );
}
