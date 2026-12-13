// Small pieces of the office's video pages: a camera's state and a recording's status.
import { Badge } from '@/components/ui/Badge';
import { cx } from '@/lib/cx';
import { relativeTime } from '@/lib/dates';
import { runtime } from '@/lib/hockey/format';

export function ProviderBadge({ provider }: { provider: string }) {
  if (provider === 'cloudflare') return <Badge tone="blue">Cloudflare Stream</Badge>;
  if (provider === 'demo') return <Badge tone="purple">Demo camera</Badge>;
  return <Badge tone="amber">Waiting for setup</Badge>;
}

/** On air, off air, or what a demo or waiting camera does. */
export function CameraState({ cam, className }: {
  cam: { provider: string; state: string; stateAt: Date | null; error: string | null };
  className?: string;
}) {
  const on = cam.provider === 'cloudflare' && cam.state === 'on';
  const label = cam.provider === 'demo'
    ? 'Plays a sample video during its games'
    : cam.provider === 'none'
      ? 'No stream key yet'
      : on ? 'On air' : 'Off air';
  return (
    <span className={cx('inline-flex items-center gap-1.5 text-sm', className)}>
      <span
        aria-hidden
        className={cx('size-2 shrink-0 rounded-full', on ? 'animate-live bg-live' : cam.provider === 'none' ? 'bg-amber-400' : cam.provider === 'demo' ? 'bg-violet-400' : 'bg-slate-300')}
      />
      <span className={cx(on ? 'font-semibold text-red-600' : 'text-slate-600')}>{label}</span>
      {cam.provider === 'cloudflare' && cam.stateAt && <span className="text-slate-400">· {on ? 'started' : 'last change'} {relativeTime(cam.stateAt)}</span>}
    </span>
  );
}

export function RecordingStatus({ v }: { v: { status: string; durationSec: number | null; hidden: boolean } }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {v.status === 'ready' && <Badge tone="green">Ready</Badge>}
      {v.status === 'recording' && <Badge tone="red">Recording</Badge>}
      {v.status === 'processing' && <Badge tone="amber">Saving</Badge>}
      {v.status === 'error' && <Badge tone="red">Failed</Badge>}
      {v.hidden && <Badge>Hidden</Badge>}
      {v.durationSec ? <span className="text-xs text-slate-500">{runtime(v.durationSec)}</span> : null}
    </span>
  );
}
