// Social media in the league office: the league's Facebook Page, Instagram account, X account and
// webhooks (Zapier, Make or the league's own tools) post final scores, recaps, news stories and the
// players of the week by themselves. Each account shows what it posts, whether it's working and
// its last error; the log shows every post with its status. League admins only.
import type { Metadata } from 'next';
import { ExternalLink, Plus, RotateCcw, Send, Share2, Unplug, Webhook } from 'lucide-react';
import { ActionForm } from '@/components/office/ActionForm';
import { TextField } from '@/components/office/fields';
import { Badge } from '@/components/ui/Badge';
import { buttonClass } from '@/components/ui/Button';
import { Card, CardHeader } from '@/components/ui/Card';
import { Empty } from '@/components/ui/Empty';
import { Checkbox } from '@/components/ui/Field';
import { Notice } from '@/components/ui/Notice';
import { PageHeader } from '@/components/ui/PageHeader';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { CopyButton } from '@/components/video/CopyButton';
import { isPlatformAdmin } from '@/lib/auth/permissions';
import { cx } from '@/lib/cx';
import { formatStamp } from '@/lib/dates';
import { adminOffice } from '@/lib/people/context';
import { leagueAccounts, webhookSecretOf, type AccountView } from '@/lib/social/accounts';
import { metaPages, metaReady, type MetaPage } from '@/lib/social/meta';
import { callbackUrl, pagesToken } from '@/lib/social/oauth';
import { recentPosts, type PostRow } from '@/lib/social/posts';
import { ACCOUNT_LABEL, isNetwork, KIND_LABEL, NETWORK_LABEL, postUrl, SETTINGS, SETTING_TEXT, type Network, type PostKind } from '@/lib/social/rules';
import { one } from '@/lib/site/params';
import { xReady } from '@/lib/social/x';
import { addWebhook, cancelChoose, choosePage, disconnect, retry, saveKinds, testPost } from './actions';

export const metadata: Metadata = { title: 'Social media' };

const MARK: Record<Network, { text: string; className: string }> = {
  facebook: { text: 'f', className: 'bg-[#1877f2] text-white font-black text-lg' },
  instagram: { text: 'IG', className: 'bg-gradient-to-br from-[#f58529] via-[#dd2a7b] to-[#515bd4] text-white text-xs font-bold' },
  x: { text: 'X', className: 'bg-slate-900 text-white text-sm font-bold' },
  webhook: { text: '', className: 'bg-slate-100 text-slate-600' },
};

function NetworkMark({ network }: { network: string }) {
  const n: Network = isNetwork(network) ? network : 'webhook';
  return (
    <span aria-hidden className={cx('inline-flex size-9 shrink-0 items-center justify-center rounded-full', MARK[n].className)}>
      {n === 'webhook' ? <Webhook className="size-4" /> : MARK[n].text}
    </span>
  );
}

const STATUS: Record<string, { label: string; tone: 'green' | 'red' | 'amber' | 'neutral' }> = {
  queued: { label: 'Waiting', tone: 'amber' },
  sent: { label: 'Sent', tone: 'green' },
  failed: { label: 'Didn’t go', tone: 'red' },
  skipped: { label: 'Skipped', tone: 'neutral' },
};

const firstLine = (s: string) => s.split('\n')[0];

