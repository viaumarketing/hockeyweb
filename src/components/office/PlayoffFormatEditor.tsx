'use client';
// The playoff format: who qualifies, how the bracket is drawn, home ice, and each round's name and
// length, with the format described in words as it is changed.
import { useId, useState } from 'react';
import { Checkbox, Input, Label, Select } from '@/components/ui/Field';
import { BEST_OF, describeFormat, HOME_PATTERNS, QUALIFY, type Format } from '@/lib/hockey/playoffs';

export function PlayoffFormatEditor({ format, rounds, hasConferences, hasDivisions }: {
  format: Format;
  /** the rounds the bracket has with the saved format and today's standings */
  rounds: { name: string; bestOf: number }[];
  hasConferences: boolean;
  hasDivisions: boolean;
}) {
  const [f, setF] = useState(format);
  const id = useId();
  const set = <K extends keyof Format>(k: K, v: Format[K]) => setF(prev => ({ ...prev, [k]: v }));
  const perLabel = f.qualify === 'conference' ? (hasConferences ? 'Teams per conference' : 'Teams in the league') : 'Teams per division';
  return (
    <div className="space-y-5">
      <p className="rounded-xl bg-brand-soft px-4 py-3 text-sm font-medium text-brand" aria-live="polite">{describeFormat(f)}.</p>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor={`${id}-q`}>Who makes the playoffs</Label>
          <Select id={`${id}-q`} name="qualify" value={f.qualify} onChange={e => set('qualify', e.target.value as Format['qualify'])}>
            {Object.entries(QUALIFY).map(([k, label]) => (
              <option key={k} value={k} disabled={!hasDivisions && (k === 'division' || k === 'wildcard')}>{label}</option>
            ))}
          </Select>
        </div>
        {f.qualify === 'league' ? (
          <div>
            <Label htmlFor={`${id}-t`}>Teams in the playoffs</Label>
            <Input id={`${id}-t`} name="total" type="number" min={2} max={32} value={f.total} onChange={e => set('total', Number(e.target.value))} />
          </div>
        ) : (
          <div>
            <Label htmlFor={`${id}-p`}>{perLabel}</Label>
            <Input id={`${id}-p`} name="perGroup" type="number" min={1} max={16} value={f.perGroup} onChange={e => set('perGroup', Number(e.target.value))} />
          </div>
        )}
        {f.qualify === 'wildcard' && (
          <div>
            <Label htmlFor={`${id}-w`}>Wild cards {hasConferences ? 'per conference' : 'in the league'}</Label>
            <Input id={`${id}-w`} name="wildcards" type="number" min={0} max={8} value={f.wildcards} onChange={e => set('wildcards', Number(e.target.value))} />
          </div>
        )}
        <div>
          <Label htmlFor={`${id}-b`}>Teams play each other within</Label>
          <Select id={`${id}-b`} name="bracket" value={f.bracket} onChange={e => set('bracket', e.target.value as Format['bracket'])}>
            <option value="division" disabled={!hasDivisions}>Their division, then across divisions</option>
            <option value="conference" disabled={!hasConferences}>Their conference, then across conferences</option>
            <option value="league">The whole league</option>
          </Select>
        </div>
        <div>
          <Label htmlFor={`${id}-h`}>Home ice in a series</Label>
          <Select id={`${id}-h`} name="home" value={f.home} onChange={e => set('home', e.target.value as Format['home'])}>
            {Object.entries(HOME_PATTERNS).map(([k, p]) => <option key={k} value={k}>{p.label}</option>)}
          </Select>
        </div>
      </div>
      {/* the values the form sends for fields this format doesn't show */}
      {f.qualify === 'league' ? <input type="hidden" name="perGroup" value={f.perGroup} /> : <input type="hidden" name="total" value={f.total} />}
      {f.qualify !== 'wildcard' && <input type="hidden" name="wildcards" value={f.wildcards} />}

      <div className="space-y-3">
        <Checkbox name="winnersFirst" checked={f.winnersFirst} onChange={e => set('winnersFirst', e.target.checked)} label="Division winners get the top seeds" hint="When teams from several divisions are seeded together." />
        <Checkbox name="reseed" checked={f.reseed} onChange={e => set('reseed', e.target.checked)} label="Reseed after each round" hint="The best seed left plays the lowest seed left, instead of following the bracket." />
      </div>

      <fieldset>
        <legend className="mb-2 text-sm font-medium text-slate-800">Rounds</legend>
        <input type="hidden" name="rounds" value={rounds.length} />
        {rounds.length ? (
          <ol className="space-y-2">
            {rounds.map((r, i) => (
              <li key={i} className="grid grid-cols-[2rem_1fr_8rem] items-center gap-2">
                <span className="text-sm font-semibold text-slate-500">{i + 1}.</span>
                <Input name={`round_name_${i}`} defaultValue={f.rounds[i]?.name || r.name} aria-label={`Round ${i + 1} name`} maxLength={40} />
                <Select name={`round_best_${i}`} defaultValue={f.rounds[i]?.bestOf || r.bestOf} aria-label={`Round ${i + 1} length`}>
                  {BEST_OF.map(n => <option key={n} value={n}>{n === 1 ? 'One game' : `Best of ${n}`}</option>)}
                </Select>
              </li>
            ))}
          </ol>
        ) : (
          <p className="text-sm text-slate-500">Rounds appear once the season has teams to seed.</p>
        )}
        <p className="mt-2 text-xs text-slate-500">If a change above adds or removes rounds, save first: the rounds list follows.</p>
      </fieldset>
    </div>
  );
}
