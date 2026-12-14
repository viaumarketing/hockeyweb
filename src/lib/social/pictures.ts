// The addresses of the pictures posts carry and offices download: the score picture of a game and
// the players-of-the-week picture, as PNG or JPEG (Instagram takes nothing else). Safe anywhere.
import { env } from '@/lib/env';
import type { StarPeriod } from '@/lib/people/star-rules';

/** The score picture of a game as a JPEG, square (1080×1080), at the platform's own address. */
export function scorePictureJpeg(gameId: number, version: number | null | undefined): string {
  const q = new URLSearchParams({ format: 'square' });
  if (version != null) q.set('v', String(version));
  q.set('type', 'jpeg');
  return `${env.appUrl}/api/og/game/${gameId}?${q}`;
}

/** The players-of-the-week (or month) picture: square, or wide (1200×630); a JPEG, a download, or at the platform's own address when asked. */
export function starsPictureUrl(slug: string, period: StarPeriod, start: string, o: { wide?: boolean; jpeg?: boolean; version?: number | null; download?: boolean; absolute?: boolean } = {}): string {
  const q = new URLSearchParams();
  if (o.wide) q.set('format', 'wide');
  if (o.version != null) q.set('v', String(o.version));
  if (o.jpeg) q.set('type', 'jpeg');
  if (o.download) q.set('download', '1');
  const s = q.toString();
  return `${o.absolute ? env.appUrl : ''}/api/og/stars/${slug}/${period}/${start}${s ? `?${s}` : ''}`;
}
