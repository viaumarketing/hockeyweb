# Roadmap

## Where V2 stands against V1

| V1 feature | In V2 |
| --- | --- |
| League website: scores, schedule, standings, stats, teams, players, game centre, playoffs, news | Yes, for any number of leagues, each at its own address |
| Team websites on their own domains | Yes (a domain can point at one team) |
| Live scoring from a tablet | Yes; it keeps working on a weak connection |
| Live updates with no refresh | Yes, across every server instance |
| Captain, assistant captain, rookie and affiliate badges | Yes: set on the roster or the player's page, a Rookies filter in the stats and the API |
| Penalties that come together | Yes: a league connects them (a fighting major brings a game misconduct), and the console adds them |
| Trades, player lists, waivers | Yes, run from the league office |
| League rules, playoff format, clinching | Yes |
| Suspensions, penalty review, incident reports | Yes |
| Officials, crews, signed game sheets | Yes |
| Game recaps (template or Claude) | Yes, with the score picture on every recap |
| Players of the week and month | Yes: forward, defence, rookie and goalie picked from the stats, approved by the league before they show |
| Penalty served by another player | Yes, for any penalty, on the game sheet, box score and API |
| Score pictures for social media | Yes: every game link shows one; wide and square downloads |
| Records book | Yes: career, season and game records, regular season and playoffs |
| Awards | Yes: filled in from the stats, or named by the league |
| Change history, two-step sign-in | Yes |
| Schedule generator from home dates | Yes |
| Fan accounts, following teams | Yes, one account across every league |
| Email alerts (finals, postponements, game day) | Yes |
| Game video, live and replays | Yes |
| Video passes | Replaced by **packages**, which can cover many leagues, plus game passes |
| Embeds, JSON API, calendar feeds | Yes (`/api/v2`, RSS, ICS, embeds) |
| Live draft room | Yes: order (snake, standings, lottery), prospects, a live room with the clock, a public board and API |
| Browser push alerts | Yes: game start, goals, finals and postponements, plus office alerts for staff |
| Daily report email for team managers | Yes, at the league's hour, with a preview in the office |
| Career milestones (first goal, 100th point) on game pages | Yes, once a league says its site has every game |
| Team managers in trades, waivers and lists | Yes, from their own accounts |
| Public suspensions, player lists, search, season archive | Yes |
| Scoring console: incident reports, player shots and time on ice, shortcuts, opening offline | Yes |
| Player stats | About 40 for skaters and goalies (strength splits, faceoffs, hits, blocked shots, shootouts, starts), each turned on or off by the league |
| Downloadable nightly backups | Covered by Railway's database backups ([guide](DEPLOY-RAILWAY.md#7-backups-and-operations)) |
| Roster limits | New: players, goalies, overage, imports, dressed skaters and goalies; warn or don't allow, everywhere a roster changes |
| Automatic suspensions | New: rules by penalty and count, stepping up, with optional office confirmation |
| Lineups sent by the teams | New: before each game, checked, locked before puck drop, used at the console in one tap |
| Officials' availability and pay | New: days away, assignment warnings, fees, payroll CSV, the official's own page |
| Online registration | New: forms, card payment, waivers, waiting list with pay on approval, placement on rosters |
| French | New: the public sites, team sites, embeds, pictures, score bar and fan emails, with a switch for visitors |
| Photo albums, league pages and menu links, staff photos and bios | New |
| Team website directory and canonical addresses | New |
| Shot locations and shot maps | New: logged at the console, shown on game and player pages |
| Fan voting | New: the fans' player of the game and ballots (all-star teams), with results and CSV |
| Player comparison, drafted-by lines, team draft picks | New |
| Score bar on live streams | New: for OBS and vMix, and on the watch page |
| Automatic social posts | New: Facebook, Instagram, X or a webhook |
| Players of the week picture, on-the-clock draft emails, iPhone alert guide | New |
| Spiideo cameras | New: Spiideo Play streams into the camera's live input; a season schedule file for bulk scheduling |

## Next

1. **Spiideo scheduling from Sportnex**: with API access from Spiideo, broadcasts could be
   scheduled for each game automatically instead of through the season file.
2. **Social posts**: register the Meta and X apps, then check posting to X against the live API
   (it follows X's documentation but hasn't posted for real). A correction post when a final score
   changes after it was posted.
3. **Exact game end times** (a `games.ended_at` column), so fan voting closes a set time after the
   final whistle instead of after the expected end.
4. **Captain letters per game**, so a scorekeeper can change who wears the C or A for one game.
5. **The office and the scoring console in French** (today: the public sites and fan emails).

## Before going live

- **Stripe:**
  - Run a test-mode purchase from start to finish.
  - Test a renewal, a failed payment and a refund.
  - Do the same for a league plan: sign a test league up at /join, change its plan, stop renewal
    and let a test clock run past the renewal.
  - Only then switch to live keys. The code is tested against Stripe's API shapes, not a live
    account.
- **Cloudflare Stream:**
  - Connect one real camera.
  - Check that the live stream, the recording and the replay work.
- **Email:** verify the sending domain in Resend and send a test from the platform console.
- **Social posts:** set `ENCRYPTION_KEY`, create the Meta and X apps with `META_APP_ID`,
  `META_APP_SECRET`, `X_CLIENT_ID` and `X_CLIENT_SECRET`, and register the callback addresses
  `<APP_URL>/office/_/social/callback/meta` and `<APP_URL>/office/_/social/callback/x`. Send a
  test post from a league's Social media page.
- **Spiideo:** stream one Spiideo broadcast into a camera's live input and check the live game and
  the replay.
- **Moving V1 leagues:**
  - Run the importer with `--dry-run` first and read its report.
  - Then run it for real ([guide](MIGRATING-FROM-V1.md)).
