'use client';
// The home page's featured game at centre ice (IceMatchup), with when and where it is played and
// links to the game centre, the video and tickets. The score and clock follow the game live.
import Link from 'next/link';
import { useState } from 'react';
import { MapPin, PlayCircle, Ticket } from 'lucide-react';
import { IceMatchup } from '@/components/hockey/IceMatchup';
import { applyTicker, type GameSummary } from '@/components/hockey/summary';
import { useLive } from '@/components/live/useLive';
import { useT } from '@/lib/i18n/client';
import { siteDay, siteTime } from '@/lib/i18n/format';

export interface CentreIceGame extends GameSummary {
  venueName: string | null;
  homeRec: string | null;
  awayRec: string | null;
  /** "Tonight", "Final", "Next game"... the game's place in the league's week */
  when: string;
  watchHref?: string | null;
  ticketsHref?: string | null;
}

export function CentreIce({ game, topics }: { game: CentreIceGame; topics: string[] }) {
  const [g, setG] = useState(game);
  const [seen, setSeen] = useState(game);
  if (seen !== game) {
    setSeen(game);
    setG(game);
  }
  useLive(topics, (event, data) => {
    if (event === 'game') setG(cur => ({ ...cur, ...applyTicker(cur, data) }));
  });
  const show = g.status === 'live' || g.status === 'final';
  const t = useT();
  const day = siteDay(t.locale, g.date, 'long');
  return (
    <section aria-labelledby="featured-game" className="relative overflow-hidden bg-brand-deep">
      <h2 id="featured-game" className="sr-only">
        {t('{when}: {away} at {home}', { when: g.when, away: `${g.away.city} ${g.away.name}`.trim(), home: `${g.home.city} ${g.home.name}`.trim() })}
      </h2>
      <IceMatchup
        away={g.away} home={g.home} awayRec={g.awayRec} homeRec={g.homeRec}
        status={g.status} awayScore={g.awayScore} homeScore={g.homeScore} finalType={g.finalType}
        time={g.time} clock={g} regulation={g.regulation} locale={t.locale}
      />
      <div className="relative border-t border-white/10 bg-brand-deep text-brand-contrast">
        <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm">
            <span className="font-display text-lg font-extrabold uppercase">{g.when}</span>
            <span className="opacity-85">{g.status === 'scheduled' && g.time ? t('{day}, {time}', { day, time: siteTime(t.locale, g.time) }) : day}</span>
            {g.venueName && <span className="flex items-center gap-1.5 opacity-85"><MapPin className="size-4" aria-hidden />{g.venueName}</span>}
          </p>
          <div className="flex flex-wrap gap-2">
            <Link href={g.href} className="inline-flex h-10 items-center rounded bg-accent px-4 text-sm font-bold text-accent-contrast hover:brightness-110">
              {show ? t('Game centre') : t('Preview')}
            </Link>
            {g.watchHref && (
              <Link href={g.watchHref} className="inline-flex h-10 items-center gap-1.5 rounded border border-white/25 px-4 text-sm font-semibold hover:bg-white/10">
                <PlayCircle className="size-4" aria-hidden /> {g.status === 'live' ? t('Watch live') : g.status === 'final' ? t('Replay') : t('Watch')}
              </Link>
            )}
            {g.ticketsHref && g.status === 'scheduled' && (
              <a href={g.ticketsHref} target="_blank" rel="noopener noreferrer" className="inline-flex h-10 items-center gap-1.5 rounded border border-white/25 px-4 text-sm font-semibold hover:bg-white/10">
                <Ticket className="size-4" aria-hidden /> {t('Tickets')}
              </a>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
