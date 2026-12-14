'use client';
// The fan's vote for the player of the game: the players who dressed, by team, one to pick.
import { useActionState, useState } from 'react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { cx } from '@/lib/cx';
import type { FormState } from '@/lib/forms';
import type { TeamLite } from '@/lib/hockey/queries';
import { useT } from '@/lib/i18n/client';
import type { VoteChoice } from '@/lib/site/fan-vote';

const POS = new Set(['C', 'LW', 'RW', 'F', 'D', 'G']);

export function FanVoteForm({ action, teams }: {
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  teams: { team: TeamLite; players: VoteChoice[] }[];
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, {} as FormState);
  const [picked, setPicked] = useState<number | null>(null);
  const name = teams.flatMap(g => g.players).find(p => p.playerId === picked)?.name;
  return (
    <form action={formAction} className="px-5 pb-5 pt-3">
      {state.error && <Notice tone="danger" className="mb-3">{state.error}</Notice>}
      <fieldset>
        <legend className="sr-only">{t('The player of the game')}</legend>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1">
          {teams.filter(g => g.players.length).map(g => (
            <div key={g.team.id} role="group" aria-labelledby={`fv-team-${g.team.id}`} className="min-w-0">
              <p id={`fv-team-${g.team.id}`} className="mb-1.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
                <TeamLogo team={g.team} size={16} />{g.team.city} {g.team.name}
              </p>
              <ul className="max-h-64 space-y-0.5 overflow-y-auto rounded-lg border border-slate-200 p-1">
                {g.players.map(p => (
                  <li key={p.playerId}>
                    <label className={cx(
                      'flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand',
                      picked === p.playerId ? 'bg-brand-soft text-slate-900' : 'text-slate-700 hover:bg-slate-50',
                    )}>
                      <input type="radio" name="playerId" value={p.playerId} checked={picked === p.playerId} onChange={() => setPicked(p.playerId)}
                        className="size-4 shrink-0 accent-[var(--brand)]" />
                      <span className="w-7 shrink-0 text-right tabular-nums text-slate-500">{p.number ? `#${p.number}` : ''}</span>
                      <span className="min-w-0 flex-1 truncate font-medium">{p.name}</span>
                      <span className="shrink-0 text-xs text-slate-500">{POS.has(p.position) ? t(`${p.position}|position`) : p.position}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </fieldset>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <SubmitButton size="sm" disabled={!picked} pendingText={t('Sending…')}>{name ? t('Vote for {name}', { name }) : t('Vote')}</SubmitButton>
        {!picked && <span className="text-xs text-slate-500">{t('Pick a player first.')}</span>}
      </div>
    </form>
  );
}
