'use client';
// A team's colours with a live preview: the logo shield, the header band of the team page and a
// score bug, as they will look. Reads the form's city, name and abbreviation as they are typed.
import { useEffect, useId, useRef, useState } from 'react';
import { TeamLogo } from '@/components/hockey/TeamLogo';
import { useFormValues } from './ActionForm';

const HEX = /^#[0-9a-fA-F]{6}$/;

function readable(bg: string) {
  const n = Number.parseInt(bg.slice(1), 16);
  const lum = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.6 ? '#0f172a' : '#ffffff';
}

function ColorInput({ name, label, value, onChange, error }: { name: string; label: string; value: string; onChange: (v: string) => void; error?: string }) {
  const id = useId();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-slate-800">{label}</label>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={`${label} picker`}
          value={HEX.test(value) ? value : '#000000'}
          onChange={e => onChange(e.target.value)}
          className="h-10 w-12 cursor-pointer rounded-lg border border-slate-300 bg-white p-1"
        />
        <input
          id={id}
          name={name}
          value={text}
          onChange={e => {
            setText(e.target.value);
            if (HEX.test(e.target.value)) onChange(e.target.value);
          }}
          maxLength={7}
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          className="block h-10 w-28 rounded-lg border border-slate-300 bg-white px-3 font-mono text-sm uppercase text-slate-900 shadow-sm focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 aria-[invalid=true]:border-red-500"
        />
      </div>
      {error && <p className="mt-1.5 text-xs font-medium text-red-600">{error}</p>}
    </div>
  );
}

export function ColorFields({ primary, secondary, team }: {
  primary: string;
  secondary: string;
  team: { city: string; name: string; abbr: string; logoKey?: string | null };
}) {
  const s = useFormValues();
  const [p, setP] = useState(s.values?.primaryColor && HEX.test(s.values.primaryColor) ? s.values.primaryColor : primary);
  const [c, setC] = useState(s.values?.secondaryColor && HEX.test(s.values.secondaryColor) ? s.values.secondaryColor : secondary);
  const [t, setT] = useState(team);
  const ref = useRef<HTMLDivElement>(null);

  // follow the name fields of the same form
  useEffect(() => {
    const form = ref.current?.closest('form');
    if (!form) return;
    const read = () => {
      const v = (n: string) => {
        const el = form.elements.namedItem(n);
        return el instanceof HTMLInputElement ? el.value : '';
      };
      setT(prev => ({ ...prev, city: v('city') || prev.city, name: v('name') || prev.name, abbr: v('abbr') || prev.abbr }));
    };
    form.addEventListener('input', read);
    return () => form.removeEventListener('input', read);
  }, []);

  const preview = { ...t, primaryColor: p, secondaryColor: c, logoKey: t.logoKey };
  return (
    <div ref={ref} className="grid gap-5 sm:grid-cols-[auto_1fr] sm:items-start">
      <div className="flex flex-wrap gap-4 sm:flex-col">
        <ColorInput name="primaryColor" label="Main colour" value={p} onChange={setP} error={s.fieldErrors?.primaryColor} />
        <ColorInput name="secondaryColor" label="Second colour" value={c} onChange={setC} error={s.fieldErrors?.secondaryColor} />
      </div>
      <div aria-label="Preview" className="overflow-hidden rounded-xl border border-slate-200">
        <div className="flex items-center gap-3 px-4 py-4" style={{ background: p, color: readable(p) }}>
          <TeamLogo team={{ ...preview, logoKey: null }} size={44} />
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold uppercase tracking-wider opacity-80">{t.city || 'City'}</div>
            <div className="truncate font-display text-2xl font-extrabold uppercase leading-tight">{t.name || 'Team name'}</div>
          </div>
        </div>
        <div className="h-1.5" style={{ background: c }} />
        <div className="flex items-center justify-between gap-3 bg-white px-4 py-3 text-sm">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-7 min-w-12 items-center justify-center rounded-md px-2 font-display text-sm font-extrabold" style={{ background: p, color: readable(p) }}>
              {(t.abbr || '???').toUpperCase().slice(0, 4)}
            </span>
            <span className="score text-xl text-slate-900">3</span>
          </div>
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">Final</span>
          <div className="flex items-center gap-2">
            <span className="score text-xl text-slate-900">2</span>
            <span className="inline-flex h-7 min-w-12 items-center justify-center rounded-md border px-2 font-display text-sm font-extrabold" style={{ borderColor: c, color: '#0f172a' }}>
              OPP
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
