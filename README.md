# HockeyWeb: league and team websites with live scoring

HockeyWeb is a complete platform for running a hockey league:

- **League website**: scores, schedule, standings, stats and leaders, team pages, player profiles, a game centre for every game, a playoff bracket and news.
- **Team websites**: every team gets its own site in its own colours. It runs on the same live data and can use the team's own domain.
- **Live scoring**: a scorekeeper enters goals, penalties, shots and the clock from a tablet or phone. Every page updates within a second, with no refresh.
- **Player stats**: goals, assists, points, plus/minus, shots, shooting percentage and time on ice, with captain (C), alternate (A) and affiliate (AP) badges everywhere a player appears.
- **Live draft**: teams sign in to a draft room and make their pick when they're on the clock. Fans follow the board live on the website.
- **Trades**: teams propose trades; every team involved accepts, then the league approves. Players, draft picks and list rights move automatically.
- **Player lists**: protected lists, affiliate lists and any other list the league creates, with players from the system or external players.
- **League rules**: edit penalty types and lengths, the points system and standings tiebreakers, and the playoff format: who qualifies, how they're seeded, byes, re-seeding, rounds and series lengths. The playoffs are built and scheduled from the standings.
- **Suspensions**: suspend players, coaches and team staff for a number of games, until a date or indefinitely. A suspended person is marked on their profile, the roster and every game sheet they miss.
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

Open http://localhost:3000. On first start, the app creates a **demo league**: 12 fictional teams, full rosters, a previous season with playoffs, a current season with results up to today, and live games in progress. It also has protected and affiliate lists, last summer's completed draft, next summer's draft ready to start, and trades (some approved, one waiting for the Stallions to answer and one waiting for league approval).

| Login (at `/login`) | Password | Can do |
| --- | --- | --- |
| `admin@example.com` | `admin123` | Everything |
| `scorekeeper@example.com` | `score123` | Live scoring and results for any game |
| `manager@example.com` | `team123` | Stonebridge Stallions: team site, roster, news, sponsors, scoring their games, lists, trades, draft room |

To watch the demo games play themselves (clock, shots, goals, penalties, overtime, shootouts):

```bash
DEMO_SPEED=20 npm run demo
```

### Start your real league

```bash
DEMO_DATA=false ADMIN_EMAIL=you@yourleague.ca ADMIN_PASSWORD='a-long-password' npm start
```

With an empty database, this creates a blank league with one admin account. If you leave out `ADMIN_PASSWORD`, a random password is generated and printed in the console. Then:

1. **Settings & Branding**: league name, logo, colours, period lengths, time zone.
2. **Seasons & Divisions**: create the season and your divisions (add conference names if you use them).
3. **Teams & Rosters**: add teams (logo, colours, arena, social links, ticket info), then players by hand or by CSV.
4. **Schedule & Results → Generate schedule**: pick game nights, dates, skip dates and how many times teams meet. Preview it, then create it. You can also import a CSV or add games one at a time.
5. **Standings & Tiebreakers**, **Penalty Types** and **Playoffs**: the points system (2-1-1 by default), tiebreakers, penalty lists and playoff format. The defaults suit most leagues (see [League rules](#league-rules)).
6. **Users & Access**: invite scorekeepers and team managers.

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

### Plus/minus, shots and time on ice

- **Plus/minus**: when you record a goal, use the *On the ice (for plus/minus)* section of the goal window and tick the skaters for each team. The scorer and assists are ticked for you. Even-strength, shorthanded and empty-net goals count; power-play goals and penalty shots don't.
- **Shots per player**: turn on *Track who takes each shot* in the console's **Game info** tab. Each shot then asks for the shooter's number. Goals count as shots automatically. You can also type shot totals per player in the **Player stats** tab.
- **Time on ice**: type it per player in the **Player stats** tab (for example `18:32`), or use *Paste time on ice* with one `number time` line per player from your arena's TOI report.

Stats pages, game summaries, player profiles and the API show +/-, SOG, S% and TOI per game. Columns only appear for games where the data was recorded.

### Captains and affiliate players

On a team's roster page, set the **C / A** column for captains and alternates, and use the **Affiliate (AP)** status for call-ups. The badges show on rosters, stats, game summaries and player pages. Set an **AP game limit** in Settings to see each AP player's games played against the limit.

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

## Player movement

### Player lists (protected, affiliate and more)

**Admin → Player Lists**. The league creates each list and chooses its rules: a maximum per team, whether a player can be on only one team's list, whether team managers edit their own entries, whether it's shown on the website, and whether it's locked (frozen). Then teams add players:

- **From the system**: search any player in the league.
- **External players**: anyone not in the system yet (name, position, birthdate, hometown, current team). You can create a player profile for them later.
- **CSV import** for long lists.

On an **affiliate list**, *Call up as AP* puts the player on the team's current roster as an affiliate player. Public lists appear at `/lists` and on each team's website.

### Draft

**Admin → Draft → New draft**: name, date, rounds, straight or snake order, time per pick, and the list drafted players are added to (for example the protected list). The order defaults to reverse standings; you can reorder it or randomize it (lottery). Add your prospect pool by hand, from the system or by CSV.

On draft day the league opens the **draft room** and presses **Start**. Every team signs in and opens the same room:

- The team on the clock sees *You're on the clock* and its **Draft** buttons turn on. Other teams see who is picking and the countdown.
- A team can pick from the prospect pool, any player in the system, or a player who isn't listed.
- The league can pause, restart the clock, skip a pick, undo the last pick, make a pick for any team and change who owns a pick.

Fans follow the board live at `/draft` (by round or by team), with the team on the clock, the countdown and each pick as it comes in. Picks can be traded before and during the draft.

### Trades

**Admin → Trades → Propose a trade**. Pick two or three teams, then tick what each one gives: roster players, draft picks, list rights, or anything else (for example *future considerations*). In a three-team trade, choose where each item goes.

1. The proposing team accepts automatically. Each other team accepts or rejects. The league office can record a team's answer for it.
2. Once every team has accepted, the league approves or rejects it.
3. On approval, players move to their new rosters (their list rights go with them), picks change owners and list rights move. If anything in the trade is no longer valid, nothing moves.

Trades waiting for someone show on the dashboard and as a badge in the menu. Approved trades are published at `/transactions`, on each team website's Transactions page and on player profiles.

## League rules

The league office sets these in the **League** section of the admin menu. Team managers can't change them.

### Penalty types

**Admin → Penalty Types** has two lists:

- **Penalty lengths**: the buttons the scorekeeper picks from (Minor 2, Double minor 4, Major 5, Misconduct 10, Game misconduct 20, Match penalty 20). For each length, set the minutes, whether it gives the other team a **power play**, and whether it goes into the **suspension review** list. Add your own (for example a 10-minute gross misconduct). Turn one off to hide it from the scorekeeper; past games keep it.
- **Infractions**: Tripping, Fighting, Abuse of Officials and so on, each with its **usual length**. When the scorekeeper picks an infraction, its usual length is selected, and they can change it. Tick *Review for suspension* to send every call of that infraction to the review list, whatever its length. Renaming an infraction also renames it in past games.

The *Called* column shows how often each one was used. A length that has been used can't be deleted (turn it off instead). *Add missing standard types* puts back any of the standard infractions you deleted.

Penalty minutes, power-play opportunities, the console's penalty clock (who is short-handed) and the suspension review list all follow these settings. Penalties entered before this feature existed are linked to the length with the same minutes.

### Standings and tiebreakers

**Admin → Standings & Tiebreakers** sets:

- **Points** for a win, an overtime loss, a shootout loss and a tie (any can be 0).
- **Ranking order**: up to 8 criteria, in order. Teams are ranked on the first. Teams still level move on to the next, and so on. If they're tied on everything, they're listed by name. The choices are points, points percentage, fewest games played, wins, regulation wins (RW), regulation + overtime wins (ROW), head-to-head points, head-to-head goal differential, goal differential, goals for, fewest goals against, fewest regulation losses and fewest penalty minutes.

Head-to-head counts only the games between the teams that are still tied, whether that's two teams or more. Each division and conference is ranked on its own. The page previews the current standings and shows, for every team, which criterion put it ahead of the team below. The rules apply right away, including to past seasons, and drive the website standings, playoff seeds and the draft order. The public standings page explains the order in its legend.

### Playoffs

**Admin → Playoffs** sets the **playoff format** and runs the playoffs.

**Who makes it** (*Who makes the playoffs*):

- **Top teams in each division** (for example the top 4).
- **Top teams in each conference**.
- **Top teams in the league** (for example the top 6).
- **Division leaders plus wild cards**: the top teams in each division, then the best remaining teams as wild cards (per conference, or league-wide if there are no conferences).

**Who plays whom**: inside each division (or conference) until one team is left, then the division champions meet, or one **league-wide bracket**. Seeds follow the standings and their tiebreakers: 1 plays the lowest seed, 2 the second-lowest, and so on. If the number of teams isn't 4, 8 or 16, the top seeds get a **bye**. Other options:

- *Division winners get the top seeds*, when teams from different divisions are seeded together.
- *Re-seed after every round*: the best team left plays the lowest. Otherwise winners follow a fixed bracket.
- **Home ice**: 2-2-1-1-1, 2-3-2 or alternating. The higher seed has home ice.
- **Rounds**: the name and length (best of 1, 3, 5, 7 or 9) of each round. Names you haven't changed follow the format (*Division Semifinals*, *Quarterfinals*...).

Until the playoffs start, the admin page and the public **Playoffs** page show the **playoff picture** if the season ended today: who's in, how they got in, the first-round matchups and the teams chasing a spot. The standings show a dashed **playoff cut** line.

**Running the playoffs**:

1. **Start the playoffs** once the regular season is over. To put a different team in a spot (for example an ineligible team), change it in the *Who's in* list first. Tick *Put the games on the schedule now* and choose the first date, the days between games and the start time. Every game of every series goes on the schedule.
2. Games a series doesn't need are **cancelled automatically** (and come back if a result is changed). Until then they show as *if necessary* on the website.
3. When a round is over, click **Create the next round**. The winners are paired (re-seeded or by bracket), and their games are scheduled.
4. **Remove the last round** (or *Reset the playoffs* in round 1) undoes a round while none of its games has been played.

Each season keeps the format it started with, so changing the format later only affects future playoffs. The public bracket shows every round, series scores, game results, the rounds still to come and the champion. Seasons whose playoff games were entered by hand still show them as before.

## Suspensions

**Admin → Suspensions → + New suspension**. Choose the team, then the person: a player on the roster, a coach or staff member, or anyone else (type their name and role). Enter the reason, the game where it happened, and the length:

- **Number of games**: the team's next *N* league games after the incident. Postponed, cancelled and exhibition games don't count. If some games were served before you entered it, put them in *Games already served*.
- **Until a date**: every game from the start date through the end date.
- **Indefinite**: every game until the league lifts it.

Games are counted from the schedule automatically, so there is nothing to update after each game. If the schedule runs out, the games left carry over to the next games scheduled. If a suspended player is traded, the rest is served with the new team's games.

While a suspension is in effect:

- The **player profile** shows a *SUSPENDED* badge, the games served (for example 1 of 3) and the next game they miss. Their full suspension history is listed under *Discipline*.
- **Game sheets** (preview and box score) list who is suspended for that game, with *SUSP* next to the player in the lineup and next to the penalty that caused it.
- **Team rosters**, staff lists and the team website show a *SUSP* badge.
- The **scorekeeper console** lists who is suspended before the game starts. Suspended players are left out of the starting lineup and can't be the default starting goalie. If the scorekeeper dresses one anyway, the console asks them to confirm.
- Fans can see every suspension at `/suspensions`, and the API at `/api/v1/suspensions`.

The league can **Lift** a suspension (end it early and keep the games already missed) or **Rescind** it (cancel it completely and remove it from the website, for example after an appeal). Untick *Publish on the website* to keep a suspension internal.

**Penalties to review**: penalties whose length or infraction is marked *Review for suspension* under **Penalty Types** (game misconducts and match penalties by default), match penalties, gross misconducts and any penalty of 20 minutes or more go into a review list on the Suspensions page, with a badge in the menu. Click *Suspend…* (the form is filled in from the penalty) or *No suspension*. Change the minutes under **Settings → Discipline review**. Penalties on a game sheet in the admin panel also have a *Suspend…* button.

Team managers see their own team's suspensions under **Suspensions**; only the league office can create or change them.

## Widgets, API and calendars

- **Widgets** (`/embed/scoreboard`, `/embed/standings`, `/embed/schedule`, `/embed/leaders`, `/embed/news`): copy the iframe code from **Admin → Widgets & API** and paste it into any site (WordPress, Wix, Squarespace). Widgets update live.
- **JSON API** (`/api/v1/...`): read-only and CORS-enabled. Covers league, teams, standings, schedule, scoreboard, games, stats, players, news, playoffs (format, seeds and bracket), drafts, transactions, public lists and suspensions. Live streams (Server-Sent Events) are at `/api/live?games=1,2` for games and `/api/live?draft=1` for a draft.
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

`npm run dev` restarts the server when files change. `npm test` runs the stats engine, schedule generator, lists, trades, draft, routes and permissions tests.

```
server.js              app setup, team-domain routing, error pages
src/schema.sql         database schema
src/lib/stats.js       standings, skater/goalie/team stats, game summaries
src/lib/games.js       game operations (events, clock, shots, finals) and live updates
src/lib/live.js        Server-Sent Events hub
src/lib/schedule.js    round-robin schedule generator
src/lib/lists.js       player lists (protected, affiliate, custom)
src/lib/trades.js      trade proposals, approvals and execution
src/lib/draft.js       draft order, picks, clock and board
src/routes/            public site, team sites, admin, API, widgets
views/                 EJS templates
public/                CSS and browser JavaScript (site.js, scorekeeper.js, draft.js)
```