export default async function SocialPage({ params, searchParams }: PageProps<'/office/[league]/social'>) {
  const o = await adminOffice((await params).league);
  const { league } = o;
  const slug = league.slug;
  const sp = await searchParams;
  const [accounts, posts] = await Promise.all([leagueAccounts(league.id), recentPosts(league.id, 60)]);
  const metaOn = metaReady();
  const xOn = xReady();
  const platformAdmin = isPlatformAdmin(o.viewer);

  // after signing in with Facebook: the Pages to pick from
  let choosing: { pages: MetaPage[]; error: string | null } | null = null;
  if (one(sp.choose) === 'facebook') {
    const token = await pagesToken(league.id, o.viewer.id);
    if (token) {
      try {
        choosing = { pages: await metaPages(token), error: null };
      } catch (err) {
        choosing = { pages: [], error: (err as Error).message };
      }
    }
  }

  // each webhook's signing secret, for those who check it
  const secrets = new Map<number, string>();
  for (const a of accounts) {
    if (a.network !== 'webhook') continue;
    const secret = await webhookSecretOf(league.id, a.id);
    if (secret) secrets.set(a.id, secret);
  }

  const connectFor = (network: string) => (network === 'x' ? `${o.base}/social/connect/x` : `${o.base}/social/connect/meta`);

  return (
    <>
      <PageHeader
        title="Social media"
        subtitle="Connect the league’s accounts and they post final scores, news and the players of the week by themselves, with their pictures."
      />

      {choosing && (
        <Card className="mb-6">
          <div id="choose" className="scroll-mt-6" />
          <CardHeader title="Choose the Facebook Page" subtitle="Your Facebook account runs more than one Page. Pick the one the league posts to." />
          {choosing.error ? (
            <div className="px-4 pb-4 sm:px-5"><Notice tone="danger">{choosing.error}</Notice></div>
          ) : !choosing.pages.length ? (
            <div className="px-4 pb-4 sm:px-5"><Notice tone="warning">Facebook shows no Pages the platform may post to. Connect again and allow posting to the league’s Page.</Notice></div>
          ) : (
            <form action={choosePage.bind(null, slug)} className="space-y-3 px-4 pb-4 sm:px-5">
              <fieldset className="space-y-2">
                <legend className="sr-only">Facebook Pages</legend>
                {choosing.pages.map((p, i) => (
                  <div key={p.id} className="rounded-xl border border-slate-200 p-3">
                    <label className="flex cursor-pointer items-center gap-3">
                      <input type="radio" name="pageId" value={p.id} defaultChecked={i === 0} className="size-4 accent-[var(--brand)]" />
                      <span className="font-semibold text-slate-900">{p.name}</span>
                    </label>
                    {p.instagram ? (
                      <div className="mt-2 pl-7">
                        <Checkbox name={`instagram-${p.id}`} defaultChecked label={`Also post to ${p.instagram.username ? `@${p.instagram.username}` : 'its Instagram account'} on Instagram`} />
                      </div>
                    ) : (
                      <p className="mt-1 pl-7 text-sm text-slate-500">No Instagram professional account is linked to this Page.</p>
                    )}
                  </div>
                ))}
              </fieldset>
              <div className="flex flex-wrap gap-2">
                <SubmitButton icon={<Plus className="size-4" />}>Connect this Page</SubmitButton>
                <SubmitButton variant="ghost" formAction={cancelChoose.bind(null, slug)}>Cancel</SubmitButton>
              </div>
            </form>
          )}
        </Card>
      )}

      <section aria-labelledby="accounts-title">
        <h2 id="accounts-title" className="sr-only">Connected accounts</h2>
        {!accounts.length ? (
          <Card>
            <Empty className="py-10" icon={<Share2 />} title="No accounts connected yet">
              Connect the league’s Facebook Page, Instagram or X account below, or add a webhook to post through Zapier or Make.
            </Empty>
          </Card>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">
            {accounts.map(a => (
              <AccountCard key={a.id} slug={slug} a={a} tz={league.timezone} secret={secrets.get(a.id) ?? null} connectHref={connectFor(a.network)}
                canReconnect={a.network === 'x' ? xOn : a.network === 'webhook' ? false : metaOn} />
            ))}
          </div>
        )}
      </section>

      <Card className="mt-6">
        <div id="connect" className="scroll-mt-6" />
        <CardHeader title="Connect an account" subtitle="Sign in on the network as someone who runs the league’s account, and allow the platform to post." />
        <div className="grid gap-px border-t border-slate-100 bg-slate-100 md:grid-cols-3">
          <div className="bg-white p-4 sm:p-5">
            <h3 className="flex items-center gap-2 font-semibold text-slate-900"><NetworkMark network="facebook" /> Facebook and Instagram</h3>
            <p className="mt-2 text-sm text-slate-600">A Facebook Page, and the Instagram professional account linked to it. Instagram posts need a picture, so it posts final scores and players of the week.</p>
            {metaOn ? (
              <a href={`${o.base}/social/connect/meta`} className={buttonClass('secondary', 'md', 'mt-3')}><Plus className="size-4" aria-hidden /> Connect with Facebook</a>
            ) : (
              <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">Facebook and Instagram aren’t set up on this platform yet. Add a webhook instead.</p>
            )}
          </div>
          <div className="bg-white p-4 sm:p-5">
            <h3 className="flex items-center gap-2 font-semibold text-slate-900"><NetworkMark network="x" /> X</h3>
            <p className="mt-2 text-sm text-slate-600">The league’s X account. Posts are kept to X’s length, with the picture and the link to the league’s site.</p>
            {xOn ? (
              <a href={`${o.base}/social/connect/x`} className={buttonClass('secondary', 'md', 'mt-3')}><Plus className="size-4" aria-hidden /> Connect with X</a>
            ) : (
              <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-inset ring-amber-200">X isn’t set up on this platform yet. Add a webhook instead.</p>
            )}
          </div>
          <div className="bg-white p-4 sm:p-5">
            <h3 className="flex items-center gap-2 font-semibold text-slate-900"><NetworkMark network="webhook" /> Webhook</h3>
            <p className="mt-2 text-sm text-slate-600">Each post goes to this address as JSON. Use Zapier’s “Catch Hook” or Make’s “Custom webhook” to post anywhere else.</p>
            <ActionForm action={addWebhook.bind(null, slug)} className="mt-3 !space-y-3">
              <TextField name="url" label="Webhook address" type="url" inputMode="url" placeholder="https://hooks.zapier.com/…" required maxLength={2000} />
              <SubmitButton variant="secondary" icon={<Plus className="size-4" />}>Add webhook</SubmitButton>
            </ActionForm>
          </div>
        </div>
        {platformAdmin && (!metaOn || !xOn) && (
          <details className="border-t border-slate-100 px-4 py-3 text-sm sm:px-5">
            <summary className="cursor-pointer font-medium text-brand hover:underline">For the platform’s administrators: setting up Facebook and X</summary>
            <div className="mt-2 space-y-2 text-slate-600">
              {!metaOn && (
                <p>
                  Facebook and Instagram: create a Meta app with Facebook Login, set <code>META_APP_ID</code> and <code>META_APP_SECRET</code>, and add this as a
                  valid OAuth redirect address: <code className="break-all">{callbackUrl('meta')}</code>
                </p>
              )}
              {!xOn && (
                <p>
                  X: create an X app with OAuth 2.0 (a confidential client, read and write), set <code>X_CLIENT_ID</code> and <code>X_CLIENT_SECRET</code>, and add this callback
                  address: <code className="break-all">{callbackUrl('x')}</code>
                </p>
              )}
            </div>
          </details>
        )}
      </Card>

      <Card className="mt-6">
        <div id="posts" className="scroll-mt-6" />
        <CardHeader title="Posts" subtitle="The latest posts on every account, newest first." />
        {!posts.length ? (
          <Empty className="py-10" icon={<Send />} title="Nothing posted yet">
            {accounts.length ? 'Posts show here as games end, stories go out and players of the week are approved.' : 'Connect an account and its posts show here.'}
          </Empty>
        ) : (
          <ul className="divide-y divide-slate-100 border-t border-slate-100">
            {posts.map(p => <PostItem key={p.id} slug={slug} p={p} tz={league.timezone} />)}
          </ul>
        )}
      </Card>
    </>
  );
}

