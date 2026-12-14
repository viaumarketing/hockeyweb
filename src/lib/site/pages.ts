// The pages and menu links a league (or one of its teams, for its own site) adds to its website,
// from the database: the menu each site shows after its own sections, a page by its address, and
// the office's lists. The rules (addresses, order, languages) are in page-rules.ts; the office's
// forms in src/app/office/[league]/pages; the public page is src/app/[league]/p/[slug].
import 'server-only';
import { and, asc, eq, isNull, max, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import { db, type Tx } from '@/db';
import { siteLinks, sitePages } from '@/db/schema';
import { cached, scopes } from '@/lib/cache';
import type { Locale } from '@/lib/i18n';
import { href, type Site } from '@/lib/leagues';
import { menuEntries, type MenuEntry, type MenuLink, type MenuPage, type PageStatus } from './page-rules';

export type SitePage = typeof sitePages.$inferSelect;
export type SiteLink = typeof siteLinks.$inferSelect;
type Reader = Pick<Tx, 'select'>;

/** The league's own site (no team) or one team's site. */
export const onSite = (col: PgColumn, teamId: number | null): SQL => (teamId ? eq(col, teamId) : isNull(col));

const pageOfSite = (leagueId: number, teamId: number | null) => and(eq(sitePages.leagueId, leagueId), onSite(sitePages.teamId, teamId))!;
const linkOfSite = (leagueId: number, teamId: number | null) => and(eq(siteLinks.leagueId, leagueId), onSite(siteLinks.teamId, teamId))!;
const siteKey = (leagueId: number, teamId: number | null) => `${leagueId}:${teamId ?? 'league'}`;

// ---------------------------------------------------------------------------------------------
// The public site
// ---------------------------------------------------------------------------------------------

/** A published page, without its text: for the menu, the sitemap and finding a page by its address. */
export interface PublishedPage extends MenuPage { menu: boolean; updatedAt: Date }

/** A site's published pages, in their menu order. */
export function publishedPages(leagueId: number, teamId: number | null): Promise<PublishedPage[]> {
  return cached(`site:pages:${siteKey(leagueId, teamId)}`, [scopes.league(leagueId)], () =>
    db.select({
      id: sitePages.id, slug: sitePages.slug, title: sitePages.title, titleFr: sitePages.titleFr,
      sortOrder: sitePages.sortOrder, menu: sitePages.menu, updatedAt: sitePages.updatedAt,
    }).from(sitePages)
      .where(and(pageOfSite(leagueId, teamId), eq(sitePages.status, 'published')))
      .orderBy(asc(sitePages.sortOrder), asc(sitePages.id)));
}

/** A site's menu links, in their order. */
export function menuLinks(leagueId: number, teamId: number | null): Promise<MenuLink[]> {
  return cached(`site:links:${siteKey(leagueId, teamId)}`, [scopes.league(leagueId)], () =>
    db.select({ id: siteLinks.id, label: siteLinks.label, labelFr: siteLinks.labelFr, url: siteLinks.url, sortOrder: siteLinks.sortOrder })
      .from(siteLinks).where(linkOfSite(leagueId, teamId))
      .orderBy(asc(siteLinks.sortOrder), asc(siteLinks.id)));
}

export interface SiteMenuItem {
  key: string;
  label: string;
  href: string;
  /** a link to another website */
  external: boolean;
}

/** What a site's menu and footer list after its own sections: its published menu pages and its links. */
export async function siteMenu(site: Pick<Site, 'league' | 'teamId' | 'base'>, locale: Locale = 'en'): Promise<SiteMenuItem[]> {
  const [pages, links] = await Promise.all([publishedPages(site.league.id, site.teamId), menuLinks(site.league.id, site.teamId)]);
  return menuEntries(pages.filter(p => p.menu), links, locale).map(e => ({
    key: e.key,
    label: e.label,
    href: e.kind === 'page' ? href(site, `/p/${e.slug}`) : e.url!,
    external: e.kind === 'link',
  }));
}

/** A site's published page by its address, with its text (null: no such page, or a draft). */
export async function publishedPage(leagueId: number, teamId: number | null, slug: string): Promise<SitePage | null> {
  // only addresses of real pages are looked up (and kept): made-up ones cost nothing
  const info = (await publishedPages(leagueId, teamId)).find(p => p.slug === slug);
  if (!info) return null;
  return cached(`site:page:${info.id}`, [scopes.league(leagueId)], async () => {
    const [p] = await db.select().from(sitePages).where(and(eq(sitePages.id, info.id), eq(sitePages.status, 'published'))).limit(1);
    return p ?? null;
  });
}

/** A site's page by its address, drafts too (the preview the league's office sees). */
export async function anyPage(leagueId: number, teamId: number | null, slug: string): Promise<SitePage | null> {
  const [p] = await db.select().from(sitePages).where(and(pageOfSite(leagueId, teamId), eq(sitePages.slug, slug))).limit(1);
  return p ?? null;
}

// ---------------------------------------------------------------------------------------------
// The office
// ---------------------------------------------------------------------------------------------

export type PageSummary = Omit<SitePage, 'body' | 'bodyFr'> & { hasFrench: boolean; words: number };

/** Every page of a site, drafts too, in menu order (without their text). */
export async function officePages(leagueId: number, teamId: number | null): Promise<PageSummary[]> {
  const rows = await db.select({
    id: sitePages.id, leagueId: sitePages.leagueId, teamId: sitePages.teamId, slug: sitePages.slug, title: sitePages.title,
    titleFr: sitePages.titleFr, menu: sitePages.menu, sortOrder: sitePages.sortOrder, status: sitePages.status,
    updatedBy: sitePages.updatedBy, createdAt: sitePages.createdAt, updatedAt: sitePages.updatedAt,
    hasFrench: sql<boolean>`(coalesce(${sitePages.titleFr}, '') <> '' or coalesce(${sitePages.bodyFr}, '') <> '')`,
    words: sql<number>`coalesce(array_length(regexp_split_to_array(nullif(trim(${sitePages.body}), ''), '\\s+'), 1), 0)::int`,
  }).from(sitePages).where(pageOfSite(leagueId, teamId)).orderBy(asc(sitePages.sortOrder), asc(sitePages.id));
  return rows;
}

/** A site's menu links, for the office. */
export function officeLinks(leagueId: number, teamId: number | null): Promise<SiteLink[]> {
  return db.select().from(siteLinks).where(linkOfSite(leagueId, teamId)).orderBy(asc(siteLinks.sortOrder), asc(siteLinks.id));
}

/** One page of the league (any site), for the office's editor. */
export async function officePage(leagueId: number, id: number): Promise<SitePage | null> {
  const [p] = await db.select().from(sitePages).where(and(eq(sitePages.leagueId, leagueId), eq(sitePages.id, id))).limit(1);
  return p ?? null;
}

/** How many pages and links each site has (key 0: the league's own), for the office's site picker. */
export async function siteCounts(leagueId: number): Promise<Map<number, { pages: number; links: number }>> {
  const [p, l] = await Promise.all([
    db.select({ teamId: sitePages.teamId, n: sql<number>`count(*)::int` }).from(sitePages).where(eq(sitePages.leagueId, leagueId)).groupBy(sitePages.teamId),
    db.select({ teamId: siteLinks.teamId, n: sql<number>`count(*)::int` }).from(siteLinks).where(eq(siteLinks.leagueId, leagueId)).groupBy(siteLinks.teamId),
  ]);
  const out = new Map<number, { pages: number; links: number }>();
  const at = (k: number) => out.get(k) ?? (out.set(k, { pages: 0, links: 0 }), out.get(k)!);
  for (const r of p) at(r.teamId ?? 0).pages = r.n;
  for (const r of l) at(r.teamId ?? 0).links = r.n;
  return out;
}

export interface OfficeMenuEntry extends MenuEntry {
  /** a page's status (a draft is listed but not shown on the site yet) */
  status: PageStatus | null;
}

/** The site's menu as the office orders it: every page set to show in the menu (drafts too) and every link. */
export async function officeMenu(leagueId: number, teamId: number | null, run: Reader = db): Promise<OfficeMenuEntry[]> {
  const [pages, links] = await Promise.all([
    run.select({ id: sitePages.id, slug: sitePages.slug, title: sitePages.title, titleFr: sitePages.titleFr, sortOrder: sitePages.sortOrder, status: sitePages.status })
      .from(sitePages).where(and(pageOfSite(leagueId, teamId), eq(sitePages.menu, true))),
    run.select({ id: siteLinks.id, label: siteLinks.label, labelFr: siteLinks.labelFr, url: siteLinks.url, sortOrder: siteLinks.sortOrder })
      .from(siteLinks).where(linkOfSite(leagueId, teamId)),
  ]);
  const status = new Map(pages.map(p => [p.id, p.status as PageStatus]));
  return menuEntries(pages, links).map(e => ({ ...e, status: e.kind === 'page' ? status.get(e.id) ?? null : null }));
}

/** The place after the last one in a site's menu, for a new page or link. */
export async function nextMenuPlace(tx: Tx, leagueId: number, teamId: number | null): Promise<number> {
  const [[p], [l]] = await Promise.all([
    tx.select({ n: max(sitePages.sortOrder) }).from(sitePages).where(pageOfSite(leagueId, teamId)),
    tx.select({ n: max(siteLinks.sortOrder) }).from(siteLinks).where(linkOfSite(leagueId, teamId)),
  ]);
  const top = Math.max(p?.n ?? -1, l?.n ?? -1);
  return top + 1;
}

/** Number a site's menu 0, 1, 2… in this order (keys 'page:12', 'link:3'). */
export async function saveMenuOrder(tx: Tx, leagueId: number, teamId: number | null, keys: string[]): Promise<void> {
  for (const [i, k] of keys.entries()) {
    const [kind, raw] = k.split(':');
    const id = Number(raw);
    if (!Number.isInteger(id)) continue;
    if (kind === 'page') await tx.update(sitePages).set({ sortOrder: i }).where(and(pageOfSite(leagueId, teamId), eq(sitePages.id, id), sql`${sitePages.sortOrder} <> ${i}`));
    else if (kind === 'link') await tx.update(siteLinks).set({ sortOrder: i }).where(and(linkOfSite(leagueId, teamId), eq(siteLinks.id, id), sql`${siteLinks.sortOrder} <> ${i}`));
  }
}

/** The addresses already used on a site (but this page's own). */
export async function takenSlugs(tx: Reader, leagueId: number, teamId: number | null, exceptId?: number): Promise<string[]> {
  const rows = await tx.select({ id: sitePages.id, slug: sitePages.slug }).from(sitePages).where(pageOfSite(leagueId, teamId));
  return rows.filter(r => r.id !== exceptId).map(r => r.slug);
}
