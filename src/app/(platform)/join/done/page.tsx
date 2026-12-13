// Back from Stripe's checkout: the plan is applied here (if Stripe's notice hasn't done it
// already) and the league's office opens.
import Link from 'next/link';
import { CheckCircle2, Loader2 } from 'lucide-react';
import { buttonClass } from '@/components/ui/Button';
import { Notice } from '@/components/ui/Notice';
import { isLeagueStaff } from '@/lib/auth/permissions';
import { requireViewer } from '@/lib/auth/viewer';
import { applyLeagueCheckout } from '@/lib/billing/stripe';
import { getLeagueById } from '@/lib/leagues';

export const metadata = { title: 'Welcome aboard', robots: { index: false } };

export default async function JoinDone({ searchParams }: PageProps<'/join/done'>) {
  const sp = await searchParams;
  const id = typeof sp.session_id === 'string' ? sp.session_id : '';
  const viewer = await requireViewer(`/join/done${id ? `?session_id=${encodeURIComponent(id)}` : ''}`);
  let r: Awaited<ReturnType<typeof applyLeagueCheckout>> = null;
  try {
    r = id ? await applyLeagueCheckout(id) : null;
  } catch (err) {
    console.error('[plans] checkout return:', (err as Error).message);
  }
  const league = r && isLeagueStaff(viewer, r.leagueId) ? await getLeagueById(r.leagueId) : null;

  if (!r || !league) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 sm:px-6">
        <Notice tone="warning" title="We couldn't find that checkout">
          If you paid, your league is being set up and its admins get an email in a few minutes. Your leagues are in the menu under your name.
        </Notice>
      </main>
    );
  }
  if (!r.done) {
    return (
      <main className="mx-auto max-w-xl px-4 py-16 text-center sm:px-6">
        <Loader2 className="mx-auto size-10 animate-spin text-brand" aria-hidden />
        <h1 className="mt-5 font-display text-3xl font-extrabold uppercase tracking-tight">Almost there</h1>
        <p className="mt-2 text-slate-600">Stripe is confirming the payment for the {league.name}. This usually takes a few seconds.</p>
        <Link href={`/join/done?session_id=${encodeURIComponent(id)}`} className={buttonClass('secondary', 'md', 'mt-6')}>Check again</Link>
      </main>
    );
  }
  return (
    <main className="mx-auto max-w-xl px-4 py-16 text-center sm:px-6">
      <CheckCircle2 className="mx-auto size-12 text-emerald-600" aria-hidden />
      <h1 className="mt-5 font-display text-3xl font-extrabold uppercase tracking-tight">The {league.shortName || league.name} is in</h1>
      <p className="mt-2 text-slate-600">
        Its office is open. Add your teams and schedule, invite your staff, then make the site public when you&apos;re ready. A receipt is on its way by email.
      </p>
      <Link href={`/office/${league.slug}`} className={buttonClass('accent', 'lg', 'mt-8')}>Open the league office</Link>
    </main>
  );
}
