'use client';
// Logo and colours, with the league's header shown as it will look, and a check that text stays
// readable on the colours chosen.
import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, ImageUp, Trash2 } from 'lucide-react';
import { FormFooter, StateForm, useFormAnswer } from '@/components/people/form';
import { Field, Input } from '@/components/ui/Field';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { FormState } from '@/lib/forms';
import { brandChecks } from '@/lib/people/color';
import { contrastText, safeColor } from '@/lib/text';

interface LeagueLook {
  name: string;
  shortName: string | null;
  abbreviation: string;
  tagline: string | null;
  logoUrl: string | null;
  primaryColor: string;
  secondaryColor: string;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

function ColorInput({ name, label, value, onChange, hint }: { name: string; label: string; value: string; onChange: (v: string) => void; hint: string }) {
  const s = useFormAnswer();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const err = s.fieldErrors?.[name];
  return (
    <Field label={label} htmlFor={`f-${name}`} hint={hint} error={err}>
      <div className="flex items-center gap-2">
        <input
          type="color"
          aria-label={`${label}: picker`}
          value={HEX.test(value) ? value : '#000000'}
          onChange={e => onChange(e.target.value)}
          className="h-10 w-12 shrink-0 cursor-pointer rounded-lg border border-slate-300 bg-white p-1"
        />
        <Input
          id={`f-${name}`}
          name={name}
          value={text}
          maxLength={7}
          spellCheck={false}
          aria-invalid={!!err || undefined}
          className="font-mono uppercase"
          onChange={e => {
            const v = e.target.value.trim();
            setText(v);
            if (HEX.test(v)) onChange(v.toLowerCase());
          }}
        />
      </div>
    </Field>
  );
}

function Preview({ look, primary, secondary, logo }: { look: LeagueLook; primary: string; secondary: string; logo: string | null }) {
  const p = safeColor(primary);
  const s = safeColor(secondary);
  const fg = contrastText(p);
  const mark = (look.abbreviation || look.shortName || look.name).replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase();
  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 shadow-sm" aria-label="Preview of the league's header">
      <div style={{ background: p, color: fg }}>
        <div className="flex h-16 items-center gap-3 px-4">
          {logo
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={logo} alt="" className="size-10 shrink-0 object-contain" />
            : (
              <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl font-display font-extrabold ring-2 ring-inset ring-white/25" style={{ background: s, color: '#fff', fontSize: mark.length > 3 ? 12 : 15 }}>
                {mark}
              </span>
            )}
          <span className="min-w-0">
            <span className="block truncate font-display text-xl font-extrabold uppercase leading-tight tracking-wide">{look.shortName || look.name}</span>
            {look.tagline && <span className="block truncate text-xs opacity-75">{look.tagline}</span>}
          </span>
        </div>
        <div className="flex gap-5 border-t px-4 text-[13px] font-semibold uppercase tracking-wide" style={{ borderColor: `${fg === '#ffffff' ? 'rgba(255,255,255,.12)' : 'rgba(15,23,42,.12)'}` }}>
          {['Home', 'Scores', 'Standings', 'Stats', 'Teams'].map((x, i) => (
            <span key={x} className="py-2.5" style={i === 0 ? { boxShadow: `inset 0 -3px 0 ${s}` } : { opacity: 0.8 }}>{x}</span>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3 bg-[#f4f7fb] px-4 py-4 text-sm">
        <span className="rounded-lg px-3 py-1.5 font-semibold" style={{ background: s, color: contrastText(s) }}>Watch live</span>
        <span className="font-semibold underline underline-offset-2" style={{ color: p }}>Standings link</span>
        <span className="rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset" style={{ color: p, borderColor: p }}>Final</span>
      </div>
    </div>
  );
}

function Checks({ primary, secondary }: { primary: string; secondary: string }) {
  const checks = useMemo(() => brandChecks(primary, secondary), [primary, secondary]);
  return (
    <ul className="space-y-2 text-sm" aria-live="polite">
      {checks.map(c => (
        <li key={c.label} className="flex items-start gap-2">
          {c.ok
            ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
            : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" aria-hidden />}
          <span>
            <span className="font-medium text-slate-800">{c.label}</span>
            <span className="ml-1.5 tabular-nums text-slate-500">{c.ratio.toFixed(1)}:1</span>
            {!c.ok && <span className="block text-slate-600">{c.advice} (Aim for {c.needs}:1.)</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function BrandingForm({ action, look }: { action: (s: FormState, fd: FormData) => Promise<FormState>; look: LeagueLook }) {
  return (
    <StateForm action={action}>
      <BrandingFields look={look} />
    </StateForm>
  );
}

function BrandingFields({ look }: { look: LeagueLook }) {
  const s = useFormAnswer();
  const [primary, setPrimary] = useState(look.primaryColor);
  const [secondary, setSecondary] = useState(look.secondaryColor);
  const [file, setFile] = useState<string | null>(null);
  const [remove, setRemove] = useState(false);
  // React empties the form's file input after each save: the preview follows
  const [seen, setSeen] = useState(s);
  if (seen !== s) {
    setSeen(s);
    setFile(null);
    setRemove(false);
  }
  useEffect(() => {
    setPrimary(look.primaryColor);
    setSecondary(look.secondaryColor);
    setRemove(false);
  }, [look.primaryColor, look.secondaryColor, look.logoUrl]);
  useEffect(() => () => { if (file) URL.revokeObjectURL(file); }, [file]);
  const logo = file || (remove ? null : look.logoUrl);
  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="space-y-5">
        <Field label="Logo" htmlFor="f-logo" error={s.fieldErrors?.logo} hint="A square PNG or SVG with a transparent background works best. Up to 8 MB.">
          <div className="flex items-center gap-3">
            <label htmlFor="f-logo" className="inline-flex h-10 cursor-pointer items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50">
              <ImageUp className="size-4" aria-hidden /> Choose an image
            </label>
            <input
              id="f-logo"
              name="logo"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/svg+xml,image/gif,image/avif"
              className="sr-only"
              onChange={e => {
                const f = e.target.files?.[0];
                setFile(f ? URL.createObjectURL(f) : null);
                if (f) setRemove(false);
              }}
            />
            {(look.logoUrl || file) && (
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-sm text-slate-600">
                <input key={String(s.ok)} type="checkbox" name="removeLogo" defaultChecked={false} onChange={e => { setRemove(e.target.checked); if (e.target.checked) setFile(null); }} className="size-4 accent-red-600" />
                <Trash2 className="size-4" aria-hidden /> Remove the logo
              </label>
            )}
          </div>
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <ColorInput name="primaryColor" label="Main colour" value={primary} onChange={setPrimary} hint="The header, menus and links." />
          <ColorInput name="secondaryColor" label="Second colour" value={secondary} onChange={setSecondary} hint="Buttons, highlights, the active tab." />
        </div>
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-slate-500">Readability</p>
          <Checks primary={primary} secondary={secondary} />
        </div>
      </div>
      <div className="space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Preview</p>
        <Preview look={look} primary={primary} secondary={secondary} logo={logo} />
        <p className="text-xs text-slate-500">The league&apos;s website, its emails and its office all use these colours.</p>
      </div>
      <FormFooter className="lg:col-span-2">
        <SubmitButton pendingText="Saving…">Save logo &amp; colours</SubmitButton>
      </FormFooter>
    </div>
  );
}