function AccountCard({ slug, a, tz, secret, connectHref, canReconnect }: { slug: string; a: AccountView; tz: string; secret: string | null; connectHref: string; canReconnect: boolean }) {
  const network: Network = isNetwork(a.network) ? a.network : 'webhook';
  const broken = a.status === 'error';
  return (
    <Card>
      <div id={`account-${a.id}`} className="scroll-mt-6" />
      <div className="flex items-start gap-3 px-4 pt-4 sm:px-5">
        <NetworkMark network={network} />
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-semibold text-slate-900">{a.name}</h3>
          <p className="text-sm text-slate-500">{network === 'webhook' ? <span className="break-all">{a.externalId}</span> : ACCOUNT_LABEL[network]}</p>
        </div>
        {broken ? <Badge tone="red">Not posting</Badge> : a.status === 'off' ? <Badge>Off</Badge> : <Badge tone="green">Posting</Badge>}
      </div>
      {a.lastError && (
        <div className="px-4 pt-3 sm:px-5">
          <Notice tone={broken ? 'danger' : 'warning'} title={broken ? 'Connect this account again' : 'The last post didn’t go'}>{a.lastError}</Notice>
        </div>
      )}
      <form action={saveKinds.bind(null, slug, a.id)} className="px-4 pt-4 sm:px-5">
        <fieldset>
          <legend className="text-sm font-semibold text-slate-900">Posts by itself</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2">
            {SETTINGS.map(k => (
              <Checkbox key={k} name={k} label={SETTING_TEXT[k].label} hint={network === 'instagram' && (k === 'news' || k === 'recaps') ? 'Only those with a JPEG photo or the score picture.' : SETTING_TEXT[k].hint} defaultChecked={!!a.posts?.[k]} />
            ))}
          </div>
        </fieldset>
        <SubmitButton size="sm" variant="secondary" className="mt-3">Save</SubmitButton>
      </form>
      {network === 'webhook' && secret && (
        <details className="mx-4 mt-4 rounded-lg bg-slate-50 px-3 py-2 text-sm sm:mx-5">
          <summary className="cursor-pointer font-medium text-slate-700">Check that posts come from this platform</summary>
          <p className="mt-2 text-slate-600">
            Each request carries <code>X-Webhook-Timestamp</code> and <code>X-Webhook-Signature</code>: <code>sha256=</code> and the HMAC-SHA256 of the
            timestamp, a dot and the request body, made with this secret.
          </p>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-white px-2 py-1 text-xs ring-1 ring-slate-200">{secret}</code>
            <CopyButton value={secret} label="Copy the secret" />
          </div>
        </details>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 px-4 py-3 sm:px-5">
        {!broken && (
          <form action={testPost.bind(null, slug, a.id)}>
            <SubmitButton size="sm" variant="secondary" icon={<Send className="size-4" />} pendingText="Sending…"
              confirm={network === 'webhook' ? undefined : `Post a test to ${a.name}? Its followers see it.`}>Send a test post</SubmitButton>
          </form>
        )}
        {broken && canReconnect && (
          <a href={connectHref} className={buttonClass('primary', 'sm')}><RotateCcw className="size-4" aria-hidden /> Connect again</a>
        )}
        <form action={disconnect.bind(null, slug, a.id)} className="ml-auto">
          <SubmitButton size="sm" variant="ghost" icon={<Unplug className="size-4" />}
            confirm={`Disconnect ${a.name}? It stops posting, and its posts leave the log.`}>Disconnect</SubmitButton>
        </form>
      </div>
      <p className="px-4 pb-3 text-xs text-slate-500 sm:px-5">Connected {formatStamp(a.createdAt, tz)}</p>
    </Card>
  );
}

function PostItem({ slug, p, tz }: { slug: string; p: PostRow; tz: string }) {
  const st = STATUS[p.status] ?? STATUS.queued;
  const url = postUrl(p.network, p.externalId);
  const kind = KIND_LABEL[p.kind as PostKind] ?? p.kind;
  return (
    <li className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-start sm:gap-4 sm:px-5">
      <div className="flex items-center gap-3 sm:w-56 sm:shrink-0">
        <NetworkMark network={p.network} />
        <div className="min-w-0 text-sm">
          <p className="truncate font-medium text-slate-900">{p.accountName}</p>
          <p className="text-xs text-slate-500">{formatStamp(p.postedAt ?? p.createdAt, tz)}</p>
        </div>
      </div>
      <div className="min-w-0 flex-1 text-sm">
        <p className="text-xs font-semibold text-slate-500">{kind}</p>
        <p className="truncate text-slate-800">{firstLine(p.text)}</p>
        {p.error && <p className={cx('mt-1 text-xs', p.status === 'failed' ? 'text-red-700' : 'text-slate-500')}>{p.error}</p>}
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Badge tone={st.tone}>{st.label}{p.status === 'queued' && p.attempts > 0 ? ` (try ${p.attempts + 1})` : ''}</Badge>
        {url && (
          <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline">
            See it <ExternalLink className="size-3" aria-hidden /><span className="sr-only">(opens on {NETWORK_LABEL[p.network as Network] ?? 'the network'})</span>
          </a>
        )}
        {p.status === 'failed' && p.accountStatus !== 'error' && (
          <form action={retry.bind(null, slug, p.id)}>
            <SubmitButton size="xs" variant="secondary" icon={<RotateCcw className="size-3.5" />} pendingText="Sending…">Try again</SubmitButton>
          </form>
        )}
      </div>
    </li>
  );
}
