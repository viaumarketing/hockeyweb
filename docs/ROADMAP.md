# Roadmap

## Where V2 stands against V1

| V1 feature | In V2 |
| --- | --- |
| League website: scores, schedule, standings, stats, teams, players, game centre, playoffs, news | Yes, for any number of leagues, each at its own address |
| Team websites on their own domains | Yes (a domain can point at one team) |
| Live scoring from a tablet | Yes; it keeps working on a weak connection |
| Live updates with no refresh | Yes, across every server instance |
| Captain, alternate and affiliate badges | Yes |
| Trades, player lists, waivers | Yes, run from the league office |
| League rules, playoff format, clinching | Yes |
| Suspensions, penalty review, incident reports | Yes |
| Officials, crews, signed game sheets | Yes |
| Game recaps (template or Claude) | Yes |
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
| **Live draft room** | Not yet (see below) |
| **Browser push alerts** | Not yet; email alerts only |
| **Daily report email for team managers** | Not yet |
| **Career milestones** (first goal, 100th point) on game pages | Not yet |
| Downloadable nightly backups | Covered by Railway's database backups ([guide](DEPLOY-RAILWAY.md#7-backups-and-operations)) |

## Next

1. **Draft room.**
   - A live board where teams pick in turn and fans follow along.
   - The tables already exist: `drafts`, `draft_order`, `draft_picks` and `draft_prospects`.
   - The V1 importer brings past drafts across, and trades already move draft picks.
2. **Team managers in trades and lists.**
   - Propose and answer trades, and edit protected lists, from their own accounts.
   - Today the league office does this for them.
3. **Browser push alerts.**
   - A team's game starts, a goal, the final score.
   - The `push_subscriptions` table exists; this needs a service worker and VAPID keys.
4. **Daily report.** One morning email to each team manager with the day's trades, waivers and
   suspensions.
5. **Milestones.**
   - A first goal, a 100th point or a hat trick, noted on the game page and in the recap.
   - They would come from the totals the record book already computes.
6. **Player search** across a league, and across the platform.
7. **Console without a connection.** The scoring console already queues its changes on a weak
   connection. A service worker would also let it open with no connection at all.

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
