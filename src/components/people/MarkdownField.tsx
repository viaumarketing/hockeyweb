'use client';
// A text box for formatted text (markdown), with a preview of how it will look on the site.
import { useState, type ReactNode } from 'react';
import { Field, Textarea } from '@/components/ui/Field';
import { cx } from '@/lib/cx';
import { renderMarkdown } from '@/lib/markdown';
import { keyOf, useFieldId, useFormAnswer } from './form';

export function MarkdownField({ name, label, value, hint, rows = 12, placeholder }: {
  name: string; label: ReactNode; value?: string | null; hint?: ReactNode; rows?: number; placeholder?: string;
}) {
  const s = useFormAnswer();
  const err = s.fieldErrors?.[name];
  const initial = s.values && !s.ok ? s.values[name] ?? '' : value ?? '';
  // the text box is uncontrolled (see keyOf); `text` follows it for the preview
  const [text, setText] = useState(initial);
  const [seen, setSeen] = useState({ s, initial });
  if (seen.s !== s || seen.initial !== initial) {
    setSeen({ s, initial });
    setText(initial);
  }
  const [tab, setTab] = useState<'write' | 'preview'>('write');
  const id = useFieldId(name);
  const tabClass = (on: boolean) => cx(
    'rounded-md px-2.5 py-1 text-xs font-semibold transition-colors',
    on ? 'bg-white text-slate-900 shadow-sm ring-1 ring-slate-200' : 'text-slate-500 hover:text-slate-800',
  );
  return (
    <Field
      label={
        <span className="flex items-center justify-between gap-2">
          <span>{label}</span>
          <span className="inline-flex gap-1 rounded-lg bg-slate-100 p-0.5" role="tablist" aria-label="Write or preview">
            <button type="button" role="tab" aria-selected={tab === 'write'} className={tabClass(tab === 'write')} onClick={() => setTab('write')}>Write</button>
            <button type="button" role="tab" aria-selected={tab === 'preview'} className={tabClass(tab === 'preview')} onClick={() => setTab('preview')}>Preview</button>
          </span>
        </span>
      }
      htmlFor={id}
      error={err}
      hint={hint ?? <>**bold**, *italic*, ## headings, - lists, [links](https://…), and ![pictures](/media/…) from the media library.</>}
    >
      <Textarea
        key={`${s.ok}-${keyOf(initial)}`}
        id={id}
        name={name}
        rows={rows}
        defaultValue={initial}
        placeholder={placeholder}
        onChange={e => setText(e.target.value)}
        aria-invalid={!!err || undefined}
        className={cx('font-mono text-[13px] leading-relaxed', tab === 'preview' && 'hidden')}
      />
      {tab === 'preview' && (
        <div className="min-h-24 rounded-lg border border-slate-200 bg-white px-4 py-3">
          {text.trim()
            ? <div className="prose-hw text-base" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />
            : <p className="text-sm text-slate-400">Nothing to preview yet.</p>}
        </div>
      )}
    </Field>
  );
}
