// A season's statistics: skaters, goalies and teams, sorted on the server (?sort=&dir=), filtered
// by team and position, regular season or playoffs, in pages, with the leaders on top.
import type { Metadata } from 'next';
import Link from 'next/link';
import { BarChart3, ChevronLeft, ChevronRight, Download, Trophy } from 'lucide-react';
import { AutoSelect } from '@/components/site/AutoSelect';
import { FilterForm, qs } from '@/components/site/Filters';
import { LeaderList, type LeaderEntry } from '@/components/site/Leaders';
import { PlayerCell, TeamCell } from '@/components/site/People';
import { SeasonSelect } from '@/components/site/SeasonSelect';
import { Page } from '@/components/site/Section';
import { StatTable } from '@/components/site/StatTable';
import { Card } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { TabLinks } from '@/components/ui/Tabs';
import { TeamSiteStats } from '@/components/site/teamsite/TeamSitePages';
import { cx } from '@/lib/cx';
import { fixed, pct } from '@/lib/hockey/format';
import { statShown } from '@/lib/hockey/stat-catalog';
import { goalieStatsFor, leadersFor, seasonTeamList, skaterStatsFor, teamStatsFor } from '@/lib/hockey/queries';
import { num } from '@/lib/i18n';
import { siteT } from '@/lib/i18n/server';
import { href, listSeasons, pickSeason } from '@/lib/leagues';
import { leagueFeatures } from '@/lib/leagues/features';
import { intParam, one, siteOr404, typeParam } from '@/lib/site/params';
import type { SortDir } from '@/lib/site/stat-columns';
import { goalieTable, skaterTable, teamTable } from '@/lib/site/stat-tables';
import { findTeam } from '@/lib/site/teams';

const PER_PAGE = 50;
const TABS = [['skaters', 'Skaters'], ['goalies', 'Goalies'], ['teams', 'Teams']] as const;
type Tab = (typeof TABS)[number][0];

export async function generateMetadata({ params, searchParams }: PageProps<'/[league]/stats'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const tab = one((await searchParams).tab);
  const t = await siteT(site.league);
  const what = tab === 'goalies' ? t('Goalie stats') : tab === 'teams' ? t('Team stats') : t('Player stats');
  return { title: what, description: t('{what} of the {league}: scoring leaders, goaltending and team numbers.', { what, league: site.league.name }) };
}

