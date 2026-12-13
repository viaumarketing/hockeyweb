// Notices from Cloudflare Stream: a recording started, is ready, or failed. Each one is signed
// (Webhook-Signature: time=…,sig1=…) with the secret Cloudflare gave when the platform registered
// this address (src/lib/video/sync.ts); anything unsigned, stale or forged is turned away.
import { clearVideoSecretCache, getVideoSecret } from '@/lib/video/secrets';
import { verifyWebhookSignature } from '@/lib/video/signing';
import { handleStreamNotice } from '@/lib/video/sync';

export const dynamic = 'force-dynamic';

const text = (body: string, status: number) => new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

export async function POST(req: Request) {
  let hook = await getVideoSecret('stream.webhook');
  if (!hook?.secret) return text('Notices are not set up', 404);
  const raw = await req.text();
  if (raw.length > 256 * 1024) return text('Too large', 413);
  const sig = req.headers.get('webhook-signature');
  let ok = verifyWebhookSignature(raw, sig, hook.secret);
  if (!ok) {
    // the secret may have just been replaced on another instance
    clearVideoSecretCache();
    hook = await getVideoSecret('stream.webhook');
    ok = !!hook?.secret && verifyWebhookSignature(raw, sig, hook.secret);
  }
  if (!ok) return text('Bad signature', 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return text('Bad JSON', 400);
  }
  try {
    const result = await handleStreamNotice(body);
    return Response.json({ ok: true, result }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('[video] webhook:', (err as Error).message);
    return text('Try again later', 500); // Cloudflare sends it again
  }
}
