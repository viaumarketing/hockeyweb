'use client';
// The order a league ranks its standings by: the first item ranks the table, each next one only
// splits teams still level. Sent with the form as repeated hidden "tiebreakers" fields.
import { useState } from 'react';
import { ArrowDown, ArrowUp, Plus, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Field';
import { DEFAULT_TIEBREAKERS } from '@/lib/hockey/settings';
import { useFormAnswer } from './form';

export interface TiebreakerOption {
  key: string;
  label: string;
  col: string;
}

export function TiebreakerOrder({ name = 'tiebreakers', initial, options }: { name?: string; initial: string[]; options: TiebreakerOption[] }) {
  const [keys, setKeys] = useState<string[]>(initial);
  const [pick, setPick] = useState('');
  // after a save React resets the form, which puts the "add" list back on its first choice
  const answer = useFormAnswer();
  const [seen, setSeen] = useState(answer);
  if (seen !== answer) {
    setSeen(answer);
    setPick('');
  }
  const byKey = new Map(options.map(o => [o.key, o]));
  const unused = options.filter(o => !keys.includes(o.key));
  const isDefault = keys.join() === DEFAULT_TIEBREAKERS.join();

  const move = (i: number, d: -1 | 1) => setKeys(k => {
    const n = [...k];
    [n[i], n[i + d]] = [n[i + d], n[i]];
    return n;
  });
  const add = () => {
    const k = pick || unused[0]?.key;
    if (!k) return;
    setKeys(x => [...x, k]);
    setPick('');
  };

  return (
    <div>
      <ol className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200 bg-white">
        {keys.map((k, i) => {
          const o = byKey.get(k);
          if (!o) return null;
          return (
            <li key={k} className="flex items-center gap-3 px-3 py-2">
              <input type="hidden" name={name} value={k} />
              <span className={`grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold ${i === 0 ? 'bg-brand text-brand-contrast' : 'bg-slate-100 text-slate-600'}`}>{i + 1}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-slate-900">{o.label}</span>
                <span className="block text-xs text-slate-500">{i === 0 ? 'Ranks the standings' : 'Splits teams still level'} · {o.col}</span>
              </span>
              <span className="flex shrink-0 items-center gap-0.5">
                <Button variant="ghost" size="xs" aria-label={`Move ${o.label} up`} disabled={i === 0} onClick={() => move(i, -1)} icon={<ArrowUp className="size-4" />} />
                <Button variant="ghost" size="xs" aria-label={`Move ${o.label} down`} disabled={i === keys.length - 1} onClick={() => move(i, 1)} icon={<ArrowDown className="size-4" />} />
                <Button variant="ghost" size="xs" aria-label={`Remove ${o.label}`} disabled={keys.length === 1} onClick={() => setKeys(x => x.filter(y => y !== k))} icon={<X className="size-4" />} />
              </span>
            </li>
          );
        })}
      </ol>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {unused.length > 0 && (
          <>
            <Select aria-label="Tiebreaker to add" value={pick} onChange={e => setPick(e.target.value)} className="w-auto min-w-0 flex-1 sm:max-w-xs">
              <option value="">Add a tiebreaker…</option>
              {unused.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
            </Select>
            <Button variant="secondary" size="sm" onClick={add} disabled={!pick} icon={<Plus className="size-4" />}>Add</Button>
          </>
        )}
        {!isDefault && (
          <Button variant="ghost" size="sm" onClick={() => setKeys(DEFAULT_TIEBREAKERS)} icon={<RotateCcw className="size-4" />}>Usual order</Button>
        )}
      </div>
    </div>
  );
}
