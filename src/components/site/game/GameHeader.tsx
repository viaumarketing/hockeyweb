// The game centre's scoreboard at centre ice (IceMatchup): both teams on their colours with their
// records, the score and the clock (live), the result or the puck-drop time, then the date, the
// arena and the crowd.
import { MapPin } from 'lucide-react';
import { IceMatchup } from '@/components/hockey/IceMatchup';
import type { GameRow, TeamLite } from '@/lib/hockey/queries';
import type { Translator } from '@/lib/i18n';
import { count } from '@/lib/i18n/format';
import { dayText, timeText } from '@/lib/site/i18n';
import { siteText } from '@/lib/site/language';

export async function GameHeader({ g, home, away, homeRecord, awayRecord, teamHref, regulation, label, venue, t: given }: {
  g: GameRow;
  home: TeamLite;
  away: TeamLite;
  homeRecord: string | null;
  awayRecord: string | null;
  teamHref: (slug: string) => string;
  regulation: number;
  /** "Playoffs · Game 3", "Exhibition" */
  label: string | null;
  venue: { name: string; address: string | null } | null;
  t?: Translator;
}) {
  const t = await siteText(given);
  const day = dayText(t, g.date, 'long');
  const clock = {
    status: g.status, period: g.period, intermission: g.intermission, clockMode: g.clockMode, clockRemainingMs: g.clockRemainingMs,
    clockRunning: g.clockRunning, clockStartedAt: g.clockStartedAt ? g.clockStartedAt.getTime() : null,
  };
  return (
    <section aria-label={t('Scoreboard|game')} className="relative overflow-hidden bg-brand-deep text-brand-contrast">
      <IceMatchup
        away={away} home={home} awayRec={awayRecord} homeRec={homeRecord}
        awayHref={teamHref(away.slug)} homeHref={teamHref(home.slug)}
        status={g.status} awayScore={g.awayScore} homeScore={g.homeScore} finalType={g.finalType}
        time={g.time ? g.time.slice(0, 5) : null} clock={clock} regulation={regulation}
      />
      <div className="border-t border-white/10">
        <p className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-5 gap-y-1 px-4 py-3.5 text-sm sm:px-6">
          {label && <span className="rounded-sm bg-accent px-2 py-0.5 text-xs font-bold text-accent-contrast">{label}</span>}
          <span className="font-semibold">{g.status === 'scheduled' && g.time ? t('{day}, {time}', { day, time: timeText(t, g.time) }) : day}</span>
          {venue && (
            <span className="flex items-center gap-1.5 opacity-85">
              <MapPin className="size-4" aria-hidden /><span>{venue.name}{venue.address && <span className="hidden opacity-80 sm:inline">, {venue.address}</span>}</span>
            </span>
          )}
          {g.attendance ? <span className="opacity-85">{t('Attendance {n}', { n: count(t.locale, g.attendance) })}</span> : null}
        </p>
      </div>
    </section>
  );
}
