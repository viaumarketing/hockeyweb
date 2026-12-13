// The platform's own settings for the store and the console (platform_settings), and the Stripe
// keys the platform keeps for itself (secrets: the webhook's signing secret, the billing page's
// settings). Read through here so every page sees the same defaults.
import 'server-only';
import { eq } from 'drizzle-orm';
import { db } from '@/db';
import { withActor, type Actor } from '@/db/actor';
import { platformSettings, secrets } from '@/db/schema';
import { cached, invalidate, scopes } from '@/lib/cache';
import { env } from '@/lib/env';
import { CURRENCIES } from '@/lib/money';

export interface GeneralSettings {
  /** the platform's name on its pages, emails, the store and receipts (empty: PLATFORM_NAME) */
  name: string | null;
  /** where buyers write for help (receipts, the store's FAQ) */
  supportEmail: string | null;
  /** dates of season passes and the revenue reports */
  timezone: string;
  /** Markdown shown at /terms and /privacy, linked from checkout */
  termsText: string | null;
  privacyText: string | null;
}

export interface StoreSettings {
  /** for new prices */
  currency: string;
  /** of the platform's package revenue, the part shared among leagues by watch time */
  leagueSharePct: number;
  /** the platform's fee on what a league sells itself (its own packages, game passes) */
  platformFeePct: number;
  /** a line shown above the packages ("Playoff pricing ends Friday") */
  storeNotice: string | null;
  /** league plans: days a league keeps its office and site after its plan ends */
  planGraceDays: number;
}

export const DEFAULT_GENERAL: GeneralSettings = { name: null, supportEmail: null, timezone: 'America/Toronto', termsText: null, privacyText: null };
export const DEFAULT_STORE: StoreSettings = { currency: 'cad', leagueSharePct: 50, platformFeePct: 10, storeNotice: null, planGraceDays: 14 };

const pct = (v: unknown, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : d;
};
const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

function validTimezone(tz: unknown): string | null {
  if (typeof tz !== 'string' || !tz) return null;
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

export function resolveGeneral(v: unknown): GeneralSettings {
  const x = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  return {
    name: str(x.name, 60),
    supportEmail: str(x.supportEmail, 254),
    timezone: validTimezone(x.timezone) || DEFAULT_GENERAL.timezone,
    termsText: str(x.termsText, 60_000),
    privacyText: str(x.privacyText, 60_000),
  };
}

export function resolveStore(v: unknown): StoreSettings {
  const x = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const cur = String(x.currency || '').toLowerCase();
  return {
    currency: (CURRENCIES as readonly string[]).includes(cur) ? cur : DEFAULT_STORE.currency,
    leagueSharePct: pct(x.leagueSharePct, DEFAULT_STORE.leagueSharePct),
    platformFeePct: pct(x.platformFeePct, DEFAULT_STORE.platformFeePct),
    storeNotice: str(x.storeNotice, 200),
    planGraceDays: graceDays(x.planGraceDays),
  };
}

function graceDays(v: unknown): number {
  const n = Number(v);
  return v !== null && v !== undefined && v !== '' && Number.isInteger(n) && n >= 0 && n <= 90 ? n : DEFAULT_STORE.planGraceDays;
}

async function read(key: string): Promise<unknown> {
  const [row] = await db.select({ value: platformSettings.value }).from(platformSettings).where(eq(platformSettings.key, key)).limit(1);
  return row?.value ?? null;
}

async function write(key: string, value: unknown, actor?: Actor): Promise<void> {
  const save = (ex: Pick<typeof db, 'insert'>) => ex.insert(platformSettings).values({ key, value })
    .onConflictDoUpdate({ target: platformSettings.key, set: { value, updatedAt: new Date() } });
  if (actor) await withActor(actor, tx => save(tx));
  else await save(db);
  invalidate(scopes.platform());
}

export function getGeneralSettings(): Promise<GeneralSettings> {
  return cached('settings:general', [scopes.platform()], async () => resolveGeneral(await read('general')));
}

export function getStoreSettings(): Promise<StoreSettings> {
  return cached('settings:store', [scopes.platform()], async () => resolveStore(await read('store')));
}

/** The platform's name wherever it is shown: pages, emails, the store, Stripe (Platform console →
 *  Settings; empty: PLATFORM_NAME). A failed lookup falls back to PLATFORM_NAME. */
export async function platformName(): Promise<string> {
  try {
    return (await getGeneralSettings()).name || env.platformName;
  } catch {
    return env.platformName;
  }
}

export async function saveGeneralSettings(v: GeneralSettings, actor?: Actor): Promise<void> {
  await write('general', resolveGeneral(v), actor);
}

export async function saveStoreSettings(v: StoreSettings, actor?: Actor): Promise<void> {
  await write('store', resolveStore(v), actor);
}

// ---- secrets the platform keeps (never shown) ----

export async function getSecret<T>(key: string): Promise<T | null> {
  const [row] = await db.select({ value: secrets.value }).from(secrets).where(eq(secrets.key, key)).limit(1);
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

export async function setSecret(key: string, value: unknown): Promise<void> {
  if (value == null) {
    await db.delete(secrets).where(eq(secrets.key, key));
    return;
  }
  const text = JSON.stringify(value);
  await db.insert(secrets).values({ key, value: text })
    .onConflictDoUpdate({ target: secrets.key, set: { value: text, updatedAt: new Date() } });
}
