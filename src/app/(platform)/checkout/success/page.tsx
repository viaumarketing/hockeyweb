import Link from 'next/link';
import { CheckCircle2, Clock, MonitorPlay } from 'lucide-react';
import { ButtonLink } from '@/components/ui/Button';
import { Card, CardBody } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { getViewer } from '@/lib/auth/viewer';
import { packageById } from '@/lib/commerce/catalog';
import { purchaseState } from '@/lib/commerce/labels';
import { purchaseById, unlocksText, type PurchaseRow } from '@/lib/commerce/purchases';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { applyCheckoutSession } from '@/lib/commerce/stripe-sync';
import { getLeagueById } from '@/lib/leagues';
import { stripe } from '@/lib/stripe';

export const metadata = { title: 'Thank you', robots: { index: false } };

/** Where to start watching with a purchase. */
async function watchUrl(p: PurchaseRow): Promise<string> {
  if (p.kind === 'game_pass' && p.leagueId && p.gameId) {
    const l = await getLeagueById(p.leagueId);
    if (l) return `/${l.slug}/games/${p.gameId}`;
  }
  if (p.packageId) {
    const pkg = await packageById(p.packageId);
    if (pkg && !pkg.allLeagues && pkg.leagues.length === 1) return `/${pkg.leagues[0].slug}/watch`;
  }
  return '/watch';
}

export default async function CheckoutSuccessPage({ searchParams }: PageProps<'/checkout/success'>) {
  const sp = await searchParams;
  const viewer = await getViewer();
  let p: PurchaseRow | null = null;
  let problem = false;
  if (typeof sp.session_id === 'string' && stripe()) {
    // asked of Stripe, not taken from the address: the purchase starts here if the notice hasn't come yet
    try {
      p = await applyCheckoutSession(sp.session_id);
    } catch (err) {
      console.error('[store] success page:', (err as Error).message);
      problem = true;
    }
  } else if (typeof sp.purchase === 'string') {
    p = await purchaseById(Number(sp.purchase) || 0);
  }
  const mine = p && viewer && p.userId === viewer.id ? p : null;
  const { timezone } = await getGeneralSettings();
  const state = mine ? purchaseState(mine, timezone) : null;
  const [unlocks, watch] = mine ? await Promise.all([unlocksText(mine), watchUrl(mine)]) : [null, '/watch'];
  const waiting = mine?.status === 'pending';

  return (
    <main className="mx-auto max-w-lg px-4 py-12 text-center sm:py-20">
      <span className={`mx-auto inline-flex size-16 items-center justify-center rounded-full ${waiting ? 'bg-amber-50 text-amber-600' : 'bg-emerald-50 text-emerald-600'}`}>
        {waiting ? <Clock className="size-8" aria-hidden /> : <CheckCircle2 className="size-8" aria-hidden />}
      </span>
      <h1 className="mt-5 font-display text-4xl font-extrabold uppercase">{waiting ? 'Almost there' : "You're in"}</h1>
      <p className="mt-2 text-slate-600">
        {waiting
          ? 'We are waiting for your bank to confirm the payment. Your purchase starts the moment it does, and we will email you.'
          : mine ? 'Thank you! A receipt is on its way to your inbox.' : 'Thank you for your purchase. A receipt is on its way to your inbox.'}
      </p>
      {problem && (
        <Notice tone="warning" className="mt-6 text-left">
          We couldn&apos;t confirm the payment with Stripe just now. It will show in your purchases within a few minutes.
        </Notice>
      )}
      {mine && state && (
        <Card className="mt-8 text-left">
          <CardBody className="p-6">
            <p className="font-display text-xl font-bold uppercase leading-tight">{mine.label}</p>
            {unlocks && <p className="mt-1 text-sm text-slate-600">{unlocks}</p>}
            <p className="mt-3 text-sm font-medium text-slate-800">{state.label}{state.detail ? <span className="font-normal text-slate-500"> · {state.detail}</span> : null}</p>
          </CardBody>
        </Card>
      )}
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        {!waiting && <ButtonLink href={watch} variant="accent" size="lg"><MonitorPlay className="size-4" aria-hidden /> Start watching</ButtonLink>}
        <ButtonLink href={viewer ? '/account/purchases' : '/login?next=/account/purchases'} variant="secondary" size="lg">Your purchases</ButtonLink>
      </div>
      {waiting && <p className="mt-4 text-sm"><Link href={`/checkout/success?${new URLSearchParams(Object.entries(sp).filter((e): e is [string, string] => typeof e[1] === 'string'))}`} className="link">Check again</Link></p>}
    </main>
  );
}
