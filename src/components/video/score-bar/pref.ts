'use client';
// Whether a viewer hid the score bar over the watch page's video. Kept in this browser (local
// storage), shared by the switch and the bar, and by the viewer's other tabs.
import { useSyncExternalStore } from 'react';

const KEY = 'hw-scorebar-hidden';
const listeners = new Set<() => void>();
let current: boolean | null = null;

function stored(): boolean {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

function read(): boolean {
  if (current == null) current = stored();
  return current;
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key !== KEY) return;
    current = stored();
    fn();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', onStorage);
  };
}

export function setScoreBarHidden(hidden: boolean): void {
  current = hidden;
  try {
    if (hidden) localStorage.setItem(KEY, '1');
    else localStorage.removeItem(KEY);
  } catch {
    // storage is off (a private window): it lasts while the page is open
  }
  for (const fn of listeners) fn();
}

/** [hidden, setHidden]. Shown on the server and until the browser says otherwise. */
export function useScoreBarHidden(): [boolean, (hidden: boolean) => void] {
  const hidden = useSyncExternalStore(subscribe, read, () => false);
  return [hidden, setScoreBarHidden];
}
