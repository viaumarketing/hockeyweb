# Moving a league from V1

A V1 site (one league: Express and SQLite, with its files in a `data` folder) becomes one league on
the platform. The importer reads V1's database and uploaded images and writes everything into the
platform's PostgreSQL database and storage bucket, in a single transaction. That covers the league's
seasons, games and stats, people, history and video passes.

```sh
npm run import:v1 -- --db league.db --uploads uploads --slug tjhl --owner-email you@example.com --dry-run
```

A league of 12 teams over two seasons (569 games, about 75,000 rows) takes about 5 seconds on one
computer. Over the internet to Railway it takes longer. Nothing is half-done if it stops part way:
either everything is imported, or nothing is.

- [The move, step by step](#the-move-step-by-step)
- [The command](#the-command)
- [What maps to what](#what-maps-to-what)
- [What doesn't carry over](#what-doesnt-carry-over)
- [Differences to know about](#differences-to-know-about)
- [Running it again safely](#running-it-again-safely)

---

## The move, step by step

You need this repository on your computer, with `npm install` done and on **the same version as the
deployed platform**. The importer writes exactly the tables its own version knows. It refuses a
database that is behind or ahead of it, and it never changes the schema itself. The platform updates
its database each time it starts.

### 1. Download V1's database

In V1, go to **League office → Settings & Branding → Backups** and press **Download a copy now**.
You get `league-<date>-<time>.db`, a complete copy made while the site keeps running. The nightly
copies listed there (the last 7) work too, but they are older.

Don't copy `league.db` off V1's volume while V1 is running. The live file, together with
`league.db-wal`, may not be consistent. If you must copy it, stop the service first.

Make this copy last, just before the switch. Anything that changes on V1 after the download isn't
imported. Ask the office not to edit anything in between, and don't score games during the move.

### 2. Get the uploads

A backup holds only the data. Logos, player photos, news pictures and sponsor logos are files in
V1's `DATA_DIR/uploads` folder, which is `/data/uploads` on Railway. There are two ways to bring them
over, and you can combine them.

- **Let the importer fetch them** from the live V1 site with `--v1-url https://www.yourleague.ca`.
  Each `/uploads/<file>` is downloaded from V1. V1 must still be up when you import: run the import
  before moving the domain, or use the V1 service's Railway address
  (`https://<service>.up.railway.app`). `--v1-url` also copies the score graphics V1 drew for news
  stories (`/games/<id>/share.png`). These graphics exist only on the live site.
- **Copy the folder** from V1's volume and pass `--uploads <folder>`. With the Railway CLI, for
  example:

  ```sh
  railway link                                        # the V1 project and service
  railway ssh -- tar czf - -C /data uploads > uploads.tgz
  tar tzf uploads.tgz | head                          # check that the archive is whole
  tar xzf uploads.tgz                                 # makes ./uploads
  ```

  If your Railway CLI can't stream a file this way, use `--v1-url` instead.

With both options, the folder is used first and the site fills in whatever the folder doesn't have.
A folder named `uploads` next to the database file is used by default.

### 3. Run the importer against Railway

The importer needs the platform's database (`DATABASE_URL`) and its storage bucket. Without bucket
variables, images are written to `DATA_DIR/media` **on your computer**, where the site never looks.
The first line the importer prints says where images are going, so check it.

**From your computer, with the public addresses** (the simplest way):

- Database: in the Postgres service on Railway, go to **Variables** and copy `DATABASE_PUBLIC_URL`
  (its host ends in `.proxy.rlwy.net`). If it isn't there, the database has no public address yet:
  turn on a TCP proxy for port 5432 under the Postgres service's Settings → Networking, and turn it
  off again after the import. TLS is turned on automatically for that host. `DATABASE_SSL`
  (`require`, `verify` or `disable`) overrides it.
- Bucket: copy the bucket's credentials into `S3_BUCKET`, `S3_ACCESS_KEY_ID`,
  `S3_SECRET_ACCESS_KEY`, `S3_ENDPOINT` and `S3_REGION`. Railway's own names (`BUCKET`,
  `ACCESS_KEY_ID`, `SECRET_ACCESS_KEY`, `ENDPOINT`, `REGION`) work too.

```sh
export DATABASE_URL='postgresql://postgres:…@….proxy.rlwy.net:…/railway'
export S3_BUCKET='…' S3_ACCESS_KEY_ID='…' S3_SECRET_ACCESS_KEY='…' S3_ENDPOINT='https://t3.storageapi.dev'

npm run import:v1 -- --db ~/Downloads/league-2026-12-12-1930.db --uploads ./uploads \
  --v1-url https://www.yourleague.ca --slug tjhl --owner-email you@example.com --dry-run
```

**With `railway run`**: this runs a command on your computer with a service's variables, the
bucket's included. Link the platform's service. Its `DATABASE_URL` usually points at Railway's private
network (`postgres.railway.internal`), which your computer can't reach, so give the public address for
this one command:

```sh
railway link                                          # the platform's project and its web service
railway run -- env DATABASE_URL='postgresql://…proxy.rlwy.net…/railway' \
  npm run import:v1 -- --db league.db --uploads ./uploads --slug tjhl --owner-email you@example.com --dry-run
```

Start with `--dry-run`. It does the whole import, checks every image, prints the report, and then
undoes everything. When the report looks right, run the same command without `--dry-run`. To keep
the league out of sight while you check it, add `--hidden`. Only its staff see a hidden league, and
it stays out of the directory.

### 4. Check the result

- **The report.** It gives rows per table, with "(N not imported)" when rows were left out, and then
  the warnings, each with a count and examples. `--json report.json` keeps a copy.
- **The site.** Open `https://<platform>/<slug>` next to the V1 site. The standings, leaders,
  schedule, a final game's summary, a player's page and the news (with pictures) should match. The
  importer's tests check that a whole sample league comes out with the same standings and the same
  goals and assists for every skater.
- **Sign in** with a V1 office account and its V1 password.
- **The league office**: its people (admins, scorekeepers, team managers), the settings, and passes
  and sales if V1 sold video passes.

### 5. Point the domain

The importer adds the league's domains to the platform:

- the host of V1's **Site URL**, and its **base domain**, without `www.`;
- each team's custom domain;
- the team addresses V1 answered under its base domain: `<team-slug>.<base>`, `<abbr>.<base>` and
  `<teamname>.<base>`.

The first of these becomes the league's main address. A domain that another league on the platform
already uses is left out, and a warning says so.

To switch over:

1. In Railway, remove the custom domain from the V1 service and add it to the platform's service
   (**Settings → Networking → Custom Domain**). Do the same for team domains, and for a wildcard
   `*.yourleague.ca` if teams had their own subdomains.
2. Update the DNS records the way Railway shows you, then wait for the certificate.
3. If V1 sold video passes with monthly renewals, the platform must use the same Stripe account,
   and Stripe's notices must reach the platform. See [Video passes](#video-passes).

Keep the V1 service, or at least its volume, for a while as a fallback. Turn it off once you're
happy with the move.

---

## The command

```
npm run import:v1 -- --db <league.db> --slug <slug> [options]
```

| Option | |
| --- | --- |
| `--db <file>` | V1's database (a backup copy). Required. |
| `--slug <slug>` | The league's address on the platform: `/<slug>`. Required. |
| `--uploads <folder>` | V1's uploads folder. Default: `uploads` next to the database, if there is one. |
| `--v1-url <url>` | The live V1 site. Copies uploads the folder doesn't have, and V1's news graphics. |
| `--fetch-remote` | Also copies images that V1 linked from other websites. Without it they're left out, with a warning. |
| `--name "<name>"` | The league's name. Default: the name in V1's settings. |
| `--owner-email <email>` | Makes this person an admin of the league. If they have no account, one is made, and they set a password with "Forgot your password?". |
| `--hidden` | Imports the league hidden (only its staff see it) and out of the directory. |
| `--dry-run` | Does everything, then rolls back. Shows what would be imported and changes nothing. |
| `--replace` | The slug is taken by an earlier import: deletes that league and imports again. See [Running it again safely](#running-it-again-safely). |
| `--json <file>` | Also writes the report (counts and warnings) to a file. |

The exit code is 0 when the import worked, 1 when it didn't, and 2 for a mistake in the options.
When it fails, the database is exactly as it was.

---

## What maps to what

V1 ids become new platform ids. The links between rows are kept, so a goal still points at its
game, its scorer and its assists. Times stored as text in V1 are converted with the league's time
zone. Times that V1 stored in milliseconds stay as the same instant.

| V1 | Platform | Notes |
| --- | --- | --- |
| `settings` | `leagues` and `leagues.settings` | Name, short name and abbreviation, colours, logo, tagline, time zone, contact email and phone, social links and website go on the league. The rules go in its settings: points, periods, tiebreakers, clinch marks, video access and the game pass price, the AP game limit, penalty review minutes, recaps, waiver rules, alerts and the digest. Only values that differ from the platform's defaults are stored. A saved empty value means what it meant in V1 (an empty game pass price means passes aren't sold). |
| `site_url`, `base_domain`, `teams.custom_domain` | `league_domains` | See [Point the domain](#5-point-the-domain). |
| `seasons`, `playoffs` | `seasons` | The current season stays current, and each season keeps its playoff format. The format set up in settings for the next playoffs goes on the current season. |
| `divisions` | `divisions` | |
| `teams` | `teams`, `venues`, `season_teams` | Each different arena name (ignoring case and spaces) becomes one venue, which is the team's home rink. Each season lists its teams, with their division. |
| `players`, `roster` | `players`, `roster_entries` | Numbers, letters and statuses are kept (V1's `AP` becomes `ap`). Players on no team are kept, with a warning. |
| `staff` | `staff` | |
| `penalty_classes`, `penalty_types` | `penalty_classes`, `penalty_types` | A V1 database from before penalty classes existed gets the platform's standard set. |
| `officials`, `game_officials`, `game_signoffs` | the same | When a game had no crew, V1's free-text officials go in the game's notes. |
| `playoff_series`, `playoff_teams` | the same | |
| `games` | `games` | The date and local time become the start time in the league's time zone. A game with no time is "to be announced". The venue text becomes the venue with that name, or else stays as text; an empty venue means the home team's rink. A live game keeps its period and clock (V1's seconds become milliseconds). Stars and the shootout winner are kept. |
| `game_events`, `goal_onice`, `game_shots`, `game_lineups`, `game_player_stats` | `game_events`, `goal_on_ice`, `game_shots`, `game_lineups`, `game_player_stats` | Every goal, penalty and goalie change, with who was on the ice. Lineup numbers come from the roster. The starting goalie is the team's first goalie in the game. |
| `cameras`, `videos` | `cameras`, `videos` | A camera input or video that another league on the platform already has is left out, with a warning. |
| `news`, `recaps` | `news`, `recaps` | Recaps are linked to their game. Images are copied, and `/uploads/…` addresses in story text point at the copies. Publish times are converted from league time. Drafts and scheduled stories stay that way. |
| `sponsors`, `home_dates`, `roster_moves` | the same | |
| `player_lists`, `list_entries` | the same | |
| `drafts`, `draft_order`, `draft_prospects`, `draft_picks` | the same | |
| `trades`, `trade_teams`, `trade_items` | the same | |
| `waivers`, `waiver_claims` | the same | |
| `suspensions`, `suspension_moves`, `penalty_reviews`, `incident_reports` | the same | |
| `award_types`, `awards` | the same | |
| `users` | `users` | Accounts belong to the platform, not to one league. A V1 account whose email (ignoring case) already has an account is merged into it: the existing account keeps its password and details, and only empty fields are filled in. Two V1 accounts with the same email become one. V1 passwords keep working. Two-step sign-in stays on, with the same phone app. |
| `users.role`, `users.team_id` | `league_members` | `admin`, `scorekeeper`, and `team` (with its team) become roles in this league. Fans have no role. `--owner-email` adds one more admin. |
| `user_follows` | `team_follows` | |
| `passes` | `purchases`, `payments`, a league package with prices | See [Video passes](#video-passes). |
| `changes` | `audit_log` | V1's change history, with the ids inside each change pointing at the new rows. |
| `uploads/` | the storage bucket | Saved as `leagues/<league id>/<logos, players, news or sponsors>/<content hash>.<ext>`. A file that isn't an image (checked from its contents), or is over 10 MB, is left out with a warning. |

### Video passes

- **The package.** If V1 has month or season passes on sale, or people who hold them, the league
  gets its own package, `<slug>-pass`. It carries V1's prices: a monthly price and a season price that runs until
  the day after the current season ends. The package is on sale if V1's passes were on sale.
  Otherwise it's archived and keeps working for the people who hold it.
- **Game passes** become game passes for the same game.
- **Season passes** become one-time purchases. Passes the league office gave out become comps. They
  end at midnight, league time, after the season's last day.
- **Month passes** that renew through Stripe become subscriptions, with the same Stripe subscription
  id. Stripe keeps charging. The platform hears about renewals and cancellations only if it uses the
  same Stripe account and Stripe's notices reach it, and the report warns about this. Other month
  passes run until their end date plus one day.
- **Payments.** Each paid Stripe pass that wasn't refunded gets a payment record with its Stripe
  payment id, so a later refund can still be matched to it. Refunded passes stay refunded.
- Each purchase's note starts with `V1 pass <id>`. `--replace` uses this note to tell imported
  passes from sales made on the platform.

---

## What doesn't carry over

| V1 | Why |
| --- | --- |
| `sessions` | Everyone signs in again on the platform. |
| `user_tokens` | Password reset and email links point at the V1 site. |
| `push_subs` | Browser alert subscriptions belong to V1's push keys. Fans turn alerts on again. |
| Two-step backup codes | People with two-step sign-in make new ones in their account. The two-step secret itself is kept. |
| Passwords V1 couldn't check either | The account is kept without a password, the person uses "Forgot your password?", and the report lists them. |
| Stripe customer ids on accounts | They aren't copied. Purchases keep their own Stripe ids (checkout, payment and subscription). |
| `console_requests`, `alerts_sent`, `email_log` | Bookkeeping: the scoring console's duplicate guard, alerts already sent, and the email log. |
| `secrets` | V1's own keys. The platform has its own. |
| V1's score graphics in news (`/games/<id>/share.png`) | Copied only with `--v1-url`. Otherwise the story keeps no image. |
| Images on other websites | Copied only with `--fetch-remote`. |

The report names every table that was left behind, with its row count.

---

## Differences to know about

- **Times.** V1 kept dates and times as local text. The platform stores instants. The importer turns
  each local time into an instant using the league's time zone and the time zone rules of the
  Node.js it runs on, as the platform itself does. Keep Node.js up to date, because governments do
  change their rules.
- **Accounts are shared.** An account imported with one league is the same account in every other
  league on the platform. Importing never removes an account, even with `--replace`.
- **Settings stay as differences.** A setting equal to the platform's default isn't stored, so it
  follows the default if the platform ever changes it.
- **Team addresses.** A team slug the platform can't use as it is (for example, one with capital
  letters or spaces) is cleaned up, and the report lists the old and new addresses.

---

## Running it again safely

- **One transaction.** If the import fails or you stop it, nothing is changed. Images it already
  uploaded stay in the bucket, unused and harmless.
- **`--dry-run`** writes nothing. It does use up ids, which only leaves gaps in the numbering.
- **A slug that's taken is refused.** `--replace` deletes that league and imports it again, all in
  the same transaction. The league keeps its id, so links and files by id keep working. Its
  domains are set up again from V1's settings. Before you use it:
  - **It deletes everything in that league**: changes made on the platform since the first import,
    people given roles there, its history and its imported passes.
  - **It refuses** if the league has purchases made on the platform, because real sales would lose
    their league. Import under another slug in that case.
  - Accounts are never deleted. People imported earlier are matched again by email and keep whatever
    they changed on the platform (their password, their name).
  - Other packages that included the league still include it after the re-import.
- **Try it under another slug** with `--hidden` if you like, but the first import to claim a domain
  keeps it. A trial import holds the league's domains, and the real one then skips them. Prefer
  `--dry-run`, or import under the real slug and use `--replace` later.
- **The same file twice**, with the same slug and `--replace`, gives the same league with the same
  counts.
