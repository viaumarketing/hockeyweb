// Embed: a league's standings, by division (default) or one table (?view=league), one division
// (?division=, its id or the start of its name), with one team picked out (?team=); ?compact=1 keeps
// GP and points only, for a narrow column.
import type { Metadata } from 'next';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { EmbedFrame } from '@/components/site/embed/EmbedFrame';
import { cx } from '@/lib/cx';
import { clinchFor, standingsFor } from '@/lib/hockey/queries';
import { translator } from '@/lib/i18n';
import { getCurrentSeason, getLeagueBySlug, leagueAbsoluteUrl } from '@/lib/leagues';
import { divisionMatches, showHeader } from '@/lib/site/embed';
import { embedT } from '@/lib/site/language';
import { one } from '@/lib/site/params';
import { findTeam } from '@/lib/site/teams';

export async function generateMetadata({ params, searchParams }: PageProps<'/embed/[league]/standings'>): Promise<Metadata> {
  const league = await getLeagueBySlug((await params).league);
  return { title: (league ? embedT(league, await searchParams) : translator('en'))('Standings') };
}

export default async function EmbedStandings({ params, searchParams }: PageProps<'/embed/[league]/standings'>) {
  const league = (await getLeagueBySlug((await params).league))!;
  const sp = await searchParams;
  const t = embedT(league, sp);
  const [season, site, team] = await Promise.all([getCurrentSeason(league.id), leagueAbsoluteUrl(league), findTeam(league.id, one(sp.team))]);
  const more = { href: `${site}/standings`, label: t('Full standings') };
  const header = showHeader('standings', sp.header);
  const compact = one(sp.compact) === '1';
  if (!season) {
    return <EmbedFrame league={league} site={site} lang={t.locale} header={header} title={t('Standings')} more={more}><p className="px-3 py-8 text-center text-slate-500">{t("The season hasn't started yet.")}</p></EmbedFrame>;
  }
  const [sd, clinch] = await Promise.all([standingsFor(league, season.id), clinchFor(league, season.id)]);
  const division = one(sp.division);
  const picked = division ? sd.byDivision.filter(d => divisionMatches({ id: Number(d.key) || null, name: d.name }, division)) : [];
  const groups = picked.length ? picked
    : one(sp.view) === 'league' || sd.byDivision.length < 2 ? [{ name: '', rows: sd.rows }] : sd.byDivision;
  const showSol = league.rules.points.otl !== league.rules.points.sol;
  const th = 'px-1.5 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500';
  const td = 'px-1.5 py-1.5 text-right tabular-nums';
  return (
    <EmbedFrame league={league} site={site} lang={t.locale} header={header} title={`${t('Standings')} · ${season.name}`} more={more}>
      {groups.map(g => (
        <table key={g.name || 'league'} className="w-full border-collapse">
          {g.name && <caption className="bg-slate-50 px-3 py-1.5 text-left text-xs font-bold uppercase tracking-wider text-slate-600">{g.name}</caption>}
          <thead>
            <tr className="border-b border-slate-200">
              <th scope="col" className={cx(th, 'pl-3 text-left')}>{t('Team')}</th>
              <th scope="col" className={cx(th, 'text-right')} title={t('Games played')}>{t('GP')}</th>
              {!compact && (
                <>
                  <th scope="col" className={cx(th, 'text-right')} title={t('Wins')}>{t('W')}</th>
                  <th scope="col" className={cx(th, 'text-right')} title={t('Losses')}>{t('L')}</th>
                  <th scope="col" className={cx(th, 'text-right')} title={showSol ? t('Overtime losses') : t('Overtime and shootout losses')}>{t('OTL')}</th>
                  {showSol && <th scope="col" className={cx(th, 'text-right')} title={t('Shootout losses')}>{t('SOL')}</th>}
                  {sd.hasTies && <th scope="col" className={cx(th, 'text-right')} title={t('Ties')}>{t('T')}</th>}
                </>
              )}
              <th scope="col" className={cx(th, 'pr-3 text-right')} title={t('Points')}>{t('PTS')}</th>
            </tr>
          </thead>
          <tbody>
            {g.rows.map((r, i) => {
              const mark = clinch.marks.get(r.team.id);
              return (
                <tr key={r.team.id} className={cx('border-b border-slate-100', team?.id === r.team.id && 'bg-accent-soft')}>
                  <td className="w-full max-w-0 py-1.5 pl-3 pr-1.5">
                    <a href={`${site}/teams/${r.team.slug}`} target="_blank" rel="noopener" className="flex min-w-0 items-center gap-2 hover:underline">
                      <span className="w-4 shrink-0 text-right text-xs text-slate-400">{i + 1}</span>
                      <TeamLogo team={r.team} size={18} />
                      <span className="min-w-0 truncate font-medium">{compact ? r.team.name : `${r.team.city} ${r.team.name}`}</span>
                      {mark && <span className="text-xs font-bold text-slate-500" title={mark.title ? t(mark.title) : undefined}>{mark.mark}</span>}
                    </a>
                  </td>
                  <td className={td}>{r.gp}</td>
                  {!compact && (
                    <>
                      <td className={td}>{r.w}</td>
                      <td className={td}>{r.l}</td>
                      <td className={td}>{showSol ? r.otl : r.otl + r.sol}</td>
                      {showSol && <td className={td}>{r.sol}</td>}
                      {sd.hasTies && <td className={td}>{r.t}</td>}
                    </>
                  )}
                  <td className={cx(td, 'pr-3 font-bold')}>{r.pts}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ))}
    </EmbedFrame>
  );
}
