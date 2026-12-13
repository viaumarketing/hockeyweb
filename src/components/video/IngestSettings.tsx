'use client';
// A camera's encoder settings. The address shows; the stream key (and the SRT and WebRTC
// addresses, which carry secrets too) are fetched only when someone asks to see them.
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { useState, useTransition } from 'react';
import type { CameraIngest } from '@/db/schema/types';
import { CopyButton } from './CopyButton';

function Row({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[0.8125rem] text-slate-800" title={value}>{value}</code>
        <CopyButton value={value} />
      </div>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

export function IngestSettings({ rtmpsUrl, reveal }: { rtmpsUrl: string | null; reveal: () => Promise<CameraIngest | null> }) {
  const [ingest, setIngest] = useState<CameraIngest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="space-y-4">
      {rtmpsUrl && <Row label="Server (RTMPS)" value={rtmpsUrl} hint="In OBS: Settings → Stream → Service: Custom." />}
      {ingest ? (
        <>
          {ingest.streamKey && <Row label="Stream key" value={ingest.streamKey} hint="Keep it private: anyone with it can broadcast on this camera." />}
          {ingest.srtUrl && <Row label="SRT address" value={ingest.srtUrl} hint="For encoders that send SRT (better on weak connections)." />}
          {ingest.webRtcUrl && <Row label="WebRTC (WHIP) address" value={ingest.webRtcUrl} hint="For browser and phone apps that broadcast over WebRTC." />}
          <button type="button" onClick={() => setIngest(null)} className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-slate-900">
            <EyeOff className="size-4" aria-hidden /> Hide the stream key
          </button>
        </>
      ) : (
        <div>
          <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Stream key</p>
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-2 font-mono text-[0.8125rem] tracking-widest text-slate-400">••••••••••••••••••••</span>
            <button
              type="button"
              disabled={pending}
              onClick={() => start(async () => {
                setError(null);
                const r = await reveal();
                if (r) setIngest(r);
                else setError('The stream key couldn’t be shown.');
              })}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-brand px-3 text-xs font-semibold text-brand-contrast shadow-sm hover:brightness-110 disabled:opacity-60"
            >
              {pending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Eye className="size-3.5" aria-hidden />} Show
            </button>
          </div>
          {error && <p className="mt-1 text-xs font-medium text-red-600">{error}</p>}
        </div>
      )}
    </div>
  );
}
