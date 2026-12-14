'use server';
// Social media in the league office: add a webhook, pick the Facebook Page after signing in with
// Facebook, choose what each account posts by itself, send a test post, disconnect an account, and
// try a failed post again. League admins only.
import { redirect } from 'next/navigation';
import type { FormState } from '@/lib/forms';
import { withFlash } from '@/lib/forms';
import { adminOffice, idOf, type Office } from '@/lib/people/context';
import { refuse } from '@/lib/people/forms';
import { accountToken, connectWebhook, getAccount, removeAccount, setKinds } from '@/lib/social/accounts';
import { connectPage } from '@/lib/social/connect';
import { testContent } from '@/lib/social/content';
import { metaPages } from '@/lib/social/meta';
import { forgetPagesToken, pagesToken } from '@/lib/social/oauth';
import { retryPost, sendTestPost, type SendOutcome } from '@/lib/social/posts';
import { NETWORK_LABEL, readKinds, SocialError, type Network } from '@/lib/social/rules';
import { webhookAddressProblem } from '@/lib/social/webhook';
import { xReady, xRevoke } from '@/lib/social/x';

const page = (o: Office, anchor = '') => `${o.base}/social${anchor}`;

export async function addWebhook(slug: string, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await adminOffice(slug);
  const url = String(fd.get('url') ?? '').trim();
  const problem = webhookAddressProblem(url);
  if (problem) return refuse(fd, problem, 'url');
  const { created } = await connectWebhook(o, url);
  redirect(withFlash(page(o), { ok: created ? 'Webhook added. Send a test post to check that it works.' : 'That webhook was connected already: it’s posting again.' }));
}

/** The Page picked after signing in with Facebook, with its Instagram account when ticked. */
export async function choosePage(slug: string, fd: FormData): Promise<void> {
  const o = await adminOffice(slug);
  const token = await pagesToken(o.league.id, o.viewer.id);
  if (!token) redirect(withFlash(page(o), { err: 'That Facebook sign-in ran out of time. Connect again.' }));
  const pageId = String(fd.get('pageId') ?? '');
  let message: { ok?: string; err?: string };
  try {
    const found = (await metaPages(token)).find(p => p.id === pageId);
    if (!found) message = { err: 'Pick one of your Pages.' };
    else {
      message = { ok: await connectPage(o, found, fd.get(`instagram-${found.id}`) === 'on') };
      await forgetPagesToken();
    }
  } catch (err) {
    message = { err: err instanceof SocialError ? err.message : 'Something went wrong connecting the Page. Try again.' };
  }
  redirect(withFlash(message.err ? page(o, '?choose=facebook#choose') : page(o), message));
}

export async function cancelChoose(slug: string): Promise<void> {
  const o = await adminOffice(slug);
  await forgetPagesToken();
  redirect(page(o));
}

async function account(o: Office, accountId: number) {
  const a = idOf(accountId) ? await getAccount(o.league.id, accountId) : null;
  if (!a) redirect(withFlash(page(o), { err: 'That account was disconnected.' }));
  return a;
}

export async function saveKinds(slug: string, accountId: number, fd: FormData): Promise<void> {
  const o = await adminOffice(slug);
  const a = await account(o, accountId);
  await setKinds(o, a.id, readKinds(fd));
  redirect(withFlash(page(o, `#account-${a.id}`), { ok: `Saved what ${a.name} posts.` }));
}

function said(outcome: SendOutcome, error: string | null | undefined, where: string): { ok?: string; err?: string } {
  if (outcome === 'sent') return { ok: `Sent: the test post is on ${where}.` };
  if (outcome === 'retrying') return { err: `${error ?? 'The post didn’t go.'}` };
  if (outcome === 'skipped') return { err: error ?? 'The post was skipped.' };
  return { err: error ?? 'The post didn’t go.' };
}

export async function testPost(slug: string, accountId: number): Promise<void> {
  const o = await adminOffice(slug);
  const a = await account(o, accountId);
  const { outcome, post } = await sendTestPost(o, a, await testContent(o.league));
  redirect(withFlash(page(o, `#account-${a.id}`), said(outcome, post?.error, a.network === 'webhook' ? 'its way to the webhook' : a.name)));
}

export async function disconnect(slug: string, accountId: number): Promise<void> {
  const o = await adminOffice(slug);
  const a = await account(o, accountId);
  // let go of X's token too (Facebook's Page tokens go when the Page removes the platform's app)
  if (a.network === 'x' && xReady()) await accountToken(a).then(xRevoke).catch(() => {});
  await removeAccount(o, a.id);
  const label = NETWORK_LABEL[a.network as Network] ?? 'the network';
  redirect(withFlash(page(o), { ok: `Disconnected ${a.name}${a.network === 'webhook' ? '' : ` on ${label}`}: it posts nothing more.` }));
}

export async function retry(slug: string, postId: number): Promise<void> {
  const o = await adminOffice(slug);
  const r = idOf(postId) ? await retryPost(o, postId) : null;
  if (!r) redirect(withFlash(page(o, '#posts'), { err: 'That post isn’t waiting to be tried again.' }));
  const msg = r.outcome === 'sent' ? { ok: 'Sent.' } : r.outcome === 'retrying' ? { err: `${r.post?.error ?? 'It didn’t go.'}` } : { err: r.post?.error ?? 'It didn’t go.' };
  redirect(withFlash(page(o, '#posts'), msg));
}
