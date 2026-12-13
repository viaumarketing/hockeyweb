// The demo checkout, where there is no Stripe key and it isn't a real store: it stands in for
// Stripe's page so a league's sign-up can be tried end to end. No money moves.
import Link from 'next/link';
import { forbidden, notFound } from 'next/navigation';
import { FlaskConical } from 'lucide-react';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { isLeagueAdmin } from '@/lib/auth/permissions';
import { requireViewer } from '@/lib/auth/viewer';
import { planById } from '@/lib/billing/plans';
import { getLeagueById } from '@/lib/leagues';
import { formatMoney } from '@/lib/money';
import { demoPayments } from '@/lib/stripe';
import { demoPayAction } from '../../actions';

export const metadata = { title: 'Demo checkout', robots: { index: false } };

export default async function DemoCheckout({ params, searchParams }: PageProps<'/join/demo/[leagueId]'>) {
  const leagueId = Number((await params).leagueId);
  const sp = await searchParams;
  const viewer = await requireViewer();
  if (!demoPayments() || !Number.isInteger(leagueId)) notFound();
  const league = await getLeagueById(leagueId);
  if (!league) notFound();
  if (!isLeagueAdmin(viewer, league.id)) forbidden();
  const plan = await planById(Number(sp.plan));
  if (!plan) notFound();
  const err = typeof sp.err === 'string' ? sp.err : null;
  return (
    <main className="mx-auto max-w-lg px-4 py-14 sm:px-6">
      <div className="card p-6">
        <p className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-amber-700"><FlaskConical className="size-4" aria-hidden /> Demo checkout</p>
        <h1 className="mt-3 font-display text-2xl font-extrabold uppercase tracking-tight">{plan.name} plan</h1>
        <p className="mt-1 text-slate-600">for the {league.name}</p>
        <p className="mt-5 flex items-baseline gap-1.5"><span className="score text-4xl">{formatMoney(plan.amount, plan.currency)}</span><span className="text-sm text-slate-500">a year</span></p>
        {plan.trialDays ? <p className="mt-1 text-sm text-emerald-700">Starts with {plan.trialDays} days free (if the league hasn&apos;t had a trial)</p> : null}
        {err && <Notice tone="danger" className="mt-5">{err}</Notice>}
        <Notice tone="warning" className="mt-5">This site has no Stripe key, so this page stands in for Stripe&apos;s checkout. No card is asked for and no money moves.</Notice>
        <form action={demoPayAction.bind(null, league.id, plan.id)} className="mt-6">
          <SubmitButton variant="accent" size="lg" className="w-full" pendingText="Starting the plan…">Complete the demo payment</SubmitButton>
        </form>
        <Link href={`/office/${league.slug}/billing?checkout=cancelled`} className="mt-3 block text-center text-sm font-semibold text-slate-500 hover:text-slate-700">Cancel</Link>
      </div>
    </main>
  );
}
