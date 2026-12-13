'use client';
// Reports watch time to /api/video/ping while a video plays: every 30 seconds, and when the page
// is hidden or left. For the plain <video> (demo) it counts the seconds actually played; for the
// Cloudflare player (an iframe it can't see into) it counts while the player is on screen and has
// been started (a live stream starts by itself; a replay once the viewer clicks into it).
import { useEffect, useRef, type RefObject } from 'react';

export interface WatchTrack {
  gameId: number;
  kind: 'live' | 'replay';
}

const PING_EVERY_SEC = 30;

function newViewId(): string {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID().replace(/-/g, '');
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
}

function send(body: { v: string; g: number; k: string; s: number }, beacon: boolean) {
  const json = JSON.stringify(body);
  if (beacon && typeof navigator !== 'undefined' && navigator.sendBeacon) {
    // text/plain needs no preflight anywhere; the route reads it as JSON
    if (navigator.sendBeacon('/api/video/ping', new Blob([json], { type: 'text/plain;charset=UTF-8' }))) return;
  }
  fetch('/api/video/ping', { method: 'POST', body: json, headers: { 'Content-Type': 'application/json' }, keepalive: true, credentials: 'same-origin' })
    .catch(() => {});
}

export function useWatchTime(
  track: WatchTrack | null,
  kind: 'iframe' | 'video',
  elRef: RefObject<HTMLVideoElement | HTMLIFrameElement | null>,
  /** a new id per part played */
  partKey: string,
) {
  const acc = useRef(0);
  const gameId = track?.gameId ?? 0;
  const watchKind = track?.kind ?? null;
  useEffect(() => {
    if (!gameId || !watchKind) return;
    const el = elRef.current;
    if (!el) return;
    const viewId = newViewId();
    acc.current = 0;
    let playing = false;
    let onScreen = true;
    let started = watchKind === 'live';
    const flush = (beacon = false) => {
      const s = Math.floor(acc.current);
      if (s <= 0) return;
      acc.current = 0;
      send({ v: viewId, g: gameId, k: watchKind, s }, beacon);
    };

    const cleanups: (() => void)[] = [];
    if (kind === 'video') {
      const v = el as HTMLVideoElement;
      const on = () => { playing = true; };
      const off = () => { playing = false; };
      v.addEventListener('playing', on);
      for (const e of ['pause', 'ended', 'waiting', 'emptied']) v.addEventListener(e, off);
      playing = !v.paused && !v.ended;
      cleanups.push(() => {
        v.removeEventListener('playing', on);
        for (const e of ['pause', 'ended', 'waiting', 'emptied']) v.removeEventListener(e, off);
      });
    } else {
      // clicking into the player moves focus to the iframe: the viewer started it
      const onBlur = () => {
        if (document.activeElement === el) started = true;
      };
      window.addEventListener('blur', onBlur);
      cleanups.push(() => window.removeEventListener('blur', onBlur));
    }
    if (typeof IntersectionObserver !== 'undefined') {
      const io = new IntersectionObserver(entries => {
        for (const e of entries) onScreen = e.intersectionRatio >= 0.5;
      }, { threshold: [0, 0.5, 1] });
      io.observe(el);
      cleanups.push(() => io.disconnect());
    }

    let tick = 0;
    const timer = setInterval(() => {
      const visible = document.visibilityState === 'visible';
      const watching = kind === 'video' ? playing && visible : started && visible && onScreen;
      if (watching) acc.current += 1;
      if (++tick % PING_EVERY_SEC === 0) flush();
    }, 1000);
    const onHide = () => {
      if (document.visibilityState === 'hidden') flush(true);
    };
    const onPageHide = () => flush(true);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onPageHide);
      for (const c of cleanups) c();
      flush(true);
    };
  }, [gameId, watchKind, kind, elRef, partKey]);
}
