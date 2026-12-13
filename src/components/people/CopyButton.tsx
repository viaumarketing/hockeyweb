'use client';
// Copy a text (an image's address, its Markdown) to the clipboard.
import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { cx } from '@/lib/cx';

export function CopyButton({ text, label, className }: { text: string; label: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={cx('inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900', className)}
      onClick={async () => {
        const full = text.startsWith('/') ? `${window.location.origin}${text}` : text;
        try {
          await navigator.clipboard.writeText(text.startsWith('![') ? text : full);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch {
          window.prompt('Copy this:', text);
        }
      }}
    >
      {done ? <Check className="size-3.5 text-emerald-600" /> : <Copy className="size-3.5" />}
      {done ? 'Copied' : label}
    </button>
  );
}
