import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CheckCircle2, CreditCard, Gift, Lock, Tag } from 'lucide-react';
import { FeatureList } from '@/components/commerce/FeatureList';
import { LeagueMark } from '@/components/league/LeagueMark';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { getViewer } from '@/lib/auth/viewer';
import { entitlementsFor } from '@/lib/commerce/access';
import { packageBySlug } from '@/lib/commerce/catalog';
import { accessLabel, monthlyEquivalent, priceOnSale, savings, shortDate, trialLabel } from '@/lib/commerce/pricing';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { cx } from '@/lib/cx';
import { env } from '@/lib/env';
import { formatMoney } from '@/lib/money';
import { demoPayments } from '@/lib/stripe';
import { buyPackage } from '../actions';

export async function generateMetadata({ params }: PageProps<'/packages/[slug]'>) {
  const pkg = await packageBySlug((await params).slug);
  return pkg ? { title: pkg.name, description: pkg.tagline || pkg.description?.slice(0, 160) || undefined } : { title: 'Package' };
}

export default async function PackagePage({ params, searchParams }: PageProps<'/packages/[slug]'>) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const pkg = await packageBySlug(slug);
  if (!pkg) notFound();
  const { timezone, termsText, name } = await getGeneralSettings();
  const brand = name || env.platformName;
  const viewer = await getViewer();
  const prices = pkg.prices.filter(p => priceOnSale(p, timezone));
  const onSale = prices.length > 0 && (pkg.allLeagues || pkg.leagues.some(l => l.status === 'active'));
  const save = savings(prices);
  const wanted = Number(sp.price);
  const chosen = prices.find(p => p.id === wanted)?.id ?? prices[0]?.id;
  const promo = typeof sp.promo === 'string' ? sp.promo.slice(0, 40) : '';
  const leagueSlug = typeof sp.league === 'string' ? sp.league : '';
  const focus = pkg.leagues.find(l => l.slug === leagueSlug) ?? null;

  // already has it?
  const mine = viewer ? (await entitlementsFor(viewer.id)).find(e => e.packageId === pkg.id) : undefined;
  const blocked = !!mine && (!mine.endsAt || mine.endsAt.getTime() - Date.now() > 14 * 86_400_000);

  return (
    <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6 sm:py-10">
      <PageHeader
        crumbs={[{ href: focus ? `/packages?league=${focus.slug}` : '/packages', label: 'Packages' }, { label: pkg.name }]}
        eyebrow={pkg.highlight ? <span className="text-accent">{pkg.highlight}</span> : undefined}
        title={pkg.name}
        subtitle={pkg.tagline}
      />

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="min-w-0 space-y-8">
          {pkg.description && (
            <div className="prose-hw !text-base">
              {pkg.description.split(/\n{2,}/).map((para, i) => <p key={i}>{para}</p>)}
            </div>
          )}

          <section aria-labelledby="unlocks">
            <h2 id="unlocks" className="font-display text-xl font-extrabold uppercase tracking-tight">What it unlocks</h2>
            <div className="card mt-3 p-5">
              <FeatureList features={pkg.features} all detail />
            </div>
          </section>

          <section aria-labelledby="leagues">
            <h2 id="leagues" className="font-display text-xl font-extrabold uppercase tracking-tight">
              {pkg.allLeagues ? 'Every league on ' + brand : `${pkg.leagues.length} ${pkg.leagues.length === 1 ? 'league' : 'leagues'} covered`}
            </h2>
            {pkg.allLeagues && <p className="mt-1 text-sm text-slate-600">Including every league that joins later, at no extra cost.</p>}
            <ul className="mt-3 grid gap-3 sm:grid-cols-2">
              {pkg.leagues.map(l => (
                <li key={l.id}>
                  <Link href={`/${l.slug}`} className={cx('card flex items-center gap-3 p-3 transition-shadow hover:shadow-lift', focus?.id === l.id && 'ring-2 ring-accent/40')}>
                    <LeagueMark league={l} size={40} />
                    <span className="min-w-0">
                      <span className="block truncate font-semibold text-slate-900">{l.name}</span>
                      <span className="block truncate text-xs text-slate-500">{[l.level, l.region].filter(Boolean).join(' · ') || 'Hockey'}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="how" className="grid gap-3 sm:grid-cols-3">
            <h2 id="how" className="sr-only">How it works</h2>
            {[
              { icon: <CreditCard />, title: 'Pay securely', body: 'Checkout is handled by Stripe. We never see your card.' },
              { icon: <CheckCircle2 />, title: 'Watch right away', body: 'Your package works the moment the payment goes through, on every device.' },
              { icon: <Gift />, title: 'Cancel any time', body: 'Stop renewing from your account. It plays until the time you paid for ends.' },
            ].map(s => (
              <div key={s.title} className="card flex gap-3 p-4 sm:block">
                <span className="inline-flex h-fit shrink-0 rounded-lg bg-brand-soft p-2 text-brand [&_svg]:size-4">{s.icon}</span>
                <div>
                  <p className="font-semibold text-slate-900 sm:mt-2">{s.title}</p>
                  <p className="mt-0.5 text-sm text-slate-600">{s.body}</p>
                </div>
              </div>
            ))}
          </section>
        </div>

        <aside className="order-first lg:order-none lg:sticky lg:top-24 lg:self-start">
          <div className="card overflow-hidden">
            <div className="border-b border-slate-100 bg-slate-50/70 px-5 py-3.5">
              <h2 className="font-display text-lg font-bold uppercase tracking-wide">Choose how to pay</h2>
            </div>
            <div className="p-5">
              {mine && (
                <Notice tone="success" className="mb-4" title="You have this package">
                  {mine.endsAt ? `It works until ${shortDate(mine.endsAt, timezone)}.` : 'It renews automatically.'}{' '}
                  <Link href="/account/purchases" className="font-semibold underline">Manage it</Link>
                </Notice>
              )}
              {!onSale ? (
                <p className="text-sm text-slate-600">This package isn&apos;t on sale right now. <Link href="/packages" className="link">See what is</Link>.</p>
              ) : blocked ? (
                <p className="text-sm text-slate-600">You can buy it again near the end of the time you have.</p>
              ) : (
                <form action={buyPackage} className="space-y-4">
                  <input type="hidden" name="slug" value={pkg.slug} />
                  {focus && <input type="hidden" name="league" value={focus.slug} />}
                  <fieldset>
                    <legend className="sr-only">Price</legend>
                    <div className="space-y-2.5">
                      {prices.map(p => {
                        const trial = trialLabel(p);
                        return (
                          <label
                            key={p.id}
                            className="relative flex cursor-pointer gap-3 rounded-xl border border-slate-200 bg-white p-3.5 transition-colors hover:border-slate-300 has-[:checked]:border-brand has-[:checked]:bg-brand-soft/50 has-[:checked]:ring-1 has-[:checked]:ring-brand has-[:focus-visible]:ring-2"
                          >
                            <input type="radio" name="priceId" value={p.id} defaultChecked={p.id === chosen} className="mt-1 size-4 shrink-0 accent-[var(--brand)]" required />
                            <span className="min-w-0 flex-1">
                              <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                                <span className="font-semibold text-slate-900">{p.label}</span>
                                <span className="font-display text-xl font-extrabold tabular-nums text-slate-900">{formatMoney(p.amount, p.currency)}</span>
                              </span>
                              <span className="block text-xs text-slate-500">
                                {p.kind === 'recurring' ? accessLabel(p) : `One payment · ${accessLabel(p)}`}
                                {p.kind === 'recurring' && p.interval === 'year' && <> · {formatMoney(monthlyEquivalent(p) ?? 0, p.currency)} a month</>}
                              </span>
                              {(trial || save.get(p.id)) && (
                                <span className="mt-1.5 flex flex-wrap gap-1.5">
                                  {trial && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[0.6875rem] font-semibold text-emerald-700 ring-1 ring-inset ring-emerald-200">{trial}</span>}
                                  {save.get(p.id) && <span className="rounded-full bg-accent-soft px-2 py-0.5 text-[0.6875rem] font-semibold text-accent ring-1 ring-inset ring-accent/30">Save {save.get(p.id)}%</span>}
                                </span>
                              )}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>

                  <details className="group rounded-lg" open={!!promo}>
                    <summary className="flex cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-brand [&::-webkit-details-marker]:hidden">
                      <Tag className="size-3.5" aria-hidden /> Have a promo code?
                    </summary>
                    <div className="mt-2">
                      <label htmlFor="promo" className="sr-only">Promo code</label>
                      <input
                        id="promo" name="promo" defaultValue={promo} autoComplete="off" spellCheck={false} maxLength={40}
                        placeholder="FACEOFF20"
                        className="block h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm uppercase shadow-sm placeholder:normal-case placeholder:text-slate-400 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
                      />
                      <p className="mt-1 text-xs text-slate-500">{demoPayments() ? 'Taken off on the next page.' : 'Or enter it on the payment page.'}</p>
                    </div>
                  </details>

                  <SubmitButton variant="accent" size="lg" className="w-full" pendingText="Starting checkout…">
                    {viewer ? 'Continue to checkout' : 'Sign in to continue'}
                  </SubmitButton>
                  <p className="flex items-start gap-1.5 text-xs text-slate-500">
                    <Lock className="mt-0.5 size-3 shrink-0" aria-hidden />
                    {demoPayments()
                      ? 'Demo store: no card is needed and nothing is charged.'
                      : 'You pay on Stripe’s secure page. Subscriptions renew until you cancel; cancel any time from your account.'}
                  </p>
                  {termsText && (
                    <details className="text-xs text-slate-500">
                      <summary className="cursor-pointer font-medium text-slate-600 hover:text-slate-900">Terms of sale</summary>
                      <div className="mt-2 max-h-48 space-y-2 overflow-y-auto pr-1">{termsText.split(/\n{2,}/).map((t, i) => <p key={i}>{t}</p>)}</div>
                    </details>
                  )}
                </form>
              )}
            </div>
          </div>
          {!viewer && onSale && (
            <p className="mt-3 text-center text-sm text-slate-600">
              New here? <Link href={`/signup?next=${encodeURIComponent(`/packages/${pkg.slug}`)}`} className="link">Create a free account</Link>
            </p>
          )}
        </aside>
      </div>
    </main>
  );
}
