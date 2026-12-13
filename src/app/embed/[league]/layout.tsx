// Embeds: a league's widgets for other websites, framed by any site (next.config.ts sends
// frame-ancestors * for /embed). No header or footer of the league site, the league's colours,
// and every link opens the league's site in a new tab.
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import type { CSSProperties } from 'react';
import { leaguePlanState } from '@/lib/billing/standing';
import { getLeagueBySlug } from '@/lib/leagues';
import { contrastText, safeColor } from '@/lib/text';

export const metadata: Metadata = { robots: { index: false, follow: false } };

export default async function EmbedLayout({ children, params }: LayoutProps<'/embed/[league]'>) {
  const slug = (await params).league;
  const league = /^[a-z0-9-]{1,64}$/.test(slug) ? await getLeagueBySlug(slug) : null;
  if (!league || league.status !== 'active') notFound();
  if ((await leaguePlanState(league.id)).standing.sitePaused) notFound();
  const primary = safeColor(league.primaryColor, '#0b2346');
  const accent = safeColor(league.secondaryColor, '#c8102e');
  const style = {
    '--brand': primary,
    '--brand-contrast': contrastText(primary),
    '--accent': accent,
    '--accent-contrast': contrastText(accent),
  } as CSSProperties;
  return <div style={style} className="min-h-dvh bg-white text-slate-900">{children}</div>;
}
