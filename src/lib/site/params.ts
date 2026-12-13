// Small helpers for the public pages: the league site of a page (or 404), query values.
import 'server-only';
import { notFound } from 'next/navigation';
import { isIsoDay } from '@/lib/dates';
import { resolveSite, type Site } from '@/lib/leagues';

export async function siteOr404(segment: string): Promise<Site> {
  const site = await resolveSite(segment);
  if (!site) notFound();
  return site;
}

/** The first value of a query parameter ('' when missing). */
export const one = (v: string | string[] | undefined): string => (Array.isArray(v) ? v[0] : v) ?? '';

/** A whole number from a query parameter, within bounds, or the fallback. */
export function intParam(v: string | string[] | undefined, fallback: number, min = 1, max = 1_000_000): number {
  const s = one(v);
  if (!/^\d{1,9}$/.test(s)) return fallback;
  const n = Number(s);
  return n < min || n > max ? fallback : n;
}

/** A 'YYYY-MM-DD' day from a query parameter, or null. */
export const dayParam = (v: string | string[] | undefined): string | null => (isIsoDay(one(v)) ? one(v) : null);

/** A game type from ?type= (regular unless playoff or exhibition is asked for). */
export function typeParam(v: string | string[] | undefined): 'regular' | 'playoff' | 'exhibition' {
  const s = one(v);
  return s === 'playoff' || s === 'exhibition' ? s : 'regular';
}
