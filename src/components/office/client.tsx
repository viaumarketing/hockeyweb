'use client';
// Small interactive pieces of the office: a select that applies itself, a season switcher, a
// spreadsheet file read into a text box, a "select all" box.
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useId, useRef, useState, type ComponentProps } from 'react';
import { Select } from '@/components/ui/Field';

/** A select that submits its (GET) form when it changes. */
export function AutoSubmitSelect(props: ComponentProps<'select'>) {
  return <Select {...props} onChange={e => e.currentTarget.form?.requestSubmit()} />;
}

/** Pick the season a page shows: ?season=<id>, keeping the other filters. */
export function SeasonSelect({ seasons, value, label = 'Season' }: { seasons: { id: number; name: string; isCurrent: boolean }[]; value: number | null; label?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const id = useId();
  if (seasons.length < 2) return null;
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-sm font-medium text-slate-600">{label}</label>
      <Select
        id={id}
        className="h-9 w-auto min-w-36"
        value={value ?? ''}
        onChange={e => {
          const next = new URLSearchParams(params);
          next.set('season', e.target.value);
          next.delete('page');
          router.push(`${pathname}?${next.toString()}`);
        }}
      >
        {seasons.map(s => <option key={s.id} value={s.id}>{s.name}{s.isCurrent ? ' (current)' : ''}</option>)}
      </Select>
    </div>
  );
}

/** A file input that reads a spreadsheet (CSV) into the text box named `target` of the same form. */
export function CsvFileInput({ target, label = 'Or choose a CSV file' }: { target: string; label?: string }) {
  const id = useId();
  const [note, setNote] = useState<string | null>(null);
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-slate-800">{label}</label>
      <input
        ref={ref}
        id={id}
        type="file"
        accept=".csv,.txt,text/csv,text/plain"
        className="block w-full text-sm text-slate-600 file:mr-3 file:rounded-lg file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-slate-700 hover:file:bg-slate-200"
        onChange={async e => {
          const file = e.target.files?.[0];
          if (!file) return;
          if (file.size > 2 * 1024 * 1024) {
            setNote('That file is over 2 MB. Save it as CSV (comma separated) and try again.');
            return;
          }
          const text = await file.text();
          const box = e.target.form?.elements.namedItem(target);
          if (box instanceof HTMLTextAreaElement) box.value = text;
          setNote(`${file.name} loaded: ${text.split(/\r?\n/).filter(Boolean).length} lines.`);
          if (ref.current) ref.current.value = '';
        }}
      />
      {note && <p className="mt-1.5 text-xs text-slate-500" role="status">{note}</p>}
      <p className="mt-1.5 text-xs text-slate-500">Excel and Google Sheets: File → Download (or Save as) → CSV.</p>
    </div>
  );
}

/** A box that ticks or unticks every checkbox of its form whose name starts with `prefix`. */
export function CheckAll({ prefix, label = 'All', hideLabel }: { prefix: string; label?: string; hideLabel?: boolean }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-slate-700">
      <input
        type="checkbox"
        className="size-4 accent-[var(--brand)]"
        onChange={e => {
          const form = e.currentTarget.form;
          if (!form) return;
          for (const el of Array.from(form.elements)) {
            if (el instanceof HTMLInputElement && el.type === 'checkbox' && el.name.startsWith(prefix) && !el.disabled) el.checked = e.currentTarget.checked;
          }
        }}
      />
      <span className={hideLabel ? 'sr-only' : undefined}>{label}</span>
    </label>
  );
}
