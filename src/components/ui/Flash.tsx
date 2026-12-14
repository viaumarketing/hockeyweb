'use client';
// Messages after a save: actions redirect with ?ok=... or ?err=..., this shows the message for a
// few seconds and takes it out of the address bar.
import { CheckCircle2, X, XCircle } from 'lucide-react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useT } from '@/lib/i18n/client';

export function Flash() {
  const t = useT();
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    const ok = params.get('ok');
    const err = params.get('err');
    if (!ok && !err) return;
    setMsg(err ? { tone: 'err', text: err } : { tone: 'ok', text: ok! });
    const next = new URLSearchParams(params);
    next.delete('ok');
    next.delete('err');
    const qs = next.toString();
    router.replace(`${pathname}${qs ? `?${qs}` : ''}`, { scroll: false });
    const timer = setTimeout(() => setMsg(null), err ? 9000 : 4000);
    return () => clearTimeout(timer);
  }, [params, pathname, router]);

  if (!msg) return null;
  const Icon = msg.tone === 'ok' ? CheckCircle2 : XCircle;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex justify-center px-4 sm:bottom-6">
      <div
        role={msg.tone === 'err' ? 'alert' : 'status'}
        className={`pointer-events-auto flex max-w-lg animate-fade-in items-start gap-3 rounded-xl px-4 py-3 text-sm font-medium text-white shadow-lift ${msg.tone === 'ok' ? 'bg-slate-900' : 'bg-red-600'}`}
      >
        <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>{msg.text}</span>
        <button type="button" onClick={() => setMsg(null)} className="-mr-1 ml-2 rounded p-0.5 opacity-70 hover:opacity-100" aria-label={t('Dismiss')}>
          <X className="size-4" />
        </button>
      </div>
    </div>
  );
}
