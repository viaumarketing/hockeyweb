'use client';
// An album's photos: a grid of thumbnails, and a full-size viewer over the page. In the viewer the
// arrow keys (or a swipe) move between photos, Escape closes it and focus goes back to the photo it
// was opened from; each photo shows its caption, credit and the players in it. The address follows
// the photo shown (?photo=<id>), so a photo can be shared.
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { cx } from '@/lib/cx';
import { useT } from '@/lib/i18n/client';

export interface GalleryPhoto {
  id: number;
  src: string;
  thumb: string;
  width: number | null;
  height: number | null;
  caption: string | null;
  tags: { playerId: number; name: string }[];
}

export function PhotoGallery({ photos, credit, playerBase, initial }: {
  photos: GalleryPhoto[];
  /** "Photo: Jane Doe" */
  credit: string | null;
  /** player pages: playerBase + id */
  playerBase: string;
  /** the photo to open at first (?photo=<id>) */
  initial?: number | null;
}) {
  const t = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const thumbs = useRef(new Map<number, HTMLButtonElement>());
  const swipe = useRef<number | null>(null);
  const [at, setAt] = useState<number | null>(() => {
    const i = photos.findIndex(p => p.id === initial);
    return i >= 0 ? i : null;
  });
  const n = photos.length;
  const photo = at != null ? photos[at] : null;

  const move = useCallback((step: number) => setAt(i => (i == null ? i : Math.min(Math.max(i + step, 0), n - 1))), [n]);

  // the viewer opens and closes with the photo chosen
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (at != null && !d.open) {
      d.showModal();
      closeButton.current?.focus();
      document.documentElement.style.overflow = 'hidden';
    }
  }, [at]);

  // the address follows the photo shown
  useEffect(() => {
    const url = new URL(window.location.href);
    const want = at != null ? String(photos[at]?.id ?? '') : null;
    if ((url.searchParams.get('photo') ?? null) === want) return;
    if (want) url.searchParams.set('photo', want);
    else url.searchParams.delete('photo');
    window.history.replaceState(window.history.state, '', url);
  }, [at, photos]);

  // the photos either side load ahead
  useEffect(() => {
    if (at == null) return;
    for (const j of [at - 1, at + 1]) if (photos[j]) new Image().src = photos[j].src;
  }, [at, photos]);

  const closed = () => {
    document.documentElement.style.overflow = '';
    const was = at != null ? photos[at]?.id : null;
    setAt(null);
    if (was != null) thumbs.current.get(was)?.focus();
  };

  if (!n) return null;
  return (
    <>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-3 lg:grid-cols-4">
        {photos.map((p, i) => (
          <li key={p.id}>
            <button
              type="button"
              ref={el => {
                if (el) thumbs.current.set(p.id, el);
                else thumbs.current.delete(p.id);
              }}
              onClick={() => setAt(i)}
              aria-label={p.caption ? t('Open photo {i} of {n}: {caption}', { i: i + 1, n, caption: p.caption }) : t('Open photo {i} of {n}', { i: i + 1, n })}
              className="group relative block aspect-[4/3] w-full overflow-hidden rounded-lg bg-slate-100 focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-brand"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.thumb} alt="" loading={i < 8 ? 'eager' : 'lazy'} decoding="async" width={p.width ?? undefined} height={p.height ?? undefined}
                className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]" />
            </button>
          </li>
        ))}
      </ul>

      <dialog
        ref={dialog}
        aria-labelledby="photo-viewer-count"
        onClose={closed}
        onKeyDown={e => {
          if (e.key === 'ArrowRight') {
            e.preventDefault();
            move(1);
          } else if (e.key === 'ArrowLeft') {
            e.preventDefault();
            move(-1);
          }
        }}
        onClick={e => {
          // a click on the dark background (not the photo or its controls) closes the viewer
          if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.backdrop) dialog.current?.close();
        }}
        onTouchStart={e => { swipe.current = e.touches[0]?.clientX ?? null; }}
        onTouchEnd={e => {
          const from = swipe.current;
          swipe.current = null;
          const to = e.changedTouches[0]?.clientX;
          if (from == null || to == null || Math.abs(to - from) < 50) return;
          move(to < from ? 1 : -1);
        }}
        className="m-0 h-dvh max-h-none w-screen max-w-none bg-slate-950/95 p-0 text-white backdrop:bg-slate-950/80"
      >
        {photo && (
          <div className="flex h-full flex-col" data-backdrop="1">
            <div className="flex items-center justify-between gap-3 px-3 py-2 sm:px-5">
              <p id="photo-viewer-count" className="text-sm font-semibold text-white/80" aria-live="polite">{t('Photo {i} of {n}', { i: at! + 1, n })}</p>
              <button type="button" ref={closeButton} onClick={() => dialog.current?.close()}
                className="flex size-11 items-center justify-center rounded-full text-white/85 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-white">
                <X className="size-6" aria-hidden /><span className="sr-only">{t('Close')}</span>
              </button>
            </div>
            <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 sm:px-16" data-backdrop="1">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img key={photo.id} src={photo.src} alt={photo.caption || t('Photo {i} of {n}', { i: at! + 1, n })} width={photo.width ?? undefined} height={photo.height ?? undefined}
                className="max-h-full max-w-full animate-fade-in object-contain" />
              <button type="button" onClick={() => move(-1)} disabled={at === 0}
                className={cx('absolute top-1/2 left-1 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60 focus-visible:outline-2 focus-visible:outline-white sm:left-3 sm:size-12', at === 0 && 'invisible')}>
                <ChevronLeft className="size-7" aria-hidden /><span className="sr-only">{t('Previous photo')}</span>
              </button>
              <button type="button" onClick={() => move(1)} disabled={at === n - 1}
                className={cx('absolute top-1/2 right-1 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60 focus-visible:outline-2 focus-visible:outline-white sm:right-3 sm:size-12', at === n - 1 && 'invisible')}>
                <ChevronRight className="size-7" aria-hidden /><span className="sr-only">{t('Next photo')}</span>
              </button>
            </div>
            <div className="mx-auto w-full max-w-3xl px-4 py-3 text-center text-sm sm:pb-5">
              {photo.caption && <p className="text-base text-white">{photo.caption}</p>}
              {photo.tags.length > 0 && (
                <p className="mt-1 text-white/80">
                  <span className="sr-only">{t('In this photo:')} </span>
                  {photo.tags.map((tag, k) => (
                    <span key={tag.playerId}>
                      {k > 0 && ', '}
                      <Link href={`${playerBase}${tag.playerId}`} className="font-semibold underline-offset-2 hover:underline">{tag.name}</Link>
                    </span>
                  ))}
                </p>
              )}
              {credit && <p className="mt-1 text-xs text-white/60">{credit}</p>}
            </div>
          </div>
        )}
      </dialog>
    </>
  );
}
