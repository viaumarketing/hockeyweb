// The plans leagues pay the platform for, once a year. Each card leads to the sign-up form.
import Link from 'next/link';
import { ArrowRight, CalendarCheck2, ShieldCheck, Sparkles } from 'lucide-react';
import { PlanCard } from '@/components/billing/PlanCard';
import { Empty } from '@/components/ui/Empty';
import { publicPlans } from '@/lib/billing/plans';
import { signupOpen } from '@/lib/billing/signup';
import { getGeneralSettings, getStoreSettings, platformName } from '@/lib/commerce/settings';
import { cx } from '@/lib/cx';

export async function generateMetadata() {
  const name = await platformName();
  return {
    title: 'Plans for leagues',
    description: `Run your hockey league on ${name}: its own site, live scoring, stats, standings and video. One yearly plan.`,
  };
}

export default async function PricingPage() {
  const [plans, general, store, name] = await Promise.all([publicPlans(), getGeneralSettings(), getStoreSettings(), platformName()]);
  const open = signupOpen();
  const help = general.supportEmail;
  const featured = plans.find(p => p.highlight)?.id ?? null;
  return (
    <main>
      <section className="relative overflow-hidden bg-brand text-white">
        <div aria-hidden className="hero-glow pointer-events-none absolute inset-0" />
        <div className="relative mx-auto max-w-7xl px-4 py-12 sm:px-6 sm:py-16">
          <p className="eyebrow !text-white/60">For leagues</p>
          <h1 className="mt-3 max-w-3xl font-display text-4xl font-extrabold uppercase leading-[0.95] tracking-tight sm:text-6xl">
            Your league, <span className="text-logo-red">online</span> in an afternoon.
          </h1>
          <p className="mt-4 max-w-2xl text-base text-white/75 sm:text-lg">
            Its own website, live scoring from the bench, stats and standings that keep themselves, team managers, and video when you want it. One plan, paid once a year.
          </p>
          <ul className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-sm text-white/80">
            <li className="flex items-center gap-2"><Sparkles className="size-4 text-logo-red" aria-hidden /> Set up and run by your volunteers</li>
            <li className="flex items-center gap-2"><CalendarCheck2 className="size-4 text-logo-red" aria-hidden /> Change plan or stop renewal any time</li>
            <li className="flex items-center gap-2"><ShieldCheck className="size-4 text-logo-red" aria-hidden /> Secure payment by Stripe</li>
          </ul>
        </div>
      </section>

      <div className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
        {plans.length ? (
          <div className={cx('grid gap-5', plans.length === 1 ? 'max-w-md' : plans.length === 2 ? 'md:grid-cols-2 lg:max-w-4xl' : 'md:grid-cols-2 xl:grid-cols-3')}>
            {plans.map(p => (
              <PlanCard key={p.id} plan={p} featured={p.id === featured}>
                {open ? (
                  <Link href={`/join?plan=${encodeURIComponent(p.slug)}`}
                    className={cx('inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg text-sm font-semibold shadow-sm transition hover:brightness-110',
                      p.id === featured ? 'bg-accent text-accent-contrast' : 'bg-brand text-brand-contrast')}>
                    {p.trialDays ? `Start ${p.trialDays} days free` : `Start with ${p.name}`} <ArrowRight className="size-4" aria-hidden />
                  </Link>
                ) : help ? (
                  <a href={`mailto:${help}?subject=${encodeURIComponent(`${p.name} plan`)}`} className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg border border-slate-300 text-sm font-semibold text-slate-800 hover:bg-slate-50">
                    Write to us
                  </a>
                ) : null}
              </PlanCard>
            ))}
          </div>
        ) : (
          <Empty icon={<Sparkles />} title="Plans are on the way">
            {help ? <>Want your league on {name} now? Write to <a className="link" href={`mailto:${help}`}>{help}</a>.</> : `Check back soon to put your league on ${name}.`}
          </Empty>
        )}

        <section className="mt-14" aria-labelledby="faq">
          <h2 id="faq" className="font-display text-2xl font-extrabold uppercase tracking-tight">Questions</h2>
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {[
              { q: 'How does paying work?', a: 'The plan is paid by card once a year and renews by itself. Receipts go to your billing contact and the league\'s admins. Stop renewal whenever you like: the plan runs to the end of the year paid for.' },
              { q: 'Can we change plans later?', a: 'Yes, from your office under Plan & billing. A bigger plan is charged for the rest of the year; a smaller one leaves a credit for the next renewal.' },
              { q: 'What happens if a payment fails?', a: `Stripe tries the card again over the next few days and we let your admins know. If the plan ends, everything keeps working for ${store.planGraceDays} more days. After that the office opens only to billing and the public site pauses. Nothing is deleted.` },
              { q: 'Can we pay by e-transfer or cheque?', a: help ? `Yes: write to ${help} and we'll set the league up and record your payments.` : "Yes: write to us and we'll set the league up and record your payments." },
              { q: 'Do fans pay too?', a: 'Only if you want them to. Fans watch live games and replays with packages from the store; leagues on a plan with the league store can sell their own passes and keep their share.' },
              { q: 'We are already using the platform. Do we need to sign up?', a: 'No. Leagues set up by us keep running as they are; we\'ll be in touch before anything changes.' },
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
