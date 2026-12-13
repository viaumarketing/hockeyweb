import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it } from 'vitest';
import { slugProblem } from '@/lib/leagues';
import { teamKeySplits, teamSiteAddresses, teamSiteKey, teamSitePath, teamSubdomain, teamSubdomainLabel } from '@/lib/leagues/team-hosts';
import { divisionMatches, embedLimit, embedPath, iframeSnippet, leaderCats, scheduleShow, showHeader } from '@/lib/site/embed';
import { heightValue, nextSort, sortByColumn } from '@/lib/site/table-sort';
import { proxy } from '@/proxy';

describe('team site addresses', () => {
  it('joins the team and the league with a double dash, and reads it back', () => {
    expect(teamSiteKey('tjhl', 'stallions')).toBe('stallions--tjhl');
    expect(teamKeySplits('stallions--tjhl')).toEqual([{ league: 'tjhl', team: 'stallions' }]);
    expect(teamKeySplits('STALLIONS--TJHL')).toEqual([{ league: 'tjhl', team: 'stallions' }]);
  });
  it('tries the last double dash first, then earlier ones', () => {
    expect(teamKeySplits('red--wings--tjhl')).toEqual([
      { league: 'tjhl', team: 'red--wings' },
      { league: 'wings--tjhl', team: 'red' },
    ]);
  });
  it('reads nothing from keys that are not a team site', () => {
    expect(teamKeySplits('tjhl')).toEqual([]);
    expect(teamKeySplits('--tjhl')).toEqual([]);
    expect(teamKeySplits('a---b')).toEqual([]);
    expect(teamKeySplits('~stallions.ca')).toEqual([]);
    expect(teamKeySplits('x'.repeat(200))).toEqual([]);
  });
  it('gives a subdomain only when it fits in one DNS label', () => {
    expect(teamSubdomain('tjhl', 'stallions', 'sportnex.app')).toBe('stallions--tjhl.sportnex.app');
    expect(teamSubdomain('tjhl', 'stallions', null)).toBeNull();
    expect(teamSubdomainLabel('l'.repeat(40), 't'.repeat(21))).toHaveLength(63);
    expect(teamSubdomainLabel('l'.repeat(40), 't'.repeat(22))).toBeNull();
  });
  it('links to the team domain first, then the subdomain, then the platform path', () => {
    const o = { leagueSlug: 'tjhl', teamSlug: 'stallions', appUrl: 'https://sportnex.app/' };
    expect(teamSitePath('tjhl', 'stallions')).toBe('/tjhl/sites/stallions');
    expect(teamSiteAddresses(o)).toEqual({ url: 'https://sportnex.app/tjhl/sites/stallions', path: 'https://sportnex.app/tjhl/sites/stallions', subdomain: null, domain: null });
    expect(teamSiteAddresses({ ...o, baseDomain: 'sportnex.app' }).url).toBe('https://stallions--tjhl.sportnex.app');
    expect(teamSiteAddresses({ ...o, baseDomain: 'sportnex.app', domain: 'stallionshockey.ca' }).url).toBe('https://stallionshockey.ca');
  });
  it('keeps double dashes out of league slugs, so a team subdomain is never a league one', () => {
    expect(slugProblem('tjhl')).toBeNull();
    expect(slugProblem('north-east')).toBeNull();
    expect(slugProblem('north--east')).toMatch(/double dash/);
  });
});

describe('proxy and team sites', () => {
  const saved = { BASE_DOMAIN: process.env.BASE_DOMAIN, APP_URL: process.env.APP_URL };
  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
  });
  const run = (url: string, headers: Record<string, string> = {}) => {
    const res = proxy(new NextRequest(url, { headers }));
    const rewrite = res.headers.get('x-middleware-rewrite');
    return {
      path: rewrite ? new URL(rewrite).pathname : null,
      site: res.headers.get('x-middleware-request-x-hw-site'),
      status: res.status,
      location: res.headers.get('location'),
    };
  };

  it('rewrites a team path on the platform to the team site segment', () => {
    process.env.APP_URL = 'https://sportnex.app';
    expect(run('https://sportnex.app/tjhl/sites/stallions')).toMatchObject({ path: '/stallions--tjhl', site: 'team-path' });
    expect(run('https://sportnex.app/tjhl/sites/stallions/roster')).toMatchObject({ path: '/stallions--tjhl/roster', site: 'team-path' });
  });
  it('leaves league pages and platform pages alone', () => {
    process.env.APP_URL = 'https://sportnex.app';
    expect(run('https://sportnex.app/tjhl/standings').path).toBeNull();
    // the office of a league whose slug is "sites" is not a team site
    expect(run('https://sportnex.app/office/sites/teams').path).toBeNull();
    expect(run('https://sportnex.app/embed/sites/standings').path).toBeNull();
  });
  it('tells a team subdomain from a league subdomain', () => {
    process.env.APP_URL = 'https://sportnex.app';
    process.env.BASE_DOMAIN = 'sportnex.app';
    expect(run('https://stallions--tjhl.sportnex.app/roster', { host: 'stallions--tjhl.sportnex.app' })).toMatchObject({ path: '/stallions--tjhl/roster', site: 'team-sub' });
    expect(run('https://tjhl.sportnex.app/standings', { host: 'tjhl.sportnex.app' })).toMatchObject({ path: '/tjhl/standings', site: 'sub' });
  });
  it('drops a site header sent by the visitor', () => {
    process.env.APP_URL = 'https://sportnex.app';
    expect(run('https://sportnex.app/tjhl', { 'x-hw-site': 'team-path' }).site).toBeNull();
  });
});

