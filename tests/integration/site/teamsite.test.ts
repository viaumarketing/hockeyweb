// Team websites against a real database: finding the team's site from its address, every team's
// addresses, and team managers keeping their own team's sponsors (never the league's or another
// team's).
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

// what proxy.ts would have told the page; actorFor() reads the address too
const request = new Headers();
vi.mock('next/headers', () => ({ headers: async () => request, cookies: async () => ({ get: () => undefined }) }));

const ok = await dbAvailable();

function form(values: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(values)) fd.set(k, v);
  return fd;
}

describe.skipIf(!ok)('team sites', async () => {
  const { db } = await import('@/db');
  const schema = await import('@/db/schema');
  const { getLeagueById, resolveSite } = await import('@/lib/leagues');
  const ts = await import('@/lib/office/team-sponsors');
  const { teamSiteUrls, teamSponsors } = await import('@/lib/site/teamsite');
  type Office = import('@/lib/office/context').Office;

  let leagueId = 0;
  let stallions = 0;
  let bears = 0;
  let elsewhere = 0;
  let leagueSponsor = 0;
  let manager: Office;
  let admin: Office;

  const as = (kind: string | null, host: string | null = null) => {
    request.delete('x-hw-site');
    request.delete('x-hw-site-host');
    if (kind) request.set('x-hw-site', kind);
    if (host) request.set('x-hw-site-host', host);
  };

  beforeAll(async () => {
    await truncateAll();
    const [lg] = await db.insert(schema.leagues).values({ slug: 'tjhl', name: 'Test Junior League', abbreviation: 'TJHL' }).returning();
    const [other] = await db.insert(schema.leagues).values({ slug: 'other', name: 'Other League', abbreviation: 'OL' }).returning();
    leagueId = lg.id;
    const [a, b] = await db.insert(schema.teams).values([
      { leagueId, slug: 'stallions', city: 'Avon', name: 'Stallions', abbr: 'AVS' },
      { leagueId, slug: 'bears', city: 'Brant', name: 'Bears', abbr: 'BRB' },
    ]).returning();
    stallions = a.id;
    bears = b.id;
    const [x] = await db.insert(schema.teams).values({ leagueId: other.id, slug: 'stallions', city: 'Xeno', name: 'Stallions', abbr: 'XS' }).returning();
    elsewhere = x.id;
    await db.insert(schema.leagueDomains).values({ domain: 'bearshockey.example', leagueId, teamId: bears });
    const [ls] = await db.insert(schema.sponsors).values({ leagueId, name: 'League Partner', sortOrder: 0 }).returning();
    leagueSponsor = ls.id;
    const [u] = await db.insert(schema.users).values({ email: 'manager@example.com', name: 'Team Manager' }).returning();
    const league = (await getLeagueById(leagueId))!;
    const viewer = { id: u.id, email: 'manager@example.com', name: 'Team Manager', platformRole: null, emailVerified: true, twoStepOn: false, memberships: [], impersonatorId: null };
    manager = { league, viewer, base: '/office/tjhl', isAdmin: false, isScorekeeper: false, isEditor: false, teamIds: [stallions], role: 'team', roleName: 'Team manager' };
    admin = { ...manager, isAdmin: true, isScorekeeper: true, isEditor: true, teamIds: [], role: 'admin', roleName: 'League admin' };
  });

  it('finds a team’s site from its path and its subdomain', async () => {
    as('team-path', 'sportnex.example');
    expect(await resolveSite('stallions--tjhl')).toMatchObject({ mode: 'path', base: '/tjhl/sites/stallions', teamId: stallions, host: null });
    as('team-sub', 'stallions--tjhl.sportnex.example');
    expect(await resolveSite('stallions--tjhl')).toMatchObject({ mode: 'sub', base: '', teamId: stallions, host: 'stallions--tjhl.sportnex.example' });
  });

  it('finds no site for a team the league doesn’t have, or without the proxy’s word', async () => {
    as('team-path');
    expect(await resolveSite('nobody--tjhl')).toBeNull();
    expect(await resolveSite('stallions--nowhere')).toBeNull();
    as(null);
    expect(await resolveSite('stallions--tjhl')).toBeNull();
    expect(await resolveSite('tjhl')).toMatchObject({ mode: 'path', base: '/tjhl', teamId: null });
  });

  it('gives every team an address, its own domain first', async () => {
    const urls = await teamSiteUrls({ id: leagueId, slug: 'tjhl' });
    expect(urls.get(stallions)?.path).toMatch(/\/tjhl\/sites\/stallions$/);
    expect(urls.get(stallions)?.domain).toBeNull();
    expect(urls.get(bears)?.url).toBe('https://bearshockey.example');
  });

  it('knows a team’s subdomain and domain for its sitemap', async () => {
    const { leagueForHost } = await import('@/lib/site/host');
    const { teamSitemap } = await import('@/lib/site/sitemap');
    const saved = process.env.BASE_DOMAIN;
    process.env.BASE_DOMAIN = 'sportnex.example';
    try {
      expect(await leagueForHost('stallions--tjhl.sportnex.example')).toMatchObject({ teamId: stallions, origin: 'https://stallions--tjhl.sportnex.example' });
      expect(await leagueForHost('nobody--tjhl.sportnex.example')).toBeNull();
      expect(await leagueForHost('tjhl.sportnex.example')).toMatchObject({ teamId: null });
    } finally {
      if (saved == null) delete process.env.BASE_DOMAIN;
      else process.env.BASE_DOMAIN = saved;
    }
    expect((await leagueForHost('bearshockey.example'))?.teamId).toBe(bears);
    const map = await teamSitemap((await getLeagueById(leagueId))!, bears, 'https://bearshockey.example');
    expect(map.map(m => m.url)).toEqual(expect.arrayContaining(['https://bearshockey.example', 'https://bearshockey.example/roster', 'https://bearshockey.example/about']));
  });

  it('lets a manager add, reorder, hide and delete their own team’s sponsors', async () => {
    expect(await ts.saveTeamSponsor(manager, stallions, null, form({ name: 'Acme Hardware', url: 'acme.example' }))).toMatchObject({ ok: true });
    expect(await ts.saveTeamSponsor(manager, stallions, null, form({ name: 'Bob’s Diner', tier: 'Gold' }))).toMatchObject({ ok: true });
    let list = await ts.teamSponsorList(manager, stallions);
    expect(list.map(s => [s.name, s.teamId, s.sortOrder])).toEqual([['Acme Hardware', stallions, 0], ['Bob’s Diner', stallions, 1]]);
    expect(list[0].url).toBe('https://acme.example/');

    expect(await ts.moveTeamSponsor(manager, stallions, list[1].id, 'up')).toBe(true);
    expect((await ts.teamSponsorList(manager, stallions)).map(s => s.name)).toEqual(['Bob’s Diner', 'Acme Hardware']);

    // hidden sponsors leave the team's site
    expect(await ts.saveTeamSponsor(manager, stallions, list[0].id, form({ name: 'Acme Hardware' }))).toMatchObject({ ok: true });
    expect((await teamSponsors(leagueId, stallions)).map(s => s.name)).toEqual(['Bob’s Diner']);

    expect(await ts.deleteTeamSponsor(manager, stallions, list[1].id)).toEqual({ ok: 'Deleted Bob’s Diner.' });
    list = await ts.teamSponsorList(manager, stallions);
    expect(list.map(s => s.name)).toEqual(['Acme Hardware']);
  });

  it('keeps a manager to their own team', async () => {
    const r = await ts.saveTeamSponsor(manager, bears, null, form({ name: 'Sneaky' }));
    expect(r.ok).toBe(false);
    // the league's sponsor can't be reached through a team, even one the manager has
    expect(await ts.saveTeamSponsor(manager, stallions, leagueSponsor, form({ name: 'Taken over' }))).toMatchObject({ ok: false, error: 'This sponsor was deleted.' });
    expect(await ts.deleteTeamSponsor(manager, stallions, leagueSponsor)).toHaveProperty('err');
    const [ls] = await db.select().from(schema.sponsors).where(eq(schema.sponsors.id, leagueSponsor));
    expect(ls).toMatchObject({ name: 'League Partner', teamId: null });
    // and the media library is the league office's
    expect(await ts.saveTeamSponsor(manager, stallions, null, form({ name: 'Logo', libraryKey: 'leagues/1/x.png' }))).toMatchObject({ ok: false });
    expect(await db.select().from(schema.sponsors).where(and(eq(schema.sponsors.leagueId, leagueId), eq(schema.sponsors.teamId, bears)))).toEqual([]);
  });

  it('lets the league office edit any of its teams, but not another league’s', async () => {
    expect(await ts.saveTeamSponsor(admin, bears, null, form({ name: 'Brant Motors' }))).toMatchObject({ ok: true });
    expect((await ts.saveTeamSponsor(admin, elsewhere, null, form({ name: 'Elsewhere' }))).ok).toBe(false);
    expect(await ts.mayEditTeamSponsors(admin, elsewhere)).toBe(false);
  });
});
