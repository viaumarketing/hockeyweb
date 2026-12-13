// What a player plays: the sample video for demo cameras, or a Cloudflare Stream player with a
// signed link. Only called for someone who may watch (the caller checks), so a link never
// reaches anyone else.
import 'server-only';
import { BRAND } from '@/lib/brand';
import { safeColor } from '@/lib/text';
import { signStreamToken } from './signing';
import { getVideoSecret } from './secrets';
import { SAMPLE, type CameraRow, type VideoRow } from './state';

export interface PlayerSource {
  /** iframe: the Cloudflare Stream player | video: a plain <video> (demo) */
  kind: 'iframe' | 'video';
  src: string;
  poster: string | null;
  live: boolean;
  /** the sample video of a demo camera */
  sample: boolean;
}

/** customer-<code>.cloudflarestream.com, once a video has told us the code. */
export async function streamHost(): Promise<string | null> {
  const code = await getVideoSecret('stream.customer');
  return code ? `https://customer-${code}.cloudflarestream.com` : null;
}

async function token(sub: string): Promise<string | null> {
  const key = await getVideoSecret('stream.key');
  return key ? signStreamToken(sub, key) : null;
}

/** The Stream player for a video or live input, with a signed link. */
export async function cloudflarePlayerUrl(sub: string, opts: { live?: boolean; poster?: string | null; color?: string | null } = {}): Promise<string | null> {
  const t = await token(sub);
  if (!t) return null;
  const q = new URLSearchParams();
  if (opts.live) {
    q.set('autoplay', 'true');
    q.set('muted', 'true');
  }
  q.set('primaryColor', safeColor(opts.color, BRAND.red));
  q.set('letterboxColor', 'transparent');
  if (opts.poster) q.set('poster', opts.poster);
  const host = await streamHost();
  return host ? `${host}/${t}/iframe?${q}` : `https://iframe.videodelivery.net/${t}?${q}`;
}

/** A still from a recording, a third of the way in (at most 10 minutes). */
export async function cloudflareThumbnail(videoUid: string, durationSec: number | null): Promise<string | null> {
  const host = await streamHost();
  if (!host) return null;
  const t = await token(videoUid);
  if (!t) return null;
  const at = durationSec ? Math.min(600, Math.floor(durationSec / 3)) : 0;
  return `${host}/${t}/thumbnails/thumbnail.jpg?time=${at}s&height=360`;
}

export async function liveSource(cam: CameraRow, color?: string | null): Promise<PlayerSource | null> {
  if (cam.provider === 'demo') return { kind: 'video', src: SAMPLE.src, poster: SAMPLE.poster, live: true, sample: true };
  if (cam.provider === 'cloudflare' && cam.inputId) {
    const src = await cloudflarePlayerUrl(cam.inputId, { live: true, color });
    return src ? { kind: 'iframe', src, poster: null, live: true, sample: false } : null;
  }
  return null;
}

export async function replaySource(v: VideoRow, color?: string | null): Promise<PlayerSource | null> {
  if (v.provider === 'demo') return { kind: 'video', src: SAMPLE.src, poster: SAMPLE.poster, live: false, sample: true };
  if (v.provider === 'cloudflare') {
    const poster = await cloudflareThumbnail(v.videoId, v.durationSec);
    const src = await cloudflarePlayerUrl(v.videoId, { poster, color });
    return src ? { kind: 'iframe', src, poster, live: false, sample: false } : null;
  }
  return null;
}

/** A still for a replay card (only for someone who may watch it). */
export async function replayThumbnail(v: Pick<VideoRow, 'provider' | 'videoId' | 'durationSec'>): Promise<string | null> {
  if (v.provider === 'demo') return SAMPLE.poster;
  if (v.provider === 'cloudflare') return cloudflareThumbnail(v.videoId, v.durationSec);
  return null;
}