export default async function StatsPage({ params, searchParams }: PageProps<'/[league]/stats'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  if (site.teamId) return <TeamSiteStats site={site} sp={sp} />;
  const { league } = site;
  const t = await siteT(league);
  const l = t.locale;
  const stats = league.rules.playerStats;
  const [seasons, season] = await Promise.all([listSeasons(league.id), pickSeason(league.id, sp.season)]);
  if (!season) {
    return (
      <Page>
        <PageHeader title={t('Stats')} />
        <Empty icon={<BarChart3 />} title={t('No season yet')}>{t('Stats appear here once the league’s season starts.')}</Empty>
      </Page>
    );
  }
  const tabParam = one(sp.tab);
  const tab: Tab = TABS.some(([k]) => k === tabParam) ? (tabParam as Tab) : 'skaters';
  const features = await leagueFeatures(league.id, season.id);
  const type = features.hasPlayoffs ? typeParam(sp.type) : 'regular';
  const team = tab === 'teams' ? null : await findTeam(league.id, one(sp.team));
  const pos = tab === 'skaters' && ['F', 'D'].includes(one(sp.pos)) ? one(sp.pos) : null;
  const rookies = tab !== 'teams' && one(sp.rookies) === '1' ? '1' : null;
  const dir: SortDir | null = one(sp.dir) === 'asc' ? 'asc' : one(sp.dir) === 'desc' ? 'desc' : null;
  const sortKey = one(sp.sort) || null;
  const seasonParam = season.isCurrent ? null : season.id;
  const state = { season: seasonParam, tab: tab === 'skaters' ? null : tab, type: type === 'regular' ? null : type, team: team?.slug ?? null, pos, rookies };
  const link = (extra: Record<string, string | number | null>) => href(site, `/stats${qs({ ...state, ...extra })}`);
  const playerHref = (id: number) => href(site, `/players/${id}`);
  const teamHref = (slug: string) => href(site, `/teams/${slug}`);

  const [teams, skAll, gAll, tAll, leaders] = await Promise.all([
    seasonTeamList(league.id, season.id),
    tab === 'skaters' ? skaterStatsFor(league, season.id, type) : [],
    tab === 'goalies' ? goalieStatsFor(league, season.id, type) : [],
    tab === 'teams' ? teamStatsFor(league, season.id, type) : [],
    tab !== 'teams' ? leadersFor(league, season.id, 5, type) : null,
  ]);

  let table: React.ReactNode;
  let count = 0;
  let pages = 1;
  const page = intParam(sp.page, 1, 1, 10_000);
  const sortProps = (key: string | null, d: SortDir) => ({ key, dir: d, link: (k: string, nd: SortDir) => link({ sort: k, dir: nd, page: null }) });

  if (tab === 'skaters') {
    const { rows, cols, key, dir: d } = skaterTable(skAll, { teamId: team?.id, pos, rookies: !!rookies, sort: sortKey, dir, shown: stats.skater });
    count = rows.length;
    pages = Math.max(1, Math.ceil(count / PER_PAGE));
    const at = Math.min(page, pages);
    table = (
      <StatTable
        rows={rows.slice((at - 1) * PER_PAGE, at * PER_PAGE)}
        columns={cols}
        rowKey={r => `${r.playerId}:${r.teamId}`}
        caption={t('Skater stats, {season}', { season: season.name })}
        rankFrom={(at - 1) * PER_PAGE + 1}
        sort={sortProps(key, d)}
        first={{ label: t('Player'), className: 'min-w-48', cell: r => <PlayerCell player={r.player} href={playerHref(r.playerId)} letter={r.letter} rookie={r.rookie} /> }}
        extra={[
          { label: t('Team'), cell: r => <TeamCell team={r.team} href={teamHref(r.team.slug)} short size={20} /> },
          { label: t('Pos'), cell: r => (r.position ? t(`${r.position}|position`) : '') },
        ]}
      />
    );
  } else if (tab === 'goalies') {
    const { rows, cols, key, dir: d } = goalieTable(gAll, { teamId: team?.id, rookies: !!rookies, sort: sortKey, dir, shown: stats.goalie });
    count = rows.length;
    pages = Math.max(1, Math.ceil(count / PER_PAGE));
    const at = Math.min(page, pages);
    table = (
      <StatTable
        rows={rows.slice((at - 1) * PER_PAGE, at * PER_PAGE)}
        columns={cols}
        rowKey={r => `${r.playerId}:${r.teamId}`}
        caption={t('Goalie stats, {season}', { season: season.name })}
        rankFrom={(at - 1) * PER_PAGE + 1}
        sort={sortProps(key, d)}
        first={{ label: t('Goalie'), className: 'min-w-48', cell: r => <PlayerCell player={r.player} href={playerHref(r.playerId)} rookie={r.rookie} /> }}
        extra={[{ label: t('Team'), cell: r => <TeamCell team={r.team} href={teamHref(r.team.slug)} short size={20} /> }]}
      />
    );
  } else {
    const { rows, cols, key, dir: d } = teamTable(tAll, { sort: sortKey, dir });
    count = rows.filter(r => r.gp > 0).length;
    table = (
      <StatTable
        rows={rows}
        columns={cols}
        rowKey={r => r.teamId}
        caption={t('Team stats, {season}', { season: season.name })}
        rankFrom={1}
        sort={sortProps(key, d)}
        first={{ label: t('Team'), className: 'min-w-56', cell: r => <TeamCell team={r.team} href={teamHref(r.team.slug)} /> }}
      />
    );
  }
  const at = Math.min(page, pages);
  const csv = `/api/v2/leagues/${league.slug}/stats/${tab}${qs({ season: season.id, type: type === 'regular' ? null : type, team: team?.slug ?? null, pos, rookies, sort: sortKey, dir, format: 'csv' })}`;
  // the Rookies filter, once the league marks rookies this season
  const hasRookies = (tab === 'skaters' ? skAll : gAll).some(r => r.rookie);
  const typeLabel = t(type === 'playoff' ? 'Playoffs' : type === 'exhibition' ? 'Exhibition' : 'Regular season');
  const boards: { title: string; stat: string; entries: LeaderEntry[] }[] = !leaders ? [] : tab === 'skaters'
    ? [
      { title: t('Points'), stat: 'pts', entries: leaders.points.map(r => ({ player: r.player, team: r.team, value: String(r.pts) })) },
      { title: t('Goals'), stat: 'g', entries: leaders.goals.map(r => ({ player: r.player, team: r.team, value: String(r.g) })) },
      { title: t('Assists'), stat: 'a', entries: leaders.assists.map(r => ({ player: r.player, team: r.team, value: String(r.a) })) },
      { title: t('Power-play goals'), stat: 'ppg', entries: leaders.ppg.map(r => ({ player: r.player, team: r.team, value: String(r.ppg) })) },
    ]
    : [
      { title: t('Goals-against average'), stat: 'gaa', entries: leaders.gaa.map(r => ({ player: r.player, team: r.team, value: num(l, fixed(r.gaa, 2)) })) },
      { title: t('Save percentage'), stat: 'svPct', entries: leaders.svPct.map(r => ({ player: r.player, team: r.team, value: num(l, pct(r.svPct)) })) },
      { title: t('Wins'), stat: 'w', entries: leaders.wins.map(r => ({ player: r.player, team: r.team, value: String(r.w) })) },
      { title: t('Shutouts'), stat: 'so', entries: leaders.shutouts.map(r => ({ player: r.player, team: r.team, value: String(r.so) })) },
    ];
  const boardsShown = boards.filter(b => b.entries.length > 0 && statShown(stats, tab === 'skaters' ? 'skater' : 'goalie', b.stat));

  return (
    <Page>
      <PageHeader
        title={t('Stats')}
        subtitle={`${season.name} · ${typeLabel}`}
        actions={(
          <div className="flex flex-wrap items-end gap-3">
          <FilterForm action={href(site, '/stats')} keep={{ tab: state.tab, team: state.team, pos, rookies }}>
            <SeasonSelect seasons={seasons} value={season.id} />
            {features.hasPlayoffs && (
              <AutoSelect key={`y${type}`} label={t('Games')} name="type" defaultValue={type === 'regular' ? '' : type}>
                <option value="">{t('Regular season')}</option>
                <option value="playoff">{t('Playoffs')}</option>
              </AutoSelect>
            )}
          </FilterForm>
          <Link href={href(site, `/records${type === 'playoff' ? '?type=playoff' : ''}`)} className="inline-flex h-9 items-center gap-1.5 text-sm font-semibold text-accent hover:underline">
            <Trophy className="size-4" aria-hidden /> {t('All-time records')}
          </Link>
          </div>
        )}
      />

      {boardsShown.length > 0 && (
        <div className={cx('mb-6 grid gap-4 sm:grid-cols-2', boardsShown.length > 3 ? 'lg:grid-cols-4' : 'lg:grid-cols-3')}>
          {boardsShown.map(b => <Card key={b.title} className="p-4"><LeaderList title={b.title} playerHref={playerHref} entries={b.entries} /></Card>)}
        </div>
      )}

      <TabLinks items={TABS.map(([k, label]) => ({ href: href(site, `/stats${qs({ season: seasonParam, type: state.type, tab: k === 'skaters' ? null : k })}`), label: t(label), active: k === tab }))} />
      <div className="flex flex-wrap items-center justify-between gap-3 py-4">
        {tab !== 'teams' ? (
          <FilterForm action={href(site, '/stats')} keep={{ season: seasonParam, tab: state.tab, type: state.type, sort: sortKey, dir }}>
            <AutoSelect key={`t${team?.id ?? ''}`} label={t('Team')} name="team" defaultValue={team?.slug ?? ''}>
              <option value="">{t('All teams')}</option>
              {teams.map(tm => <option key={tm.id} value={tm.slug}>{tm.city} {tm.name}</option>)}
            </AutoSelect>
            {tab === 'skaters' && (
              <AutoSelect key={`p${pos ?? ''}`} label={t('Position')} name="pos" defaultValue={pos ?? ''}>
                <option value="">{t('All skaters')}</option>
                <option value="F">{t('Forwards')}</option>
                <option value="D">{t('Defence|filter')}</option>
              </AutoSelect>
            )}
            {(hasRookies || rookies) && (
              <AutoSelect key={`r${rookies ?? ''}`} label={t('Players')} name="rookies" defaultValue={rookies ?? ''}>
                <option value="">{t('Everyone')}</option>
                <option value="1">{t('Rookies')}</option>
              </AutoSelect>
            )}
          </FilterForm>
        ) : <span />}
        <a href={csv} className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 hover:underline">
          <Download className="size-4" aria-hidden /> CSV
        </a>
      </div>
      {count === 0 ? (
        <Empty icon={<BarChart3 />} title={t('No stats yet')}>
          {team || pos || rookies ? t('No one matches these filters yet.') : t('Stats for the {season} {type} appear here after the first game.', { season: season.name, type: typeLabel.toLowerCase() })}
        </Empty>
      ) : (
        <Card>{table}</Card>
      )}
      {pages > 1 && (
        <nav aria-label={t('Pages')} className="mt-4 flex items-center justify-between text-sm">
          <Link
            href={link({ sort: sortKey, dir, page: at > 2 ? at - 1 : null })}
            aria-disabled={at <= 1}
            className={cx('inline-flex items-center gap-1 font-semibold text-brand hover:underline', at <= 1 && 'pointer-events-none opacity-40')}
          >
            <ChevronLeft className="size-4" aria-hidden /> {t('Previous')}
          </Link>
          <span className="text-slate-500">{t('Page {at} of {pages}', { at, pages })} · {tab === 'goalies' ? t.n(count, '{n} goalie', '{n} goalies') : t.n(count, '{n} player', '{n} players')}</span>
          <Link
            href={link({ sort: sortKey, dir, page: at + 1 })}
            aria-disabled={at >= pages}
            className={cx('inline-flex items-center gap-1 font-semibold text-brand hover:underline', at >= pages && 'pointer-events-none opacity-40')}
          >
            {t('Next')} <ChevronRight className="size-4" aria-hidden />
          </Link>
        </nav>
      )}
      {tab === 'goalies' && leaders && leaders.minGp > 0 && (
        <p className="mt-3 text-xs text-slate-500">{t.n(leaders.minGp, 'Goaltending leaders need at least {n} game played.', 'Goaltending leaders need at least {n} games played.')}</p>
      )}
      {tab === 'teams' && <p className="mt-3 text-xs text-slate-500">{t('PP%')} {t('power-play percentage')} · {t('PK%')} {t('penalty-kill percentage')} · {t('per-game numbers are over games played.')}</p>}
    </Page>
  );
}
