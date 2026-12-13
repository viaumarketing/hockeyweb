import Link from 'next/link';
import { ChevronRight, Search } from 'lucide-react';
import { Pager } from '@/components/admin/StatTile';
import { Badge, type Tone } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { Input, Select } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { PageHeader } from '@/components/ui/PageHeader';
import { PillLinks } from '@/components/ui/Tabs';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { emailList, PAGE_SIZE } from '@/lib/commerce/console';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { localParts } from '@/lib/dates';
import { mailConfigured } from '@/lib/mail';
import { shortDate } from '@/lib/commerce/pricing';
import { testEmailAction } from './actions';

export const metadata = { title: 'Email' };

const EMAIL_STATUS: Record<string, { label: string; tone: Tone }> = {
  outbox: { label: 'In the outbox', tone: 'purple' },
  queued: { label: 'Sending', tone: 'blue' },
  sending: { label: 'Sending', tone: 'blue' },
  sent: { label: 'Sent', tone: 'green' },
  failed: { label: 'Failed', tone: 'red' },
};


export default async function EmailAdmin({ searchParams }: PageProps<'/admin/email'>) {
  const viewer = await requirePlatformAdmin();
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string).slice(0, 100) : '');
  const q = one('q');
  const status = one('status');
  const kind = one('kind');
  const page = Math.max(1, Number(one('page')) || 1);
  const [{ rows, total, counts, kinds }, { timezone }] = await Promise.all([emailList({ q, status, kind, page }), getGeneralSettings()]);
  const url = (o: { status?: string; page?: number }) => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (kind) p.set('kind', kind);
    const st = o.status ?? status;
    if (st) p.set('status', st);
    if (o.page && o.page > 1) p.set('page', String(o.page));
    const s = p.toString();
    return `/admin/email${s ? `?${s}` : ''}`;
  };
  const all = Object.values(counts).reduce((a, n) => a + n, 0);
  return (
    <>
      <PageHeader title="Email" subtitle="Every message the platform and the leagues sent: receipts, sign-in links, staff invitations, alerts."
        actions={
          <form action={testEmailAction} className="flex flex-wrap items-center gap-2">
            <Input name="to" type="email" defaultValue={viewer.email} aria-label="Send a test email to" className="h-9 w-56" />
            <SubmitButton variant="secondary" size="sm" pendingText="Sending…">Send a test email</SubmitButton>
          </form>
        } />
      {!mailConfigured() && (
        <Notice tone="info" className="mb-4" title="Email isn't connected">
          Messages wait in the outbox. Set RESEND_API_KEY and MAIL_FROM on Railway to send them; anything new then goes out at once.
        </Notice>
      )}
      <PillLinks className="mb-3" items={[
        { href: url({ status: '', page: 1 }), label: `All · ${all}`, active: !status },
        ...['outbox', 'sent', 'failed', 'queued'].filter(s => counts[s]).map(s => ({ href: url({ status: s, page: 1 }), label: `${EMAIL_STATUS[s].label} · ${counts[s]}`, active: status === s })),
      ]} />
      <form role="search" action="/admin/email" className="mb-4 flex flex-wrap gap-2">
        {status && <input type="hidden" name="status" value={status} />}
        <div className="relative min-w-48 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400" aria-hidden />
          <Input name="q" type="search" defaultValue={q} placeholder="Address or subject" aria-label="Search email" className="pl-9" />
        </div>
        <div className="w-40 shrink-0">
          <Select name="kind" defaultValue={kind} aria-label="Kind of message">
            <option value="">Every kind</option>
            {kinds.map(k => <option key={k} value={k}>{k}</option>)}
          </Select>
        </div>
        <button type="submit" className="h-10 rounded-lg bg-brand px-4 text-sm font-semibold text-brand-contrast hover:brightness-110">Search</button>
      </form>
      <Card>
        {rows.length ? (
          <ul className="divide-y divide-slate-100">
            {rows.map(m => {
              const st = EMAIL_STATUS[m.status] ?? { label: m.status, tone: 'neutral' as Tone };
              return (
                <li key={m.id}>
                  <Link href={`/admin/email/${m.id}`} className="group flex items-center gap-3 px-5 py-3 hover:bg-slate-50">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-slate-900 group-hover:underline">{m.subject}</p>
                      <p className="truncate text-xs text-slate-500">
                        To {m.toAddr}{m.leagueName ? ` · ${m.leagueName}` : ''}{m.kind ? ` · ${m.kind}` : ''} · {shortDate(m.createdAt, timezone)} {localParts(m.createdAt, timezone).time}
                      </p>
                      {m.error && <p className="truncate text-xs text-red-700">{m.error}</p>}
                    </div>
                    <Badge tone={st.tone}>{st.label}</Badge>
                    <ChevronRight className="size-4 shrink-0 text-slate-400" aria-hidden />
                  </Link>
                </li>
              );
            })}
          </ul>
        ) : <p className="px-5 py-10 text-center text-sm text-slate-500">{q || status || kind ? 'No message matches.' : 'No email sent yet.'}</p>}
        <Pager page={page} total={total} size={PAGE_SIZE} href={p => url({ page: p })} />
      </Card>
    </>
  );
}
