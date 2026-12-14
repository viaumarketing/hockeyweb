'use client';
// The score bar: broadcast style, in the teams' colours, with the period and the running clock,
// the power play and its time left, and the shots when asked for. The same bar is the overlay page
// (a browser source in OBS or vMix) and sits over the live video on the watch page.
//
// It keeps itself current from the live updates (/api/live: the score and the clock come in the
// message itself, anything else fetches the state again) and a slow timer, in case they are lost.
// Sizes are in em: whatever holds it sets the font size. Its words are in `locale` (the league's
// language on the overlay pages; English when none is given).
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useLive } from '@/components/live/useLive';
import { cx } from '@/lib/cx';
import { translator, type Locale, type Translator } from '@/lib/i18n';
import {
  applyTicker, newerState, powerPlayNow, ppClock, refetchOn, skatersText, skewFrom, statusOf,
  type Position, type PowerPlay, type ScoreBarPayload, type ScoreBarState, type ScoreBarTeam,
} from './logic';

const INK = '#0b0f19';
const STATUS_BG = '#1d2433';
const AMBER = '#f5b301';

/** Where the bar sits in the frame. */
export const PLACE: Record<Position, string> = {
  'top-left': 'items-start justify-start',
  'top-right': 'items-start justify-end',
  'bottom-left': 'items-end justify-start',
  'bottom-right': 'items-end justify-end',
  top: 'items-start justify-center',
};

function TeamCell({ team }: { team: ScoreBarTeam }) {
  return (
    <div className="flex w-[5.6em] min-w-0 items-center gap-[0.35em] px-[0.4em]" style={{ background: team.color, color: team.text }}>
      {team.logo && (
        <span className="flex size-[1.55em] shrink-0 items-center justify-center rounded-[0.2em] bg-white p-[0.1em]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={team.logo} alt="" className="max-h-full max-w-full object-contain" />
        </span>
      )}
      <span className="min-w-0 flex-1 truncate text-center text-[1.15em] font-extrabold uppercase tracking-wide">{team.abbr}</span>
    </div>
  );
}

function ScoreCell({ n }: { n: number }) {
  return (
    <div className="flex w-[2em] items-center justify-center" style={{ background: INK }}>
      {/* a new key on each goal plays the fade-in again */}
      <span key={n} className="animate-fade-in text-[1.45em] font-extrabold tabular-nums">{n}</span>
    </div>
  );
}

/** A row under the bar lined up with it: something under each team's score. */
function PairRow({ label, away, home, style }: { label: string; away: ReactNode; home: ReactNode; style: CSSProperties }) {
  const half = (n: ReactNode) => (
    <div className="flex w-[7.6em] items-center justify-end">
      <span className="text-[0.72em] font-bold uppercase tracking-wider opacity-75">{label}</span>
      <span className="w-[2em] text-center"><span className="text-[0.95em] font-extrabold tabular-nums">{n}</span></span>
    </div>
  );
  return (
    <div className="flex h-[1.45em] items-stretch" style={style}>
      {half(away)}
      {half(home)}
      <div className="w-[6.2em]" />
    </div>
  );
}

function PowerPlayRow({ team, pp, t }: { team: ScoreBarTeam; pp: PowerPlay; t: Translator }) {
  return (
    <div className="flex h-[1.5em] items-center gap-[0.5em] px-[0.6em]" style={{ background: AMBER, color: INK }}>
      <span className="text-[0.85em] font-extrabold uppercase tracking-wider">{t('Power play')}</span>
      <span className="rounded-[0.15em] px-[0.35em] py-[0.1em]" style={{ background: team.color, color: team.text }}>
        <span className="text-[0.85em] font-extrabold uppercase">{team.abbr}</span>
      </span>
      {pp.skaters !== '5 on 4' && <span className="text-[0.8em] font-bold uppercase">{skatersText(t, pp.skaters)}</span>}
      <span className="ml-auto text-[1em] font-extrabold tabular-nums">{ppClock(pp.left)}</span>
    </div>
  );
}

