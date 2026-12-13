// The video for one game, shown in the game centre: the live stream or the replay, or what it
// takes to watch (sign in, a package, a game pass). Owned by the video module.
import type { Site } from '@/lib/leagues';

export async function GameVideo(_props: { site: Site; gameId: number }) {
  return null;
}