describe('sorting tables in the browser', () => {
  const rows = [
    { id: 'a', values: [3, 'Côté', null] },
    { id: 'b', values: [10, 'adams', 5] },
    { id: 'c', values: [3, 'Brown', 2] },
  ];
  const ids = (r: { id: string }[]) => r.map(x => x.id).join('');
  it('sorts numbers by size and text alphabetically, keeping ties in order', () => {
    expect(ids(sortByColumn(rows, 0, 'desc'))).toBe('bac');
    expect(ids(sortByColumn(rows, 0, 'asc'))).toBe('acb');
    expect(ids(sortByColumn(rows, 1, 'asc'))).toBe('bca');
  });
  it('puts empty values last in both directions', () => {
    expect(ids(sortByColumn(rows, 2, 'desc'))).toBe('bca');
    expect(ids(sortByColumn(rows, 2, 'asc'))).toBe('cba');
  });
  it('turns the order round on a second click and goes back on a third', () => {
    const one = nextSort(null, 2, 'desc');
    expect(one).toEqual({ col: 2, dir: 'desc' });
    const two = nextSort(one, 2, 'desc');
    expect(two).toEqual({ col: 2, dir: 'asc' });
    expect(nextSort(two, 2, 'desc')).toBeNull();
    expect(nextSort(two, 3, 'asc')).toEqual({ col: 3, dir: 'asc' });
  });
  it('reads heights in feet and inches or centimetres', () => {
    expect(heightValue('6\'1"')).toBe(185);
    expect(heightValue('6-1')).toBe(185);
    expect(heightValue('185 cm')).toBe(185);
    expect(heightValue('1.85 m')).toBe(185);
    expect(heightValue('tall')).toBeNull();
    expect(heightValue(null)).toBeNull();
  });
});

describe('widget options', () => {
  it('reads counts within bounds', () => {
    expect(embedLimit(undefined, 8, 30)).toBe(8);
    expect(embedLimit('12', 8, 30)).toBe(12);
    expect(embedLimit('99', 8, 30)).toBe(30);
    expect(embedLimit('0', 8, 30)).toBe(1);
    expect(embedLimit('ten', 8, 30)).toBe(8);
  });
  it('keeps known leader categories, in the order asked, or the default three', () => {
    expect(leaderCats('gaa,points,bogus,gaa')).toEqual(['gaa', 'points']);
    expect(leaderCats('')).toEqual(['points', 'goals', 'gaa']);
    expect(scheduleShow('results')).toBe('results');
    expect(scheduleShow('everything')).toBe('both');
  });
  it('shows the league’s name on the scoreboard and standings unless told otherwise', () => {
    expect(showHeader('standings', undefined)).toBe(true);
    expect(showHeader('standings', '0')).toBe(false);
    expect(showHeader('news', undefined)).toBe(false);
    expect(showHeader('news', '1')).toBe(true);
  });
  it('matches a division by id or the start of its name', () => {
    expect(divisionMatches({ id: 4, name: 'North Division' }, 'north')).toBe(true);
    expect(divisionMatches({ id: 4, name: 'North Division' }, '4')).toBe(true);
    expect(divisionMatches({ id: 4, name: 'North Division' }, 'south')).toBe(false);
  });
  it('writes the widget address and the code to paste', () => {
    expect(embedPath('tjhl', 'schedule', { team: 'stallions', limit: null, compact: false, header: true })).toBe('/embed/tjhl/schedule?team=stallions&header=1');
    expect(embedPath('tjhl', 'news')).toBe('/embed/tjhl/news');
    const code = iframeSnippet('https://sportnex.app/embed/tjhl/news?team=a&limit=4', 'Junior "A" news', 400);
    expect(code).toContain('src="https://sportnex.app/embed/tjhl/news?team=a&amp;limit=4"');
    expect(code).toContain('title="Junior &quot;A&quot; news"');
    expect(code).toContain('height="400"');
  });
});
