'use client';
// A fan's ballot: for each group, the right number of players picked from cards (photo, team, key
// numbers), with a search and a team filter for long lists. The ballot is sent once every group is
// complete; the server checks it again.
import { useActionState, useMemo, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { Avatar } from '@/components/ui/Avatar';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { cx } from '@/lib/cx';
import type { FormState } from '@/lib/forms';
import { num } from '@/lib/i18n';
import { useT } from '@/lib/i18n/client';
import type { Candidate } from '@/lib/site/ballots';

export interface PickerGroup {
  id: string;
  label: string;
  /** how many to pick (the group's number, or every player when it has fewer) */
  need: number;
  candidates: Candidate[];
}

const POS: Record<string, string> = { C: 'Centre', LW: 'Left wing', RW: 'Right wing', F: 'Forward', D: 'Defence', G: 'Goalie' };
const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function GroupPicker({ g, picked, toggle }: { g: PickerGroup; picked: number[]; toggle: (id: number) => void }) {
  const t = useT();
  const [q, setQ] = useState('');
  const [team, setTeam] = useState('');
  const teams = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of g.candidates) if (c.team) m.set(String(c.team.id), `${c.team.city} ${c.team.name}`.trim());
    return [...m].sort((a, b) => a[1].localeCompare(b[1]));
  }, [g.candidates]);
  const long = g.candidates.length > 12;
  const want = fold(q.trim());
  const shows = (c: Candidate) => (!want || fold(c.name).includes(want)) && (!team || String(c.team?.id ?? '') === team);
  const full = picked.length >= g.need;
  const byId = new Map(g.candidates.map(c => [c.playerId, c]));
  const visible = g.candidates.filter(shows).length;
  return (
    <section aria-labelledby={`grp-${g.id}`} className="scroll-mt-24">
      <div className="mb-3 flex flex-wrap items-end justify-between gap-2 border-b-2 border-brand pb-2">
        <h2 id={`grp-${g.id}`} className="font-display text-2xl font-extrabold uppercase leading-none text-slate-900">{g.label}</h2>
        <p className={cx('text-sm font-semibold', full ? 'text-emerald-700' : 'text-slate-600')} aria-live="polite">
          {full
            ? <span className="inline-flex items-center gap-1"><Check className="size-4" aria-hidden />{t.n(g.need, '{n} of {need} picked|one', '{n} of {need} picked', { need: g.need })}</span>
            : t.n(picked.length, 'Pick {need}: {n} of {need} picked|one', 'Pick {need}: {n} of {need} picked', { need: g.need })}
        </p>
      </div>
      {picked.length > 0 && (
        <ul className="mb-3 flex flex-wrap gap-1.5" aria-label={t('Your picks in {group}', { group: g.label })}>
          {picked.map(id => (
            <li key={id}>
              <button type="button" onClick={() => toggle(id)} className="inline-flex items-center gap-1 rounded-full bg-brand px-2.5 py-1 text-xs font-semibold text-brand-contrast hover:brightness-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand">
                <span aria-hidden>{byId.get(id)?.name ?? t('Player')}</span><X className="size-3.5" aria-hidden />
                <span className="sr-only">{t('{name}: take off your picks', { name: byId.get(id)?.name ?? t('Player') })}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {long && (
        <div className="mb-3 flex flex-wrap gap-2">
          <label className="relative min-w-0 flex-1 basis-56">
            <span className="sr-only">{t('Find a player in {group}', { group: g.label })}</span>
            <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-slate-400" />
            <input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder={t('Find a player')}
              className="h-10 w-full rounded-lg border border-slate-300 bg-white pl-8 pr-3 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20" />
          </label>
          {teams.length > 1 && (
            <label className="min-w-0 basis-48">
              <span className="sr-only">{t('Team')}</span>
              <select value={team} onChange={e => setTeam(e.target.value)}
                className="h-10 w-full rounded-lg border border-slate-300 bg-white px-3 pr-8 text-sm shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20">
                <option value="">{t('Every team')}</option>
                {teams.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </select>
            </label>
          )}
        </div>
      )}
      {full && g.candidates.length > g.need && <p className="mb-3 text-xs text-slate-500">{t('To pick someone else, take one of your picks off first.')}</p>}
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {g.candidates.map(c => {
          const on = picked.includes(c.playerId);
          const off = !on && full;
          return (
            <li key={c.playerId} className={cx(!shows(c) && 'hidden')}>
              <label className={cx(
                'flex h-full items-start gap-3 rounded-xl border bg-white p-3 transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand',
                on ? 'border-brand bg-brand-soft/40 ring-1 ring-brand' : off ? 'cursor-not-allowed border-slate-200 opacity-60' : 'cursor-pointer border-slate-200 hover:border-slate-300 hover:bg-slate-50',
              )}>
                <input type="checkbox" name={`pick_${g.id}`} value={c.playerId} checked={on} disabled={off} onChange={() => toggle(c.playerId)} className="sr-only" />
                <Avatar name={c.name} photoKey={c.photoKey} size={48} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-start justify-between gap-2">
                    <span className="min-w-0 font-semibold leading-tight text-slate-900">{c.name}</span>
                    <span aria-hidden className={cx('mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border', on ? 'border-brand bg-brand text-brand-contrast' : 'border-slate-300 bg-white')}>
                      {on && <Check className="size-3.5" />}
                    </span>
                  </span>
                  <span className="mt-0.5 flex items-center gap-1.5 text-xs text-slate-500">
                    {c.team && <TeamLogo team={c.team} size={14} />}
                    {[c.team ? c.team.abbr || c.team.name : null, c.number ? `#${c.number}` : null, POS[c.position] ? t(POS[c.position]) : c.position].filter(Boolean).join(' · ')}
                  </span>
                  {c.stats.length > 0 && (
                    <span className="mt-1.5 flex flex-wrap gap-x-2.5 text-xs tabular-nums text-slate-700">
                      {c.stats.map(s => <span key={s.label}><span className="text-slate-500">{s.label === 'G' ? t('G|goals') : t(s.label)}</span> {num(t.locale, s.value)}</span>)}
                    </span>
                  )}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      {visible === 0 && <p className="mt-2 text-sm text-slate-500">{t('No player matches. Clear the search or pick every team.')}</p>}
    </section>
  );
}

export function BallotPicker({ action, groups, blocked }: {
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  groups: PickerGroup[];
  /** why this fan can't send a ballot (signed out...), with where to go; the cards still show */
  blocked?: { text: string; href: string; label: string } | null;
}) {
  const t = useT();
  const [state, formAction] = useActionState(action, {} as FormState);
  const [picks, setPicks] = useState<Record<string, number[]>>({});
  const toggle = (gid: string, need: number) => (id: number) => setPicks(p => {
    const now = p[gid] ?? [];
    if (now.includes(id)) return { ...p, [gid]: now.filter(x => x !== id) };
    return now.length >= need ? p : { ...p, [gid]: [...now, id] };
  });
  const missing = groups.filter(g => (picks[g.id]?.length ?? 0) < g.need);
  return (
    <form action={formAction} className="space-y-10">
      {groups.map(g => <GroupPicker key={g.id} g={g} picked={picks[g.id] ?? []} toggle={toggle(g.id, g.need)} />)}
      <div className="sticky bottom-0 z-10 -mx-4 border-t border-slate-200 bg-white/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-xl sm:border sm:shadow-lift">
        {state.error && <p className="mb-2 text-sm font-medium text-red-700" role="alert">{state.error}</p>}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-slate-600" aria-live="polite">
            {blocked ? blocked.text : missing.length
              ? t('Still to pick: {list}.', { list: missing.map(g => t('{n} in {group}', { n: g.need - (picks[g.id]?.length ?? 0), group: g.label })).join(', ') })
              : t('Your ballot is complete.')}
          </p>
          {blocked
            ? <a href={blocked.href} className="inline-flex h-10 items-center justify-center rounded-lg bg-brand px-4 text-sm font-semibold text-brand-contrast shadow-sm hover:brightness-110">{blocked.label}</a>
            : <SubmitButton disabled={missing.length > 0} pendingText={t('Sending…')}>{t('Send my ballot')}</SubmitButton>}
        </div>
      </div>
    </form>
  );
}
