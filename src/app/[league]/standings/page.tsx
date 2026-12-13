// A season's standings by division, conference or the whole league: clinch marks, the playoff
// line, records at home and away, the last ten games and streaks, and how ties are broken.
import type { Metadata } from 'next';
import { ListOrdered } from 'lucide-react';
import { FilterForm, qs } from '@/components/site/Filters';
import { SeasonSelect } from '@/components/site/SeasonSelect';
import { Page } from '@/components/site/Section';
import { StandingsTable } from '@/components/site/StandingsTable';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { cx } from '@/lib/cx';
import { cutFor, describeFormat, normalizeFormat } from '@/lib/hockey/playoffs';
import { clinchFor, standingsFor } from '@/lib/hockey/queries';
import { leagueBase } from '@/lib/site/teamsite';
import { href, listSeasons, pickSeason } from '@/lib/leagues';
import { one, siteOr404 } from '@/lib/site/params';
import { plural } from '@/lib/text';

type View = 'division' | 'conference' | 'league';

export async function generateMetadata({ params }: PageProps<'/[league]/standings'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  return { title: 'Standings', description: `${site.league.name} standings: points, records, streaks and the playoff race.` };
}

export default async function StandingsPage({ params, searchParams }: PageProps<'/[league]/standings'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  const { league } = site;
  const [seasons, season] = await Promise.all([listSeasons(league.id), pickSeason(league.id, sp.season)]);
  if (!season) {
    return (
      <Page>
        <PageHeader title="Standings" />
        <Empty icon={<ListOrdered />} title="No season yet">The standings appear here once the league sets up its season.</Empty>
      </Page>
    );
  }
  const [sd, clinch] = await Promise.all([standingsFor(league, season.id), clinchFor(league, season.id)]);
  const multiDiv = sd.byDivision.length > 1;
  const views: View[] = [...(multiDiv ? ['division' as const] : []), ...(sd.hasConferences ? ['conference' as const] : []), 'league'];
  const asked = one(sp.view) as View;
  const view: View = views.includes(asked) ? asked : views[0];
  const groups = view === 'league' ? [{ key: 'league', name: league.name, rows: sd.rows }] : view === 'conference' ? sd.byConference : sd.byDivision;
  const format = normalizeFormat(season.playoffFormat);
  const cut = clinch.started ? 0 : cutFor(view, sd.hasConferences, format);
  const seasonParam = season.isCurrent ? null : season.id;
  const viewLink = (v: View) => href(site, `/standings${qs({ season: seasonParam, view: v === views[0] ? null : v })}`);
  const P = league.rules.points;
  const showSol = P.otl !== P.sol;
  const played = sd.rows.some(r => r.gp > 0);
  const label: Record<View, string> = { division: 'Division', conference: 'Conference', league: 'League' };
  // on a team's site: the team highlighted, the teams linking to the league's site
  const rowSite = site.teamId ? { base: await leagueBase(site) } : site;

  return (
    <Page>
      <PageHeader
        title="Standings"
        subtitle={`${season.name}${played ? '' : ' · no games played yet'}`}
        actions={(
          <FilterForm action={href(site, '/standings')} keep={{ view: view === views[0] ? null : view }}>
            <SeasonSelect seasons={seasons} value={season.id} />
          </FilterForm>
        )}
      />
      {views.length > 1 && (
        <PillLinks className="mb-5" items={views.map(v => ({ href: viewLink(v), label: label[v], active: v === view }))} />
      )}
      {sd.rows.length === 0 ? (
        <Empty icon={<ListOrdered />} title="No teams yet">The standings appear here once teams join the season.</Empty>
      ) : (
        <div className="space-y-6">
          {groups.map(g => (
            <Card key={g.key}>
              <CardHeader title={g.name} subtitle={view !== 'league' ? plural(g.rows.length, 'team') : undefined} />
              <StandingsTable
                site={rowSite}
                highlight={site.teamId ?? undefined}
                rows={g.rows}
                marks={clinch.marks}
                cut={cut}
                showSol={showSol}
                showTies={sd.hasTies}
                groupRank
                caption={`${g.name} standings, ${season.name}`}
              />
            </Card>
          ))}
        </div>
      )}

      <div className="mt-8 grid gap-6 text-sm text-slate-600 md:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-900">Reading the standings</h2>
          <ul className="mt-3 space-y-1.5">
            {clinch.legend.map(([m, t]) => (
              <li key={m} className="flex items-center gap-2">
                <abbr title={t} className={cx('rounded px-1 text-[0.6875rem] font-bold uppercase no-underline', m === 'e' ? 'bg-slate-100 text-slate-500' : 'bg-accent-soft text-accent')}>{m}</abbr> {t}
              </li>
            ))}
            {cut > 0 && (
              <li className="flex items-center gap-2">
                <span aria-hidden className="inline-block w-6 border-b-2 border-dashed border-accent/70" /> {describeFormat(format)}
              </li>
            )}
            <li>
              Points: {P.win} for a win, {P.otl} for an overtime loss{P.sol !== P.otl ? `, ${P.sol} for a shootout loss` : ''}{sd.hasTies ? `, ${P.tie} for a tie` : ''}.
              {!showSol && ' OTL counts overtime and shootout losses.'}
            </li>
            <li>
              <abbr title="Points percentage" className="font-semibold no-underline">P%</abbr> points percentage ·{' '}
              <abbr title="Regulation wins" className="font-semibold no-underline">RW</abbr> regulation wins ·{' '}
              <abbr title="Regulation and overtime wins" className="font-semibold no-underline">ROW</abbr> regulation and overtime wins ·{' '}
              <span className="font-semibold">L10</span> last ten games · <span className="font-semibold">STRK</span> current streak
            </li>
          </ul>
        </Card>
        <Card className="p-5">
          <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-900">How teams are ranked</h2>
          <p className="mt-3">Teams are ranked by the first of these that separates them:</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            {sd.tiebreakers.map(t => <li key={t.key}>{t.label}{t.h2h ? ' (games between the tied teams)' : ''}</li>)}
          </ol>
        </Card>
      </div>
    </Page>
  );
}
