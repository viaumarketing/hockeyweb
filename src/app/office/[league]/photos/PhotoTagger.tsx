'use client';
// The players in a photo: remove one, or find one by name and tag them (their player page then shows
// the photo once the album is published). Lives inside the album's photo form, so its buttons never
// submit it and Enter in the search box doesn't either.
import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { Loader2, Tag, X } from 'lucide-react';
import type { TaggedPlayer } from '@/lib/site/photos';
import type { FoundPlayer, TagAnswer } from './actions';

export function PhotoTagger({ tags: initial, find, tag, untag, label }: {
  tags: TaggedPlayer[];
  find: (q: string) => Promise<FoundPlayer[]>;
  tag: (playerId: number) => Promise<TagAnswer>;
  untag: (playerId: number) => Promise<TagAnswer>;
  /** the photo, for screen readers: "photo 3" */
  label: string;
}) {
  const [tags, setTags] = useState(initial);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<FoundPlayer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const [searching, setSearching] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const id = useId();
  const asked = useRef(0);

  useEffect(() => {
    if (!open) return;
    box.current?.focus();
  }, [open]);

  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) return;
    const n = ++asked.current;
    const t = setTimeout(async () => {
      setSearching(true);
      try {
        const found = await find(text);
        if (n === asked.current) setHits(found);
      } catch {
        if (n === asked.current) setError('The search failed. Try again.');
      } finally {
        if (n === asked.current) setSearching(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [q, find]);

  const answer = (a: TagAnswer) => {
    if (a.ok) {
      setTags(a.tags);
      setError(null);
    } else setError(a.error);
  };

  return (
    <div className="text-sm">
      {tags.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label={`Players in ${label}`}>
          {tags.map(t => (
            <li key={t.playerId} className="inline-flex items-center gap-1 rounded-full bg-slate-100 py-0.5 pr-1 pl-2.5 text-xs font-medium text-slate-700">
              {t.name}
              <button type="button" disabled={busy} onClick={() => start(async () => answer(await untag(t.playerId)))}
                className="rounded-full p-0.5 text-slate-500 hover:bg-slate-200 hover:text-slate-800 focus-visible:outline-2 focus-visible:outline-brand" aria-label={`Remove ${t.name} from ${label}`}>
                <X className="size-3" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {!open ? (
        <button type="button" onClick={() => setOpen(true)} className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-brand hover:underline">
          <Tag className="size-3.5" aria-hidden /> Tag players<span className="sr-only"> in {label}</span>
        </button>
      ) : (
        <div className="mt-2">
          <label htmlFor={id} className="sr-only">Find a player to tag in {label}</label>
          <div className="relative">
            <input
              ref={box}
              id={id}
              type="search"
              value={q}
              autoComplete="off"
              placeholder="Player’s name"
              maxLength={80}
              onChange={e => {
                setQ(e.target.value);
                if (e.target.value.trim().length < 2) setHits(null);
              }}
              onKeyDown={e => {
                if (e.key === 'Enter') e.preventDefault();
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setOpen(false);
                  setQ('');
                  setHits(null);
                }
              }}
              className="block h-9 w-full rounded-lg border border-slate-300 bg-white px-3 pr-8 text-sm focus:border-brand focus:ring-2 focus:ring-brand/20 focus:outline-none"
            />
            {(searching || busy) && <Loader2 className="absolute top-1/2 right-2.5 size-4 -translate-y-1/2 animate-spin text-slate-400" aria-hidden />}
          </div>
          <div aria-live="polite">
            {hits && hits.length === 0 && <p className="mt-1.5 text-xs text-slate-500">No player by that name in the league.</p>}
            {hits && hits.length > 0 && (
              <ul className="mt-1.5 divide-y divide-slate-100 overflow-hidden rounded-lg border border-slate-200 bg-white">
                {hits.map(h => {
                  const on = tags.some(t => t.playerId === h.id);
                  return (
                    <li key={h.id}>
                      <button type="button" disabled={on || busy}
                        onClick={() => start(async () => answer(await tag(h.id)))}
                        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none disabled:cursor-default disabled:opacity-60">
                        <span className="min-w-0 truncate font-medium text-slate-800">
                          {h.name}<span className="ml-1.5 text-xs font-normal text-slate-500">{[h.position, h.team, h.number ? `#${h.number}` : null].filter(Boolean).join(' · ')}</span>
                        </span>
                        <span className="shrink-0 text-xs font-semibold text-brand">{on ? 'Tagged' : 'Tag'}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          <button type="button" onClick={() => { setOpen(false); setQ(''); setHits(null); }} className="mt-1.5 text-xs font-medium text-slate-500 hover:text-slate-800">Done</button>
        </div>
      )}
      {error && <p className="mt-1.5 text-xs font-medium text-red-700" role="alert">{error}</p>}
    </div>
  );
}
