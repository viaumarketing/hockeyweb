'use client';
import { Check, Copy } from 'lucide-react';
import { useState } from 'react';

export function CopyKey({ value }: { value: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-slate-600 hover:bg-slate-100"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value.replace(/\s+/g, ''));
          setDone(true);
          setTimeout(() => setDone(false), 2000);
        } catch {
          /* shown on the screen to copy by hand */
        }
      }}>
      {done ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
      {done ? 'Copied' : 'Copy key'}
    </button>
  );
}
