// The editors' lists: packages with their prices and buyers, and one package's prices.
import Link from 'next/link';
import { ChevronRight, Pencil, Plus } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { buttonClass } from '@/components/ui/Button';
import { SubmitButton } from '@/components/ui/SubmitButton';
import type { CatalogPackage } from '@/lib/commerce/catalog';
import type { PackageStats } from '@/lib/commerce/editor';
import { accessLabel, priceOnSale, priceTag, trialLabel } from '@/lib/commerce/pricing';
import type { FormState } from '@/lib/forms';
import { PriceForm } from './PriceForm';

type Action = (prev: FormState, fd: FormData) => Promise<FormState>;

export const STATUS_BADGE: Record<string, { label: string; tone: 'green' | 'neutral' | 'amber' }> = {
  active: { label: 'On sale', tone: 'green' },
  draft: { label: 'Draft', tone: 'amber' },
  archived: { label: 'Archived', tone: 'neutral' },
};

export function coverageText(p: Pick<CatalogPackage, 'allLeagues' | 'leagues' | 'ownerLeagueId'>): string {
  if (p.allLeagues) return 'Every league';
  if (p.ownerLeagueId) return p.leagues[0]?.name ?? 'Its league';
  if (!p.leagues.length) return 'No leagues yet';
  if (p.leagues.length <= 2) return p.leagues.map(l => l.shortName || l.name).join(' and ');
  return `${p.leagues.length} leagues`;
}

/** Packages as a list: name, state, prices and buyers, each opening its editor. */
export function PackageRows({ packages, stats, href, tz, empty }: {
  packages: CatalogPackage[];
  stats: Map<number, PackageStats>;
  href: (id: number) => string;
  tz: string;
  empty: React.ReactNode;
}) {
  if (!packages.length) return <div className="px-5 py-10 text-center text-sm text-slate-500">{empty}</div>;
  return (
    <ul className="divide-y divide-slate-100">
      {packages.map(p => {
        const st = STATUS_BADGE[p.status] ?? STATUS_BADGE.draft;
        const s = stats.get(p.id);
        const onSale = p.prices.filter(x => priceOnSale(x, tz));
        return (
          <li key={p.id}>
            <Link href={href(p.id)} className="group flex items-center gap-4 px-5 py-4 hover:bg-slate-50">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-900 group-hover:underline">{p.name}</span>
                  <Badge tone={st.tone}>{st.label}</Badge>
                  {p.visibility === 'unlisted' && <Badge tone="blue">Link only</Badge>}
                  {p.highlight && <Badge tone="accent">{p.highlight}</Badge>}
                </p>
                <p className="mt-0.5 text-sm text-slate-600">
                  {coverageText(p)}
                  {' · '}
                  {onSale.length ? onSale.map(x => priceTag(x)).join(', ') : <span className="text-amber-700">No price on sale</span>}
                </p>
              </div>
              <div className="hidden shrink-0 text-right sm:block">
                <p className="text-sm font-semibold tabular-nums text-slate-900">{(s?.active ?? 0).toLocaleString('en-CA')}</p>
                <p className="text-xs text-slate-500">watching now</p>
              </div>
              <div className="hidden shrink-0 text-right md:block">
                <p className="text-sm font-semibold tabular-nums text-slate-900">{(s?.sold ?? 0).toLocaleString('en-CA')}</p>
                <p className="text-xs text-slate-500">sold</p>
              </div>
              <ChevronRight className="size-4 shrink-0 text-slate-400" aria-hidden />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** One package's prices: each can be edited, taken off sale or removed, and a new one added. */
export function PriceList({ pkg, used, tz, defaultCurrency, save, toggle, remove, hidden = {} }: {
  pkg: CatalogPackage;
  /** purchases per price */
  used: Map<number, number>;
  tz: string;
  defaultCurrency: string;
  save: (priceId: number | null) => Action;
  toggle: (fd: FormData) => Promise<void>;
  remove: (fd: FormData) => Promise<void>;
  /** extra fields the actions need (the league's address in its office) */
  hidden?: Record<string, string>;
}) {
  const extra = Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);
  return (
    <div>
      {pkg.prices.length > 0 && (
        <ul className="divide-y divide-slate-100">
          {pkg.prices.map(x => {
            const n = used.get(x.id) ?? 0;
            const live = priceOnSale(x, tz);
            const badge = !x.active ? <Badge>Off sale</Badge> : live ? <Badge tone="green">On sale</Badge> : <Badge tone="amber">Ended</Badge>;
            const trial = trialLabel(x);
            return (
              <li key={x.id} className="px-5 py-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-semibold text-slate-900">{x.label} {badge}</p>
                    <p className="mt-0.5 text-sm text-slate-600">
                      <span className="font-semibold tabular-nums text-slate-900">{priceTag(x)}</span> · {accessLabel(x)}{trial ? ` · ${trial}` : ''}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-500">{n ? `${n.toLocaleString('en-CA')} bought` : 'Nobody has bought it yet'}</p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <form action={toggle}>
                      {extra}
                      <input type="hidden" name="packageId" value={pkg.id} />
                      <input type="hidden" name="priceId" value={x.id} />
                      <input type="hidden" name="active" value={x.active ? '0' : '1'} />
                      <SubmitButton variant="secondary" size="sm">{x.active ? 'Take off sale' : 'Put on sale'}</SubmitButton>
                    </form>
                    <form action={remove}>
                      {extra}
                      <input type="hidden" name="packageId" value={pkg.id} />
                      <input type="hidden" name="priceId" value={x.id} />
                      <SubmitButton variant="ghost" size="sm" className="text-red-700 hover:bg-red-50"
                        confirm={n ? 'People bought this price, so it will be taken off sale instead of deleted. Continue?' : `Delete the ${x.label} price?`}>
                        {n ? 'Retire' : 'Delete'}
                      </SubmitButton>
                    </form>
                  </div>
                </div>
                <details className="group mt-3">
                  <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 text-sm font-semibold text-brand hover:underline [&::-webkit-details-marker]:hidden">
                    <Pencil className="size-3.5" aria-hidden /> Edit this price
                  </summary>
                  <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                    <PriceForm action={save(x.id)} price={x} used={n} defaultCurrency={defaultCurrency} submitLabel="Save price" />
                  </div>
                </details>
              </li>
            );
          })}
        </ul>
      )}
      <details className="border-t border-slate-100 px-5 py-4" open={!pkg.prices.length}>
        <summary className={buttonClass('secondary', 'sm', 'cursor-pointer list-none [&::-webkit-details-marker]:hidden')}>
          <Plus className="size-4" aria-hidden /> Add a price
        </summary>
        <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-4">
          <PriceForm action={save(null)} defaultCurrency={defaultCurrency} submitLabel="Add price" />
        </div>
      </details>
    </div>
  );
}
