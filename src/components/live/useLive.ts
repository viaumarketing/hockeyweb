'use client';
// One live-update stream per page (Server-Sent Events from /api/live), shared by every component
// that listens: each asks for its topics and the stream is reopened with all of them.
import { useEffect, useRef } from 'react';

type Handler = (event: string, data: Record<string, unknown>) => void;

interface Sub {
  topics: string[];
  handler: Handler;
}

const subs = new Set<Sub>();
let source: EventSource | null = null;
let openTopics = '';
let reopenTimer: ReturnType<typeof setTimeout> | null = null;

function wanted(): string {
  const all = new Set<string>();
  for (const s of subs) for (const t of s.topics) all.add(t);
  return [...all].sort().join(',');
}

function dispatch(event: string, raw: string) {
  let data: Record<string, unknown> = {};
  try {
    data = JSON.parse(raw);
  } catch {
    return;
  }
  for (const s of subs) s.handler(event, data);
}

function reopen() {
  if (reopenTimer) clearTimeout(reopenTimer);
  reopenTimer = setTimeout(() => {
    reopenTimer = null;
    const topics = wanted();
    if (topics === openTopics && source) return;
    source?.close();
    source = null;
    openTopics = topics;
    if (!topics || typeof EventSource === 'undefined') return;
    const es = new EventSource(`/api/live?topics=${encodeURIComponent(topics)}`);
    for (const ev of ['game', 'draft', 'resync', 'event']) es.addEventListener(ev, e => dispatch(ev, (e as MessageEvent).data));
    // when the stream is lost for good (too many connections), pages fall back to their timers
    es.onerror = () => {
      if (es.readyState === EventSource.CLOSED) {
        source = null;
        openTopics = '';
      }
    };
    source = es;
  }, 50);
}

/** Call handler for every live event on these topics (e.g. ['league:3', 'game:41']). */
export function useLive(topics: string[], handler: Handler) {
  const ref = useRef(handler);
  ref.current = handler;
  const key = topics.join(',');
  useEffect(() => {
    if (!key) return;
    const sub: Sub = { topics: key.split(','), handler: (e, d) => ref.current(e, d) };
    subs.add(sub);
    reopen();
    return () => {
      subs.delete(sub);
      reopen();
    };
  }, [key]);
}
