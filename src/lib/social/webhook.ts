// Webhooks: each post sent as JSON to an address the league gave (a Zapier or Make "catch hook",
// or the league's own tools). Every request is signed with the account's own secret:
//
//   X-Webhook-Timestamp: <unix seconds>
//   X-Webhook-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>">
//
// On the live platform only public https addresses are used: the address and every address its
// name leads to are checked first, and redirects are not followed.
import 'server-only';
import { createHmac, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { env } from '@/lib/env';
import { call } from './net';
import { privateAddress, SocialError, textFor, webhookError, webhookProblem } from './rules';

export interface WebhookPost {
  id: number;
  kind: string;
  ref: string;
  test: boolean;
  league: { id: number; slug: string; name: string; url: string };
  text: string;
  link: string | null;
  imageUrl: string | null;
}

/** The JSON a webhook gets. */
export function webhookBody(p: WebhookPost, sentAt = new Date()): string {
  return JSON.stringify({
    type: 'social.post',
    id: p.id,
    kind: p.kind,
    ref: p.ref,
    test: p.test,
    league: p.league,
    text: p.text,
    link: p.link,
    imageUrl: p.imageUrl,
    /** the words and the link together, ready to post */
    message: textFor('webhook', p),
    sentAt: sentAt.toISOString(),
  });
}

export const webhookSecret = () => randomBytes(32).toString('hex');

export function webhookSignature(secret: string, timestamp: number, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

/** Only on the live platform: anything goes on a developer's own machine. */
const strict = () => env.isProd;

/** What is wrong with an address before it's saved (null: nothing). */
export function webhookAddressProblem(url: string): string | null {
  return webhookProblem(url, !strict());
}

/** Every address the name leads to must be public. */
async function publicHost(host: string): Promise<void> {
  const bare = host.replace(/^\[|\]$/g, '');
  if (isIP(bare)) {
    if (privateAddress(bare)) throw new SocialError('The webhook address is on a private network: use a public address.');
    return;
  }
  let found: { address: string }[];
  try {
    found = await lookup(bare, { all: true, verbatim: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOTFOUND' || code === 'ENODATA') throw new SocialError(`There’s no website at ${bare}: check the webhook address.`);
    throw new SocialError('The webhook address couldn’t be looked up just now. It tries again in a few minutes.', { retry: true });
  }
  if (!found.length || found.some(a => privateAddress(a.address))) throw new SocialError('The webhook address leads to a private network: use a public address.');
}

/** Send one post. Answers the id the receiver gave it, when it says. */
export async function sendWebhook(url: string, secret: string, post: WebhookPost): Promise<string | null> {
  const problem = webhookProblem(url, !strict());
  if (problem) throw new SocialError(`The webhook address doesn’t work: ${problem}`);
  if (strict()) await publicHost(new URL(url).hostname);
  const body = webhookBody(post);
  const timestamp = Math.floor(Date.now() / 1000);
  const a = await call('The webhook address', url, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/json',
      'user-agent': `${env.platformName}-Webhooks/1.0`,
      'x-webhook-timestamp': String(timestamp),
      'x-webhook-signature': webhookSignature(secret, timestamp, body),
      'x-webhook-id': `post-${post.id}`,
    },
    body,
  }, 15_000);
  if (a.status < 200 || a.status >= 300) throw webhookError(a.status);
  const said = a.body as { id?: unknown; request_id?: unknown } | null;
  const id = said?.id ?? said?.request_id;
  return typeof id === 'string' || typeof id === 'number' ? String(id).slice(0, 200) : null;
}
