'use client';
// A new-password field: show/hide, and a strength hint while it's typed.
import { Eye, EyeOff } from 'lucide-react';
import { useId, useState } from 'react';
import { FieldError, Label } from '@/components/ui/Field';
import { passwordStrength } from '@/lib/accounts/password-strength';
import { cx } from '@/lib/cx';

const BAR = ['bg-red-500', 'bg-orange-500', 'bg-amber-400', 'bg-lime-500', 'bg-emerald-500'];

export function PasswordField({ name = 'password', label = 'Password', autoComplete = 'new-password', error, email, personName, meter = true, autoFocus }: {
  name?: string;
  label?: string;
  autoComplete?: 'new-password' | 'current-password';
  error?: string;
  /** what the password shouldn't be built from */
  email?: string;
  personName?: string;
  meter?: boolean;
  autoFocus?: boolean;
}) {
  const id = useId();
  const [value, setValue] = useState('');
  const [shown, setShown] = useState(false);
  const s = meter ? passwordStrength(value, { email, name: personName }) : null;
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <input
          id={id}
          name={name}
          type={shown ? 'text' : 'password'}
          autoComplete={autoComplete}
          required
          minLength={autoComplete === 'new-password' ? 8 : undefined}
          maxLength={200}
          autoFocus={autoFocus}
          value={value}
          onChange={e => setValue(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={s?.label ? `${id}-strength` : undefined}
          className="block h-10 w-full rounded-lg border border-slate-300 bg-white px-3 pr-11 text-sm text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 aria-[invalid=true]:border-red-500"
        />
        <button
          type="button"
          onClick={() => setShown(v => !v)}
          className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-slate-400 hover:text-slate-700"
          aria-label={shown ? 'Hide password' : 'Show password'}
          aria-pressed={shown}
        >
          {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
      {error ? (
        <FieldError>{error}</FieldError>
      ) : s && value ? (
        <div id={`${id}-strength`} className="mt-2" aria-live="polite">
          <div className="flex gap-1" aria-hidden>
            {[0, 1, 2, 3].map(i => (
              <span key={i} className={cx('h-1 flex-1 rounded-full', i < Math.max(1, s.score) ? BAR[s.score] : 'bg-slate-200')} />
            ))}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            <span className="font-semibold text-slate-700">{s.label}.</span>{s.tip ? ` ${s.tip}` : ''}
          </p>
        </div>
      ) : autoComplete === 'new-password' ? (
        <p className="mt-1.5 text-xs text-slate-500">At least 8 characters. A short phrase is easy to remember and hard to guess.</p>
      ) : null}
    </div>
  );
}
