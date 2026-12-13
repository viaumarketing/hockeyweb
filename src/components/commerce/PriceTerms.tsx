'use client';
// A price's terms in the price editor: a subscription's period and trial, or what one payment buys.
import { useId, useState } from 'react';
import { FieldNote } from '@/components/admin/ActionForm';
import { cx } from '@/lib/cx';

const control = 'block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 aria-[invalid=true]:border-red-500';
const card = 'flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 hover:border-slate-300 has-[:checked]:border-brand has-[:checked]:bg-brand-soft/60 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand/30 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-70';

export interface PriceTermsValue {
  kind: string;
  interval: string | null;
  intervalCount: number;
  amount: number;
  currency: string;
  accessDays: number | null;
  accessUntil: string | null;
  trialDays: number | null;
}

export function PriceTerms({ price, currencies, defaultCurrency, locked }: {
  price: PriceTermsValue | null;
  currencies: readonly string[];
  defaultCurrency: string;
  /** people bought it: its kind, period and currency stay */
  locked: boolean;
}) {
  const id = useId();
  const [kind, setKind] = useState(price?.kind ?? 'recurring');
  const [ends, setEnds] = useState(price?.accessUntil ? 'date' : 'days');
  const amount = price ? (price.amount / 100).toFixed(2) : '';
  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="mb-1.5 block text-sm font-medium text-slate-800">Type</legend>
        {locked && <input type="hidden" name="kind" value={kind} />}
        <div className="grid gap-2 sm:grid-cols-2">
          <label className={card}>
            <input type="radio" name={locked ? undefined : 'kind'} value="recurring" checked={kind === 'recurring'} disabled={locked}
              onChange={() => setKind('recurring')} className="mt-0.5 size-4 accent-[var(--brand)]" />
            <span className="text-sm"><span className="block font-semibold text-slate-900">Subscription</span><span className="text-slate-500">Renews until the buyer cancels</span></span>
          </label>
          <label className={card}>
            <input type="radio" name={locked ? undefined : 'kind'} value="one_time" checked={kind === 'one_time'} disabled={locked}
              onChange={() => setKind('one_time')} className="mt-0.5 size-4 accent-[var(--brand)]" />
            <span className="text-sm"><span className="block font-semibold text-slate-900">One payment</span><span className="text-slate-500">A pass for some days, or until a date</span></span>
          </label>
        </div>
        <FieldNote name="kind" hint={locked ? 'People bought this price, so its type and period stay as they are.' : undefined} />
      </fieldset>

      <div className="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-3">
        <div>
          <label htmlFor={`${id}-amount`} className="mb-1.5 block text-sm font-medium text-slate-800">Price</label>
          <div className="relative">
            <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-slate-500">$</span>
            <input id={`${id}-amount`} name="amount" inputMode="decimal" required defaultValue={amount} placeholder="14.99"
              className={cx(control, 'h-10 pl-7 tabular-nums')} autoComplete="off" />
          </div>
          <FieldNote name="amount" hint={price ? 'A new price applies to new buyers; subscribers keep what they pay.' : undefined} />
        </div>
        <div>
          <label htmlFor={`${id}-currency`} className="mb-1.5 block text-sm font-medium text-slate-800">Currency</label>
          {locked && <input type="hidden" name="currency" value={price?.currency ?? defaultCurrency} />}
          <select id={`${id}-currency`} name={locked ? undefined : 'currency'} disabled={locked} defaultValue={price?.currency ?? defaultCurrency} className={cx(control, 'h-10 uppercase')}>
            {currencies.map(c => <option key={c} value={c}>{c.toUpperCase()}</option>)}
          </select>
          <FieldNote name="currency" />
        </div>
      </div>

      {kind === 'recurring' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <span id={`${id}-every`} className="mb-1.5 block text-sm font-medium text-slate-800">Renews every</span>
            {locked && <input type="hidden" name="intervalCount" value={price?.intervalCount ?? 1} />}
            {locked && <input type="hidden" name="interval" value={price?.interval ?? 'month'} />}
            <div className="flex gap-2" role="group" aria-labelledby={`${id}-every`}>
              <input name={locked ? undefined : 'intervalCount'} type="number" min={1} max={12} disabled={locked} defaultValue={price?.intervalCount ?? 1}
                aria-label="Number of months or years" className={cx(control, 'h-10 w-20 tabular-nums')} />
              <select name={locked ? undefined : 'interval'} disabled={locked} defaultValue={price?.interval ?? 'month'} aria-label="Months or years" className={cx(control, 'h-10')}>
                <option value="month">month(s)</option>
                <option value="year">year</option>
              </select>
            </div>
            <FieldNote name="intervalCount" hint="At least once a year." />
            <FieldNote name="interval" />
          </div>
          <div>
            <label htmlFor={`${id}-trial`} className="mb-1.5 block text-sm font-medium text-slate-800">Free trial</label>
            <div className="flex items-center gap-2">
              <input id={`${id}-trial`} name="trialDays" type="number" min={1} max={365} defaultValue={price?.trialDays ?? ''} placeholder="None"
                className={cx(control, 'h-10 w-24 tabular-nums')} />
              <span className="text-sm text-slate-500">days</span>
            </div>
            <FieldNote name="trialDays" hint="Once per buyer and package." />
          </div>
        </div>
      ) : (
        <fieldset>
          <legend className="mb-1.5 block text-sm font-medium text-slate-800">Access lasts</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className={card}>
              <input type="radio" name="ends" value="days" checked={ends === 'days'} onChange={() => setEnds('days')} className="mt-0.5 size-4 accent-[var(--brand)]" />
              <span className="min-w-0 flex-1 text-sm">
                <span className="block font-semibold text-slate-900">A number of days</span>
                <span className="mt-2 flex items-center gap-2">
                  <input name={ends === 'days' ? 'accessDays' : undefined} type="number" min={1} max={3660} disabled={ends !== 'days'} defaultValue={price?.accessDays ?? 30}
                    aria-label="Days of access" className={cx(control, 'h-9 w-24 tabular-nums')} />
                  <span className="text-slate-500">days from buying</span>
                </span>
              </span>
            </label>
            <label className={card}>
              <input type="radio" name="ends" value="date" checked={ends === 'date'} onChange={() => setEnds('date')} className="mt-0.5 size-4 accent-[var(--brand)]" />
              <span className="min-w-0 flex-1 text-sm">
                <span className="block font-semibold text-slate-900">Until a date</span>
                <span className="mt-2 block">
                  <input name={ends === 'date' ? 'accessUntil' : undefined} type="date" disabled={ends !== 'date'} defaultValue={price?.accessUntil ?? ''}
                    aria-label="Last day of access" className={cx(control, 'h-9')} />
                </span>
                <span className="mt-1 block text-xs text-slate-500">A season pass: it stops selling after that day.</span>
              </span>
            </label>
          </div>
          <FieldNote name="accessDays" />
          <FieldNote name="accessUntil" />
        </fieldset>
      )}
    </div>
  );
}
