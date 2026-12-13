// What the platform keeps about its video service (Cloudflare Stream), in the secrets table: the
// key that signs playback links, the webhook's secret, the account's video address, and the last
// connection check. The Cloudflare account is the platform's, shared by every league.
// (no 'server-only' guard: the job runner, scripts/worker.ts, loads this outside Next)
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { secrets } from '@/db/schema';

export interface StreamSigningKey {
  id: string;
  /** PEM, or base64 of the PEM (as Cloudflare sends it) */
  pem: string;
  at: number;
}
export interface StreamWebhook {
  secret: string;
  url: string;
  at: number;
}
export interface StreamCheck {
  ok: boolean;
  at: number;
  error?: string | null;
  hookError?: string | null;
}

interface Shapes {
  'stream.key': StreamSigningKey;
  'stream.webhook': StreamWebhook;
  /** customer-<code>.cloudflarestream.com */
  'stream.customer': string;
  'stream.check': StreamCheck;
}
export type VideoSecretKey = keyof Shapes;

const PREFIX = 'video.';
const TTL_MS = 30_000;
const g = globalThis as unknown as { __hwVideoSecrets?: Map<string, { at: number; value: unknown }> };
const memo = g.__hwVideoSecrets ?? (g.__hwVideoSecrets = new Map());

export async function getVideoSecret<K extends VideoSecretKey>(key: K): Promise<Shapes[K] | null> {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as Shapes[K] | null;
  const [row] = await db.select({ value: secrets.value }).from(secrets).where(eq(secrets.key, PREFIX + key)).limit(1);
  let value: Shapes[K] | null = null;
  if (row) {
    try {
      value = JSON.parse(row.value) as Shapes[K];
    } catch {
      value = null;
    }
  }
  memo.set(key, { at: Date.now(), value });
  return value;
}

export async function setVideoSecret<K extends VideoSecretKey>(key: K, value: Shapes[K]): Promise<void> {
  const text = JSON.stringify(value);
  await db.insert(secrets).values({ key: PREFIX + key, value: text })
    .onConflictDoUpdate({ target: secrets.key, set: { value: text, updatedAt: new Date() } });
  memo.set(key, { at: Date.now(), value });
}

export async function deleteVideoSecret(key: VideoSecretKey): Promise<void> {
  await db.delete(secrets).where(eq(secrets.key, PREFIX + key));
  memo.delete(key);
}

/** Forget what was read (tests, and after a setup change on another instance). */
export function clearVideoSecretCache(): void {
  memo.clear();
}
