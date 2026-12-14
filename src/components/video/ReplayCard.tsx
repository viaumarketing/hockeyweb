// A replay in a grid: a still from it (for someone who may watch it) or the two teams' colours,
// the final score and the running time. In the league site's language (`t`; the platform's pages
// are in English).
import Link from 'next/link';
import { Lock, Play } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import type { CardTeam } from '@/components/hockey/summary';
import { cx } from '@/lib/cx';
import { translator, type Translator } from '@/lib/i18n';
import { siteDay } from '@/lib/i18n/format';
import { VideoCover } from './VideoCover';

export interface ReplayCardProps {
  href: string;
  home: CardTeam;
  away: CardTeam;
  homeScore: number;
  awayScore: number;
  finalType: string | null;
  date: string;
  durationSec: number | null;
  parts: number;
  /** a still, only for someone who may watch */
  thumb: string | null;
  locked: boolean;
  /** the league, on cross-league lists */
  label?: string | null;
  className?: string;
  t?: Translator;
}

/** 7265 → "2:01:05" */
export function videoClock(sec: number | null | undefined): string | null {
  const t = Math.floor(Number(sec) || 0);
  if (t <= 0) return null;
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  const ss = String(s).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

const EN = translator('en');
const finalLabel = (type: string | null, t: Translator) => (type === 'OT' ? t('Final/OT') : type === 'SO' ? t('Final/SO') : t('Final'));
const short = (team: CardTeam) => team.abbr || team.name;
const ariaLabel = (p: ReplayCardProps, t: Translator) =>
  `${t('Replay: {away} {awayScore}, {home} {homeScore}, {date}', {
    away: `${p.away.city ?? ''} ${p.away.name}`, awayScore: p.awayScore, home: `${p.home.city ?? ''} ${p.home.name}`, homeScore: p.homeScore, date: siteDay(t.locale, p.date, 'long'),
  })}${p.locked ? ` ${t('(needs a pass)')}` : ''}`.replace(/\s+/g, ' ');

/** the picture: a still, or the teams' colours; play (or a lock) and the running time over it */
function Still({ p, small, t }: { p: ReplayCardProps; small: boolean; t: Translator }) {
  const clock = videoClock(p.durationSec);
  return (
    <div className={cx('relative aspect-video overflow-hidden bg-slate-900 ring-1 ring-white/10 transition duration-300 group-hover:ring-white/35', small ? 'w-36 shrink-0 rounded-lg' : 'rounded-xl')}>
      {p.thumb ? (
        <img src={p.thumb} alt="" loading="lazy" className="absolute inset-0 size-full object-cover transition duration-500 group-hover:scale-[1.04]" />
      ) : (
        <VideoCover home={p.home} away={p.away} compact className="absolute inset-0 transition duration-500 group-hover:scale-[1.04]" />
      )}
      <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/0 to-black/0" />
      {p.label && !small && (
        <span className="absolute left-2 top-2 rounded bg-white/90 px-1.5 py-0.5 text-[0.6875rem] font-bold uppercase tracking-wide text-slate-900">{p.label}</span>
      )}
      <span
        aria-hidden
        className={cx(
          'absolute inline-flex items-center justify-center rounded-full ring-1 ring-inset backdrop-blur-sm transition duration-300',
          small ? 'bottom-1.5 left-1.5 size-6' : 'bottom-2 left-2 size-8',
          p.locked ? 'bg-black/55 ring-white/25' : 'bg-black/55 ring-white/30 group-hover:scale-110 group-hover:bg-accent group-hover:text-accent-contrast group-hover:ring-transparent',
        )}
      >
        {p.locked ? <Lock className={small ? 'size-3' : 'size-3.5'} /> : <Play className={cx('translate-x-px fill-current', small ? 'size-3' : 'size-3.5')} />}
      </span>
      <span className={cx('absolute flex items-center gap-1', small ? 'bottom-1.5 right-1.5' : 'bottom-2 right-2')}>
        {p.parts > 1 && !small && <span className="rounded bg-black/75 px-1.5 py-0.5 text-[0.6875rem] font-semibold">{t.n(p.parts, '{n} part', '{n} parts')}</span>}
        {clock && <span className="rounded bg-black/75 px-1.5 py-0.5 text-[0.6875rem] font-semibold tabular-nums">{clock}</span>}
      </span>
    </div>
  );
}

/** "SLK 2 – 7 IRW", the winner in bold */
function Score({ p, logos }: { p: ReplayCardProps; logos: boolean }) {
  const awayWon = p.awayScore > p.homeScore;
  const homeWon = p.homeScore > p.awayScore;
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm">
      {logos && <TeamLogo team={p.away} size={20} />}
      <span className={cx('truncate', awayWon ? 'font-bold text-white' : 'font-medium text-white/70')}>{short(p.away)}</span>
      <span className={cx('score text-base', awayWon ? 'text-white' : 'text-white/60')}>{p.awayScore}</span>
      <span className="text-white/35" aria-hidden>–</span>
      <span className={cx('score text-base', homeWon ? 'text-white' : 'text-white/60')}>{p.homeScore}</span>
      <span className={cx('truncate', homeWon ? 'font-bold text-white' : 'font-medium text-white/70')}>{short(p.home)}</span>
      {logos && <TeamLogo team={p.home} size={20} />}
    </div>
  );
}

/** a replay in a grid, or (row) a line in a side list: the picture small on the left */
export function ReplayCard({ row = false, ...p }: ReplayCardProps & { row?: boolean }) {
  const t = p.t ?? EN;
  if (row) {
    return (
      <Link
        href={p.href}
        aria-label={ariaLabel(p, t)}
        className={cx('group flex items-center gap-3 rounded-xl outline-offset-4 focus-visible:outline-2 focus-visible:outline-white', p.className)}
      >
        <Still p={p} small t={t} />
        <div className="min-w-0 flex-1">
          <Score p={p} logos={false} />
          <p className="mt-0.5 text-xs text-white/55">{finalLabel(p.finalType, t)} · {siteDay(t.locale, p.date, 'short')}</p>
          {(p.label || p.parts > 1) && (
            <p className="mt-0.5 text-xs text-white/45">{[p.label, p.parts > 1 ? t.n(p.parts, '{n} part', '{n} parts') : null].filter(Boolean).join(' · ')}</p>
          )}
        </div>
      </Link>
    );
  }
  return (
    <Link
      href={p.href}
      aria-label={ariaLabel(p, t)}
      className={cx('group block rounded-xl outline-offset-4 focus-visible:outline-2 focus-visible:outline-white', p.className)}
    >
      <Still p={p} small={false} t={t} />
      <div className="mt-2.5">
        <Score p={p} logos />
      </div>
      <p className="mt-0.5 text-xs text-white/55">{finalLabel(p.finalType, t)} · {siteDay(t.locale, p.date, 'short')}</p>
    </Link>
  );
}
