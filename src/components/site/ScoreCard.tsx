// A scoreboard card with more than the score: records, goal scorers, shots, stars, and links to
// the box score and the video. Used by the scores pages and team pages.
import Link from 'next/link';
import { PlayCircle } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { GameClock } from '@/components/live/GameClock';
import { LiveDot } from '@/components/ui/Badge';
import { cx } from '@/lib/cx';
import type { Translator } from '@/lib/i18n';
import { dayText, finalText, timeText } from '@/lib/site/i18n';
import { siteText } from '@/lib/site/language';
import type { ScoreGame } from '@/lib/site/scores';

function Status({ g, regulation, showDate, t }: { g: ScoreGame; regulation: number; showDate?: boolean; t: Translator }) {
  if (g.status === 'live') {
    return (
      <span className="flex items-center gap-1.5 font-semibold text-live">
        <LiveDot />
        <GameClock regulation={regulation} className="tabular-nums" clock={{
          status: g.status, period: g.period, intermission: g.intermission, clockMode: g.clockMode, clockRemainingMs: g.clockRemainingMs,
          clockRunning: g.clockRunning, clockStartedAt: g.clockStartedAt ? g.clockStartedAt.getTime() : null,
        }} />
      </span>
    );
  }
  const day = showDate ? <span className="font-medium normal-case text-slate-500">{dayText(t, g.date, 'short')}</span> : null;
  const label = (text: string, tone: string) => <span className="flex items-center gap-3"><span className={cx('font-display text-[0.9375rem] font-extrabold uppercase', tone)}>{text}</span>{day}</span>;
  if (g.status === 'final') return label(finalText(t, g.finalType === 'OT' || g.finalType === 'SO' ? g.finalType : null), 'text-slate-900');
  if (g.status === 'postponed') return label(t('Postponed'), 'text-amber-700');
  if (g.status === 'cancelled') return label(t('Cancelled'), 'text-slate-400');
  const time = timeText(t, g.time);
  return label(g.ifNecessary ? t('{time}, if necessary', { time }) : time, 'text-slate-700');
}

function TeamLine({ team, rec, score, show, dim, shots, t }: {
  team: ScoreGame['home']; rec: string | null; score: number; show: boolean; dim: boolean; shots: number | null; t: Translator;
}) {
  return (
    <div className="flex items-center gap-3">
      <TeamLogo team={team} size={34} />
      <div className="min-w-0 flex-1">
        <p className={cx('truncate font-display text-lg leading-tight font-extrabold uppercase', dim ? 'text-slate-500' : 'text-slate-900')}>{team.city} {team.name}</p>
        {(rec || shots != null) && (
          <p className="flex gap-3 text-xs text-slate-500">{rec && <span className="tabular-nums">{rec}</span>}{shots != null && <span>{t.n(shots, '{n} shots|one', '{n} shots')}</span>}</p>
        )}
      </div>
      {show && <span className={cx('score text-[2.25rem]', dim ? 'text-slate-400' : 'text-slate-900')}>{score}</span>}
    </div>
  );
}

export async function ScoreCard({ g, gameHref, watchHref, regulation, showDate, leagueLabel, t: given }: {
  g: ScoreGame;
  gameHref: string;
  watchHref?: string | null;
  regulation: number;
  showDate?: boolean;
  leagueLabel?: string | null;
  t?: Translator;
}) {
  const t = await siteText(given);
  const played = g.status === 'live' || g.status === 'final';
  const homeWon = g.status === 'final' && g.homeScore > g.awayScore;
  const awayWon = g.status === 'final' && g.awayScore > g.homeScore;
  const abbr = (tid: number) => (tid === g.homeTeamId ? g.home.abbr : g.away.abbr);
  return (
    <article className={cx('flex flex-col rounded-card border bg-white', g.status === 'live' ? 'border-live/50 ring-1 ring-live/20' : 'border-line')}>
      <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2 text-xs">
        <Status g={g} regulation={regulation} showDate={showDate} t={t} />
        <span className="flex min-w-0 items-center gap-2 text-slate-500">
          {g.gameType === 'playoff' && <span className="rounded-sm bg-accent px-1.5 py-px font-bold text-accent-contrast">{g.gameNumber ? t('Playoffs, game {n}', { n: String(g.gameNumber).replace(/\D/g, '') || g.gameNumber }) : t('Playoffs')}</span>}
          {g.gameType === 'exhibition' && <span className="font-semibold">{t('Exhibition')}</span>}
          {leagueLabel && <span className="font-semibold">{leagueLabel}</span>}
          {!leagueLabel && g.venueName && <span className="hidden truncate sm:inline">{g.venueName}</span>}
        </span>
      </div>
      <div className="space-y-2.5 px-4 py-3.5" aria-live={g.status === 'live' ? 'polite' : undefined}>
        <TeamLine team={g.away} rec={g.awayRec} score={g.awayScore} show={played} dim={g.status === 'final' && !awayWon} shots={played && g.shots ? g.shots.away : null} t={t} />
        <TeamLine team={g.home} rec={g.homeRec} score={g.homeScore} show={played} dim={g.status === 'final' && !homeWon} shots={played && g.shots ? g.shots.home : null} t={t} />
      </div>
      {(g.scorers.length > 0 || g.stars.length > 0) && (
        <div className="space-y-1 border-t border-line/70 px-4 py-2.5 text-xs text-slate-600">
          {g.scorers.map(s => (
            <p key={s.teamId}><span className="font-semibold text-slate-800">{abbr(s.teamId)}</span> {s.text}</p>
          ))}
          {g.stars.length > 0 && <p><span className="font-semibold text-slate-800">{t('Stars')}</span> {g.stars.map((s, i) => `${i + 1}. ${s}`).join('  ')}</p>}
        </div>
      )}
      <div className="mt-auto flex items-center gap-4 border-t border-line/70 px-4 py-2 text-sm">
        <Link href={gameHref} className="font-semibold text-brand hover:underline">
          {played ? t('Box score') : g.status === 'scheduled' ? t('Preview') : t('Game details')}
        </Link>
        {watchHref && g.hasVideo && (g.status === 'live' || g.status === 'final') && (
          <Link href={watchHref} className="flex items-center gap-1 font-semibold text-slate-600 hover:text-slate-900">
            <PlayCircle className="size-4 text-brand" aria-hidden /> {g.status === 'live' ? t('Watch live') : t('Replay')}
          </Link>
        )}
      </div>
    </article>
  );
}
