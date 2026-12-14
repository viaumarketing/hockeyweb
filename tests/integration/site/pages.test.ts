// A league's own pages and menu links against the test database, through the office's server
// actions: only admins and editors write them; a page starts as a draft the public can't see, gets
// an address from its title (or the one typed, if no other page of that website has it), shows in
// the menu once published (in French for a French reader), and a team's website has its own pages
// and links. Links take whole http(s) addresses only; the menu can be reordered; deleting works;
// another league's pages are out of reach; and every save is in the change history.
import { and, eq, isNull } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const signedIn = vi.hoisted(() => ({ viewer: null as unknown }));
// audited() reads the request's address; redirect(), forbidden() and notFound() end a request
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/cache', async orig => ({ ...(await orig<typeof import('next/cache')>()), refresh: () => {} }));
vi.mock('next/navigation', async orig => ({
  ...(await orig<typeof import('next/navigation')>()),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
  forbidden: () => {
    throw new Error('forbidden');
  },
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('@/lib/auth/viewer', async orig => ({
  ...(await orig<typeof import('@/lib/auth/viewer')>()),
  getViewer: async () => signedIn.viewer,
  requireViewer: async () => {
    if (!signedIn.viewer) throw new Error('redirect /login');
    return signedIn.viewer;
  },
}));

const ok = await dbAvailable();

describe.skipIf(!ok)('pages and menu links', async () => {
  const { db } = await import('@/db');
  const S = await import('@/db/schema');
  const { getLeagueById } = await import('@/lib/leagues');
  const P = await import('@/lib/site/pages');
  const A = await import('@/app/office/[league]/pages/actions');
  type Role = 'admin' | 'editor' | 'team' | 'scorekeeper';

  const slug = 'pgl';
  let leagueId = 0;
  let otherLeagueId = 0;
  let hawks = 0;
  let owls = 0;
  let otherTeam = 0;
  const user: Record<'admin' | 'editor' | 'manager' | 'fan', number> = { admin: 0, editor: 0, manager: 0, fan: 0 };

  const form = (v: Record<string, string>) => {
    const fd = new FormData();
    for (const [k, x] of Object.entries(v)) fd.set(k, x);
    return fd;
  };
  /** The address a server action sent the browser to, decoded ('' when it didn't redirect). */
  const redirected = async (p: Promise<unknown>) => decodeURIComponent(String((await p.then(() => null, e => e as Error))?.message ?? '').replace(/\+/g, ' '));
  const signIn = (who: keyof typeof user, role?: Role, teamId: number | null = null) => {
    signedIn.viewer = {
      id: user[who], email: `${who}@example.com`, name: who, platformRole: null, emailVerified: true, twoStepOn: false, impersonatorId: null,
      memberships: role ? [{ leagueId, role, teamId }] : [],
    };
  };
  const league = async () => (await getLeagueById(leagueId))!;
  const pageForm = (v: Partial<Record<'title' | 'slug' | 'body' | 'titleFr' | 'bodyFr' | 'status' | 'menu', string>>) =>
    form({ title: 'Tickets', slug: '', body: 'Tickets are sold at the rink.', status: 'draft', menu: 'on', ...v });
  /** Write a new page; its id (the action sends the browser to the new page's office page). */
  async function newPage(v: Parameters<typeof pageForm>[0], teamId: number | null = null): Promise<number> {
    const to = await redirected(A.savePage(slug, null, teamId, {}, pageForm(v)));
    const m = /\/office\/pgl\/pages\/(\d+)\?/.exec(to);
    if (!m) throw new Error(`no new page: ${to}`);
    return Number(m[1]);
  }
  const menu = async (teamId: number | null = null, locale: 'en' | 'fr' = 'en') =>
    P.siteMenu({ league: await league(), teamId, base: teamId ? '/pgl/sites/hawks' : '/pgl' }, locale);

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(S.leagues).values({ slug, name: 'Pages League', abbreviation: 'PGL', timezone: 'America/Toronto' }).returning();
    leagueId = lg.id;
    const [other] = await db.insert(S.leagues).values({ slug: 'otherl', name: 'Other League', abbreviation: 'OTH', timezone: 'America/Toronto' }).returning();
    otherLeagueId = other.id;
    [{ id: hawks }, { id: owls }] = await db.insert(S.teams).values([
      { leagueId, slug: 'hawks', city: 'Hometown', name: 'Hawks', abbr: 'HAW' },
      { leagueId, slug: 'owls', city: 'Awayville', name: 'Owls', abbr: 'OWL' },
    ]).returning({ id: S.teams.id });
    [{ id: otherTeam }] = await db.insert(S.teams).values({ leagueId: otherLeagueId, slug: 'foxes', city: 'Elsewhere', name: 'Foxes', abbr: 'FOX' }).returning({ id: S.teams.id });
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
      const [u] = await db.insert(S.users).values({ email: `${k}@example.com`, name: k }).returning({ id: S.users.id });
      user[k] = u.id;
    }
  });

  it('lets only the league’s admins and editors write pages and links', async () => {
    signedIn.viewer = null;
    await expect(A.savePage(slug, null, null, {}, pageForm({}))).rejects.toThrow('redirect /login');
    signIn('fan');
    await expect(A.savePage(slug, null, null, {}, pageForm({}))).rejects.toThrow('forbidden');
    signIn('manager', 'team', hawks);
    await expect(A.savePage(slug, null, hawks, {}, pageForm({}))).rejects.toThrow('forbidden');
    await expect(A.addLink(slug, hawks, {}, form({ label: 'Store', url: 'https://shop.example.com' }))).rejects.toThrow('forbidden');
    signIn('fan', 'scorekeeper');
    await expect(A.moveMenuItem(slug, null, 'page:1', 'up')).rejects.toThrow('forbidden');
    expect(await db.select().from(S.sitePages)).toHaveLength(0);
  });

  it('keeps a draft from the public, and publishes it to the menu', async () => {
    signIn('editor', 'editor');
    const to = await redirected(A.savePage(slug, null, null, {}, pageForm({})));
    expect(to).toMatch(/^redirect \/office\/pgl\/pages\/\d+\?ok=Saved as a draft: only the office sees it\.$/);
    const [row] = await db.select().from(S.sitePages).where(eq(S.sitePages.leagueId, leagueId));
    expect(row).toMatchObject({ slug: 'tickets', title: 'Tickets', status: 'draft', menu: true, teamId: null, sortOrder: 0, updatedBy: user.editor });
    expect(await P.publishedPage(leagueId, null, 'tickets')).toBeNull();
    expect(await menu()).toEqual([]);
    // the office's preview sees it
    expect((await P.anyPage(leagueId, null, 'tickets'))?.id).toBe(row.id);

    const r = await A.savePage(slug, row.id, null, {}, pageForm({ status: 'published', titleFr: 'Billets', bodyFr: 'En vente à l’aréna.' }));
    expect(r).toEqual({ ok: true, message: 'Published: the page is on the website now.' });
    expect((await P.publishedPage(leagueId, null, 'tickets'))?.bodyFr).toBe('En vente à l’aréna.');
    expect(await menu()).toEqual([{ key: `page:${row.id}`, label: 'Tickets', href: '/pgl/p/tickets', external: false }]);
    expect((await menu(null, 'fr'))[0].label).toBe('Billets');

    const again = await A.savePage(slug, row.id, null, {}, pageForm({ status: 'published', titleFr: 'Billets', body: 'Tickets are sold at the rink, an hour before.' }));
    expect(again).toEqual({ ok: true, message: 'Saved: the website shows the changes now.' });
    expect((await P.publishedPage(leagueId, null, 'tickets'))?.body).toBe('Tickets are sold at the rink, an hour before.');
    // the French text was emptied in the form: gone
    expect((await P.publishedPage(leagueId, null, 'tickets'))?.bodyFr).toBeNull();
  });

  it('gives every page of a website its own address', async () => {
    signIn('admin', 'admin');
    // the same title: the next free address
    const second = await newPage({ title: 'Tickets', status: 'published' });
    expect((await db.select().from(S.sitePages).where(eq(S.sitePages.id, second)))[0].slug).toBe('tickets-2');
    // typed: written the way addresses are, and refused when another page has it
    const taken = await A.savePage(slug, second, null, {}, pageForm({ slug: 'Tickets', status: 'published' }));
    expect(taken.ok).toBe(false);
    expect(taken.fieldErrors?.slug).toBe('Another page on this website uses the address “tickets”. Choose another one.');
    const renamed = await A.savePage(slug, second, null, {}, pageForm({ title: 'Season passes', slug: 'Season Passes', status: 'published' }));
    expect(renamed.ok).toBe(true);
    expect((await db.select().from(S.sitePages).where(eq(S.sitePages.id, second)))[0].slug).toBe('season-passes');
    // left empty, the address stays (links to it keep working)
    await A.savePage(slug, second, null, {}, pageForm({ title: 'Passes for the season', status: 'published' }));
    expect((await db.select().from(S.sitePages).where(eq(S.sitePages.id, second)))[0].slug).toBe('season-passes');
    // a title is needed
    const untitled = await A.savePage(slug, null, null, {}, pageForm({ title: '' }));
    expect(untitled.ok).toBe(false);
    expect(untitled.fieldErrors?.title).toBeTruthy();
    // a team's website can use an address the league's site uses
    const teamPage = await newPage({ title: 'Tickets', status: 'published' }, hawks);
    expect((await db.select().from(S.sitePages).where(eq(S.sitePages.id, teamPage)))[0]).toMatchObject({ slug: 'tickets', teamId: hawks });
  });

  it('keeps a team’s website’s pages and links on that website', async () => {
    signIn('editor', 'editor');
    const [teamPage] = await db.select().from(S.sitePages).where(and(eq(S.sitePages.leagueId, leagueId), eq(S.sitePages.teamId, hawks)));
    expect(await menu(null)).not.toContainEqual(expect.objectContaining({ key: `page:${teamPage.id}` }));
    expect(await menu(hawks)).toEqual([{ key: `page:${teamPage.id}`, label: 'Tickets', href: '/pgl/sites/hawks/p/tickets', external: false }]);
    expect(await P.publishedPage(leagueId, owls, 'tickets')).toBeNull();
    // a page stays on its website, whatever the form says
    await A.savePage(slug, teamPage.id, owls, {}, pageForm({ status: 'published' }));
    expect((await db.select().from(S.sitePages).where(eq(S.sitePages.id, teamPage.id)))[0].teamId).toBe(hawks);
    // another league's team has no website here
    const r = await A.savePage(slug, null, otherTeam, {}, pageForm({ title: 'Roster' }));
    expect(r).toMatchObject({ ok: false, error: 'That team is no longer in the league.' });
    expect(await A.addLink(slug, otherTeam, {}, form({ label: 'Store', url: 'https://shop.example.com' }))).toMatchObject({ ok: false, error: 'That team is no longer in the league.' });
    const added = await A.addLink(slug, hawks, {}, form({ label: 'Hawks store', url: 'https://hawks.example.com/store' }));
    expect(added).toEqual({ ok: true, message: 'Added “Hawks store” to the menu.' });
    expect((await menu(hawks)).map(m => m.label)).toEqual(['Tickets', 'Hawks store']);
    expect((await menu(null)).map(m => m.label)).not.toContain('Hawks store');
  });

  it('takes whole web addresses for links, and orders the menu', async () => {
    signIn('editor', 'editor');
    for (const url of ['javascript:alert(1)', 'shop', '/p/tickets', 'mailto:office@example.com']) {
      const r = await A.addLink(slug, null, {}, form({ label: 'Store', url }));
      expect(r.ok, url).toBe(false);
      expect(r.fieldErrors?.url).toBe('Enter a whole web address that starts with https:// (or http://), like https://tickets.example.com.');
    }
    expect((await A.addLink(slug, null, {}, form({ label: '', url: 'https://shop.example.com' }))).fieldErrors?.label).toBeTruthy();
    expect(await A.addLink(slug, null, {}, form({ label: 'Store', labelFr: 'Boutique', url: 'www.shop.example.com' }))).toEqual({ ok: true, message: 'Added “Store” to the menu.' });
    const [link] = await db.select().from(S.siteLinks).where(and(eq(S.siteLinks.leagueId, leagueId), eq(S.siteLinks.label, 'Store')));
    expect(link.url).toBe('https://www.shop.example.com/');

    // the league's menu: Tickets, Season passes (the second page), then the link at the end
    const m = await menu();
    expect(m.map(e => e.label)).toEqual(['Tickets', 'Passes for the season', 'Store']);
    expect(m[2]).toMatchObject({ href: 'https://www.shop.example.com/', external: true });
    expect((await menu(null, 'fr')).map(e => e.label)).toEqual(['Billets', 'Passes for the season', 'Boutique']);

    await A.moveMenuItem(slug, null, `link:${link.id}`, 'up');
    await A.moveMenuItem(slug, null, `link:${link.id}`, 'up');
    expect((await menu()).map(e => e.label)).toEqual(['Store', 'Tickets', 'Passes for the season']);
    // the first can't go higher
    await A.moveMenuItem(slug, null, `link:${link.id}`, 'up');
    expect((await menu()).map(e => e.label)).toEqual(['Store', 'Tickets', 'Passes for the season']);

    // out of the menu, still on the site
    const [tickets] = await db.select().from(S.sitePages).where(and(eq(S.sitePages.leagueId, leagueId), isNull(S.sitePages.teamId), eq(S.sitePages.slug, 'tickets')));
    await A.savePage(slug, tickets.id, null, {}, pageForm({ status: 'published', titleFr: 'Billets', menu: '' }));
    expect((await menu()).map(e => e.label)).toEqual(['Store', 'Passes for the season']);
    expect(await P.publishedPage(leagueId, null, 'tickets')).not.toBeNull();

    const saved = await A.saveLink(slug, link.id, {}, form({ label: 'Gear shop', url: 'https://gear.example.com' }));
    expect(saved).toEqual({ ok: true, message: 'Link saved.' });
    expect((await menu())[0]).toMatchObject({ label: 'Gear shop', href: 'https://gear.example.com/' });
    expect((await A.saveLink(slug, link.id, {}, form({ label: 'Gear shop', url: 'gear' }))).ok).toBe(false);
  });

  it('deletes pages and links, and keeps out of other leagues’', async () => {
    signIn('admin', 'admin');
    const [theirs] = await db.insert(S.sitePages).values({ leagueId: otherLeagueId, slug: 'rules', title: 'Rules', status: 'published' }).returning();
    const [theirLink] = await db.insert(S.siteLinks).values({ leagueId: otherLeagueId, label: 'Theirs', url: 'https://other.example.com/' }).returning();
    expect(await A.savePage(slug, theirs.id, null, {}, pageForm({ title: 'Ours now', status: 'published' }))).toMatchObject({ ok: false, error: 'This page was deleted.' });
    expect(await redirected(A.deletePage(slug, theirs.id))).toBe('redirect /office/pgl/pages?err=That page was already deleted.');
    expect(await A.saveLink(slug, theirLink.id, {}, form({ label: 'Ours', url: 'https://ours.example.com' }))).toMatchObject({ ok: false, error: 'This link was deleted.' });
    expect(await redirected(A.deleteLink(slug, theirLink.id))).toBe('redirect /office/pgl/pages?err=That link was already deleted.');
    expect((await db.select().from(S.sitePages).where(eq(S.sitePages.id, theirs.id)))[0].title).toBe('Rules');
    expect(await db.select().from(S.siteLinks).where(eq(S.siteLinks.id, theirLink.id))).toHaveLength(1);

    const [teamLink] = await db.select().from(S.siteLinks).where(eq(S.siteLinks.teamId, hawks));
    expect(await redirected(A.deleteLink(slug, teamLink.id))).toBe(`redirect /office/pgl/pages?site=${hawks}&ok=Took “Hawks store” off the menu.`);
    const [teamPage] = await db.select().from(S.sitePages).where(eq(S.sitePages.teamId, hawks));
    expect(await redirected(A.deletePage(slug, teamPage.id))).toBe(`redirect /office/pgl/pages?site=${hawks}&ok=Deleted the page “Tickets”.`);
    expect(await menu(hawks)).toEqual([]);
    expect(await P.publishedPage(leagueId, hawks, 'tickets')).toBeNull();
  });

  it('records every save in the change history, with who made it', async () => {
    const log = await db.select().from(S.auditLog).where(and(eq(S.auditLog.leagueId, leagueId), eq(S.auditLog.tableName, 'site_pages')));
    expect(log.some(l => l.op === 'insert' && l.userId === user.editor)).toBe(true);
    expect(log.some(l => l.op === 'update' && l.userId === user.admin)).toBe(true);
    expect(log.some(l => l.op === 'delete' && l.userId === user.admin)).toBe(true);
    const links = await db.select().from(S.auditLog).where(and(eq(S.auditLog.leagueId, leagueId), eq(S.auditLog.tableName, 'site_links')));
    expect(links.map(l => l.op).sort()).toEqual(expect.arrayContaining(['delete', 'insert', 'update']));
  });
});
