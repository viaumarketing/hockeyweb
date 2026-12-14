'use client';
// Add photos to an album: pick them or drop them here. Each goes up on its own, so a big batch never
// runs into the upload size limit and one bad file doesn't stop the rest. A photo too big to send as
// it is gets made 2400 pixels on its long side here first (the size the site keeps anyway); the
// server then turns, cleans and sizes every photo the same way.
import { useRef, useState, useTransition } from 'react';
import { CheckCircle2, ImagePlus, Loader2, XCircle } from 'lucide-react';
import { cx } from '@/lib/cx';
import { fitInside, PHOTO_ACCEPT, PHOTO_DIRECT_BYTES, PHOTO_LONG_SIDE, PHOTO_MAX_MB, photoFileProblem } from '@/lib/site/photo-rules';
import type { UploadAnswer } from './actions';

type Item = UploadAnswer & { pending?: boolean };

/** The photo drawn 2400 pixels on its long side, as JPEG (an <img> turns it the way its EXIF says). */
async function shrink(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const size = fitInside(img.naturalWidth, img.naturalHeight, PHOTO_LONG_SIDE);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no canvas');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, size.width, size.height);
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('encode'))), 'image/jpeg', 0.92));
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function PhotoUploader({ upload, done, room }: {
  upload: (fd: FormData) => Promise<UploadAnswer>;
  done: () => Promise<void>;
  /** how many more photos the album can take */
  room: number;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [over, setOver] = useState(false);
  const [busy, startTransition] = useTransition();

  const send = (files: File[]) => {
    if (!files.length) return;
    setItems(files.map(f => ({ ok: false, name: f.name, pending: true })));
    startTransition(async () => {
      let left = room;
      for (const [i, file] of files.entries()) {
        let a: UploadAnswer;
        const problem = photoFileProblem(file);
        if (problem) a = { ok: false, name: file.name, error: problem };
        else if (left <= 0) a = { ok: false, name: file.name, error: 'The album is full. Make another album for the rest.' };
        else {
          try {
            const body = file.size > PHOTO_DIRECT_BYTES ? await shrink(file) : file;
            if (body.size > PHOTO_DIRECT_BYTES) a = { ok: false, name: file.name, error: 'This photo is too big to send. Save it smaller (under 9 MB) and try again.' };
            else {
              const fd = new FormData();
              fd.set('file', body, file.name);
              fd.set('name', file.name);
              a = await upload(fd);
            }
          } catch {
            a = { ok: false, name: file.name, error: 'The upload failed. Check your connection and try again.' };
          }
        }
        if (a.ok && !a.duplicate) left--;
        setItems(list => list.map((x, j) => (j === i ? a : x)));
      }
      await done();
      if (input.current) input.current.value = '';
    });
  };

  const finished = items.filter(i => !i.pending);
  const okCount = items.filter(i => i.ok && !i.duplicate).length;
  const dupCount = items.filter(i => i.duplicate).length;
  return (
    <div>
      <label
        onDragOver={e => { e.preventDefault(); if (!busy) setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={e => { e.preventDefault(); setOver(false); if (!busy) send([...e.dataTransfer.files]); }}
        className={cx(
          'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-10 text-center transition-colors focus-within:ring-2 focus-within:ring-brand/40',
          over ? 'border-brand bg-brand/5' : 'border-slate-300 bg-white hover:border-slate-400',
          busy && 'pointer-events-none opacity-70',
        )}
      >
        {busy ? <Loader2 className="size-8 animate-spin text-slate-400" aria-hidden /> : <ImagePlus className="size-8 text-slate-400" aria-hidden />}
        <span className="text-sm font-semibold text-slate-800">{busy ? `Uploading ${Math.min(finished.length + 1, items.length)} of ${items.length}…` : 'Drop photos here, or choose them'}</span>
        <span className="text-xs text-slate-500">
          JPEG, PNG or WebP, up to {PHOTO_MAX_MB} MB each. Photos are turned the right way up and the camera’s details (location included) are removed.
        </span>
        <input ref={input} type="file" multiple accept={PHOTO_ACCEPT} className="sr-only" disabled={busy}
          onChange={e => send([...(e.target.files || [])])} />
      </label>
      {busy && <progress className="mt-3 h-1.5 w-full overflow-hidden rounded-full accent-[var(--brand)]" max={items.length} value={finished.length} aria-label="Upload progress" />}
      {items.length > 0 && (
        <div className="mt-3 rounded-xl border border-slate-200 bg-white p-3" role="status" aria-live="polite">
          {!busy && (
            <p className="mb-2 text-sm font-medium text-slate-800">
              {okCount} of {items.length} uploaded.{dupCount ? ` ${dupCount === 1 ? 'One was' : `${dupCount} were`} already in the album.` : ''}
            </p>
          )}
          <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
            {items.map((it, i) => (
              <li key={i} className="flex items-start gap-2">
                {it.pending
                  ? <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-slate-400" aria-hidden />
                  : it.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden /> : <XCircle className="mt-0.5 size-4 shrink-0 text-red-600" aria-hidden />}
                <span className="min-w-0">
                  <span className="block truncate text-slate-700">{it.name}</span>
                  {it.error && <span className="block text-xs text-red-700">{it.error}</span>}
                  {it.duplicate && <span className="block text-xs text-slate-500">Already in this album.</span>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
