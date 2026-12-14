// The social media accounts a league connected: listing them (never with their tokens), adding or
// connecting one again, what each posts by itself, and disconnecting. Tokens are sealed
// (src/lib/crypto/seal.ts, bound to their account) and kept out of the change history: an account's
// row is added and removed there without them, and they're set and cleared on their own.
import 'server-only';
import { and, asc, eq } from 'drizzle-orm';
import { db, type Executor } from '@/db';
import { socialAccounts } from '@/db/schema';
import type { SocialPostKinds } from '@/db/schema/types';
import { seal, unseal } from '@/lib/crypto/seal';
import { audited, type Office } from '@/lib/people/context';
import { defaultKinds, SocialError, webhookName, type Network } from './rules';
import { webhookSecret } from './webhook';

export type Account = typeof socialAccounts.$inferSelect;
export type AccountView = Omit<Account, 'token' | 'refreshToken'>;

const viewColumns = {
  id: socialAccounts.id, leagueId: socialAccounts.leagueId, teamId: socialAccounts.teamId, network: socialAccounts.network,
  externalId: socialAccounts.externalId, name: socialAccounts.name, expiresAt: socialAccounts.expiresAt, posts: socialAccounts.posts,
  status: socialAccounts.status, lastError: socialAccounts.lastError, connectedBy: socialAccounts.connectedBy,
  createdAt: socialAccounts.createdAt, updatedAt: socialAccounts.updatedAt,
};

/** What a sealed token is bound to: it opens for this account only. */
export const tokenAad = (accountId: number, which: 'token' | 'refresh') => `social:${accountId}:${which}`;

export function leagueAccounts(leagueId: number): Promise<AccountView[]> {
  return db.select(viewColumns).from(socialAccounts).where(eq(socialAccounts.leagueId, leagueId)).orderBy(asc(socialAccounts.createdAt), asc(socialAccounts.id));
}

export async function getAccount(leagueId: number, id: number): Promise<Account | null> {
  const [row] = await db.select().from(socialAccounts).where(and(eq(socialAccounts.id, id), eq(socialAccounts.leagueId, leagueId))).limit(1);
  return row ?? null;
}

export interface Tokens {
  token: string;
  refreshToken?: string | null;
  expiresAt?: Date | null;
}

/** Keep an account's tokens, sealed. Not in the change history. */
export async function saveTokens(accountId: number, t: Tokens, ex: Executor = db): Promise<void> {
  await ex.update(socialAccounts).set({
    token: await seal(t.token, tokenAad(accountId, 'token')),
    refreshToken: t.refreshToken ? await seal(t.refreshToken, tokenAad(accountId, 'refresh')) : null,
    expiresAt: t.expiresAt ?? null,
  }).where(eq(socialAccounts.id, accountId));
}

async function opened(sealed: string | null, aad: string): Promise<string> {
  if (!sealed) throw new SocialError('The account’s connection isn’t saved. Connect the account again.', { reconnect: true });
  try {
    return await unseal(sealed, aad);
  } catch (err) {
    throw new SocialError(`The account’s saved connection can’t be opened: ${(err as Error).message} Connect the account again.`, { reconnect: true });
  }
}

/** The account's token (for a webhook: its signing secret). */
export const accountToken = (a: Pick<Account, 'id' | 'token'>) => opened(a.token, tokenAad(a.id, 'token'));
export const accountRefreshToken = (a: Pick<Account, 'id' | 'refreshToken'>) => opened(a.refreshToken, tokenAad(a.id, 'refresh'));

/** A webhook's signing secret, for the office to show to those who check it. */
export async function webhookSecretOf(leagueId: number, accountId: number): Promise<string | null> {
  const [row] = await db.select({ id: socialAccounts.id, token: socialAccounts.token }).from(socialAccounts)
    .where(and(eq(socialAccounts.id, accountId), eq(socialAccounts.leagueId, leagueId), eq(socialAccounts.network, 'webhook'))).limit(1);
  return row?.token ? accountToken(row).catch(() => null) : null;
}

export interface Connection extends Tokens {
  network: Network;
  /** the account's id on its network (for a webhook: its address) */
  externalId: string;
  name: string;
}

/** Add an account, or connect one the league has again: new tokens, its error cleared, posting again. */
export async function connectAccount(o: Office, c: Connection): Promise<{ id: number; created: boolean }> {
  const leagueId = o.league.id;
  const saved = await audited(o, 'social media', async tx => {
    const [had] = await tx.select({ id: socialAccounts.id }).from(socialAccounts)
      .where(and(eq(socialAccounts.leagueId, leagueId), eq(socialAccounts.network, c.network), eq(socialAccounts.externalId, c.externalId))).limit(1);
    if (had) {
      await tx.update(socialAccounts).set({ name: c.name, status: 'active', lastError: null, connectedBy: o.viewer.id, updatedAt: new Date() })
        .where(eq(socialAccounts.id, had.id));
      return { id: had.id, created: false };
    }
    const [row] = await tx.insert(socialAccounts).values({
      leagueId, network: c.network, externalId: c.externalId, name: c.name, posts: defaultKinds(), status: 'active', connectedBy: o.viewer.id,
    }).returning({ id: socialAccounts.id });
    return { id: row.id, created: true };
  });
  await saveTokens(saved.id, c);
  return saved;
}

/** A webhook: its address, and a signing secret of its own. */
export function connectWebhook(o: Office, url: string): Promise<{ id: number; created: boolean }> {
  const address = url.trim();
  return connectAccount(o, { network: 'webhook', externalId: address, name: webhookName(address), token: webhookSecret() });
}

/** What the account posts by itself. */
export async function setKinds(o: Office, accountId: number, kinds: SocialPostKinds): Promise<boolean> {
  const rows = await audited(o, 'social media', tx => tx.update(socialAccounts).set({ posts: kinds, updatedAt: new Date() })
    .where(and(eq(socialAccounts.id, accountId), eq(socialAccounts.leagueId, o.league.id))).returning({ id: socialAccounts.id }));
  return rows.length > 0;
}

/** Remove an account, and its posts with it. Its tokens are cleared first, so the change history never holds them. */
export async function removeAccount(o: Office, accountId: number): Promise<boolean> {
  await db.update(socialAccounts).set({ token: null, refreshToken: null })
    .where(and(eq(socialAccounts.id, accountId), eq(socialAccounts.leagueId, o.league.id)));
  const rows = await audited(o, 'social media', tx => tx.delete(socialAccounts)
    .where(and(eq(socialAccounts.id, accountId), eq(socialAccounts.leagueId, o.league.id))).returning({ id: socialAccounts.id }));
  return rows.length > 0;
}
