// Sealing the secrets the platform keeps in its database (the tokens of the social media accounts a
// league connects): AES-256-GCM, so a sealed value can be neither read nor changed without the key.
//
// The key: ENCRYPTION_KEY (32 bytes, written as base64 or hex) when it is set; otherwise one made
// the first time it is needed and kept in the secrets table. Every sealed value names the key it was
// sealed with (the key's fingerprint), so values sealed with the kept key still open after
// ENCRYPTION_KEY is set later, and a value sealed with a key that is gone says so.
// (no 'server-only' guard: the job runner loads this outside Next)
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { secrets } from '@/db/schema';
import { env } from '@/lib/env';

export class SealError extends Error {}

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;
const STORED = 'crypto.seal-key';

/** A 32-byte key from 64 hex characters or base64 (standard or URL-safe); null when it is anything else. */
export function parseKey(raw: string | null | undefined): Buffer | null {
  const s = String(raw ?? '').trim();
  if (/^[0-9a-f]{64}$/i.test(s)) return Buffer.from(s, 'hex');
  if (/^[A-Za-z0-9+/_-]{42,44}={0,2}$/.test(s)) {
    const b = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    if (b.length === 32) return b;
  }
  return null;
}

/** A key's fingerprint, written in each value it seals: 8 hex characters. */
export const keyId = (key: Buffer): string => createHash('sha256').update(key).digest('hex').slice(0, 8);

const b64 = (b: Buffer) => b.toString('base64url');

/**
 * Seal text with a key: "v1.<key id>.<iv>.<tag>.<data>" (base64url parts). `aad`: what the value is
 * for ("social-token"); opening it needs the same words, so a sealed value can't be moved to
 * another use.
 */
export function sealWith(key: Buffer, plain: string, aad = ''): string {
  if (key.length !== 32) throw new SealError('The sealing key must be 32 bytes.');
  const iv = randomBytes(IV_BYTES);
  const c = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  if (aad) c.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [VERSION, keyId(key), b64(iv), b64(c.getAuthTag()), b64(data)].join('.');
}

/** Whether a value looks sealed (not whether it opens). */
export const isSealed = (v: string | null | undefined): boolean => typeof v === 'string' && /^v1\.[0-9a-f]{8}\.[\w-]+\.[\w-]+\.[\w-]*$/.test(v);

/** The key id a sealed value names, or null. */
export const sealedKeyId = (v: string): string | null => (isSealed(v) ? v.split('.')[1] : null);

/** Open a sealed value with one of these keys (the one it names). Throws SealError when it can't. */
export function unsealWith(keys: Buffer | Buffer[], sealed: string, aad = ''): string {
  if (!isSealed(sealed)) throw new SealError('This value isn’t sealed.');
  const [, kid, iv, tag, data] = sealed.split('.');
  const key = (Array.isArray(keys) ? keys : [keys]).find(k => keyId(k) === kid);
  if (!key) throw new SealError('This value was sealed with another key: the key it needs is no longer set.');
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), { authTagLength: TAG_BYTES });
    if (aad) d.setAAD(Buffer.from(aad, 'utf8'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64url')), d.final()]).toString('utf8');
  } catch {
    throw new SealError('This value can’t be opened: it was changed, or sealed for something else.');
  }
}

// ---------------------------------------------------------------------------------------------
// The platform's keys
// ---------------------------------------------------------------------------------------------

const g = globalThis as unknown as { __hwSealKey?: Buffer | null };

/** ENCRYPTION_KEY, read; null when unset. A value that isn't a 32-byte key is an error, said plainly. */
function envKey(): Buffer | null {
  const raw = env.encryptionKey;
  if (!raw) return null;
  const k = parseKey(raw);
  if (!k) throw new SealError('ENCRYPTION_KEY must be 32 bytes, written as 64 hex characters or as base64.');
  return k;
}

async function readStored(): Promise<Buffer | null> {
  const [row] = await db.select({ value: secrets.value }).from(secrets).where(eq(secrets.key, STORED)).limit(1);
  if (!row) return null;
  try {
    return parseKey((JSON.parse(row.value) as { key?: string }).key);
  } catch {
    return null;
  }
}

/** The key kept in the secrets table: made the first time (two at once: the first one's key wins). */
async function storedKey(make: boolean): Promise<Buffer | null> {
  if (g.__hwSealKey) return g.__hwSealKey;
  let k = await readStored();
  if (!k && make) {
    const fresh = randomBytes(32);
    await db.insert(secrets).values({ key: STORED, value: JSON.stringify({ key: fresh.toString('base64'), at: Date.now() }) }).onConflictDoNothing();
    k = await readStored();
    if (!k) throw new SealError('The sealing key in the secrets table can’t be read. Set ENCRYPTION_KEY, or remove the broken key.');
  }
  if (k) g.__hwSealKey = k;
  return k;
}

/** Seal text with the platform's key. */
export async function seal(plain: string, aad = ''): Promise<string> {
  return sealWith(envKey() ?? (await storedKey(true))!, plain, aad);
}

/** Open a value sealed with the platform's key (ENCRYPTION_KEY, or the kept one). */
export async function unseal(sealed: string, aad = ''): Promise<string> {
  const k = envKey();
  const keys: Buffer[] = k ? [k] : [];
  if (!k || sealedKeyId(sealed) !== keyId(k)) {
    const kept = await storedKey(false);
    if (kept) keys.push(kept);
  }
  return unsealWith(keys, sealed, aad);
}

/** Forget the kept key read into memory (tests). */
export function forgetSealKey(): void {
  g.__hwSealKey = null;
}
