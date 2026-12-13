'use client';
// Keeps a server-rendered page current: when something it shows changes, the page is fetched
// again (only the parts that changed are re-rendered). Falls back to a timer.
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { useLive } from './useLive';

export function LiveRefresh({ topics, fallbackSec = 60, events }: { topics: string[]; fallbackSec?: number; events?: string[] }) {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refresh = () => {
    if (timer.current) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      router.refresh();
    }, 400);
  };
  useLive(topics, event => {
    if (!events || events.includes(event) || event === 'resync') refresh();
  });
  useEffect(() => {
    if (!fallbackSec) return;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') router.refresh();
    }, fallbackSec * 1000);
    return () => clearInterval(t);
  }, [fallbackSec, router]);
  return null;
}
