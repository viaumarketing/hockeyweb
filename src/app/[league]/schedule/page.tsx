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
import { MONTHS_LONG, todayIn } from '@/lib/dates';
import { scheduleFor, seasonTeamList, type GameType } from '@/lib/hockey/queries';
import { href, listSeasons, pickSeason } from '@/lib/leagues';
import { monthsOf } from '@/lib/site/days';
import { one, siteOr404 } from '@/lib/site/params';
import { findTeam } from '@/lib/site/teams';

const TYPE_LABEL: Record<string, string> = { regular: 'Regular season', playoff: 'Playoffs', exhibition: 'Exhibition' };
const monthName = (m: string) => `${MONTHS_LONG[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

export async function generateMetadata({ params, searchParams }: PageProps<'/[league]/schedule'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const team = await findTeam(site.league.id, one((await searchParams).team));
  return {
    title: team ? `${team.city} ${team.name} schedule` : 'Schedule & results',
    description: `Every ${team ? `${team.city} ${team.name}` : site.league.name} game this season: dates, times, arenas and results.`,
  };
}

export default async function SchedulePage({ params, searchParams }: PageProps<'/[league]/schedule'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  if (site.teamId) return <TeamSiteSchedule site={site} sp={sp} />;
  const { league } = site;
  const [seasons, season] = await Promise.all([listSeasons(league.id), pickSeason(league.id, sp.season)]);
  const today = todayIn(league.timezone);
  const regulation = league.rules.periods.count;
  const header = (
    <PageHeader
      title="Schedule"
      actions={<PillLinks items={[{ href: href(site, '/scores'), label: 'Scoreboard' }, { href: href(site, '/schedule'), label: 'Schedule', active: true }]} />}
    />
  );
  if (!season) {
    return (
      <Page>
        {header}
        <Empty icon={<CalendarDays />} title="No season yet">The schedule appears here once the league sets up its season.</Empty>
      </Page>
    );
  }

  const [teams, all, team] = await Promise.all([
    seasonTeamList(league.id, season.id),
    scheduleFor(league, season.id),
    findTeam(league.id, one(sp.team)),
  ]);
  const types = (['regular', 'playoff', 'exhibition'] as const).filter(t => all.some(g => g.gameType === t));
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

  return (
    <Page>
      {live && <LiveRefresh topics={[`league:${league.id}`]} fallbackSec={60} />}
      {header}
      <div className="card mb-6 flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between">
        <FilterForm action={href(site, '/schedule')}>
          <SeasonSelect seasons={seasons} value={season.id} />
          <AutoSelect key={`t${team?.id ?? ''}`} label="Team" name="team" defaultValue={team?.slug ?? ''}>
            <option value="">All teams</option>
            {teams.map(t => <option key={t.id} value={t.slug}>{t.city} {t.name}</option>)}
          </AutoSelect>
          {types.length > 1 && (
            <AutoSelect key={`y${type ?? ''}`} label="Games" name="type" defaultValue={type ?? ''}>
              <option value="">All games</option>
              {types.map(t => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
            </AutoSelect>
          )}
          {month && <input type="hidden" name="month" value={month} />}
        </FilterForm>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          {host && (
            <a href={`webcal://${host}${icsPath}`} className="inline-flex items-center gap-1.5 font-semibold text-brand hover:underline">
              <CalendarPlus className="size-4" aria-hidden /> Subscribe{team ? ` to ${team.name}` : ''}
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
        <nav aria-label="Months" className="mb-4 flex items-center gap-2">
          <a
            href={mi > 0 ? monthLink(months[mi - 1]) : undefined}
            aria-disabled={mi <= 0}
            aria-label="Previous month"
            className={cx('flex size-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 hover:bg-slate-50', mi <= 0 && 'pointer-events-none opacity-40')}
          >
            <ChevronLeft className="size-4" aria-hidden />
          </a>
          <PillLinks
            className="no-scrollbar min-w-0 flex-1 !flex-nowrap overflow-x-auto"
            items={[...months.map(m => ({ href: monthLink(m), label: monthName(m), active: m === month })), { href: monthLink('all'), label: 'Full season', active: !month }]}
          />
          <a
            href={mi >= 0 && mi < months.length - 1 ? monthLink(months[mi + 1]) : undefined}
            aria-disabled={mi < 0 || mi >= months.length - 1}
            aria-label="Next month"
            className={cx('flex size-9 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-600 hover:bg-slate-50', (mi < 0 || mi >= months.length - 1) && 'pointer-events-none opacity-40')}
          >
            <ChevronRight className="size-4" aria-hidden />
          </a>
        </nav>
      )}
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3 text-sm text-slate-500">
        <p>
          {list.length} {list.length === 1 ? 'game' : 'games'}
          {team ? ` for the ${team.city} ${team.name}` : ''}{month ? ` in ${monthName(month)}` : ''}{type ? ` · ${TYPE_LABEL[type]}` : ''} · {season.name}
        </p>
        {nextDay && days[0]?.date !== nextDay && <a href={`#next`} className="link">Jump to {nextDay === today ? 'today' : 'next games'}</a>}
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
        <Empty icon={<CalendarDays />} title="No games match" action={<a className="link text-sm" href={href(site, `/schedule${qs({ season: filters.season, month: 'all' })}`)}>Show the whole schedule</a>}>
          Try another team, month or game type.
        </Empty>
      )}
    </Page>
  );
}
