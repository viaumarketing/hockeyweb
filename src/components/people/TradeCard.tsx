// A trade, team by team: what each team gets (and, with three or more teams, from whom). For the
// league office and the league site's transactions page.
import Link from 'next/link';
import { ArrowLeftRight } from 'lucide-react';
import { TeamLogo, type LogoTeam } from '@/components/hockey/TeamLogo';
import { Badge } from '@/components/ui/Badge';
import { cx } from '@/lib/cx';
import { translator, type Translator } from '@/lib/i18n';
import { ANSWER_TEXT, tradeSides } from '@/lib/people/movement-text';

export type TradeTeam = LogoTeam & { id: number };

export interface TradeSidesProps {
  teamIds: number[];
  items: Array<{ id: number; fromTeamId: number; toTeamId: number; kind: string; description: string }>;
  teams: Map<number, TradeTeam>;
  /** each team's answer, while the trade waits for the teams */
  answers?: Map<number, string>;
  /** a link for each team's name (the team page on the league site) */
  teamHref?: (id: number) => string | null;
  className?: string;
  /** the league site's language (the office: English) */
  t?: Translator;
}

const ANSWER_TONE = { pending: 'amber', accepted: 'green', rejected: 'red' } as const;

const fullName = (t: TradeTeam | undefined, tr: Translator) => (t ? `${t.city ? `${t.city} ` : ''}${t.name}` : tr('A team since deleted'));
const shortName = (t: TradeTeam | undefined) => (t ? t.abbr || t.name : '?');

export function TradeSides({ teamIds, items, teams, answers, teamHref, className, t: tr = translator('en') }: TradeSidesProps) {
  const sides = tradeSides(teamIds, items);
  const many = teamIds.length > 2;
  return (
    <div className={cx('grid grid-cols-1 gap-3', teamIds.length === 2 ? 'md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]' : 'sm:grid-cols-2', className)}>
      {sides.map((s, i) => {
        const t = teams.get(s.teamId);
        const link = teamHref?.(s.teamId) ?? null;
        const answer = answers?.get(s.teamId);
        return [
          i === 1 && teamIds.length === 2 && (
            <div key="arrow" className="hidden items-center justify-center text-slate-400 md:flex" aria-hidden>
              <ArrowLeftRight className="size-5" />
            </div>
          ),
          <div key={s.teamId} className="min-w-0 rounded-lg border border-slate-200 bg-slate-50/60 p-3">
            <div className="flex items-start gap-2.5">
              {t && <TeamLogo team={t} size={32} />}
              <div className="min-w-0 flex-1">
                <p className="font-semibold leading-snug text-slate-900">
                  {link ? <Link href={link} className="hover:underline">{fullName(t, tr)}</Link> : fullName(t, tr)}
                </p>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-xs font-medium uppercase tracking-wide text-slate-500">{tr('Gets|trade')}</span>
                  {answer && <Badge tone={ANSWER_TONE[answer as keyof typeof ANSWER_TONE] ?? 'neutral'}>{ANSWER_TEXT[answer] ?? answer}</Badge>}
                </div>
              </div>
            </div>
            {s.gets.length ? (
              <ul className="mt-2.5 grid gap-1.5">
                {s.gets.map(item => (
                  <li key={item.id} className="text-sm text-slate-800">
                    <span className={cx('mr-1.5 inline-block rounded px-1 text-[11px] font-semibold uppercase', item.kind === 'player' ? 'bg-brand/10 text-brand' : 'bg-slate-200 text-slate-600')}>
                      {item.kind === 'player' ? tr('Player') : item.kind === 'pick' ? tr('Pick|draft') : item.kind === 'list' ? tr('Rights|trade') : tr('Other')}
                    </span>
                    {item.description}
                    {many && <span className="text-slate-500"> {tr('from {team}|trade', { team: shortName(teams.get(item.fromTeamId)) })}</span>}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-2.5 text-sm text-slate-500">{tr('Nothing in return')}</p>
            )}
          </div>,
        ];
      })}
    </div>
  );
}

/** "IRW ↔ KMP", "IRW, KMP and SFC" */
export function tradeTitle(teamIds: number[], teams: Map<number, TradeTeam>): string {
  const n = teamIds.map(id => shortName(teams.get(id)));
  return n.length === 2 ? `${n[0]} ↔ ${n[1]}` : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}
