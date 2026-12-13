// The service worker calls this when the browser renews a device's push subscription: the old
// subscription stands for the account (only that device knew it), or else the signed-in person.
import { addDevice, parseSubscription, renewDevice } from '@/lib/accounts/push';
import { allow } from '@/lib/auth/rate-limit';
import { clientIp, getViewer, userAgent } from '@/lib/auth/viewer';

export async function POST(req: Request) {
  if (!(await allow(`push-renew:${(await clientIp()) ?? 'unknown'}`, 60, 3600))) return Response.json({ ok: false }, { status: 429 });
  let body: { old?: unknown; sub?: unknown } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return Response.json({ ok: false }, { status: 400 });
  }
  const sub = parseSubscription(body.sub);
  if (!sub) return Response.json({ ok: false }, { status: 400 });
  if (typeof body.old === 'string' && (await renewDevice(body.old, sub))) return Response.json({ ok: true });
  const viewer = await getViewer();
  if (!viewer) return Response.json({ ok: false }, { status: 401 });
  await addDevice(viewer.id, sub, await userAgent());
  return Response.json({ ok: true });
}
