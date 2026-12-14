// A form's registrations as a spreadsheet (CSV): one row per registration, one column per question
// and waiver. League admins only; the same filter as the page (?status=, ?q=).
import { notFound } from 'next/navigation';
import { adminOffice, idOf } from '@/lib/people/context';
import { toCsv } from '@/lib/office/csv';
import { formById } from '@/lib/registration/forms';
import { signupCsv } from '@/lib/registration/rules';
import { officeSignups } from '@/lib/registration/signups';
import { teamName } from '@/lib/text';

export async function GET(req: Request, ctx: RouteContext<'/office/[league]/registration/[id]/signups.csv'>) {
  const { league, id } = await ctx.params;
  const o = await adminOffice(league);
  const form = await formById(o.league.id, idOf(id));
  if (!form) notFound();
  const sp = new URL(req.url).searchParams;
  const rows = await officeSignups(form.id, { status: sp.get('status'), q: sp.get('q') });
  const { header, rows: body } = signupCsv(form, rows.map(r => ({ ...r, team: r.team ? teamName(r.team) : null })), o.league.timezone);
  return new Response(`﻿${toCsv(header, body)}`, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="registrations-${form.slug}.csv"`,
      'cache-control': 'private, no-store',
    },
  });
}
