// Games as office lists show them: when, who, where, the status or score, and what can be done.
import Link from 'next/link';
import { ClipboardEdit, PlayCircle } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Badge, LiveDot } from '@/components/ui/Badge';
import { ButtonLink } from '@/components/ui/Button';
import { formatDay, formatTime } from '@/lib/dates';
import type { ScheduleGame } from '@/lib/hockey/queries';
import { cx } from '@/lib/cx';

export function GameStatus({ g, regulation = 3 }: { g: Pick<ScheduleGame, 'status' | 'period' | 'finalType' | 'homeScore' | 'awayScore' | 'autoCancelled' | 'officialAt'>; regulation?: number }) {
  if (g.status === 'live') {
    const p = g.period > regulation ? 'OT' : g.period ? `P${g.period}` : '';
    return <Badge tone="red"><LiveDot /> Live{p ? ` · ${p}` : ''}</Badge>;
  }
  if (g.status === 'final') {
    return <Badge tone={g.officialAt ? 'green' : 'neutral'}>Final{g.finalType && g.finalType !== 'REG' ? `/${g.finalType}` : ''}{g.officialAt ? '' : ' · unsigned'}</Badge>;
  }
  if (g.status === 'postponed') return <Badge tone="amber">Postponed</Badge>;
  if (g.status === 'cancelled') return <Badge tone="neutral">{g.autoCancelled ? 'Not needed' : 'Cancelled'}</Badge>;
  return <Badge tone="blue">Scheduled</Badge>;
}

export function Matchup({ g, size = 24 }: { g: Pick<ScheduleGame, 'home' | 'away' | 'homeScore' | 'awayScore' | 'status'>; size?: number }) {
  const played = g.status === 'final' || g.status === 'live';
  const side = (t: ScheduleGame['home'], score: number, win: boolean) => (
    <span className="flex min-w-0 items-center gap-2">
      <TeamLogo team={t} size={size} />
      <span className={cx('truncate font-semibold', played && !win && 'text-slate-500')}>
        <span className="sm:hidden">{t.abbr}</span>
        <span className="hidden sm:inline">{t.city} {t.name}</span>
      </span>
      {played && <span className={cx('score ml-auto pl-2 text-lg', !win && 'text-slate-400')}>{score}</span>}
    </span>
  );
  return (
    <span className="grid min-w-0 gap-1">
      {side(g.away, g.awayScore, g.awayScore >= g.homeScore)}
      {side(g.home, g.homeScore, g.homeScore >= g.awayScore)}
    </span>
  );
}

/**
 * A list of games. `base` is the office's address; canScore says which games this person may
 * score (a Score button opens the console).
 */
export function GameList({ games, base, canScore, venueName, showDate = true, regulation = 3, empty }: {
  games: ScheduleGame[];
  base: string;
  canScore: (g: ScheduleGame) => boolean;
  venueName?: (g: ScheduleGame) => string | null;
  showDate?: boolean;
  regulation?: number;
  empty?: React.ReactNode;
}) {
  if (!games.length) return <>{empty ?? null}</>;
  return (
    <ul className="divide-y divide-slate-100">
      {games.map(g => {
        const score = canScore(g) && (g.status === 'scheduled' || g.status === 'live' || g.status === 'final');
        return (
          <li key={g.id} className={cx('grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 px-4 py-3 sm:flex sm:gap-x-4 sm:px-5', g.status === 'cancelled' && 'opacity-60')}>
            <div className="text-sm sm:w-28 sm:shrink-0">
              {showDate && <div className="font-semibold text-slate-900">{formatDay(g.date, 'short')}</div>}
              <div className="text-slate-500">{g.status === 'live' || g.status === 'final' ? (g.gameNumber ? `Game ${g.gameNumber}` : formatTime(g.time)) : formatTime(g.time)}</div>
            </div>
            <Link href={`${base}/games/${g.id}`} className="min-w-0 rounded-md hover:bg-slate-50 focus-visible:bg-slate-50 sm:flex-1">
              <Matchup g={g} />
              <span className="mt-1 block truncate text-xs text-slate-500">
                {[g.gameType !== 'regular' ? (g.gameType === 'playoff' ? `Playoffs${g.gameNumber ? ` · ${g.gameNumber}` : ''}` : 'Exhibition') : null, venueName?.(g), g.ifNecessary ? 'if necessary' : null].filter(Boolean).join(' · ')}
              </span>
            </Link>
            <div className="col-start-2 flex items-center gap-2 empty:hidden sm:w-56 sm:shrink-0 sm:justify-end">
              <GameStatus g={g} regulation={regulation} />
              {score ? (
                <ButtonLink href={`/score/${g.id}`} size="sm" variant={g.status === 'live' ? 'accent' : g.status === 'final' ? 'secondary' : 'primary'} icon={g.status === 'final' ? <ClipboardEdit className="size-4" /> : <PlayCircle className="size-4" />}>
                  {g.status === 'final' ? 'Console' : 'Score'}
                </ButtonLink>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
