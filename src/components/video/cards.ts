// Card data for the watch pages. Whether each card is locked (and so whether it gets a still,
// which carries a signed link) is decided per viewer and per game: a game pass or a free game
// unlocks one card.
import 'server-only';
import { toSummary } from '@/components/hockey/summary';
import type { Viewer } from '@/lib/auth/permissions';
import type { League } from '@/lib/leagues';
import { watchAccess } from '@/lib/video/access';
import { replayThumbnail } from '@/lib/video/playback';
import type { Broadcast, ReplayItem } from '@/lib/video/queries';
import type { BroadcastItem } from './LiveBroadcasts';
import type { ReplayCardProps } from './ReplayCard';

export function replayCards(
  league: League, items: ReplayItem[], viewer: Viewer | null, link: (gameId: number) => string, label: string | null = null,
): Promise<ReplayCardProps[]> {
  return Promise.all(items.map(async it => {
    const access = await watchAccess(viewer, league, it.game, 'replay');
    const thumb = access.ok && it.first.provider === 'cloudflare' ? await replayThumbnail(it.first) : null;
    return {
      href: link(it.game.id), home: it.game.home, away: it.game.away, homeScore: it.game.homeScore, awayScore: it.game.awayScore,
      finalType: it.game.finalType, date: it.game.date, durationSec: it.durationSec, parts: it.parts, thumb, locked: !access.ok, label,
    };
  }));
}

export function broadcastItems(
  league: League, list: Broadcast[], viewer: Viewer | null, link: (gameId: number) => string, label: string | null = null,
): Promise<BroadcastItem[]> {
  return Promise.all(list.map(async b => {
    const access = await watchAccess(viewer, league, b.game, 'live');
    return {
      game: toSummary(b.game, link(b.game.id), league.rules.periods.count, { leagueLabel: label }),
      state: b.video.state === 'pregame' || b.video.state === 'waiting' ? b.video.state : 'live',
      camera: b.video.camera?.name ?? null,
      locked: !access.ok,
    };
  }));
}
