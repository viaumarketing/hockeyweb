'use server';
import { revalidatePath } from 'next/cache';
import { EMAIL_ALERTS, setAlertPrefs, setEmailAlerts, type EmailAlertKind } from '@/lib/accounts/alerts';
import { PUSH_ALERTS } from '@/lib/accounts/game-push';
import { addDevice, parseSubscription, pushToDevice, removeDevice } from '@/lib/accounts/push';
import { allow } from '@/lib/auth/rate-limit';
import { requireViewer, userAgent } from '@/lib/auth/viewer';
import { env } from '@/lib/env';
import type { FormState } from '@/lib/forms';

export async function saveAlertsAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const v = await requireViewer('/account/following');
  const on = Object.fromEntries(EMAIL_ALERTS.map(a => [a.kind, fd.get(a.kind) === 'on'])) as Record<EmailAlertKind, boolean>;
  await setEmailAlerts(v.id, on);
  revalidatePath('/account/following');
  const n = Object.values(on).filter(Boolean).length;
  return { ok: true, message: n ? 'Saved. Your alert emails are on.' : 'Saved. Alert emails are off.' };
}

// ---- Alerts on this device (web push) ----

export interface DeviceResult {
  ok: boolean;
  error?: string;
}
type Which = { endpoint?: string | null; id?: number | null };
const which = (w: Which) => ({ endpoint: typeof w?.endpoint === 'string' ? w.endpoint : undefined, id: Number(w?.id) || undefined });

export async function addDeviceAction(raw: unknown): Promise<DeviceResult> {
  const v = await requireViewer('/account/following');
  if (!(await allow(`push-on:${v.id}`, 30, 3600))) return { ok: false, error: 'That’s a lot of tries. Wait a few minutes, then try again.' };
  const sub = parseSubscription(raw);
  if (!sub) return { ok: false, error: 'This browser’s alert service isn’t one we can send to. Try Chrome, Edge, Firefox or Safari.' };
  await addDevice(v.id, sub, await userAgent());
  revalidatePath('/account/following');
  return { ok: true };
}

export async function removeDeviceAction(w: Which): Promise<DeviceResult> {
  const v = await requireViewer('/account/following');
  await removeDevice(v.id, which(w));
  revalidatePath('/account/following');
  return { ok: true };
}

export async function removeDeviceFormAction(fd: FormData): Promise<void> {
  await removeDeviceAction({ id: Number(fd.get('id')) || null });
}

export async function testDeviceAction(w: Which): Promise<DeviceResult> {
  const v = await requireViewer('/account/following');
  if (!(await allow(`push-test:${v.id}`, 6, 600))) return { ok: false, error: 'That’s a lot of tests. Wait a few minutes, then try again.' };
  const r = await pushToDevice(v.id, which(w), {
    title: 'Test alert', body: 'Alerts work on this device.', url: `${env.appUrl}/account/following#alerts`, tag: 'test',
  });
  revalidatePath('/account/following');
  if (r.delivered) return { ok: true };
  return { ok: false, error: r.devices ? 'The alert service didn’t take it. Turn alerts off and on again for this device.' : 'Alerts aren’t on for this device.' };
}

export async function savePushAlertsAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const v = await requireViewer('/account/following');
  await setAlertPrefs(v.id, Object.fromEntries(PUSH_ALERTS.map(a => [a.pref, fd.get(a.pref) === 'on'])));
  revalidatePath('/account/following');
  return { ok: true, message: 'Saved.' };
}

// ---- For people who run a league or a team ----

const STAFF_PREFS = ['staffEmail', 'staffPush', 'dailyReport'] as const;

export async function saveStaffAlertsAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const v = await requireViewer('/account/following');
  const shown = String(fd.get('fields') || '').split(',');
  const patch: Partial<Record<(typeof STAFF_PREFS)[number], boolean>> = {};
  for (const k of STAFF_PREFS) if (shown.includes(k)) patch[k] = fd.get(k) === 'on';
  await setAlertPrefs(v.id, patch);
  revalidatePath('/account/following');
  return { ok: true, message: 'Saved.' };
}
