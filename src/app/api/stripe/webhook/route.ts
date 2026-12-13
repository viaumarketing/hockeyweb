// Stripe's notices (checkout finished, subscription changed, invoice paid, refund...). The
// signature is checked on the raw body; each notice is stored once and handled by a job.
import { receiveWebhook } from '@/lib/commerce/stripe-sync';
import '@/server/tasks/commerce';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const raw = await req.text();
  try {
    const r = await receiveWebhook(raw, req.headers.get('stripe-signature'));
    return Response.json(r.body, { status: r.status });
  } catch (err) {
    console.error('[stripe] webhook:', (err as Error).message);
    // Stripe sends it again later
    return Response.json({ error: 'Could not take the notice' }, { status: 500 });
  }
}
