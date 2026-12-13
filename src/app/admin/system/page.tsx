import type { ReactNode } from 'react';
import { CheckCircle2, CircleAlert, CircleMinus, CreditCard, Database, HardDrive, Mail, Radio, RefreshCw, Workflow } from 'lucide-react';
import { Fact, StripeModeBadge } from '@/components/admin/bits';
import { Card, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { requirePlatformAdmin } from '@/lib/auth/viewer';
import { stripeEventProblems, systemStatus } from '@/lib/commerce/console';
import { shortDate } from '@/lib/commerce/pricing';
import { getGeneralSettings } from '@/lib/commerce/settings';
import { stripeStatus } from '@/lib/commerce/stripe-sync';
import { localParts } from '@/lib/dates';
import { connectStripeAction, reconcileAction } from './actions';

export const metadata = { title: 'System' };
export const dynamic = 'force-dynamic';

type Health = 'ok' | 'warn' | 'off' | 'fail';
const HEALTH: Record<Health, { label: string; icon: ReactNode; cls: string }> = {
  ok: { label: 'Working', icon: <CheckCircle2 className="size-4" aria-hidden />, cls: 'text-emerald-700' },
  warn: { label: 'Needs a look', icon: <CircleAlert className="size-4" aria-hidden />, cls: 'text-amber-700' },
  off: { label: 'Not set up', icon: <CircleMinus className="size-4" aria-hidden />, cls: 'text-slate-500' },
  fail: { label: 'Not working', icon: <CircleAlert className="size-4" aria-hidden />, cls: 'text-red-700' },
};

function Panel({ title, icon, health, status, children }: { title: string; icon: ReactNode; health: Health; status?: string; children: ReactNode }) {
  const h = HEALTH[health];
  return (
    <Card>
      <header className="flex items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5">
        <h2 className="flex items-center gap-2 font-display text-lg font-bold uppercase tracking-wide text-slate-900"><span className="text-slate-400 [&_svg]:size-5">{icon}</span>{title}</h2>
        <span className={`flex items-center gap-1.5 text-sm font-semibold ${h.cls}`}>{h.icon}{status ?? h.label}</span>
      </header>
      <div className="space-y-3 p-5 text-sm">{children}</div>
    </Card>
  );
}

export default async function SystemAdmin() {
  await requirePlatformAdmin();
  const [sys, stripe, events, { timezone }] = await Promise.all([systemStatus(), stripeStatus(), stripeEventProblems(), getGeneralSettings()]);
  const when = (d: Date | number) => `${shortDate(d, timezone)}, ${localParts(d, timezone).time}`;
  const pg = sys.db.ok ? (sys.db.version.match(/PostgreSQL [\d.]+/)?.[0] ?? 'PostgreSQL') : null;
  const failedJobs = sys.jobs.queues.list.reduce((a, q) => a + q.failed, 0);
  const stripeHealth: Health = !stripe.configured ? (stripe.demo ? 'warn' : 'off') : stripe.keyProblem ? 'fail' : !stripe.webhook.source || stripe.failedEvents ? 'warn' : 'ok';
  return (
    <>
      <PageHeader title="System" subtitle={`How the platform's parts are doing, checked just now · ${sys.versions.env}`} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Panel title="Database" icon={<Database />} health={sys.db.ok ? 'ok' : 'fail'}>
          {sys.db.ok ? (
            <dl className="grid grid-cols-2 gap-3">
              <Fact label="Server">{pg}</Fact>
              <Fact label="Size">{sys.db.size}</Fact>
              <Fact label="Connections">{sys.db.conns}</Fact>
              <Fact label="Answered in">{sys.db.ms} ms</Fact>
              <Fact label="Accounts">{sys.users.toLocaleString('en-CA')}</Fact>
              <Fact label="Leagues">{sys.leagues}</Fact>
            </dl>
          ) : <p className="text-red-700">{sys.db.error}</p>}
        </Panel>

        <Panel title="File storage" icon={<HardDrive />} health={!sys.storage.ok ? 'fail' : sys.storage.kind === 'local' ? 'warn' : 'ok'} status={sys.storage.ok ? (sys.storage.kind === 'bucket' ? 'Bucket connected' : 'On this server') : undefined}>
          <p className="text-slate-700">{sys.storage.message}</p>
          {sys.storage.kind === 'local' && <p className="text-slate-500">On Railway, add a Bucket and its S3 variables so logos, photos and video survive a redeploy.</p>}
        </Panel>

        <Panel title="Live updates" icon={<Radio />} health={sys.bus.connected ? 'ok' : 'warn'} status={sys.bus.connected ? 'Listening' : 'Not listening yet'}>
          <dl className="grid grid-cols-2 gap-3">
            <Fact label="Browsers watching live">{sys.live.clients}</Fact>
            <Fact label="Change feed">{sys.bus.connected ? 'Connected to the database' : 'Connects with the first live page'}</Fact>
          </dl>
        </Panel>

        <Panel title="Background jobs" icon={<Workflow />} health={!sys.jobs.connected ? 'warn' : failedJobs ? 'warn' : 'ok'} status={sys.jobs.connected ? (sys.jobs.working ? 'Running' : 'Connected') : 'Not started here'}>
          {sys.jobs.queues.ok ? (
            sys.jobs.queues.list.length ? (
              <div className="relative -mx-5 overflow-x-auto">
                <table className="data-table w-full text-sm">
                  <thead><tr><th>Job</th><th className="num">Waiting</th><th className="num">Running</th><th className="num">Failed</th><th className="num">Done, 24 h</th></tr></thead>
                  <tbody>
                    {sys.jobs.queues.list.map(q => (
                      <tr key={q.name}>
                        <td className="font-mono text-xs">{q.name}</td>
                        <td className="num">{q.queued}</td>
                        <td className="num">{q.active}</td>
                        <td className={`num ${q.failed ? 'font-semibold text-red-700' : ''}`}>{q.failed}</td>
                        <td className="num">{q.completed}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="text-slate-500">No jobs in the last day.</p>
          ) : <p className="text-slate-500">The job queue isn&apos;t set up in this database yet: it is made when the server starts its workers.</p>}
          <p className="text-xs text-slate-500">{sys.jobs.kinds.length} kinds of job known to this server.</p>
        </Panel>

        <Panel title="Email" icon={<Mail />} health={sys.mail.configured ? 'ok' : 'off'} status={sys.mail.configured ? 'Sending' : 'Outbox only'}>
          <p className="text-slate-700">{sys.mail.configured ? 'Messages go out through Resend as they are written.' : 'Messages are kept in the outbox until RESEND_API_KEY is set.'}</p>
        </Panel>

        <Panel title="Versions" icon={<RefreshCw />} health="ok" status={`v${sys.versions.app}`}>
          <dl className="grid grid-cols-2 gap-3">
            <Fact label="App">{sys.versions.app}</Fact>
            <Fact label="Next.js">{sys.versions.next || '—'}</Fact>
            <Fact label="Node.js">{sys.versions.node}</Fact>
            <Fact label="Environment">{sys.versions.env}</Fact>
            <Fact label="Owners" className="col-span-2">{sys.owners.join(', ') || 'None: make someone an owner'}</Fact>
          </dl>
        </Panel>
      </div>

      <Card className="mt-6">
        <CardHeader title={<span className="flex items-center gap-2"><CreditCard className="size-5 text-slate-400" aria-hidden />Payments</span>} action={<StripeModeBadge s={stripe} />} />
        <div className="grid gap-6 p-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="space-y-4 text-sm">
            <p className={`flex items-center gap-1.5 font-semibold ${HEALTH[stripeHealth].cls}`}>
              {HEALTH[stripeHealth].icon}
              {!stripe.configured
                ? (stripe.demo ? 'Demo checkout: no Stripe key, so no money moves.' : 'No Stripe key: the store is closed.')
                : stripe.keyProblem ?? (stripe.webhook.source ? 'Taking payments.' : "Taking payments, but Stripe's notices don't reach the platform yet.")}
            </p>
            <dl className="grid gap-3 sm:grid-cols-2">
              <Fact label="Mode">{stripe.mode ? (stripe.mode === 'live' ? 'Live: real money' : 'Test mode') : 'No key'}</Fact>
              <Fact label="Store">{stripe.open ? 'Open' : 'Closed'}</Fact>
              <Fact label="Notices from Stripe">{stripe.webhook.source === 'environment' ? 'Signed with STRIPE_WEBHOOK_SECRET' : stripe.webhook.source === 'connected' ? `Connected ${stripe.webhook.at ? when(stripe.webhook.at) : ''}` : 'Not connected'}</Fact>
              <Fact label="Last check">{stripe.lastCheck ? `${stripe.lastCheck.ok ? 'Fine' : 'Failed'} · ${when(stripe.lastCheck.at)}${stripe.lastCheck.error ? ` · ${stripe.lastCheck.error}` : ''}` : 'Not yet'}</Fact>
              <Fact label="Waiting notices">{stripe.pendingEvents}</Fact>
              <Fact label="Failed notices">{stripe.failedEvents}</Fact>
            </dl>
            {events.length > 0 && (
              <div>
                <p className="mb-2 font-semibold text-slate-900">Notices not handled yet</p>
                <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {events.map(e => (
                    <li key={e.id} className="px-3 py-2">
                      <p className="flex flex-wrap justify-between gap-2"><span className="font-mono text-xs">{e.type}</span><span className="text-xs text-slate-500">{when(e.receivedAt)}</span></p>
                      {e.error && <p className="text-xs text-red-700">{e.error}</p>}
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-xs text-slate-500">Each is retried by the background jobs.</p>
              </div>
            )}
          </div>
          <div className="space-y-3">
            {stripe.configured && !stripe.keyProblem && (
              <form action={connectStripeAction} className="space-y-1.5">
                <SubmitButton className="w-full" pendingText="Connecting…">{stripe.webhook.source ? 'Check and reconnect Stripe' : 'Connect Stripe'}</SubmitButton>
                <p className="text-xs text-slate-500">Checks the key, asks Stripe to send its notices here, sets up the billing page and sends the promo codes.</p>
              </form>
            )}
            <form action={reconcileAction} className="space-y-1.5">
              <SubmitButton variant="secondary" className="w-full" pendingText="Checking…">Check purchases now</SubmitButton>
              <p className="text-xs text-slate-500">What runs every ten minutes: renewals, ended passes and unfinished checkouts.</p>
            </form>
            {!stripe.configured && <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">To take payments, set STRIPE_SECRET_KEY on Railway (a test key first), then come back and connect.</p>}
          </div>
        </div>
      </Card>
    </>
  );
}
