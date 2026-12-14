// Finishing a sign-in on Facebook or X: the accounts it gives are connected to the league. With one
// Facebook Page it's connected straight away, with the Instagram account linked to it; with several
// the admin picks one first (the office's social page).
import 'server-only';
import type { Office } from '@/lib/people/context';
import { connectAccount } from './accounts';
import { metaPages, metaUserToken, type MetaPage } from './meta';
import { callbackUrl, keepPagesToken } from './oauth';
import { SocialError } from './rules';
import { xMe, xTokensFromCode } from './x';

export interface Finished {
  ok?: string;
  err?: string;
  /** where to go next, when not back to the social page */
  next?: string;
}

/** A Page, and the Instagram account linked to it when `instagram`. */
export async function connectPage(o: Office, page: MetaPage, instagram: boolean): Promise<string> {
  await connectAccount(o, { network: 'facebook', externalId: page.id, name: page.name, token: page.token });
  if (instagram && page.instagram) {
    await connectAccount(o, {
      network: 'instagram', externalId: page.instagram.id, name: page.instagram.username ? `@${page.instagram.username}` : `${page.name} on Instagram`, token: page.token,
    });
    return `Connected ${page.name} on Facebook and ${page.instagram.username ? `@${page.instagram.username}` : 'its account'} on Instagram.`;
  }
  return `Connected ${page.name} on Facebook.`;
}

export async function finishMeta(o: Office, code: string): Promise<Finished> {
  const userToken = await metaUserToken(code, callbackUrl('meta'));
  const pages = await metaPages(userToken);
  if (!pages.length) {
    return { err: 'Your Facebook account has no Pages the platform may post to. Check that you’re an admin of the league’s Page, then connect again and allow posting to it.' };
  }
  if (pages.length === 1) return { ok: await connectPage(o, pages[0], true) };
  await keepPagesToken({ leagueId: o.league.id, userId: o.viewer.id, token: userToken });
  return { next: `${o.base}/social?choose=facebook#choose` };
}

export async function finishX(o: Office, code: string, verifier: string | undefined): Promise<Finished> {
  if (!verifier) throw new SocialError('That sign-in can’t be finished. Start connecting again.');
  const t = await xTokensFromCode(code, callbackUrl('x'), verifier);
  const me = await xMe(t.accessToken);
  const name = me.username ? `@${me.username}` : me.name;
  await connectAccount(o, { network: 'x', externalId: me.id, name, token: t.accessToken, refreshToken: t.refreshToken, expiresAt: t.expiresAt });
  return { ok: `Connected ${name} on X.` };
}
