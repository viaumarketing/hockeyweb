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
import { cutFor, normalizeFormat } from '@/lib/hockey/playoffs';
import { clinchFor, standingsFor } from '@/lib/hockey/queries';
import { playoffFormatText } from '@/lib/i18n/hockey';
import { siteT } from '@/lib/i18n/server';
import { leagueBase } from '@/lib/site/teamsite';
import { href, listSeasons, pickSeason } from '@/lib/leagues';
import { one, siteOr404 } from '@/lib/site/params';

type View = 'division' | 'conference' | 'league';

export async function generateMetadata({ params }: PageProps<'/[league]/standings'>): Promise<Metadata> {
  const site = await siteOr404((await params).league);
  const t = await siteT(site.league);
  return { title: t('Standings'), description: t('{league} standings: points, records, streaks and the playoff race.', { league: site.league.name }) };
}

export default async function StandingsPage({ params, searchParams }: PageProps<'/[league]/standings'>) {
  const site = await siteOr404((await params).league);
  const sp = await searchParams;
  const { league } = site;
  const t = await siteT(league);
  const [seasons, season] = await Promise.all([listSeasons(league.id), pickSeason(league.id, sp.season)]);
  if (!season) {
    return (
      <Page>
        <PageHeader title={t('Standings')} />
        <Empty icon={<ListOrdered />} title={t('No season yet')}>{t('The standings appear here once the league sets up its season.')}</Empty>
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
  const label: Record<View, string> = { division: t('Division'), conference: t('Conference'), league: t('League') };
  const points = [
    t('{n} for a win', { n: P.win }),
    t('{n} for an overtime loss', { n: P.otl }),
    ...(P.sol !== P.otl ? [t('{n} for a shootout loss', { n: P.sol })] : []),
    ...(sd.hasTies ? [t('{n} for a tie', { n: P.tie })] : []),
  ];
  // on a team's site: the team highlighted, the teams linking to the league's site
  const rowSite = site.teamId ? { base: await leagueBase(site) } : site;

  return (
    <Page>
      <PageHeader
        title={t('Standings')}
        subtitle={played ? season.name : t('{season} · no games played yet', { season: season.name })}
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
        <Empty icon={<ListOrdered />} title={t('No teams yet')}>{t('The standings appear here once teams join the season.')}</Empty>
      ) : (
        <div className="space-y-6">
          {groups.map(g => (
            <Card key={g.key}>
              <CardHeader title={g.name} subtitle={view !== 'league' ? t.n(g.rows.length, '{n} team', '{n} teams') : undefined} />
              <StandingsTable
                site={rowSite}
                highlight={site.teamId ?? undefined}
                rows={g.rows}
                marks={clinch.marks}
                cut={cut}
                showSol={showSol}
                showTies={sd.hasTies}
                groupRank
                caption={t('{group} standings, {season}', { group: g.name, season: season.name })}
              />
            </Card>
          ))}
        </div>
      )}

      <div className="mt-8 grid gap-6 text-sm text-slate-600 md:grid-cols-2">
        <Card className="p-5">
          <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-900">{t('Reading the standings')}</h2>
          <ul className="mt-3 space-y-1.5">
            {clinch.legend.map(([m, title]) => (
              <li key={m} className="flex items-center gap-2">
                <abbr title={t(title)} className={cx('rounded px-1 text-[0.6875rem] font-bold uppercase no-underline', m === 'e' ? 'bg-slate-100 text-slate-500' : 'bg-accent-soft text-accent')}>{m}</abbr> {t(title)}
              </li>
            ))}
            {cut > 0 && (
              <li className="flex items-center gap-2">
                <span aria-hidden className="inline-block w-6 border-b-2 border-dashed border-accent/70" /> {playoffFormatText(t, format)}
              </li>
            )}
            <li>
              {t('Points: {list}.', { list: points.join(', ') })}
              {!showSol && ` ${t('OTL counts overtime and shootout losses.')}`}
            </li>
            <li>
              <abbr title={t('Points percentage')} className="font-semibold no-underline">{t('P%')}</abbr> {t('points percentage')} ·{' '}
              <abbr title={t('Regulation wins')} className="font-semibold no-underline">{t('RW')}</abbr> {t('regulation wins')} ·{' '}
              <abbr title={t('Regulation and overtime wins')} className="font-semibold no-underline">{t('ROW')}</abbr> {t('regulation and overtime wins')} ·{' '}
              <span className="font-semibold">{t('L10')}</span> {t('last ten games')} · <span className="font-semibold">{t('STRK')}</span> {t('current streak')}
            </li>
          </ul>
        </Card>
        <Card className="p-5">
          <h2 className="font-display text-base font-bold uppercase tracking-wide text-slate-900">{t('How teams are ranked')}</h2>
          <p className="mt-3">{t('Teams are ranked by the first of these that separates them:')}</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5">
            {sd.tiebreakers.map(x => <li key={x.key}>{x.h2h ? t('{label} (games between the tied teams)', { label: t(x.label) }) : t(x.label)}</li>)}
          </ol>
        </Card>
      </div>
    </Page>
  );
}
