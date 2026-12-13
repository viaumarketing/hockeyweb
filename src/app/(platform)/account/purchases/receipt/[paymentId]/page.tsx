import Link from 'next/link';
import { notFound } from 'next/navigation';
import { eq } from 'drizzle-orm';
import { ExternalLink } from 'lucide-react';
import { db } from '@/db';
import { payments } from '@/db/schema';
import { PrintButton } from '@/components/commerce/PrintButton';
import { PlatformMark } from '@/components/layout/PlatformMark';
import { buttonClass } from '@/components/ui/Button';
import { isPlatformAdmin } from '@/lib/auth/permissions';
import { requireViewer } from '@/lib/auth/viewer';
import { purchaseById } from '@/lib/commerce/purchases';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { stripeReceiptUrl } from '@/lib/commerce/stripe-sync';
import { formatStamp } from '@/lib/dates';
import { env } from '@/lib/env';
import { formatMoney } from '@/lib/money';

export const metadata = { title: 'Receipt', robots: { index: false } };

export default async function ReceiptPage({ params }: PageProps<'/account/purchases/receipt/[paymentId]'>) {
  const id = Number((await params).paymentId);
  const viewer = await requireViewer(`/account/purchases/receipt/${id}`);
  const [pay] = Number.isInteger(id) && id > 0 ? await db.select().from(payments).where(eq(payments.id, id)).limit(1) : [];
  const p = pay?.purchaseId ? await purchaseById(pay.purchaseId) : null;
  // the buyer, or the platform team (from a sale in the console)
  if (!pay || (pay.userId !== viewer.id && p?.userId !== viewer.id && !isPlatformAdmin(viewer))) notFound();
  const [{ timezone, supportEmail, name }, stripeUrl] = await Promise.all([getGeneralSettings(), stripeReceiptUrl(pay.stripeRef)]);
  const brand = name || env.platformName;
  const refund = pay.kind === 'refund';

  return (
    <div className="mx-auto max-w-xl px-4 py-8 sm:py-12">
      <div className="mb-4 flex items-center justify-between print:hidden">
        <Link href="/account/purchases" className="text-sm font-medium text-slate-600 hover:text-slate-900">← Packages &amp; passes</Link>
        <div className="flex gap-2">
          {stripeUrl && (
            <a href={stripeUrl} target="_blank" rel="noopener noreferrer" className={buttonClass('secondary', 'sm')}>
              Stripe receipt <ExternalLink className="size-3.5" aria-hidden />
            </a>
          )}
          <PrintButton />
        </div>
      </div>
      <article className="card p-6 sm:p-8 print:border-0 print:shadow-none">
        <header className="flex items-start justify-between gap-4 border-b border-slate-100 pb-5">
          <div className="flex items-center gap-2.5">
            <PlatformMark size={32} />
            <div>
              <p className="font-display text-lg font-extrabold uppercase leading-tight">{brand}</p>
              {supportEmail && <p className="text-xs text-slate-500">{supportEmail}</p>}
            </div>
          </div>
          <div className="text-right">
            <p className="eyebrow">{refund ? 'Refund' : 'Receipt'}</p>
            <p className="font-mono text-sm text-slate-700">#{String(pay.id).padStart(6, '0')}</p>
          </div>
        </header>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 py-5 text-sm">
          <dt className="text-slate-500">Date</dt><dd>{formatStamp(pay.occurredAt, timezone)}</dd>
          <dt className="text-slate-500">Billed to</dt><dd className="break-all">{p?.email ?? viewer.email}</dd>
          {p?.source === 'demo' && (<><dt className="text-slate-500">Payment</dt><dd>Demo checkout: no card was charged</dd></>)}
          {pay.stripeRef && p?.source === 'stripe' && (<><dt className="text-slate-500">Reference</dt><dd className="break-all font-mono text-xs leading-5">{pay.stripeRef.replace(/^refund:/, '')}</dd></>)}
        </dl>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-y border-slate-200 text-left text-xs uppercase tracking-wider text-slate-500">
              <th className="py-2 font-semibold">Description</th><th className="py-2 text-right font-semibold">Amount</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-slate-100">
              <td className="py-3 pr-4">{pay.description || p?.label || 'Purchase'}</td>
              <td className="py-3 text-right tabular-nums">{refund ? '−' : ''}{formatMoney(pay.amount, pay.currency)}</td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <td className="pt-3 text-right font-semibold">{refund ? 'Refunded' : 'Paid'}</td>
              <td className="pt-3 text-right text-base font-bold tabular-nums">{refund ? '−' : ''}{formatMoney(pay.amount, pay.currency)} {pay.currency.toUpperCase()}</td>
            </tr>
          </tfoot>
        </table>
        <p className="mt-8 text-xs text-slate-500">Thank you for supporting the leagues on {brand}.</p>
      </article>
    </div>
  );
}