/** The bar as it stands at `now` (the server's time). */
export function ScoreBarView({ s, now, shots, position, locale = 'en', className }: {
  s: ScoreBarState;
  now: number;
  shots: boolean;
  position: Position;
  locale?: Locale;
  className?: string;
}) {
  const t = translator(locale);
  const st = statusOf(s, now, t);
  const pp = powerPlayNow(s, now);
  const ppTeam = pp ? (pp.teamId === s.home.id ? s.home : s.away) : null;
  const played = s.status === 'live' || s.status === 'final';
  return (
    <div
      className={cx('inline-flex flex-col overflow-hidden rounded-[0.3em] leading-none text-white', position.startsWith('bottom') && 'flex-col-reverse', className)}
      style={{ fontFamily: 'var(--font-barlow), var(--font-display), ui-sans-serif, sans-serif', boxShadow: '0 0.2em 0.8em rgb(0 0 0 / 0.35)' }}
    >
      <div className="flex h-[2.2em] items-stretch">
        <TeamCell team={s.away} />
        <ScoreCell n={played ? s.awayScore : 0} />
        <TeamCell team={s.home} />
        <ScoreCell n={played ? s.homeScore : 0} />
        <div className="flex w-[6.2em] items-center justify-center gap-[0.4em] px-[0.5em]" style={{ background: STATUS_BG }}>
          <span className="whitespace-nowrap text-[0.95em] font-bold uppercase tracking-wide text-white/85">{st.period}</span>
          {st.clock && <span className="text-[1.15em] font-extrabold tabular-nums">{st.clock}</span>}
        </div>
      </div>
      {pp && ppTeam && <PowerPlayRow team={ppTeam} pp={pp} t={t} />}
      {s.shootout && <PairRow label={t('Shootout|bar')} away={s.shootout.away} home={s.shootout.home} style={{ background: '#ffffff', color: INK }} />}
      {shots && played && <PairRow label={t('Shots')} away={s.shots.away} home={s.shots.home} style={{ background: 'rgb(11 15 25 / 0.88)', color: '#ffffff' }} />}
    </div>
  );
}

/**
 * The bar, kept current. stateUrl answers a ScoreBarPayload. follow: the league whose games a
 * camera's address follows (the game can change: a status change anywhere in it checks again).
 */
export function LiveScoreBar({ initial, stateUrl, position, shots, follow = null, locale = 'en', className }: {
  initial: ScoreBarPayload;
  stateUrl: string;
  position: Position;
  shots: boolean;
  follow?: number | null;
  locale?: Locale;
  className?: string;
}) {
  const [game, setGame] = useState<ScoreBarState | null>(initial.game);
  const [now, setNow] = useState(initial.serverNow);
  const skew = useRef(0);
  const soonTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    const t0 = Date.now();
    try {
      const res = await fetch(stateUrl, { cache: 'no-store' });
      if (res.status === 404) {
        setGame(null);
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as ScoreBarPayload;
      skew.current = skewFrom(t0, Date.now(), data.serverNow);
      setGame(cur => newerState(cur, data.game ?? null));
    } catch {
      // the next live update or the timer tries again
    }
  }, [stateUrl]);

  const soon = useCallback(() => {
    if (soonTimer.current) return;
    soonTimer.current = setTimeout(() => {
      soonTimer.current = null;
      void load();
    }, 400);
  }, [load]);

  const gameId = game?.id ?? null;
  const topics = [...(gameId != null ? [`game:${gameId}`] : []), ...(follow ? [`league:${follow}`] : [])];
  useLive(topics, (event, data) => {
    if (event === 'resync') return soon();
    if (event !== 'game') return;
    if (gameId != null && Number(data.id) === gameId) {
      setGame(cur => (cur ? applyTicker(cur, data) : cur));
      if (refetchOn(data.change)) soon();
    } else if (follow && data.change === 'status') {
      soon();
    }
  });

  // the state again on load (it also sets the clock against the server's) and every so often
  const status = game?.status ?? 'none';
  useEffect(() => {
    void load();
    const every = follow ? 60_000 : status === 'live' ? 30_000 : 120_000;
    const t = setInterval(() => {
      if (document.visibilityState !== 'hidden') void load();
    }, every);
    return () => clearInterval(t);
  }, [load, follow, status]);
  useEffect(() => () => {
    if (soonTimer.current) clearTimeout(soonTimer.current);
  }, []);

  // the clock ticks (in tenths in the last minute) while it runs
  const running = !!game && game.status === 'live' && game.clockRunning && game.clockMode !== 'arena' && !game.intermission;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setNow(Date.now() + skew.current), 100);
    return () => clearInterval(t);
  }, [running]);

  if (!game) return null;
  return <ScoreBarView s={game} now={now} shots={shots} position={position} locale={locale} className={className} />;
}
