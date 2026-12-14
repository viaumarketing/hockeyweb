// On a game's office page: when the camera that streams the game is a Spiideo camera, say so, with
// a link to its setup for whoever may see it, and when the game's broadcast should go live. Renders
// a line of the page's details list (<dt>/<dd>), or nothing.
import Link from 'next/link';
import type { Viewer } from '@/lib/auth/permissions';
import { formatDay, formatTime } from '@/lib/dates';
import { canSeeCamera, leagueVenue } from '@/lib/video/office';
import { GO_LIVE_MINUTES, goLiveLocal } from '@/lib/video/spiideo';
import { cameraForGame, type GameRow } from '@/lib/video/state';

export async function SpiideoGameNote({ league, game, viewer }: {
  league: { id: number; slug: string; timezone: string };
  game: GameRow;
  viewer: Viewer;
}) {
  if (game.status === 'cancelled' || game.status === 'postponed' || game.autoCancelled) return null;
  const cam = await cameraForGame(game);
  if (!cam || cam.source !== 'spiideo') return null;
  const [venue, open] = await Promise.all([leagueVenue(league.id, cam.venueId), canSeeCamera(viewer, cam)]);
  const live = game.status === 'scheduled' && game.time ? goLiveLocal(game, league.timezone) : null;
  const receiving = cam.provider === 'cloudflare' && cam.state === 'on';
  return (
    <div className="sm:col-span-2">
      <dt className="eyebrow">Video</dt>
      <dd className="mt-0.5 space-y-0.5">
        <p className="flex flex-wrap items-center gap-x-2">
          <span>{venue ? `Streams from the Spiideo camera at ${venue.name}` : `Streams from the Spiideo camera “${cam.name}”`}</span>
          {open && <Link href={`/office/${league.slug}/video/cameras/${cam.id}`} className="text-xs font-medium text-brand hover:underline">Spiideo setup</Link>}
        </p>
        {live && (
          <p className="text-slate-500">
            Its broadcast in Spiideo Play should go live at {formatTime(live.time)}{live.date !== game.date ? ` on ${formatDay(live.date, 'short')}` : ''}, {GO_LIVE_MINUTES} minutes before the start.
          </p>
        )}
        {game.status === 'live' && cam.provider === 'cloudflare' && (
          <p className={receiving ? 'font-medium text-red-600' : 'text-slate-500'}>
            {receiving ? 'Receiving the broadcast now.' : 'Nothing is coming in from Spiideo: check that the game’s broadcast is live there.'}
          </p>
        )}
      </dd>
    </div>
  );
}
