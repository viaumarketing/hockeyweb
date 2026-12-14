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

## Next

1. **Drafted-by on player and team pages**, and draft pages in the sitemap.
2. **Email a team when it's on the clock** in a live draft.
3. **A directory of team websites** (`/<league>/sites`), and canonical addresses between a team
   site's three addresses.
4. **Push on iPhone** needs the site added to the Home Screen (iOS 16.4 or later); a short guide
   for fans.
5. **Players of the week on social media**: a square picture of each week's picks, like the score
   pictures, to download or post.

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
- **Moving V1 leagues:**
  - Run the importer with `--dry-run` first and read its report.
  - Then run it for real ([guide](MIGRATING-FROM-V1.md)).
