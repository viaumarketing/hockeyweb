// The sales list as a spreadsheet (CSV), with the list's filters.
import { isPlatformAdmin } from '@/lib/auth/permissions';
import { getViewer } from '@/lib/auth/viewer';
import { salesFilterFrom, salesList } from '@/lib/commerce/console';
import { PURCHASE_KINDS, SOURCE_LABELS, STATUS_LABELS } from '@/lib/commerce/labels';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { localParts, todayIn } from '@/lib/dates';

export const dynamic = 'force-dynamic';

/** A cell, quoted when it must be, and never read as a formula by a spreadsheet. */
function cell(v: unknown): string {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function GET(req: Request) {
  const viewer = await getViewer();
  if (!isPlatformAdmin(viewer)) return new Response('Forbidden', { status: 403 });
  const sp = Object.fromEntries(new URL(req.url).searchParams.entries());
  const { rows } = await salesList(salesFilterFrom(sp), { limit: 20_000 });
  const { timezone } = await getGeneralSettings();
  const day = (d: Date | null) => (d ? localParts(d, timezone).date : '');
  const money = (c: number) => (c / 100).toFixed(2);
  const lines = [
    ['Sale', 'Bought', 'Email', 'What', 'Kind', 'Status', 'Through', 'Package', 'League', 'Promo code', 'Currency', 'Paid', 'Refunded', 'Net', 'Access until'].join(','),
    ...rows.map(r => [
      r.id, day(r.startsAt), r.email, r.label, PURCHASE_KINDS[r.kind] ?? r.kind, STATUS_LABELS[r.status] ?? r.status, SOURCE_LABELS[r.source] ?? r.source,
      r.packageName, r.leagueName, r.promoCode, r.currency.toUpperCase(), money(r.paid), money(r.refunded), money(r.paid - r.refunded), day(r.accessUntil),
    ].map(cell).join(',')),
  ];
  return new Response(`﻿${lines.join('\r\n')}\r\n`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="sales-${todayIn(timezone)}.csv"`,
      'cache-control': 'no-store',
    },
  });
}
