// The pages and menu links a league (or one of its teams) adds to its website: the rules that need
// no database, shared by the office's forms, the site's menu and the tests. Reading and caching
// them is src/lib/site/pages.ts.
import type { Locale } from '@/db/schema/types';
import { cleanUrl, slugify } from '@/lib/text';

export const PAGE_STATUSES = ['draft', 'published'] as const;
export type PageStatus = (typeof PAGE_STATUSES)[number];
export const isPageStatus = (v: unknown): v is PageStatus => v === 'draft' || v === 'published';

export const PAGE_SLUG_MAX = 80;
const PAGE_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/;

/** What's wrong with a page's address (the part after /p/), or null. */
export function pageSlugProblem(slug: string): string | null {
  if (!slug) return 'Give the page an address.';
  if (!PAGE_SLUG.test(slug)) return 'Use lowercase letters, digits and dashes (not at the start or end), 80 at most.';
  return null;
}

/** The address typed, written the way addresses are ("Code of Conduct" → code-of-conduct), or one made from the title. */
export function pageSlug(typed: string | null | undefined, title: string): { slug: string; typed: boolean } {
  const t = String(typed ?? '').trim();
  return t ? { slug: slugify(t, PAGE_SLUG_MAX), typed: true } : { slug: slugify(title, PAGE_SLUG_MAX), typed: false };
}

/** The first of slug, slug-2, slug-3… that isn't taken. */
export function freeSlug(slug: string, taken: Iterable<string>, max = PAGE_SLUG_MAX): string {
  const used = new Set(taken);
  if (!used.has(slug)) return slug;
  for (let n = 2; ; n++) {
    const end = `-${n}`;
    const s = `${slug.slice(0, max - end.length).replace(/-+$/, '')}${end}`;
    if (!used.has(s)) return s;
  }
}

/**
 * A menu link's address: a whole web address, http or https only ("www.example.ca" gets https://).
 * Null for anything else: a bare word, a javascript: or mailto: link, a path on this site.
 */
export function menuUrl(typed: string | null | undefined): string | null {
  const v = String(typed ?? '').trim();
  if (!v || v.length > 500) return null;
  return cleanUrl(v);
}

/** The French text when the visitor reads French and there is some, else the English. */
export function pick(locale: Locale, en: string, fr: string | null | undefined): string {
  return locale === 'fr' && fr && fr.trim() ? fr.trim() : en;
}

/** What a page shows a visitor in their language, and the language it is in (for lang=""). */
export function pageText(p: { title: string; body: string; titleFr: string | null; bodyFr: string | null }, locale: Locale): { title: string; body: string; lang: Locale } {
  const fr = locale === 'fr' && !!(p.titleFr?.trim() || p.bodyFr?.trim());
  return fr
    ? { title: p.titleFr?.trim() || p.title, body: p.bodyFr?.trim() || p.body, lang: p.bodyFr?.trim() ? 'fr' : 'en' }
    : { title: p.title, body: p.body, lang: 'en' };
}

export interface MenuPage { id: number; slug: string; title: string; titleFr: string | null; sortOrder: number }
export interface MenuLink { id: number; label: string; labelFr: string | null; url: string; sortOrder: number }

export interface MenuEntry {
  /** 'page:12' or 'link:3' */
  key: string;
  kind: 'page' | 'link';
  id: number;
  label: string;
  /** a page's address (/p/<slug> on its site) */
  slug: string | null;
  /** a link's web address */
  url: string | null;
}

const key = (kind: 'page' | 'link', id: number) => `${kind}:${id}`;

/** The site's menu: its pages and links in one order (pages first when two share a place). */
export function menuEntries(pages: MenuPage[], links: MenuLink[], locale: Locale = 'en'): MenuEntry[] {
  const all = [
    ...pages.map(p => ({ kind: 'page' as const, id: p.id, sortOrder: p.sortOrder, label: pick(locale, p.title, p.titleFr), slug: p.slug, url: null })),
    ...links.map(l => ({ kind: 'link' as const, id: l.id, sortOrder: l.sortOrder, label: pick(locale, l.label, l.labelFr), slug: null, url: l.url })),
  ];
  all.sort((a, b) => a.sortOrder - b.sortOrder || (a.kind === b.kind ? a.id - b.id : a.kind === 'page' ? -1 : 1));
  return all.map(e => ({ key: key(e.kind, e.id), kind: e.kind, id: e.id, label: e.label, slug: e.slug, url: e.url }));
}

/** The order after moving one entry a place up or down; null when it can't move that way. */
export function moveEntry<T extends { key: string }>(list: T[], k: string, dir: 'up' | 'down'): T[] | null {
  const i = list.findIndex(e => e.key === k);
  const j = dir === 'up' ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= list.length) return null;
  const out = [...list];
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}
