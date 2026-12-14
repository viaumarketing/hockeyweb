'use server';
// Pages and menu links for the league's website and each team's website: write a page (with its
// French version), publish it or keep it a draft, put it in the menu, add links to other websites,
// and order the menu. Admins and editors.
import { and, eq } from 'drizzle-orm';
import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { db } from '@/db';
import { siteLinks, sitePages, teams } from '@/db/schema';
import { invalidateLeague } from '@/lib/cache';
import { f, parseForm, withFlash, type FormState } from '@/lib/forms';
import { audited, contentOffice, idOf, type Office } from '@/lib/people/context';
import { multiline, refuse } from '@/lib/people/forms';
import { freeSlug, menuUrl, moveEntry, pageSlug, pageSlugProblem } from '@/lib/site/page-rules';
import { nextMenuPlace, officeMenu, saveMenuOrder, takenSlugs } from '@/lib/site/pages';

/** The list of a site's pages: ?site=<team id> for a team's site. */
const listPath = (o: Office, teamId: number | null) => `${o.base}/pages${teamId ? `?site=${teamId}` : ''}`;

/** The team of a team's site, if it is one of the league's (null: the league's own site). */
async function siteTeamId(o: Office, teamId: number | null | undefined): Promise<number | null | false> {
  if (!teamId) return null;
  const id = idOf(teamId);
  if (!id) return false;
  const [t] = await db.select({ id: teams.id }).from(teams).where(and(eq(teams.id, id), eq(teams.leagueId, o.league.id))).limit(1);
  return t ? t.id : false;
}

const pageSchema = z.object({
  title: f.required('A title', 120),
  slug: f.optional(120),
  body: f.optional(100_000).transform(multiline),
  titleFr: f.optional(120),
  bodyFr: f.optional(100_000).transform(multiline),
  status: z.enum(['draft', 'published'], { message: 'Choose draft or published' }),
  menu: f.bool(),
});

export async function savePage(slug: string, pageId: number | null, teamIdIn: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await contentOffice(slug);
  const leagueId = o.league.id;
  const id = pageId ? idOf(pageId) : null;
  const [existing] = id ? await db.select().from(sitePages).where(and(eq(sitePages.id, id), eq(sitePages.leagueId, leagueId))).limit(1) : [];
  if (pageId && !existing) return refuse(fd, 'This page was deleted.');
  // a page stays on the site it was written for
  const teamId = existing ? existing.teamId : await siteTeamId(o, teamIdIn);
  if (teamId === false) return refuse(fd, 'That team is no longer in the league.');

  const p = parseForm(pageSchema, fd);
  if (!p.ok) return p.state;
  const d = p.data;
  const taken = await takenSlugs(db, leagueId, teamId, existing?.id);
  let address: string;
  if (d.slug) {
    address = pageSlug(d.slug, d.title).slug;
    const problem = pageSlugProblem(address);
    if (problem) return refuse(fd, problem, 'slug');
    if (taken.includes(address)) return refuse(fd, `Another page on this website uses the address “${address}”. Choose another one.`, 'slug');
  } else {
    // left empty: the page keeps its address (links to it keep working), a new one gets the title's
    address = existing ? existing.slug : freeSlug(pageSlug(null, d.title).slug, taken);
  }

  const values = {
    title: d.title, slug: address, body: d.body ?? '', titleFr: d.titleFr, bodyFr: d.bodyFr,
    status: d.status, menu: d.menu, updatedBy: o.viewer.id,
  };
  let saved: { id: number };
  try {
    saved = await audited(o, existing ? `pages/${existing.id}` : 'pages', async tx => {
      if (existing) {
        const [row] = await tx.update(sitePages).set(values).where(and(eq(sitePages.id, existing.id), eq(sitePages.leagueId, leagueId))).returning({ id: sitePages.id });
        return row;
      }
      const sortOrder = await nextMenuPlace(tx, leagueId, teamId);
      const [row] = await tx.insert(sitePages).values({ ...values, leagueId, teamId, sortOrder }).returning({ id: sitePages.id });
      return row;
    });
  } catch (e) {
    if ((e as { code?: string })?.code === '23505') return refuse(fd, 'Another page took that address a moment ago. Choose another one.', 'slug');
    throw e;
  }
  invalidateLeague(leagueId);
  const message = d.status === 'draft'
    ? 'Saved as a draft: only the office sees it.'
    : existing?.status === 'published' ? 'Saved: the website shows the changes now.' : 'Published: the page is on the website now.';
  if (!existing) redirect(withFlash(`${o.base}/pages/${saved.id}`, { ok: message }));
  refresh();
  return { ok: true, message };
}

