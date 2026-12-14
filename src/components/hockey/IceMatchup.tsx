// A game drawn as centre ice: the visitors on their colour at the left, the home team on theirs at
// the right, the centre line between them and the score (or the puck-drop time) on the faceoff
// circle. The home page's featured game and the game centre's scoreboard both use it. It renders
// on the server and in the browser, so the site's language comes in as `locale` (English by default).
import Link from 'next/link';
import type { ComponentProps } from 'react';
import { GameClock } from '@/components/live/GameClock';
import { LiveDot } from '@/components/ui/Badge';
import { cx } from '@/lib/cx';
import { formatTime } from '@/lib/dates';
import { translator, type Locale } from '@/lib/i18n';
import { siteTime } from '@/lib/i18n/format';
import { TeamLogo, type LogoTeam } from './TeamLogo';

const hex = (c: string | null | undefined, d: string) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c! : d);

function rgbOf(c: string): [number, number, number] {
  const n = parseInt(c.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Two teams in near-identical colours: the home side takes its second colour, or a darker shade. */
function apart(away: string, home: string, homeSecond: string | null | undefined): string {
  // "redmean": a cheap distance that follows the eye better than plain RGB, above all for dark colours
  const near = (a: string, b: string) => {
    const [r1, g1, b1] = rgbOf(a), [r2, g2, b2] = rgbOf(b);
    const rm = (r1 + r2) / 2;
    return Math.sqrt((2 + rm / 256) * (r1 - r2) ** 2 + 4 * (g1 - g2) ** 2 + (2 + (255 - rm) / 256) * (b1 - b2) ** 2) < 60;
  };
  if (!near(away, home)) return home;
  const second = hex(homeSecond, '');
  if (second && !near(away, second)) return second;
  const [r, g, b] = rgbOf(home).map(v => Math.round(v * 0.55));
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

function ink(bg: string) {
  const n = parseInt(bg.slice(1), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.62 ? '#0f172a' : '#ffffff';
}

function Side({ team, bg, rec, side, score, dim, show, teamHref }: {
  team: LogoTeam; bg: string; rec?: string | null; side: 'away' | 'home'; score: number; dim: boolean; show: boolean; teamHref?: string;
}) {
  const away = side === 'away';
  const logo = (
    <>
      <TeamLogo team={team} size={56} className="sm:hidden" />
      <TeamLogo team={team} size={80} className="hidden sm:block lg:hidden" />
      <TeamLogo team={team} size={92} className="hidden lg:block" />
    </>
  );
  const plate = 'relative flex size-20 shrink-0 items-center justify-center rounded-full bg-white shadow-[0_6px_24px_-6px_rgb(0_0_0/0.45)] sm:size-28 lg:size-32';
  return (
    <div
      className={cx(
        'relative flex min-w-0 items-center gap-4 px-4 py-8 sm:gap-6 sm:py-12 lg:py-16',
        // the inner side leaves room for the faceoff circle
        away ? 'flex-col sm:flex-row-reverse sm:pr-28 sm:pl-6 sm:text-right lg:pr-36' : 'flex-col sm:flex-row sm:pr-6 sm:pl-28 lg:pl-36',
      )}
      style={{ backgroundColor: bg, color: ink(bg) }}
    >
      {/* light falls off toward the centre line */}
      <div aria-hidden className={cx('pointer-events-none absolute inset-0', away ? 'bg-gradient-to-r' : 'bg-gradient-to-l', 'from-transparent from-40% to-black/30')} />
      {teamHref
        ? <Link href={teamHref} className={cx(plate, 'transition-transform hover:scale-105')}>{logo}</Link>
        : <span className={plate}>{logo}</span>}
      <div className={cx('relative min-w-0 text-center', away ? 'sm:text-right' : 'sm:text-left')}>
        <p className="text-sm font-medium opacity-80 sm:text-base">{team.city}</p>
        <p className="font-display text-2xl leading-[0.95] font-extrabold uppercase sm:text-4xl lg:text-5xl">
          {teamHref ? <Link href={teamHref} className="hover:underline">{team.name}</Link> : team.name}
        </p>
        {rec && <p className="mt-1.5 text-sm font-semibold tabular-nums opacity-80">{rec}</p>}
        {show && <p className={cx('score mt-2 text-5xl sm:hidden', dim && 'opacity-70')}>{score}</p>}
      </div>
    </div>
  );
}

export interface IceMatchupProps {
  away: LogoTeam;
  home: LogoTeam;
  awayRec?: string | null;
  homeRec?: string | null;
  awayHref?: string;
  homeHref?: string;
  status: string;
  awayScore: number;
  homeScore: number;
  finalType: string | null;
  time: string | null;
  clock: ComponentProps<typeof GameClock>['clock'];
  regulation: number;
  /** the site's language */
  locale?: Locale;
}

export function IceMatchup(p: IceMatchupProps) {
  const show = p.status === 'live' || p.status === 'final';
  const homeWon = p.status === 'final' && p.homeScore > p.awayScore;
  const awayWon = p.status === 'final' && p.awayScore > p.homeScore;
  const t = translator(p.locale ?? 'en');
  const fr = t.locale === 'fr';
  const finalLabel = p.finalType === 'OT' ? t('Final/OT') : p.finalType === 'SO' ? t('Final/SO') : t('Final');
  // "7:30" over "PM"; in French the 24-hour time on its own ("19 h 30")
  const [clockTime, meridiem] = fr ? [siteTime('fr', p.time), ''] : formatTime(p.time).split(' ');
  const awayBg = hex(p.away.primaryColor, '#334155');
  const homeBg = apart(awayBg, hex(p.home.primaryColor, '#475569'), p.home.secondaryColor);
  return (
    <div className="relative grid grid-cols-2">
      <Side team={p.away} bg={awayBg} rec={p.awayRec} side="away" score={p.awayScore} dim={p.status === 'final' && !awayWon} show={show} teamHref={p.awayHref} />
      <Side team={p.home} bg={homeBg} rec={p.homeRec} side="home" score={p.homeScore} dim={p.status === 'final' && !homeWon} show={show} teamHref={p.homeHref} />
      {/* the centre line */}
      <div aria-hidden className="absolute inset-y-0 left-1/2 w-1.5 -translate-x-1/2 bg-accent sm:w-2" />
      {/* the faceoff circle, with the score or the time on it; on phones level with the logos, clear of the names */}
      <div className="pointer-events-none absolute top-[4.5rem] left-1/2 -translate-x-1/2 -translate-y-1/2 sm:top-1/2">
        <div
          className="flex size-24 flex-col items-center justify-center rounded-full border-[3px] border-accent bg-brand text-brand-contrast shadow-[0_0_0_6px_rgb(255_255_255/0.12),0_12px_40px_-8px_rgb(0_0_0/0.55)] sm:size-44 lg:size-52"
          aria-live={p.status === 'live' ? 'polite' : undefined}
        >
          {show ? (
            <>
              <p className="hidden items-center gap-3 sm:flex">
                <span className={cx('score text-6xl lg:text-7xl', p.status === 'final' && !awayWon && 'opacity-60')}>{p.awayScore}</span>
                <span aria-hidden className="h-1 w-4 bg-current opacity-40" />
                <span className="sr-only">{t('to|score')}</span>
                <span className={cx('score text-6xl lg:text-7xl', p.status === 'final' && !homeWon && 'opacity-60')}>{p.homeScore}</span>
              </p>
              <p className="flex items-center gap-1.5 text-center font-display text-sm font-extrabold uppercase sm:mt-2 sm:text-base">
                {p.status === 'live'
                  ? <><LiveDot /><GameClock clock={p.clock} regulation={p.regulation} className="tabular-nums" /></>
                  : finalLabel}
              </p>
            </>
          ) : p.status === 'scheduled' ? (
            <>
              <p className="text-[0.6875rem] font-semibold opacity-75 sm:text-sm">{t('Puck drop')}</p>
              <p className={cx('score', fr ? 'text-2xl sm:text-5xl' : 'text-3xl sm:text-6xl')}>{clockTime}</p>
              {meridiem && <p className="font-display text-xs font-extrabold uppercase opacity-80 sm:text-base">{meridiem}</p>}
            </>
          ) : (
            <p className="px-3 text-center font-display text-sm font-extrabold uppercase sm:text-lg">{p.status === 'postponed' ? t('Postponed') : t('Cancelled')}</p>
          )}
        </div>
      </div>
    </div>
  );
}
