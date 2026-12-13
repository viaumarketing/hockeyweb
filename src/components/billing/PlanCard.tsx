// A league plan as a card: its yearly price, what it includes and its selling points. Used on
// the pricing page, the sign-up form and the league's billing page.
import type { ReactNode } from 'react';
import { Check, Gift, Minus, Users } from 'lucide-react';
import type { PlanRow } from '@/lib/billing/plans';
import { monthlyHint, PLAN_FEATURES, teamLimitLabel } from '@/lib/billing/rules';
import { cx } from '@/lib/cx';
import { formatMoney } from '@/lib/money';

export function PlanCard({ plan, featured = false, current = false, trial = true, children, className }: {
  plan: PlanRow;
  featured?: boolean;
  /** the league's own plan (billing page) */
  current?: boolean;
  /** show the free trial (not for a league that already had one) */
  trial?: boolean;
  /** the call to action at the bottom */
  children?: ReactNode;
  className?: string;
}) {
  const hint = monthlyHint(plan.amount, plan.currency);
  return (
    <article className={cx(
      'relative flex flex-col overflow-hidden rounded-card border bg-white shadow-card',
      current ? 'border-emerald-400 ring-2 ring-emerald-300/60' : featured ? 'border-accent/50 ring-2 ring-accent/30' : 'border-slate-200/80',
      className,
    )}>
      {(current || plan.highlight) && (
        <p className={cx('absolute right-0 top-0 rounded-bl-xl px-3 py-1 text-xs font-bold uppercase tracking-wider',
          current ? 'bg-emerald-600 text-white' : 'bg-accent text-accent-contrast')}>
          {current ? 'Your plan' : plan.highlight}
        </p>
      )}
      <div className="flex flex-1 flex-col p-6">
        <h3 className={cx('font-display text-2xl font-extrabold uppercase leading-tight tracking-tight text-slate-900', (current || plan.highlight) && 'pr-24')}>{plan.name}</h3>
        {plan.tagline && <p className="mt-1 text-sm text-slate-600">{plan.tagline}</p>}
        <div className="mt-5">
          <p className="flex items-baseline gap-1.5">
            <span className="score text-4xl text-slate-900">{formatMoney(plan.amount, plan.currency, { compact: true })}</span>
            <span className="text-sm font-medium text-slate-500">a year</span>
          </p>
          {hint && <p className="mt-1 text-sm text-slate-500">{hint}</p>}
        </div>
        {trial && plan.trialDays ? (
          <p className="mt-3 inline-flex w-fit items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">
            <Gift className="size-3.5" aria-hidden /> {plan.trialDays} days free, then yearly
          </p>
        ) : null}
        <ul className="mt-5 space-y-2 text-sm">
          <li className="flex items-start gap-2 text-slate-800">
            <Users className="mt-0.5 size-4 shrink-0 text-brand" aria-hidden /> {teamLimitLabel(plan.maxTeams)}
          </li>
          <li className="flex items-start gap-2 text-slate-800">
            <Check className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden /> League site, scores, stats and standings
          </li>
          <li className="flex items-start gap-2 text-slate-800">
            <Check className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden /> Scoring console, office and team managers
          </li>
          {PLAN_FEATURES.map(f => {
            const has = plan.features.includes(f.key);
            return (
              <li key={f.key} className={cx('flex items-start gap-2', has ? 'text-slate-800' : 'text-slate-400')}>
                {has ? <Check className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden /> : <Minus className="mt-0.5 size-4 shrink-0" aria-hidden />}
                <span>
                  {f.label}
                  <span className="sr-only">{has ? ' (included)' : ' (not included)'}</span>
                  {has && <span className="block text-xs text-slate-500">{f.detail}</span>}
                </span>
              </li>
            );
          })}
        </ul>
        {plan.highlights.length > 0 && (
          <ul className="mt-4 space-y-1.5 border-t border-slate-100 pt-4 text-sm text-slate-700">
            {plan.highlights.map(h => <li key={h} className="flex gap-2"><span aria-hidden className="text-accent">•</span>{h}</li>)}
          </ul>
        )}
        {children && <div className="mt-auto pt-6">{children}</div>}
      </div>
    </article>
  );
}
