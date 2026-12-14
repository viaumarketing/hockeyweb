// Connecting Facebook and X: the admin signs in on the network, which sends them back to one fixed
// address per network (registered in the platform's app on that network). What the trip needs
// (which league, who started it, a random state to match, X's PKCE secret) travels in a sealed,
// http-only cookie that lasts 15 minutes. After Facebook, while the admin picks one of several
// Pages, their Facebook token waits in another sealed cookie.
import 'server-only';
import { randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { safeEqual } from '@/lib/auth/tokens';
import { seal, unseal } from '@/lib/crypto/seal';
import { env } from '@/lib/env';

export type OAuthNetwork = 'meta' | 'x';
export const isOAuthNetwork = (v: unknown): v is OAuthNetwork => v === 'meta' || v === 'x';

/** The address each network sends the admin back to, the same for every league (the league travels in the cookie). */
export const callbackUrl = (network: OAuthNetwork) => `${env.appUrl}/office/_/social/callback/${network}`;

const TRIP = 'hw_social_trip';
const PAGES = 'hw_social_pages';
const AAD_TRIP = 'social-oauth-trip';
const AAD_PAGES = 'social-oauth-pages';
const LIFE_SEC = 15 * 60;
const cookieOptions = () => ({ httpOnly: true, sameSite: 'lax' as const, secure: env.isProd, path: '/office', maxAge: LIFE_SEC });

export interface Trip {
  network: OAuthNetwork;
  leagueId: number;
  slug: string;
  userId: number;
  state: string;
  /** X: the PKCE secret */
  verifier?: string;
  at: number;
}

/** Start a sign-in: answers the state to send to the network. */
export async function startTrip(t: Omit<Trip, 'state' | 'at'>): Promise<Trip> {
  const trip: Trip = { ...t, state: randomBytes(24).toString('base64url'), at: Date.now() };
  (await cookies()).set(TRIP, await seal(JSON.stringify(trip), AAD_TRIP), cookieOptions());
  return trip;
}

/** The sign-in the network sent back, when its state matches and it's recent. Used once. */
export async function endTrip(network: OAuthNetwork, state: string | null): Promise<Trip | null> {
  const jar = await cookies();
  const raw = jar.get(TRIP)?.value;
  jar.set(TRIP, '', { ...cookieOptions(), maxAge: 0 });
  if (!raw || !state) return null;
  try {
    const t = JSON.parse(await unseal(raw, AAD_TRIP)) as Trip;
    if (t.network !== network || typeof t.state !== 'string' || !safeEqual(t.state, state) || Date.now() - t.at > LIFE_SEC * 1000) return null;
    return t;
  } catch {
    return null;
  }
}

interface Waiting {
  leagueId: number;
  userId: number;
  token: string;
  at: number;
}

/** Facebook's token, while the admin picks the Page. */
export async function keepPagesToken(w: Omit<Waiting, 'at'>): Promise<void> {
  (await cookies()).set(PAGES, await seal(JSON.stringify({ ...w, at: Date.now() }), AAD_PAGES), cookieOptions());
}

export async function pagesToken(leagueId: number, userId: number): Promise<string | null> {
  const raw = (await cookies()).get(PAGES)?.value;
  if (!raw) return null;
  try {
    const w = JSON.parse(await unseal(raw, AAD_PAGES)) as Waiting;
    return w.leagueId === leagueId && w.userId === userId && Date.now() - w.at <= LIFE_SEC * 1000 ? w.token : null;
  } catch {
    return null;
  }
}

export async function forgetPagesToken(): Promise<void> {
  (await cookies()).set(PAGES, '', { ...cookieOptions(), maxAge: 0 });
}
