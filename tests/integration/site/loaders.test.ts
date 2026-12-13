// The public site's loaders against a real database: what's visible (news, hidden leagues), the
// numbers the about and platform pages show, scoreboards, hosts and the sitemap.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dbAvailable, truncateAll } from '../../helpers/db';

const ok = await dbAvailable();

describe.skipIf(!ok)('site loaders', () => {
  let leagueId = 0;
  let avonId = 0;

  beforeAll(async () => {
    await truncateAll();
    const { db } = await import('@/db');
    const s = await import('@/db/schema');
    const [league] = await db.insert(s.leagues).values({ slug: 'testl', name: 'Test League', abbreviation: 'TL', level: 'Junior A', region: 'Ontario' }).returning();
    await db.insert(s.leagues).values({ slug: 'hiddenl', name: 'Hidden League', abbreviation: 'HL', status: 'hidden' });
    leagueId = league.id;
    const [season] = await db.insert(s.seasons).values({ leagueId, name: '2026–27', isCurrent: true }).returning();
    const [venue] = await db.insert(s.venues).values({ leagueId, name: 'Memorial Arena', city: 'Avon' }).returning();
    const [div] = await db.insert(s.divisions).values({ leagueId, name: 'East' }).returning();
    const [a, b] = await db.insert(s.teams).values([
      { leagueId, slug: 'avon', city: 'Avon', name: 'Aces', abbr: 'AVO', homeVenueId: venue.id },
      { leagueId, slug: 'brant', city: 'Brant', name: 'Bears', abbr: 'BRA' },
    ]).returning();
    avonId = a.id;
    await db.insert(s.seasonTeams).values([
      { seasonId: season.id, teamId: a.id, leagueId, divisionId: div.id },
      { seasonId: season.id, teamId: b.id, leagueId, divisionId: div.id },
    ]);
    const game = { leagueId, seasonId: season.id, homeTeamId: a.id, awayTeamId: b.id };
    await db.insert(s.games).values([
      { ...game, date: '2026-12-01', time: '19:30', status: 'final', homeScore: 3, awayScore: 2, finalType: 'REG' },
      { ...game, date: '2026-12-05', time: '21:00', status: 'scheduled' },
      { ...game, date: '2026-12-05', time: '19:00', status: 'live', homeScore: 1, awayScore: 1, period: 2 },
      { ...game, date: '2026-12-09', time: '19:00', status: 'cancelled' },
    ]);
    await db.insert(s.news).values([
      { leagueId, slug: 'out-now', title: 'Out now', status: 'published', publishedAt: new Date(Date.now() - 60_000) },
      { leagueId, slug: 'draft-story', title: 'Draft', status: 'draft' },
      { leagueId, slug: 'later-story', title: 'Later', status: 'published', publishedAt: new Date(Date.now() + 86_400_000) },
    ]);
    await db.insert(s.leagueDomains).values({ domain: 'testleague.example', leagueId });
  });

  afterAll(async () => {
    const { pool } = await import('@/db');
    await pool.end();
  });

  it('shows only published stories whose time has come', async () => {
    const { hasRecaps, newsList, newsStory } = await import('@/lib/site/news');
    expect((await newsList(leagueId)).map(n => n.slug)).toEqual(['out-now']);
    expect((await newsStory(leagueId, 'draft-story'))?.live).toBe(false);
    expect((await newsStory(leagueId, 'later-story'))?.live).toBe(false);
    expect((await newsStory(leagueId, 'out-now'))?.live).toBe(true);
    expect(await newsStory(leagueId, 'missing')).toBeNull();
    expect(await hasRecaps(leagueId)).toBe(false);
  });

  it('counts the season and finds each rink’s teams', async () => {
    const { aboutData } = await import('@/lib/site/about');
    const { getCurrentSeason } = await import('@/lib/leagues');
    const season = await getCurrentSeason(leagueId);
    const about = await aboutData(leagueId, season!.id);
    expect(about.season).toEqual({ teams: 2, games: 3, played: 1, goals: 5 });
    expect(about.rinks).toHaveLength(1);
    expect(about.rinks[0]).toMatchObject({ name: 'Memorial Arena', city: 'Avon' });
    expect(about.rinks[0].teams.map(t => t.slug)).toEqual(['avon']);
  });

  it('gives the platform each league’s teams, season and live games', async () => {
    const { leagueFacts } = await import('@/lib/site/platform');
    const { liveCounts } = await import('@/lib/site/scores');
    expect((await leagueFacts([leagueId])).get(leagueId)).toEqual({ teams: 2, season: '2026–27' });
    expect((await liveCounts([leagueId])).get(leagueId)).toBe(1);
  });

  it('puts live games first on the scoreboard and leaves cancelled-by-series games out', async () => {
    const { listLeagues } = await import('@/lib/leagues');
    const { datesAcross, platformDay } = await import('@/lib/site/scores');
    const leagues = await listLeagues();
    expect(leagues.map(l => l.slug)).toEqual(['testl']);
    const day = await platformDay(leagues, '2026-12-05');
    expect(day).toHaveLength(1);
    expect(day[0].games.map(g => g.status)).toEqual(['live', 'scheduled']);
    expect(await datesAcross([leagueId])).toEqual(['2026-12-01', '2026-12-05', '2026-12-09']);
  });

  it('keeps hidden leagues out of the API', async () => {
    const { ApiError, apiLeague } = await import('@/lib/site/api');
    expect((await apiLeague('testl')).id).toBe(leagueId);
    await expect(apiLeague('hiddenl')).rejects.toBeInstanceOf(ApiError);
    await expect(apiLeague('../etc')).rejects.toMatchObject({ status: 404 });
  });

  it('finds the league a host shows', async () => {
    const { leagueForHost } = await import('@/lib/site/host');
    expect((await leagueForHost('www.testleague.example'))?.league.id).toBe(leagueId);
    expect((await leagueForHost('testleague.example'))?.origin).toBe('https://testleague.example');
    expect(await leagueForHost('localhost')).toBeNull();
    expect(await leagueForHost('bad host')).toBeNull();
  });

  it('lists the league’s pages, teams, games and visible news in its sitemap', async () => {
    const { getLeagueById } = await import('@/lib/leagues');
    const { leagueSitemap } = await import('@/lib/site/sitemap');
    const urls = (await leagueSitemap((await getLeagueById(leagueId))!, 'https://testleague.example', '')).map(u => u.url);
    expect(urls).toContain('https://testleague.example/');
    expect(urls).toContain('https://testleague.example/teams/avon');
    expect(urls).toContain('https://testleague.example/news/out-now');
    expect(urls.some(u => u.includes('draft-story') || u.includes('later-story'))).toBe(false);
    expect(urls.filter(u => u.includes('/games/'))).toHaveLength(3);
    const onPlatform = (await leagueSitemap((await getLeagueById(leagueId))!, 'https://hw.example', '/testl')).map(u => u.url);
    expect(onPlatform[0]).toBe('https://hw.example/testl');
    expect(onPlatform).toContain(`https://hw.example/testl/teams/avon`);
    expect(avonId).toBeGreaterThan(0);
  });
});
