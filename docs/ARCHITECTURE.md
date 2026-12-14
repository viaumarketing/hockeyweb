# How Sportnex is built

One Next.js app, one PostgreSQL database and one file bucket. The same app serves every league's
website, the league offices, the scoring console, the store and the platform console. A second copy
can run the background jobs (see [DEPLOY-RAILWAY.md](DEPLOY-RAILWAY.md#4-scaling)).

```
 fans, staff ──► Railway edge ──► proxy.ts ──► Next.js pages, server actions, API routes
                                (which league?)          │
                                                         ▼
                                     src/lib (rules, queries, access, commerce, video)
                                       │            │                 │
                                       ▼            ▼                 ▼
                                   PostgreSQL ◄── pg-boss jobs    Railway Bucket (/media)
                                       │ LISTEN/NOTIFY
                                       ▼
                         /api/live (Server-Sent Events) ──► open pages update live
```

Outside services are optional and each has a fallback: Stripe (demo checkout), Resend (an outbox
in the console), Cloudflare Stream (no video) and the Claude API (template recaps).

## Folders

| Folder | What is there |
| --- | --- |
| `src/app/(platform)` | The platform's pages: home, scores, leagues, watch, packages, checkout, sign-in and accounts. |
| `src/app/[league]` | A league's website: home, scores, schedule, standings, stats, teams, players, games, playoffs, news, watch, about. |
| `src/app/office/[league]` | The league office. |
| `src/app/score/[gameId]` | The scoring console and game sheet. |
| `src/app/admin` | The platform console (packages, promo codes, sales, revenue, leagues, users, email, system, settings). |
| `src/app/api` | Health, live updates, the scoring API, Stripe and video webhooks, game share pictures (`/api/og`) and the public API (`/api/v2`). |
| `src/app/embed`, `src/app/media` | Embeddable widgets; uploaded files. |
| `src/lib` | Everything that is not a page, by subject: `hockey` (standings, stats, playoffs, penalties), `scoring`, `site`, `office`, `people`, `commerce`, `video`, `accounts`, `auth`, `live`, `import-v1`. |
| `src/db` | The Drizzle schema (`schema/*.ts`), the connection, migrations and the audit actor. |
| `src/server` | Start-up (`boot.ts`), the job list (`jobs.ts`, `tasks/*`) and the demo leagues (`demo/*`). |
| `src/components` | UI by area; `ui` holds the shared kit. |
| `drizzle` | SQL migrations (`0000_…`, `0001_…`), applied in order at start-up. |
| `scripts` | `migrate`, `seed`, `reset`, `worker` and `import-v1`. |
| `tests` | Vitest: `unit` (no database) and `integration` (a real PostgreSQL test database). |
| `public/brand`, `assets/brand` | The Sportnex logo and icon: the sizes the site serves (header, favicon, phone icons, emails), and the full-size masters they were cut from. Colours and the file list are in `src/lib/brand.ts`. |

## Leagues and addresses

Every league-owned row carries a `league_id`. A league's site is found from its address:

- `sportnex.example.com/tjhl/…`: the path, always available.
- `tjhl.sportnex.example.com/…`: a subdomain, when `BASE_DOMAIN` is set.
- `www.tjhl.ca/…`: a custom domain from `league_domains`. A domain can also point at one team,
  which gives that team its own site.

`src/proxy.ts` runs before each request and never touches the database. It rewrites subdomains and
custom domains onto `/[league]` and sets the `x-hw-*` headers. It also sends sign-in, accounts,
checkout and the offices back to the platform's own address. `resolveSite()` turns the request into a
`Site`, and `href(site, path)` builds links that work in all three forms.

## People and permissions

- **Platform roles** (`users.platform_role`): `owner` and `admin`. They may do everything,
  everywhere.
- **League roles** (`league_members`): `admin` (the league office), `editor` (news and media),
  `scorekeeper` (games) and `team` (one team's roster, news and games).

The checks are pure functions in `src/lib/auth/permissions.ts`; the guards in `viewer.ts` stop a
page or a save.

- **Sessions**: a hashed token in a cookie, with a row in `sessions`.
- **Passwords**: scrypt.
- **Two-step sign-in**: a code from a phone app (TOTP), with backup codes for a lost phone.
- **Email links**: verify, reset, magic and invite tokens are single-use (`user-tokens.ts`).
- **Rate limits**: kept in a Postgres table, so they hold across instances.

## League plans: `src/lib/billing`

What leagues pay the platform each year (fans' packages are `src/lib/commerce`). `rules.ts` holds
the pure parts: `standingOf(billing)` turns a league's `league_billing` row into a standing
(none, setup, trial, active, past_due, ending, grace, lapsed) with two flags, `officeLocked` and
`sitePaused`, and `featuresFor` gives what the plan unlocks. `leaguePlanState(leagueId)` in
`standing.ts` reads both (cached for a minute, cleared on every billing change).

- Every office guard calls `billingLock()` (`src/lib/office/context.ts`): a locked office
  redirects to Plan & billing. Platform admins pass.
- A paused site: `[league]/layout.tsx` shows the paused page to the public, and the embeds and
  the JSON API answer 404. The scoring console refuses commands.
- Features: the office pages and actions for video, the store and domains check `plan.has(...)`;
  the store hides a league's own packages and passes (`leagueSells`), the recap writer falls back
  to the template, and team changes check `teamLimitProblem`.
- Stripe events reach `src/lib/billing/stripe.ts` through the same webhook as packages
  (`handleStripeEvent` routes by the `kind: league_plan` metadata, or a known subscription id).

See [LEAGUE-PLANS.md](LEAGUE-PLANS.md) for how it works for people.

## Player stats: `src/lib/hockey/stat-catalog.ts`

The catalog lists every player stat the platform keeps: its key, its column heading, what it counts,
its group in the office, whether it is on by default and where it comes from. Some come from the
game sheet (goals, assists, penalties, strength, overtime, empty net), some from the players on the
ice for goals (plus/minus), some from numbers typed in per player (`game_player_stats`: shots, time
on ice, hits, blocked shots, faceoffs, takeaways, giveaways), and some from the shootout. Games
played, goals, assists and points (wins and losses for goalies) are always on.

- **Choice.** A league turns stats on or off under Office → Rules → Player stats.
  `leagues.settings.playerStats` stores only the differences from the defaults, and
  `league.rules.playerStats` holds the resolved lists, in table order.
- **Totals.** `skaterTotals()` and `goalieTotals()` in `stats.ts` compute every stat, whatever the
  league shows. `combineSkaters()` and `combineGoalies()` add lines up for career totals.
- **Display.** `stat-columns.ts` builds the stats tables' columns from the catalog. `visibleColumns()`
  keeps the league's stats; a stat that needs numbers typed in shows only once a game has them.
  The stats page, team pages, player pages, box scores, leaders, records, embeds and the API all
  take the league's lists.
- **Console.** `loadRules()` puts the numbers to ask for in `rules.stats.inputs`, and whether to ask
  who was on the ice in `rules.stats.plusMinus`. The Players tab shows one column per input, and
  the `player.stats` command saves them.

## Roster roles and connected penalties

- **Status and letters.** `roster_entries.status` is the player's place on a team for a season:
  active, `ap` (an affiliate player, called up), injured, suspended, inactive, released or traded.
  `roster_entries.letter` is `C` (captain) or `A` (assistant captain). `LETTER_LABEL` in
  `src/lib/hockey/format.ts` names them.
- **Rookies.** `rookie_seasons` holds one row per player and season, so a player called up or traded
  stays a rookie. The office sets it on the roster table, the roster spreadsheet (a Rookie column)
  and the player's page; `rookieIds()` in `queries.ts` reads it for the stats, the rosters and the
  API (`rookies=1`).
- **Served by.** `game_events.served_by_id` is the player who sits in the box for a penalty. The
  console asks for one on a bench penalty, a goalie's penalty or a misconduct, and offers it on any
  other ("Served by another player"); the reducer drops it when it is the player who took it.
- **Connected penalties.** `penalty_links` says what comes with a penalty: an infraction, a length or
  both, bring another length (for the same infraction or another). `loadRules()` gives them to the
  console as `rules.links`, by name. The penalty form ticks what `linkedExtras()` finds, the
  scorekeeper can untick it, and `penalty.add` (or `event.update`) saves each one as a penalty of its
  own with `game_events.linked_to_id` pointing at the first. They move with it when its player or
  time changes, and go when it is deleted (also by the foreign key).

## Players of the week and month: `src/lib/people/stars.ts`

- **The rules** are in `star-rules.ts` (no database): a week runs Monday to Sunday and a month is a
  calendar month, on the league's own calendar. `rankBoard()` ranks who played in the period's
  regular-season games: skaters by points, then goals, game-winners and plus-minus; goalies by wins
  plus shutouts, then save percentage (a goalie needs 60% of a regulation game in net). `pickStars()`
  then gives the forward, defence, goalie and rookie picks, in that order, to four different
  players, so a rookie already picked as the forward leaves the rookie pick to the next rookie.
- **The numbers** come from the season's analysed games (`seasonData()`), cut to the period's dates,
  through the same `skaterTotals()` and `goalieTotals()` as the stats pages. A player traded during
  the period has one line, for the team they ended it with.
- **Storage.** `star_picks` holds one row per league, period, start day and pick (`slot`), with the
  numbers (`line`). `auto` means it is still the stats' pick; the office's own choice (or a pick left
  out: no player) is never replaced. `approved_at` puts the period on the site.
- **When.** The `people.stars` job (every 3 hours) suggests the week and the month that just ended,
  and keeps the stats' picks up to date with games scored late until the office approves them. The
  first time a period gets picks, the league's admins get an office alert (`office-stars`). The
  office can also pick any earlier week or month of the season. The job writes outside `withActor`,
  so only the office's own changes are in the change history.
- **Where it shows.** `/<league>/players-of-the-week` (`?period=month`), a block on the home page
  while the latest week (or month) is recent, the player's Honours, and
  `/api/v2/leagues/<slug>/players-of-the-week`. `settings.stars` turns the weekly or monthly picks off.

## Rosters, lineups, discipline and officials

- **Roster limits.** `src/lib/hockey/roster-rules.ts` has the rules (no database): what counts on a
  roster, overage by the season's start year, imports, dressed skaters and goalies.
  `src/lib/office/roster-limits.ts` checks them wherever a roster changes: the roster page, trades,
  a season copied from the last one, registration approvals, lineups and the scoring console.
  `settings.roster.enforce` says whether going over warns or is refused.
- **Automatic suspensions.** `src/lib/people/suspension-rules.ts` (no database) matches a league's
  rules to a player's penalties; `auto-suspensions.ts` writes the suspensions, once per rule and
  penalty (a unique index), from the final-game event and a sweep of official games every 5
  minutes. A rule with review on makes a pending suspension that counts only once the office
  confirms it. A rule only suspends for games from the day it was added.
- **Lineups sent by the teams.** `lineup_submissions` holds one lineup per game and team.
  `src/lib/scoring/submissions.ts` and `src/lib/scoring/limits.ts` (no database) are shared by the
  office and the console. "Use this lineup" at the console is a plain `lineup.set` command carrying
  the sent time, so it works offline and undoes like any command; the server then marks the lineup
  used.
- **Shot locations** live in the console's game sheet (`sheet.spots`) and change only through the
  `spot.add` and `spot.delete` commands, run by the shared reducer and saved with the rest. A spot
  is on half a rink, 0 to 1000 each way; a goal's spot points at the goal.
- **Officials.** `src/lib/people/official-pay.ts` and `official-availability.ts` (no database) work
  out fees and conflicts; `src/lib/office/officials.ts` reads and writes. An official signs in
  through an invitation (a user token with `kind: 'official'`) and gets `/my/officiating`. Marking a
  crew assignment paid freezes its fee.

## The public site's extras

- **Pages and photos.** `src/lib/site/pages.ts` (league and team-site pages, menu links) and
  `src/lib/site/photos.ts`. Photos are cleaned by sharp on upload (turned by their EXIF, every
  metadata field removed, GPS included), kept at 2400 px plus a 640 px copy, and named by a hash of
  their content; a file is deleted only when no row uses it.
- **Fan voting.** `src/lib/site/fan-vote.ts` and `ballots.ts`. Votes aren't in the change history;
  a per-fan advisory lock stops a double send counting twice, and `rate_limits` caps attempts.
- **Shot maps and comparison.** `src/lib/site/shot-map.ts` works out positions, areas and summaries
  on the server; `ShotMap.tsx` is a small client component. `compare.ts` reuses the cached season
  stats.
- **Registration.** `src/lib/registration`. A paid form goes through the store checkout as a
  `registration` purchase: `completeDemoCheckout` and Stripe's `update()` call `registrationPaid`,
  which is safe to repeat, and the person's page catches up a missed hook. `entitlementsFor` skips
  registration purchases, so a fee never unlocks video. A demo league on a live site shows its
  forms but takes no sign-ups.
- **French.** `src/lib/i18n`: `translator(locale)` takes the English text as the key, so a missing
  French entry shows the English. The dictionaries are in `src/lib/i18n/fr/`. `siteLocale()` uses
  `settings.languages` and, when the league lets visitors switch, the `lang` cookie the proxy sets
  from `?lang=`. Server components call `siteT(league)` (or take a `t` prop when the office shares
  them, which then stays English); client components call `useT()` under the league layout's
  `LocaleProvider`. Dates, times, money and ordinals go through `src/lib/i18n/format.ts`, hockey
  words (periods, strengths, suspension lengths, rounds) through `src/lib/i18n/hockey.ts`. League
  data stays as typed. Fans' emails and push messages use `mailLocale(user.locale, league
  settings)`: the account's language, otherwise the league's default. Embeds follow the league's
  default or `?lang=fr|en`; overlays, share pictures and social posts use the league's default.
  The office, the scoring console, the platform's pages, staff and office emails, receipts and the
  JSON API and CSV columns stay in English. `tests/unit/i18n-shared.test.ts` checks that no French
  entry uses a placeholder the English text doesn't fill.

## Streams and social media

- **Score bar.** `/overlay/<league>/<gameId>` and `/overlay/<league>/camera/<id>` (which follows the
  camera's live or next game) are transparent 1920×1080 pages for OBS or vMix. They read
  `/state` (CORS, never cached) and stay live through `useLive`. The watch page shows the same bar
  over the video.
- **Social posts.** Hooks (a final, a published story or recap, approved players of the week)
  queue `social.*` jobs. Each account and thing gets one `social_posts` row, sent by `social.send`
  with retries; `social.sweep` catches anything missed every 5 minutes. Tokens are sealed with
  AES-256-GCM (`src/lib/crypto/seal.ts`, `ENCRYPTION_KEY`), and the audit trigger never keeps them.
- **Pictures.** `/api/og/game/<id>` (the score) and `/api/og/stars/<league>/<period>/<start>`
  (players of the week, once approved), square or wide, PNG or JPEG.
- **Spiideo cameras.** Sportnex never calls Spiideo: Spiideo Play pushes its broadcast over RTMP
  or SRT into the camera's Cloudflare Stream live input, like any encoder. `cameras.source` picks
  the setup card the office shows (`src/components/office/spiideo/`). `src/lib/video/spiideo.ts` is
  pure (the SRT address, the go-live time, the season schedule CSV for Spiideo's "Add multiple
  broadcasts"); `spiideo-office.ts` holds its queries. The CSV
  (`/office/<league>/video/cameras/<id>/spiideo-schedule.csv`) lists the scheduled games the
  camera streams, for league admins only, never cached.

## Who can watch: `src/lib/commerce/access.ts`

There is one answer to "may this person see this?". `entitlementsFor(user)` reads the user's
purchases once per request: packages (a league list or every league), game passes and gifts.

- `videoAccess(viewer, league, {kind, gameId})` applies the league's video setting (free, account
  or package) and reports why access was given or what is missing (sign in, or buy).
- `featureAccess` does the same for features other than video.
- `packagesCovering(leagueId)` and `gamePassOffer` give the store what to offer in its place.

Every page, the player and the API ask this module, never the tables. See [PACKAGES.md](PACKAGES.md).

## Payments

- Checkout uses Stripe Checkout sessions. Each package gets its own Stripe product, created on
  first sale (`stripe-sync.ts`).
- The webhook (`/api/stripe/webhook`) verifies the signature and records each event once in
  `stripe_events`. A `stripe.event` job then applies it to `purchases` and `payments`, with
  retries.
- A job (`commerce.reconcile`, every 10 minutes) catches anything the webhook missed.
- Money is stored as integer cents.

## Live updates

A score saved on any instance reaches every open page within about a second.

1. Saving a goal writes the row, then calls `publishGame()`.
2. That sends `NOTIFY hw_live` with the topic, for example `game:42`.
3. Every app instance keeps one `LISTEN` connection (`src/lib/live/bus.ts`).
4. Each instance pushes the message to its browsers on `/api/live` as Server-Sent Events.

Topics are `game:<id>`, `league:<id>`, `team:<id>`, `draft:<id>` and `live`. No Redis is needed.

**Cache.** Standings, stats and leaders are cached in memory with `cached(key, deps, fn)`. A change
sends `NOTIFY hw_cache` with the scopes it affects (`league:<id>`, `results:<id>`, `game:<id>`,
`platform`), and every instance drops what it held for them.

## Background jobs

pg-boss runs the queue inside PostgreSQL. `defineJob()` declares a job; `enqueue()` adds work. Jobs
run in the web service unless `RUN_WORKER=false`.

Some jobs are queued by actions rather than a clock: `game.event`, `stripe.event`, `scoring.recap`,
`accounts.final-email`, `accounts.change-email`, `video.camera`, `people.news-live`,
`people.auto-suspensions`, the `social.*` posts and `draft.on-the-clock`. These run
on a schedule:

| Job | When | Does |
| --- | --- | --- |
| `scoring.simulate` | Every minute | Plays the demo leagues' games (only leagues marked demo). |
| `video.sync` | Every 2 minutes | Checks cameras and recordings with Cloudflare Stream. |
| `people.news-due` | Every 5 minutes | Publishes scheduled news. |
| `people.waivers` | Every 5 minutes | Closes waiver claims: a claimed player goes to the league to decide, an unclaimed one is released. |
| `people.stars` | Every 3 hours | Picks the players of the week and month that just ended, for each league's office to approve. |
| `people.auto-suspensions-official` | Every 5 minutes | Applies the automatic suspension rules to games made official since. |
| `social.sweep` | Every 5 minutes | Posts finals, recaps, news and players of the week a hook missed, and to newly connected accounts. |
| `commerce.reconcile` | Every 10 minutes | Checks pending checkouts and subscriptions with Stripe. |
| `accounts.game-day` | Every 15 minutes | Sends fans' game-day emails. |
| `housekeeping` | Hourly | Clears expired sessions, sign-in links and rate limits, and old email and Stripe records. |
| `scoring.prune`, `accounts.prune-alerts` | Nightly | Trims old console requests and alert records. |

**Game events.** The scoring console calls `emitGameEvent()` when a game starts, a goal or penalty
is entered, a period ends, the game goes final (or is reopened), or it is rescheduled, postponed or
cancelled. Each module listens with `onGameEvent()`:

- The office keeps playoff series up to date.
- Scoring writes the recap.
- Accounts emails followers.
- Video starts and stops recordings.
- Discipline puts a penalty on the review list and emails the league's admins.

A listener's failure never stops the others.

## Change history

Every table has the `hw_audit()` trigger (migration `0002_audit.sql`, last changed in
`0011_camera_source.sql` to name crew assignments by game and official and to keep social account
tokens out). When a save runs inside `withActor(userId, …)`, the trigger writes the old and new row
to `audit_log`. The office's history page tells it as sentences (`src/lib/people/history-text.ts`).
A new table needs the trigger: copy the statement from `0002_audit.sql` into its migration. Logs that
change by the second (shot locations, votes, social posts) have none.

## Files

`src/lib/storage.ts` writes to the S3-compatible bucket from `S3_*` or Railway's `AWS_*` variables.
Without a bucket it writes to `DATA_DIR/media`. Files are served at `/media/<key>`, either through
the app with long cache headers or as presigned redirects (`MEDIA_DELIVERY=redirect`). Images are
checked by their content, not their name.

Score pictures are drawn, not stored: `/api/og/game/<id>` (`gameShareImage()` in
`src/lib/site/share-image.tsx`), 1200×630 or square. With `?v=<game version>` the picture is cached
for good, and a corrected score gets a new address. `storyImage()` in `src/lib/site/story-image.ts`
gives a recap without a photo its game's score picture, everywhere a story's picture shows (news,
home page, RSS, the API, embeds, My Hockey); the final-score email carries it too.

## Start-up

`src/instrumentation.ts` calls `boot()` once per process:

1. Apply migrations under an advisory lock (`MIGRATE_ON_START`).
2. Make sure a platform owner exists: from `ADMIN_EMAIL` and `ADMIN_PASSWORD`, or a one-time
   `/setup` link printed in the log.
3. Load the demo leagues into an empty database when `DEMO_DATA=true`, and the public demo leagues
   that `DEMO_LEAGUE` names when they are missing.
4. Start the live-update listener and the job runner.

`/api/health` answers 200 once the database responds; Railway waits for it before switching traffic.

## Working on the code

```bash
npm run dev          # http://localhost:3000 (needs PostgreSQL: DATABASE_URL)
npm run typecheck    # next typegen && tsc
npm test             # unit tests, plus integration tests when TEST_DATABASE_URL's server is up
npm run db:generate  # after changing src/db/schema: writes the next migration
npm run db:reset     # drop everything and migrate (add -- --seed for the demo leagues)
```

- **Next.js 16.**
  - `src/proxy.ts` replaces middleware.
  - `params`, `searchParams`, `cookies()` and `headers()` are async.
  - Page props come from `next typegen` (`PageProps<'/route'>`).
  - Route files may export only handlers and config.
  - `'use server'` files may export only async functions.
  - Read `node_modules/next/dist/docs/` before relying on older habits.
- **A new feature area.**
  - Its jobs go in `src/server/tasks/<area>.ts`, imported by `src/server/jobs.ts`.
  - Its demo data goes in `src/server/demo/modules/<area>.ts`; `seed(ctx)` runs inside the demo
    transaction.
  - Its reactions to games go through `onGameEvent()`.
- **Schema changes.** Run `npm run db:generate`, review the SQL, and add the audit trigger for new
  tables. Migrations must keep working on a database that already has data.
