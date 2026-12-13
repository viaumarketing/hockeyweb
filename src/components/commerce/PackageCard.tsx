// A package in the store: what it costs, what it unlocks and which leagues it covers.
import Link from 'next/link';
import { ArrowRight, Gift } from 'lucide-react';
import type { CatalogPackage, LeagueLite } from '@/lib/commerce/catalog';
import { accessLabel, cadenceLabel, monthlyEquivalent, savings, trialLabel } from '@/lib/commerce/pricing';
import { cx } from '@/lib/cx';
import { formatMoney } from '@/lib/money';
import { FeatureList } from './FeatureList';
import { LeagueChips } from './LeagueChips';

const periodMonths = (p: { interval: string | null; intervalCount: number }) => (p.interval === 'year' ? 12 : 1) * Math.max(1, p.intervalCount || 1);

/** The price to lead with: the shortest renewal (monthly before yearly), else the cheapest pass. */
export function leadPrice(pkg: Pick<CatalogPackage, 'prices'>) {
  const recurring = pkg.prices.filter(p => p.kind === 'recurring');
  if (recurring.length) return [...recurring].sort((a, b) => periodMonths(a) - periodMonths(b) || a.amount - b.amount)[0];
  return [...pkg.prices].sort((a, b) => (monthlyEquivalent(a) ?? a.amount) - (monthlyEquivalent(b) ?? b.amount))[0] ?? null;
}

export function PackageCard({ pkg, focus, featured = false }: { pkg: CatalogPackage; focus?: LeagueLite | null; featured?: boolean }) {
  const lead = leadPrice(pkg);
  const save = savings(pkg.prices);
  const trial = pkg.prices.map(trialLabel).find(Boolean);
  const href = `/packages/${pkg.slug}${focus ? `?league=${encodeURIComponent(focus.slug)}` : ''}`;
  return (
    <article
      className={cx(
        'relative flex flex-col overflow-hidden rounded-card border bg-white shadow-card transition-shadow hover:shadow-lift',
        featured ? 'border-accent/50 ring-2 ring-accent/30' : 'border-slate-200/80',
      )}
    >
      {pkg.highlight && (
        <p className="absolute right-0 top-0 rounded-bl-xl bg-accent px-3 py-1 text-xs font-bold uppercase tracking-wider text-accent-contrast">
          {pkg.highlight}
        </p>
      )}
      <div className="flex flex-1 flex-col p-6">
        <h3 className={cx('pr-20 font-display text-2xl font-extrabold uppercase leading-tight tracking-tight text-slate-900', !pkg.highlight && 'pr-0')}>
          <Link href={href} className="after:absolute after:inset-0 focus-visible:outline-none">{pkg.name}</Link>
        </h3>
        {pkg.tagline && <p className="mt-1 text-sm text-slate-600">{pkg.tagline}</p>}

        {lead && (
          <div className="mt-5">
            <p className="flex items-baseline gap-1.5">
              <span className="score text-4xl text-slate-900">{formatMoney(lead.amount, lead.currency)}</span>
              <span className="text-sm font-medium text-slate-500">{lead.kind === 'recurring' ? cadenceLabel(lead) : accessLabel(lead).toLowerCase()}</span>
            </p>
            <ul className="mt-1.5 space-y-0.5 text-sm text-slate-600">
              {pkg.prices.filter(p => p.id !== lead.id).slice(0, 3).map(p => (
                <li key={p.id}>
                  or <span className="font-semibold text-slate-800">{formatMoney(p.amount, p.currency)}</span> {p.kind === 'recurring' ? cadenceLabel(p) : `· ${p.label}`}
                  {save.get(p.id) ? <span className="ml-1.5 font-semibold text-emerald-700">save {save.get(p.id)}%</span> : null}
                </li>
              ))}
            </ul>
          </div>
        )}
        {trial && (
          <p className="mt-3 inline-flex w-fit items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">
            <Gift className="size-3.5" aria-hidden /> {trial}
          </p>
        )}

        <FeatureList features={pkg.features} className="mt-5" />

        <div className="mt-5 border-t border-slate-100 pt-4">
          <p className="eyebrow mb-2">{pkg.allLeagues ? 'Covers' : `Covers ${pkg.leagues.length} ${pkg.leagues.length === 1 ? 'league' : 'leagues'}`}</p>
          <LeagueChips leagues={pkg.leagues} allLeagues={pkg.allLeagues} focusId={focus?.id} max={pkg.allLeagues ? 3 : 5} />
        </div>

        <div className="mt-auto pt-6">
          <span className={cx('inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg text-sm font-semibold shadow-sm transition', featured || pkg.highlight ? 'bg-accent text-accent-contrast' : 'bg-brand text-brand-contrast')} aria-hidden>
            Choose {pkg.name} <ArrowRight className="size-4" />
          </span>
        </div>
      </div>
    </article>
  );
}
