# HockeyWeb: league and team websites with live scoring

HockeyWeb is a complete platform for running a hockey league:

- **League website**: scores, schedule, standings, stats and leaders, team pages, player profiles, a game centre for every game, a playoff bracket and news.
- **Team websites**: every team gets its own site in its own colours. It runs on the same live data and can use the team's own domain.
- **Live scoring**: a scorekeeper enters goals, penalties, shots and the clock from a tablet or phone. Every page updates within a second, with no refresh.
- **Admin panel**: manage seasons, divisions, teams, rosters (with CSV import), players, the schedule (with an automatic generator and CSV import), results, news, sponsors, users and branding.
- **Sharing**: embeddable widgets, a public JSON API and calendar (ICS) feeds.

Everything is in one Node.js app with a single SQLite file. No external database or services are needed.

---

## Quick start

Requires **Node.js 22.13 or newer**. It uses the built-in `node:sqlite`.

```bash
npm install
```

```bash
npm start
```

Open http://localhost:3000. On first start, the app creates a **demo league**: 12 fictional teams, full rosters, a previous season with playoffs, a current season with results up to today, and live games in progress.

| Login (at `/login`) | Password | Can do |
| --- | --- | --- |
| `admin@example.com` | `admin123` | Everything |
| `scorekeeper@example.com` | `score123` | Live scoring and results for any game |
| `manager@example.com` | `team123` | Stonebridge Stallions: team site, roster, news, sponsors, scoring their games |

To watch the demo games play themselves (clock, shots, goals, penalties, overtime, shootouts):

```bash
DEMO_SPEED=20 npm run demo
```

### Start your real league

```bash
DEMO_DATA=false ADMIN_EMAIL=you@yourleague.ca ADMIN_PASSWORD='a-long-password' npm start
```

With an empty database, this creates a blank league with one admin account. If you leave out `ADMIN_PASSWORD`, a random password is generated and printed in the console. Then:

1. **Settings & Branding**: league name, logo, colours, points system (2-1-1 by default), period lengths, time zone.
2. **Seasons & Divisions**: create the season and your divisions (add conference names if you use them).
3. **Teams & Rosters**: add teams (logo, colours, arena, social links, ticket info), then players by hand or by CSV.
4. **Schedule & Results → Generate schedule**: pick game nights, dates, skip dates and how many times teams meet. Preview it, then create it. You can also import a CSV or add games one at a time.
5. **Users & Access**: invite scorekeepers and team managers.

To reset the database, stop the server and run `npm run seed` (demo) or `npm run seed:blank`. **Both erase all data.**

---

## Live scoring

Open **Dashboard → Score live**, or open any game and choose *Score this game live*. The console is built for a tablet or phone at the scorer's bench:

- Big **Goal / Penalty / Goalie** buttons for each team, and **+/−** shot counters for the current period.
- A game clock that you start and stop with the button or the space bar. Tap the clock to match the arena clock. Periods, intermissions and overtime are handled for you.
- When you record a goal, the strength (power play, shorthanded, empty net) is suggested from the penalties being served and pulled goalies. The penalty box shows countdowns.
- **Pull goalie / goalie back** with one tap. Goalie changes drive minutes, shots against, save percentage and the win/loss decision.
- An event log where any goal, penalty or goalie change can be edited or deleted. Lineups, shots by period, three stars, attendance, officials and notes have their own tabs.
- **Built for bad Wi-Fi**: every change is saved on the device first and sent in order. If the connection drops, changes stay queued and are sent when it returns.
- Several devices can score the same game, for example one on shots and one on goals.

**End game** makes the game final (regulation, OT or shootout). Standings, stats, leaders and goalie records update right away. For games without a scoresheet, use **Quick final score** on the game's page.

Fans see the game update live on the scoreboard, the game centre, team websites and embedded widgets. When a goal is scored, a goal alert pops up.

---

## Team websites

Each team's website has a home page with the next game and a countdown, a live game, recent results and division standings. It also has schedule, roster, stats, standings, news and team info pages. Each site can be reached in three ways:

| How | Example | Setup |
| --- | --- | --- |
| Path | `https://yourleague.ca/sites/stonebridge-stallions` | None, it always works |
| Subdomain | `https://stallions.yourleague.ca` | Set **Base domain** in Settings and add a wildcard DNS record `*.yourleague.ca` |
| Own domain | `https://www.stallionshockey.ca` | Point the domain's DNS (CNAME) here, add it at your host, and enter it under the team's **Custom domain** |

Team managers sign in to edit their own team's profile, website content, roster, news and sponsors.

## Widgets, API and calendars

- **Widgets** (`/embed/scoreboard`, `/embed/standings`, `/embed/schedule`, `/embed/leaders`, `/embed/news`): copy the iframe code from **Admin → Widgets & API** and paste it into any site (WordPress, Wix, Squarespace). Widgets update live.
- **JSON API** (`/api/v1/...`): read-only and CORS-enabled. Covers league, teams, standings, schedule, scoreboard, games, stats, players and news. A live stream of game updates is at `/api/live?games=1,2` (Server-Sent Events).
- **Calendars**: `/schedule.ics` and `/teams/<slug>/schedule.ics` can be subscribed to in Google, Apple or Outlook calendars.
- **CSV export**: on the schedule and stats pages.

---

## Deploying

Any host that runs Node 22 works. With **Railway**:

1. Create a service from this repository. The start command is `npm start`.
2. Add a **volume** mounted at `/data` and set `DATA_DIR=/data`. The database and uploaded logos and photos are stored there.
3. Set `DEMO_DATA=false`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` before the first start.
4. Add your domains, including team custom domains, under the service's **Domains** settings.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `DATA_DIR` | `./data` | Where the SQLite database and uploads live |
| `DEMO_DATA` | `true` | `false` creates a blank league on first start |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | demo logins | First admin account |
| `DEMO_SIMULATOR` / `DEMO_SPEED` | off / `1` | Auto-play today's games (demo only) |

Back up the league by copying the `DATA_DIR` folder.

## Development

```bash
npm run dev
```

```bash
npm test
```

`npm run dev` restarts the server when files change. `npm test` runs the stats engine, schedule generator, routes and permissions tests.

```
server.js              app setup, team-domain routing, error pages
src/schema.sql         database schema
src/lib/stats.js       standings, skater/goalie/team stats, game summaries
src/lib/games.js       game operations (events, clock, shots, finals) and live updates
src/lib/live.js        Server-Sent Events hub
src/lib/schedule.js    round-robin schedule generator
src/routes/            public site, team sites, admin, API, widgets
views/                 EJS templates
public/                CSS and browser JavaScript (site.js, scorekeeper.js)
```
