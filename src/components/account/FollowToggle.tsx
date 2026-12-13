'use client';
// A follow button that changes at once and saves in the background.
import { Check, Loader2, Plus } from 'lucide-react';
import { useOptimistic, useState, useTransition } from 'react';
import { cx } from '@/lib/cx';
import { setLeagueFollowAction, setTeamFollowAction } from './follow-actions';

export function FollowToggle({ kind = 'team', id, following, label, size = 'md', className }: {
  kind?: 'team' | 'league';
  id: number;
  following: boolean;
  /** what is followed, for screen readers: "Cedarbrook Stallions" */
  label: string;
  size?: 'sm' | 'md';
  className?: string;
}) {
  const [on, setOn] = useOptimistic(following);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const toggle = () => {
    const want = !on;
    setError(null);
    start(async () => {
      setOn(want);
      const r = await (kind === 'team' ? setTeamFollowAction(id, want) : setLeagueFollowAction(id, want));
      if (!r.ok) {
        if (r.signIn) window.location.href = `/login?next=${encodeURIComponent(window.location.pathname)}`;
        setError(r.error);
      }
    });
  };
  return (
    <span className={cx('inline-flex shrink-0 flex-col items-start', className)}>
      <button
        type="button"
        onClick={toggle}
        aria-pressed={on}
        className={cx(
          'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
          size === 'sm' ? 'h-8 px-3 text-xs' : 'h-9 px-4 text-sm',
          on ? 'bg-brand text-brand-contrast hover:brightness-110' : 'bg-white text-slate-800 ring-1 ring-inset ring-slate-300 hover:bg-slate-50',
        )}
      >
        {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : on ? <Check className="size-4" aria-hidden /> : <Plus className="size-4" aria-hidden />}
        {on ? 'Following' : 'Follow'}<span className="sr-only"> {label}</span>
      </button>
      {error && <span role="alert" className="mt-1 text-xs font-medium text-red-600">{error}</span>}
    </span>
  );
}
