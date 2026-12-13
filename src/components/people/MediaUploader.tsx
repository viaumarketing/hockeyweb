'use client';
// Upload images to the media library: pick them or drop them here. Each goes up on its own, so a
// large batch never runs into the upload size limit, and one bad file doesn't stop the rest.
import { useRef, useState, useTransition } from 'react';
import { CheckCircle2, ImageUp, Loader2, XCircle } from 'lucide-react';
import { cx } from '@/lib/cx';

interface Answer {
  ok: boolean;
  name: string;
  error?: string;
}

export function MediaUploader({ upload, done, maxMb }: {
  upload: (fd: FormData) => Promise<Answer>;
  done: () => Promise<void>;
  maxMb: number;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<(Answer & { pending?: boolean })[]>([]);
  const [over, setOver] = useState(false);
  const [busy, startTransition] = useTransition();

  const send = (files: File[]) => {
    if (!files.length) return;
    setItems(files.map(f => ({ ok: false, name: f.name, pending: true })));
    startTransition(async () => {
      for (const [i, file] of files.entries()) {
        let a: Answer;
        if (file.size > maxMb * 1024 * 1024) a = { ok: false, name: file.name, error: `Too big: the limit is ${maxMb} MB.` };
        else {
          const fd = new FormData();
          fd.set('file', file);
          try {
            a = await upload(fd);
          } catch {
            a = { ok: false, name: file.name, error: 'The upload failed. Try again.' };
          }
        }
        setItems(list => list.map((x, j) => (j === i ? a : x)));
      }
      await done();
      if (input.current) input.current.value = '';
    });
  };

  const okCount = items.filter(i => i.ok).length;
  return (
    <div>
      <label
        onDragOver={e => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={e => { e.preventDefault(); setOver(false); send([...e.dataTransfer.files].filter(f => f.type.startsWith('image/'))); }}
        className={cx(
          'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-8 text-center transition-colors',
          over ? 'border-brand bg-brand/5' : 'border-slate-300 bg-white hover:border-slate-400',
          busy && 'pointer-events-none opacity-70',
        )}
      >
        {busy ? <Loader2 className="size-7 animate-spin text-slate-400" aria-hidden /> : <ImageUp className="size-7 text-slate-400" aria-hidden />}
        <span className="text-sm font-semibold text-slate-800">{busy ? 'Uploading…' : 'Drop images here, or choose them'}</span>
        <span className="text-xs text-slate-500">PNG, JPEG, WebP, GIF, AVIF or SVG, up to {maxMb} MB each.</span>
        <input ref={input} type="file" multiple accept="image/*" className="sr-only" disabled={busy}
          onChange={e => send([...(e.target.files || [])])} />
      </label>
      {items.length > 0 && (
        <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3" role="status">
          {!busy && <p className="mb-2 text-sm font-medium text-slate-800">{okCount} of {items.length} uploaded.</p>}
          <ul className="space-y-1 text-sm">
            {items.map((it, i) => (
              <li key={i} className="flex items-start gap-2">
                {it.pending ? <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-slate-400" /> : it.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" /> : <XCircle className="mt-0.5 size-4 shrink-0 text-red-600" />}
                <span className="min-w-0">
                  <span className="block truncate text-slate-700">{it.name}</span>
                  {it.error && <span className="block text-xs text-red-700">{it.error}</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
