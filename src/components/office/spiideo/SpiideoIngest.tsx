'use client';
// What to paste into the Spiideo Play output. RTMP: the server address shows, the stream key only
// once someone asks for it. SRT: the address and port show; the stream ID and passphrase (taken from
// the camera's SRT address) only once asked for. The secrets are fetched from the server then, never
// sent with the page.
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { useState, useTransition } from 'react';
import { CopyButton } from '@/components/video/CopyButton';
import type { CameraIngest } from '@/db/schema/types';
import { parseSrtUrl } from '@/lib/video/spiideo';

function Value({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div>
      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-[0.8125rem] text-slate-800" title={value}>{value}</code>
        <CopyButton value={value} />
      </div>
      {hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

function Hidden({ label, what, pending, onShow }: { label: string; what: string; pending: boolean; onShow: () => void }) {
  return (
    <div>
      <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">{label}</p>
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-2 font-mono text-[0.8125rem] tracking-widest text-slate-400">
          <span aria-hidden>••••••••••••••••••••</span><span className="sr-only">Hidden</span>
        </span>
        <button
          type="button"
          disabled={pending}
          onClick={onShow}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-brand px-3 text-xs font-semibold text-brand-contrast shadow-sm hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:opacity-60"
        >
          {pending ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Eye className="size-3.5" aria-hidden />} Show<span className="sr-only"> {what}</span>
        </button>
      </div>
    </div>
  );
}

export function SpiideoIngest({ part, rtmpsUrl, srt, reveal }: {
  part: 'rtmp' | 'srt';
  /** RTMP: the server address (not a secret) */
  rtmpsUrl?: string | null;
  /** SRT: the server and port (not secrets) */
  srt?: { host: string; port: number | null } | null;
  /** the camera's settings, stream key among them, for someone who may see them */
  reveal: () => Promise<CameraIngest | null>;
}) {
  const [ingest, setIngest] = useState<CameraIngest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const show = () => start(async () => {
    setError(null);
    const r = await reveal();
    if (r) setIngest(r);
    else setError('It couldn’t be shown. Reload the page and try again.');
  });
  const hide = (
    <button type="button" onClick={() => setIngest(null)} className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 hover:text-slate-900">
      <EyeOff className="size-4" aria-hidden /> Hide
    </button>
  );

  if (part === 'rtmp') {
    return (
      <div className="space-y-3">
        {rtmpsUrl ? <Value label="Server address" value={rtmpsUrl} /> : <p className="text-sm text-slate-500">The server address shows here once the camera is connected.</p>}
        {ingest?.streamKey ? (
          <>
            <Value label="Stream key" value={ingest.streamKey} hint="Keep it private: anyone with it can broadcast on this camera." />
            {hide}
          </>
        ) : <Hidden label="Stream key" what="the stream key" pending={pending} onShow={show} />}
        {error && <p className="text-xs font-medium text-red-600" role="alert">{error}</p>}
      </div>
    );
  }

  const parts = ingest ? parseSrtUrl(ingest.srtUrl) : null;
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
        {srt?.host && <Value label="Address" value={srt.host} />}
        {srt?.port ? <Value label="Port" value={String(srt.port)} /> : null}
      </div>
      {ingest ? (
        parts ? (
          <>
            {parts.streamId && <Value label="Stream ID" value={parts.streamId} />}
            {parts.passphrase && <Value label="Passphrase" value={parts.passphrase} hint="Keep it private, like the stream key." />}
            {ingest.srtUrl && <Value label="All in one address" value={ingest.srtUrl} hint="For a field that takes the whole SRT address at once." />}
            {hide}
          </>
        ) : <p className="text-sm text-slate-500">This camera has no SRT address. Use RTMP, above.</p>
      ) : <Hidden label="Stream ID and passphrase" what="the stream ID and passphrase" pending={pending} onShow={show} />}
      {error && <p className="text-xs font-medium text-red-600" role="alert">{error}</p>}
    </div>
  );
}
