// The platform's public push key (VAPID), for a browser subscribing to alerts.
import { vapidPublicKey } from '@/lib/accounts/push';

export async function GET() {
  return Response.json({ publicKey: await vapidPublicKey() }, { headers: { 'Cache-Control': 'no-cache' } });
}
