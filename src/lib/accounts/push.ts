// Browser push: alerts that show on a phone or computer even when the site isn't open. The
// platform's VAPID keys are made the first time they are needed and kept in the secrets table; each
// device someone turns alerts on for is a row of push_subscriptions. A device the push service says
// is gone (404 or 410) is removed; one that keeps failing for days is dropped too.
import { createECDH } from 'node:crypto';
import { and, desc, eq, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import { generateVAPIDKeys, sendNotification, WebPushError } from 'web-push';
import { db } from '@/db';
import { alertsSent, pushSubscriptions, secrets, users } from '@/db/schema';
import { getGeneralSettings, getSecret, setSecret } from '@/lib/commerce/settings';
import { env } from '@/lib/env';

// ---------------------------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------------------------

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
}
const KEYS = 'push.vapid';

const validKeys = (k: VapidKeys | null): k is VapidKeys =>
  !!k && typeof k.publicKey === 'string' && /^[A-Za-z0-9_-]{86,88}$/.test(k.publicKey) && typeof k.privateKey === 'string' && /^[A-Za-z0-9_-]{42,44}$/.test(k.privateKey);

/** The platform's push keys, made on first use. Not kept in memory: an import may replace them. */
export async function vapidKeys(): Promise<VapidKeys> {
  const have = await getSecret<VapidKeys>(KEYS);
  if (validKeys(have)) return have;
  const fresh = generateVAPIDKeys();
  // two requests at once: the first one's keys win
  if (!have) await db.insert(secrets).values({ key: KEYS, value: JSON.stringify(fresh) }).onConflictDoNothing();
  else await setSecret(KEYS, fresh); // a broken value
  const now = await getSecret<VapidKeys>(KEYS);
  return validKeys(now) ? now : fresh;
}

/** What a browser needs to subscribe (applicationServerKey). */
export async function vapidPublicKey(): Promise<string> {
  return (await vapidKeys()).publicKey;
}

/** Who sends the alerts, for the push services (an https address or an email address). */
async function vapidSubject(): Promise<string> {
  if (/^https:\/\//.test(env.appUrl)) return env.appUrl;
  const email = (await getGeneralSettings()).supportEmail;
  return email ? `mailto:${email}` : 'mailto:alerts@example.com';
}

// ---------------------------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------------------------

export interface PushSub {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** The push services browsers use (Chrome, Edge, Firefox, Safari). Nothing else is ever sent to. */
const PUSH_HOSTS = ['googleapis.com', 'google.com', 'mozilla.com', 'mozaws.net', 'apple.com', 'windows.com'];
export const MAX_DEVICES = 10;

function fromB64url(s: string): Buffer | null {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]+={0,2}$/.test(s) || s.length > 200) return null;
  return Buffer.from(s.replace(/=+$/, ''), 'base64url');
}

/** A subscription from a browser, checked: a known push service, and keys that will work. */
export function parseSubscription(raw: unknown): PushSub | null {
  const r = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  if (!r || typeof r !== 'object' || typeof r.endpoint !== 'string' || r.endpoint.length > 2048) return null;
  let u: URL;
  try {
    u = new URL(r.endpoint);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.port || u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!PUSH_HOSTS.some(h => host === h || host.endsWith(`.${h}`))) return null;
  const p256dh = fromB64url(String(r.keys?.p256dh ?? ''));
  const auth = fromB64url(String(r.keys?.auth ?? ''));
  if (!p256dh || p256dh.length !== 65 || p256dh[0] !== 4 || !auth || auth.length !== 16) return null;
  try {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    ecdh.computeSecret(p256dh); // throws for a point that isn't on the curve
  } catch {
    return null;
  }
  return { endpoint: r.endpoint, keys: { p256dh: p256dh.toString('base64url'), auth: auth.toString('base64url') } };
}

