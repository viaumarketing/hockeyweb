import Link from 'next/link';
import { XCircle } from 'lucide-react';
import { ButtonLink } from '@/components/ui/Button';
import { getViewer } from '@/lib/auth/viewer';
import { packageForPurchase } from '@/lib/commerce/checkout';
import { purchaseById } from '@/lib/commerce/purchases';

export const metadata = { title: 'Checkout cancelled', robots: { index: false } };

export default async function CheckoutCancelPage({ searchParams }: PageProps<'/checkout/cancel'>) {
  const sp = await searchParams;
  const viewer = await getViewer();
  const p = typeof sp.purchase === 'string' ? await purchaseById(Number(sp.purchase) || 0) : null;
  const mine = p && viewer && p.userId === viewer.id ? p : null;
  // the waiting purchase is left alone: Stripe's page can still be finished from another tab, and an
  // abandoned one is cleared when Stripe lets it expire
  const pkg = mine ? await packageForPurchase(mine) : null;
  const back = pkg ? `/packages/${pkg.slug}` : mine?.gameId ? `/checkout/game/${mine.gameId}` : '/packages';
  return (
    <main className="mx-auto max-w-lg px-4 py-12 text-center sm:py-20">
      <span className="mx-auto inline-flex size-16 items-center justify-center rounded-full bg-slate-100 text-slate-500">
        <XCircle className="size-8" aria-hidden />
      </span>
      <h1 className="mt-5 font-display text-4xl font-extrabold uppercase">Checkout cancelled</h1>
      <p className="mt-2 text-slate-600">Nothing was charged. {pkg ? `${pkg.name} is still there when you are ready.` : 'You can pick up where you left off any time.'}</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <ButtonLink href={back} variant="accent" size="lg">Try again</ButtonLink>
        <ButtonLink href="/packages" variant="secondary" size="lg">All packages</ButtonLink>
      </div>
      <p className="mt-6 text-sm text-slate-500">Questions about paying? <Link href="/packages#faq" className="link">See the answers</Link></p>
    </main>
  );
}
