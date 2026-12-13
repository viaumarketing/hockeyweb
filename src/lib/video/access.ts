// Who may watch a game's video: the league's rule (free, with an account, or with a package or
// pass, in @/lib/commerce/access), plus games the office made free to anyone signed in.
import 'server-only';
import { videoAccess, type Access } from '@/lib/commerce/access';
import type { Viewer } from '@/lib/auth/permissions';
import { resolveSettings } from '@/lib/hockey/settings';
import type { LeagueRow } from '@/lib/leagues';
import type { GameRow } from './state';

export type WatchKind = 'live' | 'replay';

export async function watchAccess(
  viewer: Viewer | null,
  league: Pick<LeagueRow, 'id' | 'settings'>,
  game: Pick<GameRow, 'id' | 'freeVideo'> | null,
  kind: WatchKind,
): Promise<Access> {
  const a = await videoAccess(viewer, league, { kind, gameId: game?.id ?? null });
  if (a.ok || !game?.freeVideo) return a;
  // a game the office made free: anyone signed in
  if (resolveSettings(league.settings).video.access !== 'package') return a;
  return viewer ? { ok: true, reason: 'account', purchaseId: null } : { ok: false, reason: 'signin' };
}

/** How a league's video is watched, in words. */
export function accessLabel(access: string): string {
  if (access === 'free') return 'Free to watch';
  if (access === 'account') return 'Free with an account';
  return 'With a package or game pass';
}
