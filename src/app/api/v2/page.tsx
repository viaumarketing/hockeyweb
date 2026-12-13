// The public API's documentation: every endpoint with its parameters and a link to try it on a
// real league, plus the calendar and news feeds and the embeds.
import type { Metadata } from 'next';
import { PlatformFooter } from '@/components/layout/PlatformFooter';
import { PlatformHeader } from '@/components/layout/PlatformHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { env } from '@/lib/env';
import { listLeagues } from '@/lib/leagues';

export const metadata: Metadata = {
  title: 'Public API',
  description: 'Read-only JSON for scores, schedules, standings, stats, playoffs and news, plus calendar feeds, RSS and embeds.',
};

interface Endpoint {
  path: string;
  about: string;
  params?: [string, string][];
  /** the example to try, with :slug filled in */
  example?: string;
}

const SEASON: [string, string] = ['season', 'a season id from the league endpoint (default: the current season)'];
const TEAM: [string, string] = ['team', 'a team slug or id'];

const ENDPOINTS: Endpoint[] = [
  { path: '/api/v2/leagues', about: 'Every listed league, with its teams, current season and live games.', example: '/api/v2/leagues' },
  { path: '/api/v2/leagues/:slug', about: 'A league: its seasons, this season’s teams, points and periods, and links to everything below.', example: '' },
  { path: '/api/v2/leagues/:slug/scoreboard', about: 'A day’s games with goal scorers, shots, records and stars. Live games are always current.', params: [['date', 'YYYY-MM-DD (default: today in the league’s time zone)']], example: '/scoreboard' },
  {
    path: '/api/v2/leagues/:slug/schedule',
    about: 'A season’s games, oldest first.',
    params: [SEASON, TEAM, ['type', 'regular, playoff or exhibition'], ['month', 'YYYY-MM'], ['from, to', 'YYYY-MM-DD'], ['status', 'scheduled, live, final, postponed or cancelled'], ['format', 'csv for a spreadsheet']],
    example: '/schedule',
  },
  { path: '/api/v2/leagues/:slug/standings', about: 'Standings with clinch marks, home and away records, the last ten and streaks.', params: [SEASON, ['view', 'division (default), conference or league']], example: '/standings' },
  {
    path: '/api/v2/leagues/:slug/stats/:kind',
    about: 'Stats tables: kind is skaters, goalies or teams. Each answer lists its columns.',
    params: [SEASON, ['type', 'regular (default), playoff or exhibition'], TEAM, ['pos', 'skaters: F or D'], ['rookies', '1 for this season’s rookies only'], ['sort, dir', 'a column key; asc or desc'], ['limit, offset', 'up to 1000 rows a page'], ['format', 'csv for a spreadsheet']],
    example: '/stats/skaters',
  },
  { path: '/api/v2/leagues/:slug/teams', about: 'The season’s teams with their divisions and records.', params: [SEASON], example: '/teams' },
  { path: '/api/v2/leagues/:slug/teams/:team', about: 'A team: its standing, roster with each player’s season and birth year, its staff, last results and next games.', params: [SEASON] },
  { path: '/api/v2/leagues/:slug/players/:id', about: 'A player’s profile, current team, career season by season and honours.' },
  { path: '/api/v2/leagues/:slug/games/:id', about: 'One game: score and shots by period, every goal and penalty, goalies, stars, lineups, officials and whether the result is official.' },
  { path: '/api/v2/leagues/:slug/playoffs', about: 'The bracket and each series; before the playoffs, the picture if the season ended today.', params: [SEASON], example: '/playoffs' },
  { path: '/api/v2/leagues/:slug/news', about: 'Published stories and game recaps, newest first.', params: [TEAM, ['kind', 'story or recap'], ['limit, offset', 'up to 100 a page']], example: '/news' },
  { path: '/api/v2/leagues/:slug/transactions', about: 'A season’s trades, signings, releases and waivers, newest first.', params: [SEASON, TEAM], example: '/transactions' },
  { path: '/api/v2/leagues/:slug/roster-moves', about: 'A season’s roster moves: signed, called up, released or moved, newest first.', params: [SEASON, TEAM], example: '/roster-moves' },
  { path: '/api/v2/leagues/:slug/suspensions', about: 'Published suspensions: who, the reason, the length, games served and the games missed. Current ones unless all=1.', params: [TEAM, ['all', '1 for every suspension, served ones too']], example: '/suspensions' },
  { path: '/api/v2/leagues/:slug/lists', about: 'The player lists the league publishes (protected, affiliate...).', example: '/lists' },
  { path: '/api/v2/leagues/:slug/lists/:list', about: 'One published list’s players, team by team (birth year only).', params: [TEAM] },
  { path: '/api/v2/leagues/:slug/drafts', about: 'The league’s drafts, live ones first, with how many picks are made.', example: '/drafts' },
  { path: '/api/v2/leagues/:slug/drafts/:draft', about: 'One draft (its slug or id): every pick, the team on the clock with the seconds left, and the next picks. Never cached while it runs.' },
  { path: '/api/v2/leagues/:slug/drafts/:draft/status', about: 'A light answer for tickers: the draft’s status, the pick on the clock and the last pick.' },
];

