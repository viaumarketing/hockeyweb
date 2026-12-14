'use client';
// The player: Cloudflare Stream's own player (an iframe, with a signed link) or a plain <video>
// for demo cameras. A replay in several parts (the camera reconnected) gets a part picker.
//
// The page around it is refreshed by live updates; a player that is already playing keeps its
// link (each part is known by its key), so a refresh never restarts the video.
import { useRef, useState, type ReactNode } from 'react';
import { cx } from '@/lib/cx';
import { useT } from '@/lib/i18n/client';
import { runtime } from '@/lib/hockey/format';
import { useWatchTime, type WatchTrack } from './useWatchTime';

export interface PlayerPart {
  /** stays the same for the same video: "live:12", "video:340" */
  key: string;
  label: string;
  durationSec: number | null;
  kind: 'iframe' | 'video';
  src: string;
  poster: string | null;
  live: boolean;
}

/** The red "Live" tag in the player's corner. */
export function LiveBadge() {
  const t = useT();
  return (
    <span className="pointer-events-none absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-md bg-live px-2 py-1 text-xs font-bold uppercase tracking-wider text-white shadow-lg">
      <span aria-hidden className="inline-block size-1.5 animate-live rounded-full bg-white" /> {t('Live')}
    </span>
  );
}

export function VideoPlayer({ parts, title, track, theatre = false, className, overlay }: {
  parts: PlayerPart[];
  title: string;
  track: WatchTrack | null;
  theatre?: boolean;
  className?: string;
  /** drawn over a live part in place of the Live tag (the score bar on the watch page) */
  overlay?: ReactNode;
}) {
  const tr = useT();
  // keep the links of parts already known; add new parts as they arrive
  const [known, setKnown] = useState<PlayerPart[]>(parts);
  const sig = parts.map(p => p.key).join('|');
  const [seen, setSeen] = useState(sig);
  if (sig !== seen) {
    setSeen(sig);
    setKnown(prev => parts.map(p => prev.find(x => x.key === p.key) ?? p));
  }
  const [activeKey, setActiveKey] = useState(parts[0]?.key ?? '');
  const cur = known.find(p => p.key === activeKey) ?? known[0];
  const el = useRef<HTMLVideoElement | HTMLIFrameElement | null>(null);
  useWatchTime(cur ? track : null, cur?.kind ?? 'video', el, cur?.key ?? '');
  if (!cur) return null;

  return (
    <div className={className}>
      <div className={cx('relative aspect-video w-full overflow-hidden bg-black', theatre ? 'sm:rounded-xl' : '')}>
        {cur.kind === 'iframe' ? (
          <iframe
            key={cur.key}
            ref={n => { el.current = n; }}
            src={cur.src}
            title={`${cur.live ? tr('Live video') : tr('Replay')}: ${title}`}
            className="absolute inset-0 h-full w-full border-0"
            allow="accelerometer; gyroscope; autoplay; encrypted-media; picture-in-picture; fullscreen"
            allowFullScreen
          />
        ) : (
          <video
            key={cur.key}
            ref={n => { el.current = n; }}
            className="absolute inset-0 h-full w-full bg-black object-contain"
            src={cur.src}
            poster={cur.poster ?? undefined}
            controls
            playsInline
            preload="metadata"
            autoPlay={cur.live}
            muted={cur.live}
            loop={cur.live}
            aria-label={`${cur.live ? tr('Live video') : tr('Replay')}: ${title}`}
          />
        )}
        {cur.live && (overlay ?? <LiveBadge />)}
      </div>
      {known.length > 1 && (
        <nav aria-label={tr('Parts of the replay')} className="no-scrollbar flex gap-1.5 overflow-x-auto px-3 pt-3 sm:px-0">
          {known.map(p => (
            <button
              key={p.key}
              type="button"
              onClick={() => setActiveKey(p.key)}
              aria-current={p.key === cur.key ? 'true' : undefined}
              className={cx(
                'shrink-0 rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset transition-colors',
                p.key === cur.key ? 'bg-white text-slate-900 ring-white' : 'text-white/80 ring-white/25 hover:bg-white/10',
              )}
            >
              {p.label}{p.durationSec ? ` · ${runtime(p.durationSec)}` : ''}
            </button>
          ))}
        </nav>
      )}
    </div>
  );
}