export async function deletePage(slug: string, pageId: number): Promise<void> {
  const o = await contentOffice(slug);
  const id = idOf(pageId);
  const [pg] = id ? await db.select({ id: sitePages.id, title: sitePages.title, teamId: sitePages.teamId }).from(sitePages)
    .where(and(eq(sitePages.id, id), eq(sitePages.leagueId, o.league.id))).limit(1) : [];
  if (!pg) redirect(withFlash(`${o.base}/pages`, { err: 'That page was already deleted.' }));
  await audited(o, `pages/${pg.id}`, tx => tx.delete(sitePages).where(and(eq(sitePages.id, pg.id), eq(sitePages.leagueId, o.league.id))));
  invalidateLeague(o.league.id);
  redirect(withFlash(listPath(o, pg.teamId), { ok: `Deleted the page “${pg.title}”.` }));
}

const linkSchema = z.object({
  label: f.required('A label', 60),
  labelFr: f.optional(60),
  url: f.required('A web address', 500),
});

/** A link's label and address from its form, or the answer refusing it. */
function readLink(fd: FormData): { ok: true; label: string; labelFr: string | null; url: string } | { ok: false; state: FormState } {
  const p = parseForm(linkSchema, fd);
  if (!p.ok) return p;
  const url = menuUrl(p.data.url);
  if (!url) return { ok: false, state: refuse(fd, 'Enter a whole web address that starts with https:// (or http://), like https://tickets.example.com.', 'url') };
  return { ok: true, label: p.data.label, labelFr: p.data.labelFr, url };
}

export async function addLink(slug: string, teamIdIn: number | null, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await contentOffice(slug);
  const teamId = await siteTeamId(o, teamIdIn);
  if (teamId === false) return refuse(fd, 'That team is no longer in the league.');
  const r = readLink(fd);
  if (!r.ok) return r.state;
  await audited(o, 'pages/links', async tx => {
    const sortOrder = await nextMenuPlace(tx, o.league.id, teamId);
    await tx.insert(siteLinks).values({ leagueId: o.league.id, teamId, label: r.label, labelFr: r.labelFr, url: r.url, sortOrder });
  });
  invalidateLeague(o.league.id);
  refresh();
  return { ok: true, message: `Added “${r.label}” to the menu.` };
}

export async function saveLink(slug: string, linkId: number, _prev: FormState, fd: FormData): Promise<FormState> {
  const o = await contentOffice(slug);
  const id = idOf(linkId);
  const r = readLink(fd);
  if (!r.ok) return r.state;
  const done = id ? await audited(o, `pages/links/${id}`, tx => tx.update(siteLinks).set({ label: r.label, labelFr: r.labelFr, url: r.url })
    .where(and(eq(siteLinks.id, id), eq(siteLinks.leagueId, o.league.id))).returning({ id: siteLinks.id })) : [];
  if (!done.length) return refuse(fd, 'This link was deleted.');
  invalidateLeague(o.league.id);
  refresh();
  return { ok: true, message: 'Link saved.' };
}

export async function deleteLink(slug: string, linkId: number): Promise<void> {
  const o = await contentOffice(slug);
  const id = idOf(linkId);
  const [l] = id ? await db.select({ id: siteLinks.id, label: siteLinks.label, teamId: siteLinks.teamId }).from(siteLinks)
    .where(and(eq(siteLinks.id, id), eq(siteLinks.leagueId, o.league.id))).limit(1) : [];
  if (!l) redirect(withFlash(`${o.base}/pages`, { err: 'That link was already deleted.' }));
  await audited(o, `pages/links/${l.id}`, tx => tx.delete(siteLinks).where(and(eq(siteLinks.id, l.id), eq(siteLinks.leagueId, o.league.id))));
  invalidateLeague(o.league.id);
  redirect(withFlash(listPath(o, l.teamId), { ok: `Took “${l.label}” off the menu.` }));
}

/** Move a page or link of a site's menu a place up or down. */
export async function moveMenuItem(slug: string, teamIdIn: number | null, key: string, dir: 'up' | 'down'): Promise<void> {
  const o = await contentOffice(slug);
  const teamId = await siteTeamId(o, teamIdIn);
  if (teamId === false) redirect(withFlash(`${o.base}/pages`, { err: 'That team is no longer in the league.' }));
  if (dir !== 'up' && dir !== 'down') return;
  await audited(o, 'pages/menu', async tx => {
    const order = moveEntry(await officeMenu(o.league.id, teamId, tx), String(key), dir);
    if (order) await saveMenuOrder(tx, o.league.id, teamId, order.map(e => e.key));
  });
  invalidateLeague(o.league.id);
  refresh();
}