const FEEDS: Endpoint[] = [
  { path: '/api/v2/leagues/:slug/calendar.ics', about: 'The schedule for Google, Apple or Outlook calendars. Subscribe with webcal:// to stay up to date.', params: [TEAM, SEASON], example: '/calendar.ics' },
  { path: '/api/v2/leagues/:slug/news.rss', about: 'The league’s news (or a team’s) as an RSS feed.', params: [TEAM], example: '/news.rss' },
];

function EndpointList({ items, slug }: { items: Endpoint[]; slug: string | null }) {
  return (
    <ul className="divide-y divide-slate-100">
      {items.map(e => {
        const example = slug && e.example != null ? (e.example.startsWith('/api/') ? e.example : `/api/v2/leagues/${slug}${e.example}`) : null;
        return (
          <li key={e.path} className="px-5 py-4">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[11px] font-bold text-emerald-700 ring-1 ring-inset ring-emerald-200">GET</span>
              <code className="font-mono text-sm font-semibold text-slate-900">{e.path}</code>
              {example && <a href={example} className="link ml-auto text-sm" target="_blank" rel="noopener">Try it</a>}
            </div>
            <p className="mt-1.5 text-sm text-slate-600">{e.about}</p>
            {e.params && (
              <dl className="mt-2 grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[10rem_1fr]">
                {e.params.map(([k, v]) => (
                  <div key={k} className="contents">
                    <dt className="font-mono text-slate-800">?{k}</dt>
                    <dd className="text-slate-500">{v}</dd>
                  </div>
                ))}
              </dl>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default async function ApiDocs() {
  const leagues = await listLeagues();
  const slug = leagues[0]?.slug ?? null;
  const base = env.appUrl;
  const embed = slug ? `<iframe src="${base}/embed/${slug}/scoreboard" title="Scores" width="100%" height="420" style="border:0"></iframe>` : null;
  return (
    <div className="flex min-h-dvh flex-col">
      <PlatformHeader />
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 sm:px-6">
        <PageHeader eyebrow="Developers" title="Public API" subtitle="Scores, schedules, standings, stats and news for your own site or app." />
        <div className="space-y-6">
          <Card>
            <CardBody className="space-y-3 text-slate-700">
              <p>
                The API is free, read-only and needs no key. Every answer is JSON (except the files below), can be called from
                any website (it sends <code className="font-mono text-sm">Access-Control-Allow-Origin: *</code>) and says how long it may be cached
                with <code className="font-mono text-sm">Cache-Control</code>: seconds while games are live, minutes otherwise.
              </p>
              <p>
                A league is named by its slug: the name in its address, such as <code className="font-mono text-sm">{base}/{slug ?? 'league'}</code>.
                Teams can be named by slug or id. Errors answer with an HTTP status and <code className="font-mono text-sm">{'{ "error": "…" }'}</code>.
              </p>
              {slug && (
                <pre className="overflow-x-auto rounded-lg bg-slate-900 p-4 text-sm text-slate-100"><code>{`curl ${base}/api/v2/leagues/${slug}/scoreboard`}</code></pre>
              )}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Endpoints" />
            <EndpointList items={ENDPOINTS} slug={slug} />
          </Card>
          <Card>
            <CardHeader title="Calendars and feeds" />
            <EndpointList items={FEEDS} slug={slug} />
          </Card>
          <Card>
            <CardHeader title="Live updates" subtitle="Know the moment a score changes, without asking every few seconds" />
            <CardBody className="space-y-3 text-sm text-slate-700">
              <p>
                <code className="font-mono">/api/live?topics=</code> is a stream of Server-Sent Events (open it with <code className="font-mono">EventSource</code>).
                Ask for up to 24 topics, separated by commas: <code className="font-mono">league:ID</code> (every game of a league; the id is in the league endpoint),{' '}
                <code className="font-mono">game:ID</code>, <code className="font-mono">team:ID</code>, <code className="font-mono">draft:ID</code>, or <code className="font-mono">live</code> (every live game on the platform).
              </p>
              <p>
                Events: <code className="font-mono">hello</code> once connected; <code className="font-mono">game</code> when a game changes (its id, status, period, clock, score, version,
                and <code className="font-mono">change</code>: score, clock, event, status, shots or edit); <code className="font-mono">draft</code> for a draft;{' '}
                <code className="font-mono">resync</code> when you should reload what you show. A comment line comes every 25 seconds to keep the connection open.
                When the server is busy it answers 503: refresh on a timer instead.
              </p>
              <p>
                <code className="font-mono">/api/live/state?ids=</code> gives a snapshot of up to 50 games (by id, separated by commas): score, clock, shots and the last goal. Never cached.
              </p>
              {slug && <pre className="overflow-x-auto rounded-lg bg-slate-900 p-4 text-slate-100"><code>{`const es = new EventSource('${base}/api/live?topics=league:ID');\nes.addEventListener('game', e => console.log(JSON.parse(e.data)));`}</code></pre>}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Embeds" subtitle="Live widgets in the league’s colours, for any website" />
            <CardBody className="space-y-3 text-sm text-slate-700">
              <p>
                <code className="font-mono">/embed/:slug/scoreboard</code> shows the day’s games and updates itself while they are live.{' '}
                <code className="font-mono">/embed/:slug/standings</code> shows the standings (add <code className="font-mono">?view=league</code> for one table,{' '}
                <code className="font-mono">?division=</code> for one division, <code className="font-mono">?compact=1</code> for a narrow column).
              </p>
              <p>
                <code className="font-mono">/embed/:slug/schedule</code> lists the latest results and the next games (<code className="font-mono">?show=upcoming</code> or{' '}
                <code className="font-mono">results</code>, <code className="font-mono">?limit=</code>), <code className="font-mono">/embed/:slug/leaders</code> the top
                players (<code className="font-mono">?cats=points,goals,assists,gaa,svpct,wins</code>) and <code className="font-mono">/embed/:slug/news</code> the latest stories.
                Add <code className="font-mono">?team=</code> a team slug to any of them to follow one team, and <code className="font-mono">?header=1</code> or{' '}
                <code className="font-mono">0</code> to show or hide the league’s name. League admins build them in the office, under Widgets &amp; API.
              </p>
              {embed && <pre className="overflow-x-auto rounded-lg bg-slate-900 p-4 text-slate-100"><code>{embed}</code></pre>}
            </CardBody>
          </Card>
        </div>
      </main>
      <PlatformFooter />
    </div>
  );
}