/** "Chrome on Android", from the browser's user agent. */
export function deviceName(ua: string | null | undefined): string {
  const s = String(ua || '');
  const browser = /Edg(e|A|iOS)?\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /SamsungBrowser/.test(s) ? 'Samsung Internet'
    : /Firefox\/|FxiOS/.test(s) ? 'Firefox' : /Chrome\/|CriOS/.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : 'Browser';
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /CrOS/.test(s) ? 'Chromebook'
    : /Macintosh|Mac OS X/.test(s) ? 'Mac' : /Windows/.test(s) ? 'Windows' : /Linux/.test(s) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

export interface Device {
  id: number;
  endpoint: string;
  device: string | null;
  createdAt: Date;
  lastOkAt: Date | null;
  fails: number;
}

export async function devicesOf(userId: number): Promise<Device[]> {
  return db.select({
    id: pushSubscriptions.id, endpoint: pushSubscriptions.endpoint, device: pushSubscriptions.device,
    createdAt: pushSubscriptions.createdAt, lastOkAt: pushSubscriptions.lastOkAt, fails: pushSubscriptions.fails,
  }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, userId)).orderBy(desc(pushSubscriptions.createdAt), desc(pushSubscriptions.id));
}

/** Alerts on for this device: it belongs to whoever turned it on last. Keeps each person's newest few. */
export async function addDevice(userId: number, sub: PushSub, ua?: string | null): Promise<void> {
  const device = deviceName(ua).slice(0, 80);
  await db.insert(pushSubscriptions).values({ userId, endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, device })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth, device, fails: 0, lastError: null, createdAt: new Date() },
    });
  const keep = (await devicesOf(userId)).slice(0, MAX_DEVICES).map(d => d.id);
  await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), notInArray(pushSubscriptions.id, keep)));
}

/** Alerts off for a device (by its address, or its row on the account page). */
export async function removeDevice(userId: number, which: { endpoint?: string; id?: number }): Promise<boolean> {
  const where = which.id ? eq(pushSubscriptions.id, which.id) : which.endpoint ? eq(pushSubscriptions.endpoint, which.endpoint) : null;
  if (!where) return false;
  const gone = await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), where)).returning({ id: pushSubscriptions.id });
  return gone.length > 0;
}

/**
 * The browser renewed a subscription (pushsubscriptionchange): the old address stands for the
 * account, since only that device knew it. False when the old one isn't known.
 */
export async function renewDevice(oldEndpoint: string, sub: PushSub): Promise<boolean> {
  if (typeof oldEndpoint !== 'string' || !oldEndpoint || oldEndpoint.length > 2048) return false;
  const [old] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.endpoint, oldEndpoint)).limit(1);
  if (!old) return false;
  if (old.endpoint === sub.endpoint) {
    await db.update(pushSubscriptions).set({ p256dh: sub.keys.p256dh, auth: sub.keys.auth, fails: 0, lastError: null }).where(eq(pushSubscriptions.id, old.id));
    return true;
  }
  await db.transaction(async tx => {
    await tx.delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, sub.endpoint));
    await tx.update(pushSubscriptions).set({ endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth, fails: 0, lastError: null })
      .where(eq(pushSubscriptions.id, old.id));
  });
  return true;
}

// ---------------------------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------------------------

export interface PushMessage {
  title: string;
  body: string;
  /** opened when the alert is tapped */
  url: string;
  /** a newer alert with the same tag replaces the older one on the device */
  tag?: string;
}

export interface PushOptions {
  /** how long the push service keeps it for a device that's off (seconds) */
  ttl?: number;
  urgency?: 'very-low' | 'low' | 'normal' | 'high';
}

export interface PushResult {
  devices: number;
  delivered: number;
  failed: number;
}

type Target = typeof pushSubscriptions.$inferSelect;

const CONCURRENCY = 25;
const GIVE_UP_FAILS = 5;
const GIVE_UP_DAYS = 3;

function payload(m: PushMessage): string {
  return JSON.stringify({
    title: m.title.slice(0, 120), body: m.body.slice(0, 400), url: m.url, tag: m.tag?.slice(0, 64) || undefined,
    icon: '/brand/icon-192.png', badge: '/brand/icon-192.png', ts: Date.now(),
  });
}

