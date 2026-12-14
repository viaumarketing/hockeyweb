// The official mark of a final game, and the times each team pulled its goalie.
import { BadgeCheck } from 'lucide-react';
import { TeamLogo, type LogoTeam } from '@/components/hockey/TeamLogo';
import { Card, CardHeader } from '@/components/ui/Card';
import type { Translator } from '@/lib/i18n';
import type { Official, PulledGoalie } from '@/lib/site/game-extras';
import { periodWord, stampText } from '@/lib/site/i18n';
import { siteText } from '@/lib/site/language';

export async function OfficialMark({ o, tz, t: given }: { o: Official; tz: string; t?: Translator }) {
  const t = await siteText(given);
  const when = stampText(t, o.at, tz);
  return (
    <p className="flex items-center gap-2 text-sm text-emerald-800">
      <BadgeCheck className="size-5 shrink-0" aria-hidden />
      <span><span className="font-bold uppercase tracking-wide">{t('Official|game')}</span> · {o.byReferee ? t('Signed by the referee, {when}', { when }) : t('Approved by the office, {when}', { when })}</span>
    </p>
  );
}

export async function PulledGoalies({ list, teams, t: given }: { list: PulledGoalie[]; teams: Map<number, LogoTeam & { id: number }>; t?: Translator }) {
  if (!list.length) return null;
  const t = await siteText(given);
  return (
    <Card>
      <CardHeader title={t('Goalie pulled')} />
      <ul className="divide-y divide-slate-100">
        {list.map((p, i) => {
          const tm = teams.get(p.teamId);
          const vars = { period: periodWord(t, p.period), time: p.pulled, back: p.back ?? '' };
          return (
            <li key={i} className="flex items-center gap-3 px-5 py-2.5 text-sm">
              {tm && <TeamLogo team={tm} size={20} />}
              <span className="min-w-0 flex-1 font-medium text-slate-900">{tm?.abbr || tm?.name || t('Team')}</span>
              <span className="text-slate-600">{p.back ? t('{period} {time} – back {back}', vars) : t('{period} {time}|clock', vars)}</span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
