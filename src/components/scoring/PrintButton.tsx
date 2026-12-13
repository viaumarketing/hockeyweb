'use client';

import { Printer } from 'lucide-react';

export function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()}
      className="inline-flex h-11 items-center gap-2 rounded-xl bg-slate-900 px-4 font-semibold text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500">
      <Printer className="size-5" aria-hidden /> Print or save as PDF
    </button>
  );
}