async function deliver(targets: Target[], m: PushMessage, o: PushOptions): Promise<PushResult> {
  const res: PushResult = { devices: targets.length, delivered: 0, failed: 0 };
  if (!targets.length) return res;
  const keys = await vapidKeys();
  const details = { subject: await vapidSubject(), publicKey: keys.publicKey, privateKey: keys.privateKey };
  const body = payload(m);
  const ok: number[] = [];
  const gone: number[] = [];
  const bad = new Map<number, string>();
  let next = 0;
  const work = async () => {
    while (next < targets.length) {
      const t = targets[next++];
      try {
        await sendNotification({ endpoint: t.endpoint, keys: { p256dh: t.p256dh, auth: t.auth } }, body, {
          vapidDetails: details, TTL: o.ttl ?? 3600, urgency: o.urgency ?? 'normal', timeout: 10_000,
          ...(process.env.HTTPS_PROXY ? { proxy: process.env.HTTPS_PROXY } : {}),
        });
        ok.push(t.id);
      } catch (err) {
        const code = err instanceof WebPushError ? err.statusCode : (err as { statusCode?: number })?.statusCode;
        if (code === 404 || code === 410) gone.push(t.id);
        else bad.set(t.id, `${code ? `HTTP ${code}: ` : ''}${String((err as Error)?.message || err)}`.slice(0, 300));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, work));
  res.delivered = ok.length;
  res.failed = gone.length + bad.size;
  if (ok.length) await db.update(pushSubscriptions).set({ lastOkAt: new Date(), fails: 0, lastError: null }).where(inArray(pushSubscriptions.id, ok));
  if (gone.length) await db.delete(pushSubscriptions).where(inArray(pushSubscriptions.id, gone));
  for (const [id, why] of bad) {
    await db.update(pushSubscriptions).set({ fails: sql`${pushSubscriptions.fails} + 1`, lastError: why }).where(eq(pushSubscriptions.id, id));
  }
  if (bad.size) {
    // failing for days with nothing getting through: the device is gone
    const since = new Date(Date.now() - GIVE_UP_DAYS * 86_400_000);
    await db.delete(pushSubscriptions).where(and(
      inArray(pushSubscriptions.id, [...bad.keys()]), sql`${pushSubscriptions.fails} >= ${GIVE_UP_FAILS}`, lt(pushSubscriptions.createdAt, since),
      or(isNull(pushSubscriptions.lastOkAt), lt(pushSubscriptions.lastOkAt, since)),
    ));
  }
  return res;
}

/** Send to every device of these people (accounts still in use). */
export async function pushTo(userIds: number[], m: PushMessage, o: PushOptions = {}): Promise<PushResult> {
  const ids = [...new Set(userIds)];
  if (!ids.length) return { devices: 0, delivered: 0, failed: 0 };
  const targets = await db.select({ s: pushSubscriptions }).from(pushSubscriptions).innerJoin(users, eq(users.id, pushSubscriptions.userId))
    .where(and(inArray(pushSubscriptions.userId, ids), isNull(users.disabledAt)));
  return deliver(targets.map(t => t.s), m, o);
}

/** Send to one of a person's devices (the "send a test" button). */
export async function pushToDevice(userId: number, which: { endpoint?: string; id?: number }, m: PushMessage): Promise<PushResult> {
  const where = which.id ? eq(pushSubscriptions.id, which.id) : which.endpoint ? eq(pushSubscriptions.endpoint, which.endpoint) : null;
  if (!where) return { devices: 0, delivered: 0, failed: 0 };
  const targets = await db.select().from(pushSubscriptions).where(and(eq(pushSubscriptions.userId, userId), where));
  return deliver(targets, m, { ttl: 600, urgency: 'high' });
}

/** Of these people, the ones with a device and this alert on (on unless turned off). */
export async function wantingPush(userIds: number[], pref: string): Promise<number[]> {
  const ids = [...new Set(userIds)];
  if (!ids.length) return [];
  const rows = await db.selectDistinct({ id: users.id }).from(users).innerJoin(pushSubscriptions, eq(pushSubscriptions.userId, users.id))
    .where(and(inArray(users.id, ids), isNull(users.disabledAt), sql`coalesce((${users.alertPrefs}->>${pref})::boolean, true)`));
  return rows.map(r => r.id);
}

/** Keep the counts with the alert, for the league's log. */
export async function notePush(key: string, r: PushResult): Promise<void> {
  if (!r.devices) return;
  await db.update(alertsSent).set({
    devices: sql`${alertsSent.devices} + ${r.devices}`, delivered: sql`${alertsSent.delivered} + ${r.delivered}`, failed: sql`${alertsSent.failed} + ${r.failed}`,
  }).where(eq(alertsSent.key, key));
}
