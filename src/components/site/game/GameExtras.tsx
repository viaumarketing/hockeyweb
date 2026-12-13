// The official mark of a final game, and the times each team pulled its goalie.
import { BadgeCheck } from 'lucide-react';
import { TeamLogo, type LogoTeam } from '@/components/hockey/TeamLogo';
import { Card, CardHeader } from '@/components/ui/Card';
import { formatStamp } from '@/lib/dates';
import type { Official, PulledGoalie } from '@/lib/site/game-extras';

export function OfficialMark({ o, tz }: { o: Official; tz: string }) {
  return (
    <p className="flex items-center gap-2 text-sm text-emerald-800">
      <BadgeCheck className="size-5 shrink-0" aria-hidden />
      <span><span className="font-bold uppercase tracking-wide">Official</span> · {o.byReferee ? 'Signed by the referee' : 'Approved by the office'}, {formatStamp(o.at, tz)}</span>
    </p>
  );
}

export function PulledGoalies({ list, teams }: { list: PulledGoalie[]; teams: Map<number, LogoTeam & { id: number }> }) {
  if (!list.length) return null;
  return (
    <Card>
      <CardHeader title="Goalie pulled" />
      <ul className="divide-y divide-slate-100">
        {list.map((p, i) => {
          const t = teams.get(p.teamId);
          return (
            <li key={i} className="flex items-center gap-3 px-5 py-2.5 text-sm">
              {t && <TeamLogo team={t} size={20} />}
              <span className="min-w-0 flex-1 font-medium text-slate-900">{t?.abbr || t?.name || 'Team'}</span>
              <span className="text-slate-600">{p.period} {p.pulled}{p.back ? ` – back ${p.back}` : ''}</span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
