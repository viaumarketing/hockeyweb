'use client';
// The game sheet's print button, in the site's language (the scoring console has its own).
import { Printer } from 'lucide-react';
import { useT } from '@/lib/i18n/client';

export function PrintSheet() {
  const t = useT();
  return (
    <button type="button" onClick={() => window.print()}
      className="inline-flex h-11 items-center gap-2 rounded-xl bg-slate-900 px-4 font-semibold text-white hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-500">
      <Printer className="size-5" aria-hidden /> {t('Print or save as PDF')}
    </button>
  );
}
