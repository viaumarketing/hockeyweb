// Players side by side: one column a player, one row a stat, the leader of each row marked.
import Link from 'next/link';
import { X } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Avatar } from '@/components/ui/Avatar';
import { Card, CardHeader } from '@/components/ui/Card';
import { cx } from '@/lib/cx';
import { posName } from '@/lib/hockey/format';
import type { Translator } from '@/lib/i18n';
import { statLabel } from '@/lib/i18n/hockey';
import type { ComparedPlayer, CompareRow } from '@/lib/site/compare';
import { pctIn } from '@/lib/site/i18n';
import { siteText } from '@/lib/site/language';

export async function CompareTable({ title, subtitle, players, rows, playerHref, removeHref, empty, blank, t: given }: {
  title: string;
  subtitle?: string;
  players: ComparedPlayer[];
  rows: CompareRow[];
  playerHref: (id: number) => string;
  /** the comparison without this player */
  removeHref?: (id: number) => string;
  /** what the table says when no player has numbers */
  empty: string;
  /** no player has numbers here */
  blank: boolean;
  t?: Translator;
}) {
  const t = await siteText(given);
  return (
    <Card>
      <CardHeader title={title} subtitle={subtitle} />
      <div className="overflow-x-auto">
        <table className="data-table table-fixed">
          <caption className="sr-only">
            {t('{title}: {players}. The leader of each row is marked.', { title: subtitle ? `${title}, ${subtitle}` : title, players: players.map(p => p.name).join(', ') })}
          </caption>
          <colgroup>
            <col className="w-24 sm:w-40" />
            {players.map(p => <col key={p.id} />)}
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="!pl-4 align-bottom"><span className="sr-only">{t('Stat')}</span></th>
              {players.map(p => (
                <th key={p.id} scope="col" className="!whitespace-normal align-bottom !normal-case !tracking-normal">
                  <div className="flex flex-col items-center gap-1.5 py-1 text-center">
                    <Avatar name={p.name} photoKey={p.photoKey} size={48} />
                    <Link href={playerHref(p.id)} className="text-sm font-semibold leading-tight text-slate-900 hover:underline">{p.name}</Link>
                    <span className="flex items-center gap-1 text-xs font-normal text-slate-500">
                      {p.team && <TeamLogo team={p.team} size={14} />}
                      {[p.team ? p.team.abbr || p.team.name : null, p.position ? t(posName(p.position)) : null].filter(Boolean).join(' · ')}
                    </span>
                    {removeHref && (
                      <Link href={removeHref(p.id)} className="inline-flex items-center gap-0.5 text-xs font-medium text-slate-500 hover:text-red-700 hover:underline">
                        <X className="size-3" aria-hidden /><span aria-hidden>{t('Remove')}</span><span className="sr-only">{t('Remove {name}', { name: p.name })}</span>
                      </Link>
                    )}
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {blank || !rows.length ? (
              <tr><td colSpan={players.length + 1} className="!whitespace-normal px-4 py-6 text-center text-sm text-slate-500">{empty}</td></tr>
            ) : rows.map(r => (
              <tr key={r.key}>
                <th scope="row" className="!pl-4 text-left font-medium text-slate-700">
                  <abbr title={t(r.title)} className="no-underline">{statLabel(t, r.label)}</abbr>
                  <span className="hidden text-xs font-normal text-slate-400 sm:block">{t(r.title)}</span>
                </th>
                {r.cells.map((c, i) => {
                  const lead = r.leaders.includes(i);
                  return (
                    <td key={players[i].id} className={cx('text-center tabular-nums', lead ? 'bg-brand-soft font-bold text-slate-900' : 'text-slate-700')}>
                      {pctIn(t, c)}{lead && <span className="sr-only"> {t('(leads)')}</span>}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}
