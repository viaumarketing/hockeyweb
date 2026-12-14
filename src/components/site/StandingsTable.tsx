// A standings table: full (every column) or compact (for the home page and previews), with
// clinch marks and the playoff line.
import Link from 'next/link';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { cx } from '@/lib/cx';
import { pct } from '@/lib/hockey/format';
import type { StandingsRow } from '@/lib/hockey/standings';
import { num, type Translator } from '@/lib/i18n';
import { streakText } from '@/lib/i18n/hockey';
import { href, type Site } from '@/lib/leagues';
import { siteText } from '@/lib/site/language';

export interface StandingsTableProps {
  site: Pick<Site, 'base'>;
  rows: StandingsRow[];
  variant?: 'full' | 'compact';
  marks?: Map<number, { mark: string; title: string }>;
  /** draw the playoff line after this many teams (0: none) */
  cut?: number;
  showSol?: boolean;
  showTies?: boolean;
  highlight?: number | null;
  /** start the ranks at this group's own order (1, 2, 3...) instead of the league rank */
  groupRank?: boolean;
  caption?: string;
  /** team abbreviations instead of names (narrow places: a sidebar) */
  short?: boolean;
  /** the page's translator (else the visitor's language on the site) */
  t?: Translator;
}

export async function StandingsTable({ site, rows, variant = 'full', marks, cut = 0, showSol, showTies, highlight, groupRank = true, caption, short, t: given }: StandingsTableProps) {
  const t = await siteText(given);
  const full = variant === 'full';
  return (
    <div className="overflow-x-auto">
      <table className="data-table">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr>
            <th scope="col" className={cx('sticky-col !pl-4', full && 'min-w-56')}><span className="inline-block w-6">#</span>{t('Team')}</th>
            <th scope="col" className="num" title={t('Games played')}>{t('GP')}</th>
            <th scope="col" className="num" title={t('Wins')}>{t('W')}</th>
            <th scope="col" className="num" title={t('Losses')}>{t('L')}</th>
            <th scope="col" className="num" title={showSol ? t('Overtime losses') : t('Overtime and shootout losses')}>{t('OTL')}</th>
            {showSol && <th scope="col" className="num" title={t('Shootout losses')}>{t('SOL')}</th>}
            {showTies && <th scope="col" className="num" title={t('Ties')}>{t('T')}</th>}
            <th scope="col" className="num" title={t('Points')}>{t('PTS')}</th>
            {full && (
              <>
                <th scope="col" className="num" title={t('Points percentage')}>{t('P%')}</th>
                <th scope="col" className="num" title={t('Regulation wins')}>{t('RW')}</th>
                <th scope="col" className="num" title={t('Regulation and overtime wins')}>{t('ROW')}</th>
                <th scope="col" className="num" title={t('Goals for')}>{t('GF')}</th>
                <th scope="col" className="num" title={t('Goals against')}>{t('GA')}</th>
                <th scope="col" className="num" title={t('Goal differential')}>{t('DIFF')}</th>
                <th scope="col" className="num" title={t('Home record')}>{t('HOME')}</th>
                <th scope="col" className="num" title={t('Away record')}>{t('AWAY')}</th>
                <th scope="col" className="num" title={t('Last 10 games')}>{t('L10')}</th>
                <th scope="col" className="num !pr-4" title={t('Streak')}>{t('STRK')}</th>
              </>
            )}
            {!full && <th scope="col" className="num !pr-4" title={t('Goal differential')}>{t('DIFF')}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const m = marks?.get(r.team.id);
            const line = cut > 0 && i === cut - 1 && i < rows.length - 1;
            const otl = showSol ? r.otl : r.otl + r.sol;
            return (
              <tr key={r.team.id} className={cx(line && '[&>td]:border-b-2 [&>td]:border-dashed [&>td]:border-b-accent/70', highlight === r.team.id && '[&>td]:bg-brand-soft')}>
                <td className="sticky-col !pl-4">
                  <Link href={href(site, `/teams/${r.team.slug}`)} className="group flex items-center gap-2.5 font-medium text-slate-900">
                    <span className="w-4 shrink-0 text-right text-slate-500 tabular-nums">{groupRank ? i + 1 : r.rank}</span>
                    <TeamLogo team={r.team} size={24} />
                    <span className="group-hover:underline">
                      {short ? <span title={`${r.team.city} ${r.team.name}`}>{r.team.abbr || r.team.name}</span> : (
                        <>
                          <span className={cx(!full && 'hidden sm:inline')}>{r.team.city} {r.team.name}</span>
                          {!full && <span className="sm:hidden">{r.team.abbr || r.team.name}</span>}
                        </>
                      )}
                    </span>
                    {m && (
                      <abbr title={t(m.title)} className={cx('rounded px-1 text-[0.6875rem] font-bold uppercase no-underline', m.mark === 'e' ? 'bg-slate-100 text-slate-500' : 'bg-accent text-accent-contrast')}>
                        {m.mark}
                      </abbr>
                    )}
                  </Link>
                </td>
                <td className="num">{r.gp}</td>
                <td className="num">{r.w}</td>
                <td className="num">{r.l}</td>
                <td className="num">{otl}</td>
                {showSol && <td className="num">{r.sol}</td>}
                {showTies && <td className="num">{r.t}</td>}
                <td className="num font-bold text-slate-900">{r.pts}</td>
                {full && (
                  <>
                    <td className="num">{num(t.locale, pct(r.pct))}</td>
                    <td className="num">{r.rw}</td>
                    <td className="num">{r.row}</td>
                    <td className="num">{r.gf}</td>
                    <td className="num">{r.ga}</td>
                    <td className={cx('num', r.diff > 0 ? 'text-emerald-700' : r.diff < 0 ? 'text-red-700' : '')}>{r.diff > 0 ? `+${r.diff}` : r.diff}</td>
                    <td className="num">{r.homeRec}</td>
                    <td className="num">{r.awayRec}</td>
                    <td className="num">{r.l10}</td>
                    <td className="num !pr-4">{streakText(t, r.streak)}</td>
                  </>
                )}
                {!full && <td className={cx('num !pr-4', r.diff > 0 ? 'text-emerald-700' : r.diff < 0 ? 'text-red-700' : '')}>{r.diff > 0 ? `+${r.diff}` : r.diff}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
