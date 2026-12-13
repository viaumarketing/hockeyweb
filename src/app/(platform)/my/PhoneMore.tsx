'use client';
// On a phone, a long list shows its first four items and a button for the rest, so the page
// doesn't become an endless scroll. Wider screens always show everything.
import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { cx } from '@/lib/cx';

const SHOWN = 4;

export function PhoneMore({ count, label, children }: { count: number; label: string; children: React.ReactNode }) {
  const [all, setAll] = useState(false);
  const more = count - SHOWN;
  return (
    <div>
      {/* the list is the first element inside: hide its items past the fourth below sm */}
      <div className={cx(!all && more > 0 && 'max-sm:[&>*>*:nth-child(n+5)]:hidden')}>{children}</div>
      {!all && more > 0 && (
        <button type="button" onClick={() => setAll(true)}
          className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white py-2.5 text-sm font-semibold text-slate-700 shadow-card hover:bg-slate-50 sm:hidden">
          Show {more} more {label} <ChevronDown className="size-4" aria-hidden />
        </button>
      )}
    </div>
  );
}
