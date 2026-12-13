import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Send } from 'lucide-react';
import { Fact } from '@/components/admin/bits';
import { Badge } from '@/components/ui/Badge';
import { Card, CardHeader } from '@/components/ui/Card';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { emailById } from '@/lib/commerce/console';
import { shortDate } from '@/lib/commerce/pricing';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { localParts } from '@/lib/dates';
import { getLeagueById } from '@/lib/leagues';
import { resendAction } from '../actions';

const STATUS: Record<string, { label: string; tone: 'purple' | 'blue' | 'green' | 'red' }> = {
  outbox: { label: 'In the outbox', tone: 'purple' }, queued: { label: 'Sending', tone: 'blue' }, sending: { label: 'Sending', tone: 'blue' },
  sent: { label: 'Sent', tone: 'green' }, failed: { label: 'Failed', tone: 'red' },
};

export async function generateMetadata({ params }: PageProps<'/admin/email/[id]'>) {
  return { title: (await emailById(Number((await params).id)))?.subject ?? 'Email' };
}

export default async function EmailMessage({ params }: PageProps<'/admin/email/[id]'>) {
  await requirePlatformAdmin();
  const m = await emailById(Number((await params).id));
  if (!m) notFound();
  const [{ timezone }, league] = await Promise.all([getGeneralSettings(), m.leagueId ? getLeagueById(m.leagueId) : null]);
  const st = STATUS[m.status] ?? { label: m.status, tone: 'blue' as const };
  return (
    <>
      <PageHeader
        crumbs={[{ href: '/admin/email', label: 'Email' }, { label: `Message ${m.id}` }]}
        eyebrow={<Badge tone={st.tone}>{st.label}</Badge>}
        title={<span className="break-words normal-case">{m.subject}</span>}
        actions={
          <form action={resendAction}>
            <input type="hidden" name="id" value={m.id} />
            <SubmitButton variant="secondary" icon={<Send className="size-4" />} pendingText="Sending…" confirm={`Send this message to ${m.toAddr} again?`}>Send again</SubmitButton>
          </form>
        }
      />
      {m.error && <Notice tone="danger" className="mb-6" title="It could not be delivered">{m.error}</Notice>}
      <dl className="mb-6 grid grid-cols-2 gap-4 rounded-card border border-slate-200 bg-white p-4 sm:grid-cols-4">
        <Fact label="To">{m.userId ? <Link href={`/admin/users/${m.userId}`} className="link">{m.toAddr}</Link> : m.toAddr}</Fact>
        <Fact label="When">{shortDate(m.createdAt, timezone)}, {localParts(m.createdAt, timezone).time}</Fact>
        <Fact label="Kind">{m.kind ?? '—'}</Fact>
        <Fact label="From">{league?.name ?? 'The platform'}</Fact>
      </dl>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <Card>
          <CardHeader title="As it looks" />
          {m.bodyHtml
            ? <iframe title="The message" sandbox="" srcDoc={m.bodyHtml} className="h-[36rem] w-full rounded-b-card bg-white" />
            : <p className="px-5 py-6 text-sm text-slate-500">Only the text was kept.</p>}
        </Card>
        <Card>
          <CardHeader title="Text" />
          <pre className="max-h-[36rem] overflow-auto whitespace-pre-wrap break-words px-5 py-4 font-sans text-sm text-slate-700">{m.bodyText || '—'}</pre>
        </Card>
      </div>
    </>
  );
}
