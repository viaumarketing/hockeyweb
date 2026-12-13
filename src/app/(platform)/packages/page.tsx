import Link from 'next/link';
import type { ReactNode } from 'react';
import { ArrowRight, CalendarCheck2, Layers, ShieldCheck, Ticket } from 'lucide-react';
import { PackageCard } from '@/components/commerce/PackageCard';
import { LeagueMark } from '@/components/league/LeagueMark';
import { Empty } from '@/components/ui/Empty';
import { Notice } from '@/components/ui/Notice';
import { gamePassOffer } from '@/lib/commerce/access';
import { coversLeague, storePackages } from '@/lib/commerce/catalog';
import { getGeneralSettings, getStoreSettings } from '@/lib/commerce/settings';
import { cx } from '@/lib/cx';
import { env } from '@/lib/env';
import { getLeagueBySlug } from '@/lib/leagues';
import { formatMoney } from '@/lib/money';

export const metadata = {
  title: 'Packages',
  description: 'Watch live games and replays from every league with one account. Monthly, yearly and season passes.',
};

export default async function PackagesPage({ searchParams }: PageProps<'/packages'>) {
  const sp = await searchParams;
  const [general, store] = await Promise.all([getGeneralSettings(), getStoreSettings()]);
  const all = await storePackages(general.timezone);
  const slug = typeof sp.league === 'string' ? sp.league : null;
  const focusRow = slug ? await getLeagueBySlug(slug) : null;
  const focus = focusRow && focusRow.status === 'active' ? focusRow : null;
  const list = focus ? all.filter(p => coversLeague(p, focus.id)) : all;
  const focusLite = focus ? all.flatMap(p => p.leagues).find(l => l.id === focus.id) ?? null : null;
  const pass = focus ? gamePassOffer(focus) : null;

  // leagues the store covers, for the filter
  const covered = new Map<number, (typeof all)[number]['leagues'][number]>();
  for (const p of all) for (const l of p.leagues) if (l.status === 'active') covered.set(l.id, l);
  const leagues = [...covered.values()];
  const featuredId = list.find(p => p.highlight)?.id ?? null;

  return (
    <main>
      <section className="relative overflow-hidden bg-[#0b1f3a] text-white">
        <div className="absolute inset-0 opacity-30 [background:radial-gradient(50rem_26rem_at_85%_-20%,#e11d48_0%,transparent_60%),radial-gradient(36rem_22rem_at_-5%_120%,#2563eb_0%,transparent_60%)]" />
        <div className="relative mx-auto max-w-7xl px-4 py-12 sm:px-6 sm:py-16">
          {focus ? (
            <div className="flex items-center gap-3">
              <LeagueMark league={focus} size={44} />
              <p className="eyebrow !text-white/70">{focus.name}</p>
            </div>
          ) : (
            <p className="eyebrow !text-white/60">Packages</p>
          )}
          <h1 className="mt-3 max-w-3xl font-display text-4xl font-extrabold uppercase leading-[0.95] tracking-tight sm:text-6xl">
            {focus ? <>Watch the {focus.shortName || focus.name} <span className="text-[#fb7185]">live</span></> : <>One pass. <span className="text-[#fb7185]">Every league</span> you follow.</>}
          </h1>
          <p className="mt-4 max-w-2xl text-base text-white/75 sm:text-lg">
            {focus
              ? `Every package below covers the ${focus.name}. Pick the one that fits: some cover other leagues too.`
              : `Live games and full replays from ${leagues.length || 'every'} ${leagues.length === 1 ? 'league' : 'leagues'} on ${general.name || env.platformName}, on any screen. Cancel whenever you like.`}
          </p>
          <ul className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-sm text-white/80">
            <li className="flex items-center gap-2"><Layers className="size-4 text-[#fb7185]" aria-hidden /> One account for every league</li>
            <li className="flex items-center gap-2"><CalendarCheck2 className="size-4 text-[#fb7185]" aria-hidden /> Cancel any time, keep what you paid for</li>
            <li className="flex items-center gap-2"><ShieldCheck className="size-4 text-[#fb7185]" aria-hidden /> Secure checkout by Stripe</li>
          </ul>
        </div>
      </section>

      <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-10">
        {store.storeNotice && <Notice tone="info" className="mb-6">{store.storeNotice}</Notice>}

        {leagues.length > 1 && (
          <nav aria-label="Filter by league" className="relative no-scrollbar -mx-4 mb-8 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:px-0">
            <FilterPill href="/packages" active={!focus}>All leagues</FilterPill>
            {leagues.map(l => (
              <FilterPill key={l.id} href={`/packages?league=${encodeURIComponent(l.slug)}`} active={focus?.id === l.id}>
                <LeagueMark league={l} size={18} className="!rounded-md !ring-0" />
                {l.shortName || l.name}
              </FilterPill>
            ))}
          </nav>
        )}

        {slug && !focus && (
          <Notice tone="warning" className="mb-6">We couldn&apos;t find that league. Here is everything on sale.</Notice>
        )}

        {list.length ? (
          <div className={cx('grid gap-5', list.length === 1 ? 'max-w-md' : list.length === 2 ? 'md:grid-cols-2 lg:max-w-4xl' : 'md:grid-cols-2 xl:grid-cols-3')}>
            {list.map(p => <PackageCard key={p.id} pkg={p} focus={focusLite} featured={p.id === featuredId} />)}
          </div>
        ) : (
          <Empty icon={<Ticket />} title={focus ? `Nothing on sale for the ${focus.name} yet` : 'No packages on sale yet'}
            action={focus ? <Link href="/packages" className="link text-sm">See every package</Link> : undefined}>
            {focus && pass ? 'This league sells single-game passes: pick a game on its Watch page.' : 'Check back soon: packages for live games and replays are on the way.'}
          </Empty>
        )}

        {focus && pass && (
          <div className="card mt-8 flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-3">
              <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent"><Ticket className="size-5" aria-hidden /></span>
              <div>
                <p className="font-semibold text-slate-900">Just one game?</p>
                <p className="text-sm text-slate-600">
                  The {focus.shortName || focus.name} sells single-game passes for {formatMoney(pass.amount, pass.currency)}: the game live and its replay.
                </p>
              </div>
            </div>
            <Link href={`/${focus.slug}/watch`} className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand hover:underline">
              Pick a game <ArrowRight className="size-4" aria-hidden />
            </Link>
          </div>
        )}

        <section className="mt-14" aria-labelledby="faq">
          <h2 id="faq" className="font-display text-2xl font-extrabold uppercase tracking-tight">Questions</h2>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {[
              { q: 'What do I get?', a: 'Each package lists what it unlocks: live games, full replays after the final horn, and sometimes premium stats or downloads, for the leagues shown on it. Everything works on your phone, tablet, computer and TV browser.' },
              { q: 'Can I follow more than one league?', a: 'Yes. One account covers everything you buy, and packages that cover several leagues let you watch all of them for one price.' },
              { q: 'How do I cancel?', a: 'From your account, under Packages & passes. Your package keeps working until the end of the time you paid for, and nothing more is charged.' },
              { q: 'What is a free trial?', a: 'Some monthly and yearly prices start with a few free days. Cancel before the trial ends and you pay nothing. One trial per package per person.' },
              { q: 'Do I get a receipt?', a: 'Every payment is emailed to you and listed in your account, with a link to Stripe’s receipt.' },
              { q: 'Need help?', a: general.supportEmail ? `Write to ${general.supportEmail} and a person will get back to you.` : 'Contact the league you follow, or the platform from the link at the bottom of every page.' },
            ].map(f => (
              <details key={f.q} className="card group p-0 [&_summary::-webkit-details-marker]:hidden">
                <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 font-semibold text-slate-900">
                  {f.q}
                  <span className="text-xl leading-none text-slate-400 transition-transform group-open:rotate-45" aria-hidden>+</span>
                </summary>
                <p className="px-5 pb-5 text-sm leading-relaxed text-slate-600">{f.a}</p>
              </details>
            ))}
          </div>
        </section>
      </div>
    </main>
  );
}

function FilterPill({ href, active, children }: { href: string; active: boolean; children: ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cx(
        'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-semibold ring-1 ring-inset transition-colors',
        active ? 'bg-brand text-brand-contrast ring-brand' : 'bg-white text-slate-700 ring-slate-200 hover:bg-slate-50',
      )}
    >
      {children}
    </Link>
  );
}
