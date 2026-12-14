<img src="public/brand/icon-192.png" width="88" alt="Sportnex">

# Sportnex

A platform for hockey leagues: many leagues on one site, live scoring, stats, game video, and
**packages** that sell fans access to several leagues at once.

## What it does

**For fans**
- Every league has its own website: scores, schedule, standings with clinching marks, stats and
  leaders, team pages, player profiles, a game centre for every game, playoff brackets, news,
  transactions, awards and an all-time record book.
- It works on a league's own subdomain or domain. A team can have a domain of its own.
- Pages update live while games are on, with no refresh.
- Every game link shows a picture of the score when it is shared, and leagues can download it for
  Instagram, Facebook or X. Game recaps carry the same picture, in the news, on the home page and
  in the final-score email.
- Players of the week and of the month: a forward, a defenceman, a rookie and a goalie, on their
  own page, on the home page and on each player's page, with a picture to download and share.
- In English or in French: a league runs its site in either language, or lets visitors switch.
  Team sites, embeds, share pictures, the score bar and social posts follow it, and fans get their
  emails and alerts in their own language.
- Fans vote for the player of the game after each game, and on the league's ballots (all-star
  teams and more), with results.
- Shot maps on game and player pages, a player comparison (up to three, this season and career),
  and the team that drafted each player.
- Photo albums with tagged players (cleaned of location data), the league's own pages and menu
  links in English and French, staff photos and bios, and a directory of the teams' websites.
- Online registration for seasons, tryouts and camps: questions, waivers signed by typing a name, a
  card payment and a waiting list.
- On an iPhone, a short guide to add the site to the Home Screen and turn on alerts.
- One account across every league: follow teams, get a game-day email and finals, and see "My
  Hockey" on a phone.
- Live games and replays, unlocked by a package (one league, a bundle, or every league), a pass
  for one game, or for free, as each league chooses. A score bar can sit on the video.

**For leagues** (the league office)
- Seasons, divisions, teams, rosters (with spreadsheet import), players, venues, officials and
  crews. Each player on a roster has a status (active, affiliate (AP), injured, suspended and
  more), can be the captain or an assistant captain, and can be marked a rookie for the season.
  The public site shows C, A, R and AP next to their names and has a Rookies filter in the stats.
- The schedule, with home dates, a generator and CSV import, and the playoffs built from the
  standings.
- Rules: points, tiebreakers, periods, penalties and the playoff format, and which player stats the
  league keeps: about 40 for skaters and goalies (strength splits, faceoffs, hits, blocked shots,
  shootouts and more), each turned on or off. Penalties can come together: a fighting major can
  bring a game misconduct, which the scoring console then adds with it.
- News (drafts and scheduled stories), the league's and each team site's own pages and menu
  links, photo albums, sponsors, a media library, staff with invitations, and branding with custom
  domains and the site's language.
- Fan voting: the fans' player of the game, and ballots with groups, daily voting, results and a
  CSV.
- Automatic posts of finals, recaps, news and players of the week to Facebook, Instagram, X or a
  webhook.
- A score bar for the league's own live streams (OBS, vMix), with the clock, power plays and
  shots.
- Discipline: suspensions, a penalty review list and referees' incident reports. Automatic
  suspensions: the league's rules suspend players for repeat or serious penalties, with an optional
  office review before they count.
- Roster limits: players, goalies, overage and import players, skaters and goalies dressed, set to
  warn or not to allow it, checked on rosters, trades, lineups, registrations and at the console.
- Team lineups: team managers send their lineup before each game, checked against roster limits,
  suspensions and affiliate games; the scorekeeper uses it in one tap.
- Officials' availability and pay: days away, warnings when assigning, fees by role and game
  type, a payroll report with CSV, and each official's own page with their games.
- Online registration: forms with fees, questions, waivers and a waiting list; approving a
  sign-up puts the player on a roster.
- Trades (two to four teams, with undo), waivers with the league's own rule, protected and
  affiliate lists, and awards that fill in from the stats.
- Players of the week and month picked by the stats when each week (Monday to Sunday) or month
  ends. The league's admins get an email, swap any pick they like, and approve them: nothing shows
  on the site before that. Either can be turned off.
- Cameras and video (Spiideo cameras included), its own passes and packages, sales and watch-time
  reports, and a history of every change.
- Drafts tell each team by email and push when its pick is on the clock.

**For scorekeepers**
- A start page (`/score`) with today's games, then a tablet console for the clock, goals,
  assists, penalties (with the player serving it, when someone else does), shots, goalies and
  shootouts, and the numbers the league keeps for each
  player (time on ice, hits, blocked shots, faceoffs, takeaways, giveaways). It asks only for the
  stats the league has turned on, and keeps working through a weak connection.
- Where each shot came from (on goal, missed, blocked, goals) when the league keeps shot
  locations, the lineup a team sent ready to use, and the league's roster limits as warnings or
  blocks.
- A signed game sheet, and a recap written when the game goes final (by a template, or by Claude
  with an Anthropic key).

**For officials**
- Their own page (`/my/officiating`): their games and crews, the days they can't work, and what
  each game pays.

