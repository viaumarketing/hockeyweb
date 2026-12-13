// Keys the accounts module keeps for itself in the secrets table: made the first time they are
// needed, the same on every instance, never shown.
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { secrets } from '@/db/schema';

const g = globalThis as unknown as { __hwAccountKeys?: Map<string, string> };
const memo: Map<string, string> = g.__hwAccountKeys ?? (g.__hwAccountKeys = new Map());

/** A random key by name ("alerts.unsubscribe"), created once and then read back. */
export async function platformKey(name: string): Promise<string> {
  const hit = memo.get(name);
  if (hit) return hit;
  // two instances creating it at once: the first insert wins and both read the same key back
  await db.insert(secrets).values({ key: name, value: randomBytes(32).toString('base64url') }).onConflictDoNothing();
  const [row] = await db.select({ value: secrets.value }).from(secrets).where(eq(secrets.key, name)).limit(1);
  memo.set(name, row.value);
  return row.value;
}
