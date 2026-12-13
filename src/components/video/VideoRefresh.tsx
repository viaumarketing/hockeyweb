'use client';
// Loads a page's video again when it changes: a camera starts or stops, a replay is ready, a game
// starts or ends. Game pages listen to their game; the watch pages to their league (or to every
// live game). A playing video keeps playing (see VideoPlayer). Live pages also fall back to a
// slow timer, in case the live connection is lost.
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { useLive } from '@/components/live/useLive';

export function VideoRefresh({ gameIds = [], topics = [], fallbackSec = 0 }: {
  gameIds?: number[];
  topics?: string[];
  /** also refresh on a timer while the page is visible (0: never) */
  fallbackSec?: number;
}) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLive([...gameIds.map(id => `game:${id}`), ...topics], (event, data) => {
    const change = typeof data.change === 'string' ? data.change : '';
    if (event === 'resync' || (event === 'game' && (change === 'video' || change === 'status'))) {
      if (timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        router.refresh();
      }, 600);
    }
  });
  useEffect(() => {
    if (!fallbackSec) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh();
    }, fallbackSec * 1000);
    return () => clearInterval(t);
  }, [fallbackSec, router]);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return null;
}