**For leagues joining** (league plans)
- A pricing page and self-serve sign-up: a league picks a yearly plan, pays by card (with an
  optional free trial) and gets its office right away, with a launch checklist.
- Plans decide the features (video, the league store, custom domains, Claude recaps) and the team
  limit. Leagues change plans, stop renewal and download invoices themselves.
- A grace period when a plan ends; after it, the office shows only billing and the site pauses
  until the league renews.

**For the platform owner** (the platform console)
- League plans: prices, trials, features and team limits; leagues put on plans by hand (free, paid
  by cheque or e-transfer, or a trial), payments recorded, plan revenue.
- Packages and prices (recurring with trials, or one-time for N days or until a date).
- Promo codes, sales and subscribers with refunds and gifts.
- A revenue share between leagues based on what fans actually watched.
- Leagues, users, the email outbox, system health and settings.

**For developers**
- A public JSON API (`/api/v2`), RSS and calendar feeds, and embeddable scoreboards and standings.

## What changed from V1

| | V1 | V2 |
| --- | --- | --- |
| Leagues | One per installation | Any number on one platform, each with its own address |
| Selling video | Passes for one league | Packages across leagues (selected or all), bundles, trials, promo codes, game passes, revenue share |
| Database | One SQLite file | PostgreSQL, with every change logged |
| Files | Local disk | Railway Bucket (S3-compatible), local disk as a fallback |
| Scaling | One process | Any number of instances; live updates and caches stay in step through PostgreSQL |
| Accounts | One per league | One across every league, with magic links and two-step sign-in |
| Stack | Express, EJS | Next.js 16, React 19, TypeScript, Drizzle, Tailwind |

A V1 league moves over with `npm run import:v1` ([guide](docs/MIGRATING-FROM-V1.md)).

## Run it on your computer

You need **Node.js 22.12+** and **PostgreSQL 16+**.

```bash
npm install
cp .env.example .env.local        # set DATABASE_URL
DEMO_DATA=true npm run dev        # http://localhost:3000
```

On an empty database, `DEMO_DATA=true` loads three demo leagues:
- the Great Lakes JHL, the Prairie Senior Women's League and the Coastal U15 AAA League;
- seasons with results up to today and games playing live;
- video, news, and four packages on sale.

Every demo account uses the password `sportnex-demo`:

| Sign in as | Can do |
| --- | --- |
| `owner@example.com` | Everything: the platform console, every league |
| `commissioner@example.com` | The Great Lakes and Prairie league offices |
| `scorekeeper@example.com` | Score Great Lakes games |
| `editor@example.com` | Great Lakes news and media |
| `coach@example.com` | One Great Lakes team |
| `fan@example.com` | A fan with the All-Access Pass |

Checkout runs in demo mode without a Stripe key, and emails wait in the console's outbox without a
Resend key.

### A demo league on a live site

`DEMO_LEAGUE=gljhl` loads one demo league for the public to look at, safely: no accounts, nothing for
sale, video free to watch, and a free plan. Its season is under way (results, standings, stats, news,
replays), its schedule runs into the spring, and the demo simulator plays each game live at its time.
It loads once, on the first start that finds no league at `/gljhl`; you run it from the console like
any league. It keeps hits, blocked shots and faceoffs on top of the standard stats; a demo league
loaded by an earlier version gets those numbers for its finished games at the next start. `pswl` and `coastal-u15` work too (commas between). On your computer:
`npm run db:demo-league` (or `npm run db:demo-league -- pswl`).

```bash
npm test             # unit tests; integration tests too when TEST_DATABASE_URL's server is up
npm run typecheck
npm run build
```

## Put it on Railway

1. Create a Railway project with PostgreSQL, a Bucket, and this repository as a service.
2. Point the service at the database and the bucket.
3. Set `ADMIN_EMAIL` and `ADMIN_PASSWORD`.

The Dockerfile and `railway.json` do the rest: migrations, the health check and restarts. The
step-by-step guide is [docs/DEPLOY-RAILWAY.md](docs/DEPLOY-RAILWAY.md).

## Documentation

- [Deploying on Railway](docs/DEPLOY-RAILWAY.md): services, variables, domains, scaling, backups.
- [League plans](docs/LEAGUE-PLANS.md): what leagues pay the platform each year, sign-up, standing, the console.
- [Packages](docs/PACKAGES.md): selling access, prices, promo codes, game passes, the revenue share.
- [Moving a league from V1](docs/MIGRATING-FROM-V1.md).
- [Architecture](docs/ARCHITECTURE.md): how the code is organized, for developers.
- [Roadmap](docs/ROADMAP.md): what is planned next.

## Brand

The platform is called **Sportnex**. The logo and icon are in `public/brand` (the sizes the site
uses: header, footer, emails, favicon, phone icons) and `assets/brand` (full-size masters); the
sharing card is `src/app/(platform)/opengraph-image.png`. The colours are black `#0b0b0d`, the
logo's red `#fc0c0e`, and `#e00a0d` for buttons and links (a shade deeper, so text stays
readable). League sites wear their own league's colours. The name shown in text can be changed
in Platform console → Settings; the logo appears while the name is Sportnex.
