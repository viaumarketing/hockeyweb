// The picture of a news story, safe to use in client components: its own photo, or for a game recap
// the game's score picture (the one a shared game link shows), so every recap has the final score up top.
import { mediaUrl } from '@/lib/storage-url';

export interface StoryPictureFields {
  imageKey: string | null;
  kind?: string | null;
  gameId?: number | null;
  /** the game's version: the picture is then cached for good, and a corrected score gets a new one */
  gameVersion?: number | null;
}

/** The score picture of a game: 1200×630, or 1080×1080 when square. */
export function scorePicture(gameId: number, o: { version?: number | null; square?: boolean } = {}): string {
  const q = new URLSearchParams();
  if (o.square) q.set('format', 'square');
  if (o.version != null) q.set('v', String(o.version));
  const s = q.toString();
  return `/api/og/game/${gameId}${s ? `?${s}` : ''}`;
}

export function storyImage(s: StoryPictureFields): string | null {
  return mediaUrl(s.imageKey) ?? (s.kind === 'recap' && s.gameId ? scorePicture(s.gameId, { version: s.gameVersion }) : null);
}

/** Whether a story's picture is the score picture (it carries the score itself: nothing goes over it). */
export const isScorePicture = (s: StoryPictureFields) => !s.imageKey && s.kind === 'recap' && !!s.gameId;
