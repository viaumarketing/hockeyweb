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
  const what = tab === 'goalies' ? 'Goalie stats' : tab === 'teams' ? 'Team stats' : 'Player stats';
  return { title: what, description: `${what} of the ${site.league.name}: scoring leaders, goaltending and team numbers.` };
}

export default async function StatsPage({ params, searchParams }: PageProps<'/[league]/stats'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  if (site.teamId) return <TeamSiteStats site={site} sp={sp} />;
  const { league } = site;
  const stats = league.rules.playerStats;
  const [seasons, season] = await Promise.all([listSeasons(league.id), pickSeason(league.id, sp.season)]);
  if (!season) {
    return (
      <Page>
        <PageHeader title="Stats" />
        <Empty icon={<BarChart3 />} title="No season yet">Stats appear here once the league's season starts.</Empty>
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
        caption={`Skater stats, ${season.name}`}
        rankFrom={(at - 1) * PER_PAGE + 1}
        sort={sortProps(key, d)}
        first={{ label: 'Player', className: 'min-w-48', cell: r => <PlayerCell player={r.player} href={playerHref(r.playerId)} letter={r.letter} rookie={r.rookie} /> }}
        extra={[
          { label: 'Team', cell: r => <TeamCell team={r.team} href={teamHref(r.team.slug)} short size={20} /> },
          { label: 'Pos', cell: r => r.position },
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
        caption={`Goalie stats, ${season.name}`}
        rankFrom={(at - 1) * PER_PAGE + 1}
        sort={sortProps(key, d)}
        first={{ label: 'Goalie', className: 'min-w-48', cell: r => <PlayerCell player={r.player} href={playerHref(r.playerId)} rookie={r.rookie} /> }}
        extra={[{ label: 'Team', cell: r => <TeamCell team={r.team} href={teamHref(r.team.slug)} short size={20} /> }]}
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
        caption={`Team stats, ${season.name}`}
        rankFrom={1}
        sort={sortProps(key, d)}
        first={{ label: 'Team', className: 'min-w-56', cell: r => <TeamCell team={r.team} href={teamHref(r.team.slug)} /> }}
      />
    );
  }
  const at = Math.min(page, pages);
  const csv = `/api/v2/leagues/${league.slug}/stats/${tab}${qs({ season: season.id, type: type === 'regular' ? null : type, team: team?.slug ?? null, pos, rookies, sort: sortKey, dir, format: 'csv' })}`;
  // the Rookies filter, once the league marks rookies this season
  const hasRookies = (tab === 'skaters' ? skAll : gAll).some(r => r.rookie);
  const typeLabel = type === 'playoff' ? 'Playoffs' : type === 'exhibition' ? 'Exhibition' : 'Regular season';
  const boards: { title: string; stat: string; entries: LeaderEntry[] }[] = !leaders ? [] : tab === 'skaters'
    ? [
      { title: 'Points', stat: 'pts', entries: leaders.points.map(r => ({ player: r.player, team: r.team, value: String(r.pts) })) },
      { title: 'Goals', stat: 'g', entries: leaders.goals.map(r => ({ player: r.player, team: r.team, value: String(r.g) })) },
      { title: 'Assists', stat: 'a', entries: leaders.assists.map(r => ({ player: r.player, team: r.team, value: String(r.a) })) },
      { title: 'Power-play goals', stat: 'ppg', entries: leaders.ppg.map(r => ({ player: r.player, team: r.team, value: String(r.ppg) })) },
    ]
    : [
      { title: 'Goals-against average', stat: 'gaa', entries: leaders.gaa.map(r => ({ player: r.player, team: r.team, value: fixed(r.gaa, 2) })) },
      { title: 'Save percentage', stat: 'svPct', entries: leaders.svPct.map(r => ({ player: r.player, team: r.team, value: pct(r.svPct) })) },
      { title: 'Wins', stat: 'w', entries: leaders.wins.map(r => ({ player: r.player, team: r.team, value: String(r.w) })) },
      { title: 'Shutouts', stat: 'so', entries: leaders.shutouts.map(r => ({ player: r.player, team: r.team, value: String(r.so) })) },
    ];
  const boardsShown = boards.filter(b => b.entries.length > 0 && statShown(stats, tab === 'skaters' ? 'skater' : 'goalie', b.stat));

  return (
    <Page>
      <PageHeader
        title="Stats"
        subtitle={`${season.name} · ${typeLabel}`}
        actions={(
          <div className="flex flex-wrap items-end gap-3">
          <FilterForm action={href(site, '/stats')} keep={{ tab: state.tab, team: state.team, pos, rookies }}>
            <SeasonSelect seasons={seasons} value={season.id} />
            {features.hasPlayoffs && (
              <AutoSelect key={`y${type}`} label="Games" name="type" defaultValue={type === 'regular' ? '' : type}>
                <option value="">Regular season</option>
                <option value="playoff">Playoffs</option>
              </AutoSelect>
            )}
          </FilterForm>
          <Link href={href(site, `/records${type === 'playoff' ? '?type=playoff' : ''}`)} className="inline-flex h-9 items-center gap-1.5 text-sm font-semibold text-accent hover:underline">
            <Trophy className="size-4" aria-hidden /> All-time records
          </Link>
          </div>
        )}
      />

      {boardsShown.length > 0 && (
        <div className={cx('mb-6 grid gap-4 sm:grid-cols-2', boardsShown.length > 3 ? 'lg:grid-cols-4' : 'lg:grid-cols-3')}>
          {boardsShown.map(b => <Card key={b.title} className="p-4"><LeaderList title={b.title} playerHref={playerHref} entries={b.entries} /></Card>)}
        </div>
      )}

      <TabLinks items={TABS.map(([k, label]) => ({ href: href(site, `/stats${qs({ season: seasonParam, type: state.type, tab: k === 'skaters' ? null : k })}`), label, active: k === tab }))} />
      <div className="flex flex-wrap items-center justify-between gap-3 py-4">
        {tab !== 'teams' ? (
          <FilterForm action={href(site, '/stats')} keep={{ season: seasonParam, tab: state.tab, type: state.type, sort: sortKey, dir }}>
            <AutoSelect key={`t${team?.id ?? ''}`} label="Team" name="team" defaultValue={team?.slug ?? ''}>
              <option value="">All teams</option>
              {teams.map(t => <option key={t.id} value={t.slug}>{t.city} {t.name}</option>)}
            </AutoSelect>
            {tab === 'skaters' && (
              <AutoSelect key={`p${pos ?? ''}`} label="Position" name="pos" defaultValue={pos ?? ''}>
                <option value="">All skaters</option>
                <option value="F">Forwards</option>
                <option value="D">Defence</option>
              </AutoSelect>
            )}
            {(hasRookies || rookies) && (
              <AutoSelect key={`r${rookies ?? ''}`} label="Players" name="rookies" defaultValue={rookies ?? ''}>
                <option value="">Everyone</option>
                <option value="1">Rookies</option>
              </AutoSelect>
            )}
          </FilterForm>
        ) : <span />}
        <a href={csv} className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 hover:text-slate-900 hover:underline">
          <Download className="size-4" aria-hidden /> CSV
        </a>
      </div>
      {count === 0 ? (
        <Empty icon={<BarChart3 />} title="No stats yet">
          {team || pos || rookies ? 'No one matches these filters yet.' : `Stats for the ${season.name} ${typeLabel.toLowerCase()} appear here after the first game.`}
        </Empty>
      ) : (
        <Card>{table}</Card>
      )}
      {pages > 1 && (
        <nav aria-label="Pages" className="mt-4 flex items-center justify-between text-sm">
          <Link
            href={link({ sort: sortKey, dir, page: at > 2 ? at - 1 : null })}
            aria-disabled={at <= 1}
            className={cx('inline-flex items-center gap-1 font-semibold text-brand hover:underline', at <= 1 && 'pointer-events-none opacity-40')}
          >
            <ChevronLeft className="size-4" aria-hidden /> Previous
          </Link>
          <span className="text-slate-500">Page {at} of {pages} · {count} {tab === 'goalies' ? 'goalies' : 'players'}</span>
          <Link
            href={link({ sort: sortKey, dir, page: at + 1 })}
            aria-disabled={at >= pages}
            className={cx('inline-flex items-center gap-1 font-semibold text-brand hover:underline', at >= pages && 'pointer-events-none opacity-40')}
          >
            Next <ChevronRight className="size-4" aria-hidden />
          </Link>
        </nav>
      )}
      {tab === 'goalies' && leaders && leaders.minGp > 0 && (
        <p className="mt-3 text-xs text-slate-500">Goaltending leaders need at least {leaders.minGp} games played.</p>
      )}
      {tab === 'teams' && <p className="mt-3 text-xs text-slate-500">PP% power-play percentage · PK% penalty-kill percentage · per-game numbers are over games played.</p>}
    </Page>
  );
}
