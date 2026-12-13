'use client';
// A picture for a story or a sponsor: keep the one it has, upload a new one, take one from the
// league's media library, or remove it. Shows the picture it will have once saved.
import { useEffect, useState } from 'react';
import { ImageOff, ImageUp } from 'lucide-react';
import { Field, Select } from '@/components/ui/Field';
import { mediaUrl } from '@/lib/storage-url';
import { useFieldId, useFormAnswer } from './form';

export function ImageField({ label = 'Picture', current, library, hint, fit = 'cover' }: {
  label?: string;
  current: string | null;
  library: { key: string; name: string }[];
  hint?: string;
  /** cover: photos; contain: logos */
  fit?: 'cover' | 'contain';
}) {
  const s = useFormAnswer();
  const fid = useFieldId('image');
  const [file, setFile] = useState<string | null>(null);
  const [pick, setPick] = useState('');
  const [remove, setRemove] = useState(false);
  // React empties the form's file input after each save: start again from what is saved
  const [seen, setSeen] = useState(s);
  if (seen !== s) {
    setSeen(s);
    setFile(null);
    setPick('');
    setRemove(false);
  }
  useEffect(() => () => { if (file) URL.revokeObjectURL(file); }, [file]);
  const shown = file || (pick ? mediaUrl(pick) : remove ? null : mediaUrl(current));
  const k = String(s.ok);
  return (
    <Field label={label} htmlFor={fid} error={s.fieldErrors?.image} hint={hint ?? 'JPEG, PNG or WebP, up to 8 MB.'}>
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
        <div className="grid aspect-[16/9] place-items-center bg-slate-100">
          {shown
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={shown} alt="" className={`size-full ${fit === 'contain' ? 'object-contain p-4' : 'object-cover'}`} />
            : <span className="flex flex-col items-center gap-1 text-xs text-slate-400"><ImageOff className="size-6" />No picture</span>}
        </div>
        <div className="space-y-2 p-3">
          <label htmlFor={fid} className="flex h-9 cursor-pointer items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50">
            <ImageUp className="size-4" aria-hidden /> Upload a picture
          </label>
          <input
            key={`file-${k}`}
            id={fid}
            name="image"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,image/avif,image/svg+xml"
            className="sr-only"
            onChange={e => {
              const f = e.target.files?.[0];
              setFile(f ? URL.createObjectURL(f) : null);
              if (f) {
                setPick('');
                setRemove(false);
              }
            }}
          />
          {library.length > 0 && (
            <Select key={`lib-${k}`} name="libraryKey" aria-label="Pick a picture from the media library" title="Pick a picture from the media library" defaultValue="" disabled={!!file}
              onChange={e => { setPick(e.target.value); if (e.target.value) setRemove(false); }} className="h-9">
              <option value="">From the library…</option>
              {library.map(m => <option key={m.key} value={m.key}>{m.name}</option>)}
            </Select>
          )}
          {current && !file && !pick && (
            <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-600">
              <input key={`rm-${k}`} type="checkbox" name="removeImage" defaultChecked={false} onChange={e => setRemove(e.target.checked)} className="size-4 accent-red-600" />
              Remove the picture
            </label>
          )}
        </div>
      </div>
    </Field>
  );
}
